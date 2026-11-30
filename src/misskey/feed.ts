import type {MisskeyAvatarSource} from './avatar-source.ts';
import {emptyMisskeyState,MISSKEY_CARD_LIMIT,MISSKEY_QUEUE_LIMIT,MISSKEY_REJECTION_LOG_LIMIT,type MisskeyCard,type MisskeyRejectReason,type MisskeyRejectionEntry,type MisskeyRejectionLog,type MisskeySettings,type MisskeyState,type MisskeyStatus} from '../contracts/misskey.ts';
import {MISSKEY_MAX_AGE_MS,moderateMisskeyNote,reformatMisskeyNote,retainedMisskeyRejectReason,validMisskeyId,type MisskeyCandidate,type MisskeyRetainedContent} from './moderation.ts';
import {rawMisskeyRejection,retainedMisskeyRejection,type MisskeyRejectionDetails} from './rejections.ts';
import {validateMisskeySettings} from './settings.ts';

const DEDUPE_TTL=600_000,DEDUPE_LIMIT=2048,USER_COOLDOWN=10_000,USER_LIMIT=4096;
const PUBLISH_INTERVAL=250,PROMOTION_INTERVAL=500,INGRESS_BURST=40;
interface QueuedNote {note:MisskeyCandidate;content:MisskeyRetainedContent;createdAtMs:number;fingerprint:string;avatarSource?:MisskeyAvatarSource}

/** One bounded owner for moderation and display lifetime. No raw note bodies,
 * network objects, timers, or external images survive ingestion. */
export class MisskeyFeed {
  private configuration:MisskeySettings;
  private state:MisskeyState=emptyMisskeyState();
  private queue:QueuedNote[]=[];
  private rejectionEntries:MisskeyRejectionEntry[]=[];
  private rejectionRevision=0;
  // Active content remains deduplicated even after the short-term cache expires.
  private readonly activeFingerprints=new Map<string,string>();
  private readonly activeAvatars=new Map<string,MisskeyAvatarSource>();
  private readonly activeContents=new Map<string,MisskeyRetainedContent>();
  private readonly seenIds=new Map<string,number>();
  private readonly seenContents=new Map<string,number>();
  // Explicit resume may replay admitted notes, but never a revoked note.
  private readonly removedIds=new Map<string,number>();
  private readonly users=new Map<string,number>();
  private readonly listeners=new Set<(state:MisskeyState)=>void>();
  private stopped=false;
  private dirty=false;
  private lastPublished=-Infinity;
  private lastPromoted=-Infinity;
  private lastPruned=-Infinity;
  private lastTime=0;
  private ingressTokens=INGRESS_BURST;
  private ingressAt=0;
  private nextSlot=0;
  private historyEpoch=0;
  get historyGeneration():number{return this.historyEpoch;}
  get paused():boolean{return this.state.paused;}

  constructor(settings:MisskeySettings,private readonly now:()=>number=Date.now){
    this.configuration=validateMisskeySettings(settings);
    this.applyScope();this.state.status=settings.enabled?'connecting':'disabled';
  }
  get settings():MisskeySettings{return structuredClone(this.configuration);}
  get trackedNoteIds():readonly string[]{return [...this.state.cards.map(card=>card.id),...this.queue.map(item=>item.note.id)];}
  snapshot():MisskeyState{return structuredClone(this.state);}
  rejections():MisskeyRejectionLog {
    return {revision:this.rejectionRevision,instanceUrl:this.configuration.instanceUrl,hashtag:this.configuration.hashtag,entries:structuredClone(this.rejectionEntries)};
  }
  avatarSource(key:string):MisskeyAvatarSource|undefined {
    if(this.stopped||!this.configuration.enabled||this.state.paused)return undefined;
    const now=this.time();
    const card=this.state.cards.find(card=>card.avatarKey===key&&(card.expiresAt===null||card.expiresAt>now));
    const source=card&&this.activeAvatars.get(card.id);
    return source?{...source}:undefined;
  }
  observe(listener:(state:MisskeyState)=>void):()=>void {
    if(this.stopped)return ()=>{};
    this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};
  }
  private time():number {
    const value=this.now();
    if(Number.isFinite(value))this.lastTime=Math.max(this.lastTime,Math.max(0,Math.min(Number.MAX_SAFE_INTEGER-1,Math.floor(value))));
    return this.lastTime;
  }
  private expiresAt(now:number):number|null {
    return this.configuration.lifetimeMs===0?null:now+Math.min(this.configuration.lifetimeMs,Number.MAX_SAFE_INTEGER-now);
  }
  private slotCount():number{return Math.max(MISSKEY_CARD_LIMIT,this.configuration.maxCards);}
  private allocateSlot(occupied:Set<number>):number {
    const count=this.slotCount();let slot=this.nextSlot%count;
    // The count is operator-controlled. Search only actual occupants, never
    // allocate or iterate through a potentially enormous configured capacity.
    for(let i=0;i<=occupied.size;i++){
      if(!occupied.has(slot)){
        this.nextSlot=slot<count-1?slot+1:0;
        return slot;
      }
      slot=slot<count-1?slot+1:0;
    }
    throw new Error('MISSKEY_SLOT_INVARIANT');
  }
  private forgetActive(id:string):void {
    this.activeFingerprints.delete(id);this.activeAvatars.delete(id);this.activeContents.delete(id);
  }
  private applyScope():void {
    this.state.instanceUrl=this.configuration.instanceUrl;this.state.hashtag=this.configuration.hashtag;
    this.state.localOnly=this.configuration.localOnly;this.state.includeHome=this.configuration.includeHome;
  }
  private changed(force=false):void {
    this.dirty=true;this.state.queued=this.queue.length;
    const now=this.time();
    if(force||now-this.lastPublished>=PUBLISH_INTERVAL)this.publish(now);
  }
  private publish(now:number):void {
    if(this.stopped||!this.dirty)return;
    this.state.revision=Math.min(Number.MAX_SAFE_INTEGER,this.state.revision+1);
    this.dirty=false;this.lastPublished=now;
    for(const listener of this.listeners)try{listener(this.snapshot());}catch{/* An observer cannot interrupt ingestion. */}
  }
  private audit(reason:MisskeyRejectReason,details:MisskeyRejectionDetails,now:number):void {
    this.rejectionRevision=Math.min(Number.MAX_SAFE_INTEGER,this.rejectionRevision+1);
    this.rejectionEntries.unshift({sequence:this.rejectionRevision,at:now,reason,...details});
    if(this.rejectionEntries.length>MISSKEY_REJECTION_LOG_LIMIT)this.rejectionEntries.length=MISSKEY_REJECTION_LOG_LIMIT;
    this.dirty=true;
  }
  private clearRejections():void {
    this.rejectionEntries=[];this.rejectionRevision=Math.min(Number.MAX_SAFE_INTEGER,this.rejectionRevision+1);
  }
  private count(reason:MisskeyRejectReason,raw:unknown,now:number):false {
    this.audit(reason,rawMisskeyRejection(raw,this.configuration.instanceUrl),now);
    this.state.rejected[reason]=Math.min(Number.MAX_SAFE_INTEGER,(this.state.rejected[reason]??0)+1);
    this.changed();return false;
  }
  private remember(cache:Map<string,number>,key:string,now:number,limit:number):void {
    if(cache.has(key))return;
    cache.set(key,now);if(cache.size>limit)cache.delete(cache.keys().next().value!);
  }
  private prune(cache:Map<string,number>,before:number):void {
    for(const [key,time] of cache){if(time>before)break;cache.delete(key);}
  }
  private discardAll():void {
    this.queue=[];this.state.cards=[];this.activeFingerprints.clear();this.activeAvatars.clear();this.activeContents.clear();
  }
  private maintain(now:number):void {
    const live=this.state.cards.filter(card=>{
      if(card.expiresAt===null||card.expiresAt>now)return true;
      this.forgetActive(card.id);return false;
    });
    if(live.length!==this.state.cards.length){this.state.cards=live;this.dirty=true;}
    const queued=this.queue.filter(item=>{
      if(item.createdAtMs>=now-MISSKEY_MAX_AGE_MS)return true;
      this.audit('too-old',retainedMisskeyRejection(item.note,item.content),now);
      this.state.rejected['too-old']=Math.min(Number.MAX_SAFE_INTEGER,(this.state.rejected['too-old']??0)+1);return false;
    });
    if(queued.length!==this.queue.length){this.queue=queued;this.dirty=true;}
    if(now-this.lastPruned>=1000){
      this.prune(this.seenIds,now-DEDUPE_TTL);this.prune(this.seenContents,now-DEDUPE_TTL);this.prune(this.removedIds,now-DEDUPE_TTL);this.prune(this.users,now-USER_COOLDOWN);
      this.lastPruned=now;
    }
    this.state.queued=this.queue.length;
  }
  private promote(now:number):void {
    if(!this.configuration.enabled||this.state.paused||!this.queue.length||now-this.lastPromoted<PROMOTION_INTERVAL)return;
    const full=this.state.cards.length>=this.configuration.maxCards;
    // A timed display can be full while a later note can replace its own
    // author's oldest card. Keep unrelated waiting notes in their FIFO order.
    let index=0;
    if(full&&this.configuration.lifetimeMs!==0){
      const visibleCounts=new Map<string,number>();
      for(const card of this.state.cards)visibleCounts.set(card.userId,(visibleCounts.get(card.userId)??0)+1);
      index=this.queue.findIndex(item=>(visibleCounts.get(item.note.userId)??0)>=this.configuration.maxPerUser);
    }
    if(index<0)return;
    this.show(this.queue.splice(index,1)[0]!,now);
  }
  private show(next:QueuedNote,now:number):void {
    let slot:number|undefined;
    // Author rotation is independent of lifetime. Only indefinite cards may
    // evict another author's card when the whole display is full.
    const own=this.state.cards.filter(card=>card.userId===next.note.userId);
    const evicted=own.length>=this.configuration.maxPerUser?own[0]:
      this.configuration.lifetimeMs===0&&this.state.cards.length>=this.configuration.maxCards?this.state.cards[0]:undefined;
    if(evicted){
      this.state.cards=this.state.cards.filter(card=>card.id!==evicted.id);
      this.forgetActive(evicted.id);
      slot=evicted.slot;
    }
    if(slot===undefined)slot=this.allocateSlot(new Set(this.state.cards.map(card=>card.slot)));
    const card:MisskeyCard={...next.note,shownAt:now,expiresAt:this.expiresAt(now),slot};
    this.activeFingerprints.set(card.id,next.fingerprint);
    if(next.avatarSource)this.activeAvatars.set(card.id,next.avatarSource);
    this.activeContents.set(card.id,next.content);
    this.state.cards.push(card);this.nextSlot=slot<this.slotCount()-1?slot+1:0;this.lastPromoted=now;this.dirty=true;
    this.state.queued=this.queue.length;
  }
  private reconfigureDisplay(previous:MisskeySettings,now:number):void {
    const counts=new Map<string,number>(),kept:MisskeyCard[]=[];
    for(const card of [...this.state.cards].reverse()){
      const content=this.activeContents.get(card.id),note=content&&reformatMisskeyNote(card,content,this.configuration);
      const count=counts.get(card.userId)??0;
      if(!note||count>=this.configuration.maxPerUser){
        if(content)this.audit(retainedMisskeyRejectReason(card,content,this.configuration)??'user-limit',retainedMisskeyRejection(card,content),now);
        this.forgetActive(card.id);continue;
      }
      if(kept.length>=this.configuration.maxCards){this.forgetActive(card.id);continue;}
      counts.set(card.userId,count+1);
      kept.push({...card,...note,expiresAt:previous.lifetimeMs===this.configuration.lifetimeMs?card.expiresAt:this.expiresAt(now)});
    }
    this.state.cards=kept.reverse();
    const occupied=new Set(this.state.cards.filter(card=>card.slot<this.slotCount()).map(card=>card.slot));
    for(const card of this.state.cards)if(card.slot>=this.slotCount()){
      card.slot=this.allocateSlot(occupied);occupied.add(card.slot);
    }
    // Waiting replacements have their own bounded author allowance in both
    // modes. Retain the newest eligible notes, then restore their FIFO order.
    counts.clear();
    this.queue=[...this.queue].reverse().flatMap(item=>{
      const note=reformatMisskeyNote(item.note,item.content,this.configuration),count=counts.get(item.note.userId)??0;
      if(!note||count>=this.configuration.maxPerUser){
        this.audit(retainedMisskeyRejectReason(item.note,item.content,this.configuration)??'user-limit',retainedMisskeyRejection(item.note,item.content),now);
        return [];
      }
      counts.set(item.note.userId,count+1);return [{...item,note}];
    }).reverse();
  }
  configure(settings:MisskeySettings):void {
    if(this.stopped)return;
    const clean=validateMisskeySettings(settings),previous=this.configuration,wasPaused=this.state.paused;
    if(JSON.stringify(clean)===JSON.stringify(previous))return;
    const newInstance=clean.instanceUrl!==previous.instanceUrl;
    const newScope=newInstance||clean.hashtag!==previous.hashtag;
    const now=this.time();this.maintain(now);this.configuration=clean;
    if(newScope||!clean.enabled||!previous.enabled){this.historyEpoch++;this.discardAll();this.lastPromoted=-Infinity;this.nextSlot=0;}
    else this.reconfigureDisplay(previous,now);
    if(newScope){this.clearRejections();this.seenIds.clear();this.seenContents.clear();this.removedIds.clear();this.users.clear();}
    if(newScope){
      const revision=this.state.revision;
      this.state={...emptyMisskeyState(),revision};
    }
    // An operator pause survives delayed settings and environment imports.
    // Only an explicit resume may release it.
    this.applyScope();this.state.paused=wasPaused;
    if(!clean.enabled){this.state.status='disabled';this.state.errorCode=null;this.state.retryAt=null;}
    else if(newScope||!previous.enabled){this.state.status='connecting';this.state.errorCode=null;this.state.retryAt=null;}
    this.changed(true);
  }
  ingest(raw:unknown,source:'live'|'recovery'='live'):boolean {
    if(this.stopped||!this.configuration.enabled||this.state.paused)return false;
    const now=this.time();this.maintain(now);
    this.state.received=Math.min(Number.MAX_SAFE_INTEGER,this.state.received+1);
    if(source==='live')this.state.lastEventAt=now;
    const rawId=raw&&typeof raw==='object'&&!Array.isArray(raw)?(raw as Record<string,unknown>).id:undefined;
    if(validMisskeyId(rawId)){
      if(this.removedIds.has(rawId))return this.count('duplicate',raw,now);
      if(this.activeFingerprints.has(rawId)||this.queue.some(item=>item.note.id===rawId))return this.count('duplicate',raw,now);
      const prior=this.seenIds.get(rawId);
      if(prior!==undefined&&now-prior<DEDUPE_TTL)return this.count('duplicate',raw,now);
      this.seenIds.delete(rawId);
    }
    // Recovery is already limited to three HTTP pages of at most 100 notes by
    // the transport. Applying the live burst budget to a complete page would
    // skip its tail and still advance the recovery cursor past those notes.
    if(source==='live'){
      this.ingressTokens=Math.min(INGRESS_BURST,this.ingressTokens+Math.max(0,now-this.ingressAt)*INGRESS_BURST/1000);this.ingressAt=now;
      if(this.ingressTokens<1)return this.count('rate-limit',raw,now);
      this.ingressTokens--;
    }
    const result=moderateMisskeyNote(raw,this.configuration,now);
    if(!result.ok)return this.count(result.reason,raw,now);
    const {note,content,fingerprint,createdAtMs,avatarSource}=result;
    const duplicate=this.seenContents.get(fingerprint);
    if(duplicate!==undefined&&now-duplicate<DEDUPE_TTL||
      [...this.activeFingerprints.values()].includes(fingerprint)||this.queue.some(item=>item.fingerprint===fingerprint))return this.count('duplicate',raw,now);
    const visibleByUser=this.state.cards.filter(card=>card.userId===note.userId).length;
    const queuedByUser=this.queue.filter(item=>item.note.userId===note.userId).length;
    const previous=this.users.get(note.userId);
    if(previous!==undefined&&now-previous<USER_COOLDOWN)return this.count('rate-limit',raw,now);
    const queueFull=this.queue.length>=MISSKEY_QUEUE_LIMIT;
    const replacedIndex=queuedByUser>=this.configuration.maxPerUser||queueFull?
      this.queue.findIndex(item=>item.note.userId===note.userId):-1;
    // A full queue must not prevent an otherwise ready own-card replacement.
    // If the display cadence is not ready, leave all existing content intact.
    const showImmediately=queueFull&&replacedIndex<0&&visibleByUser>=this.configuration.maxPerUser&&now-this.lastPromoted>=PROMOTION_INTERVAL;
    if(queueFull&&replacedIndex<0&&!showImmediately)return this.count('queue-full',raw,now);
    // Only admitted notes enter the replay cache; revocations live separately.
    // A settings change may legitimately admit a formerly rejected public/home
    // or remote note; rejected IDs must therefore remain eligible for review.
    this.remember(this.seenIds,note.id,now,DEDUPE_LIMIT);
    this.seenContents.delete(fingerprint);this.remember(this.seenContents,fingerprint,now,DEDUPE_LIMIT);
    this.users.delete(note.userId);this.remember(this.users,note.userId,now,USER_LIMIT);
    if(replacedIndex>=0){
      const replaced=this.queue.splice(replacedIndex,1)[0]!;
      this.audit(queuedByUser>=this.configuration.maxPerUser?'user-limit':'queue-full',retainedMisskeyRejection(replaced.note,replaced.content),now);
    }
    const next={note,content,createdAtMs,fingerprint,avatarSource};
    this.state.accepted=Math.min(Number.MAX_SAFE_INTEGER,this.state.accepted+1);
    if(showImmediately){
      // An older eligible queued replacement has priority over this arrival.
      this.promote(now);
      if(this.queue.length<MISSKEY_QUEUE_LIMIT)this.queue.push(next);
      else this.show(next,now);
    }
    else{this.queue.push(next);this.promote(now);}
    this.changed();return true;
  }
  /** Initial pages arrive newest first. Admit only enough older notes to fill
   * spare slots; concurrent live arrivals and operator takedowns always win. */
  seedLatest(raw:readonly unknown[],generation:number):'full'|'more'|'cancelled' {
    if(this.stopped||generation!==this.historyEpoch||!this.configuration.enabled||this.configuration.lifetimeMs!==0||this.state.paused)return 'cancelled';
    const now=this.time();this.maintain(now);
    const historical:MisskeyCard[]=[];
    const occupied=new Set(this.state.cards.map(c=>c.slot));
    const ids=new Set([...this.state.cards.map(c=>c.id),...this.queue.map(q=>q.note.id)]);
    const fingerprints=new Set([...this.activeFingerprints.values(),...this.queue.map(q=>q.fingerprint)]);
    const users=new Map<string,number>();
    for(const note of [...this.state.cards,...this.queue.map(q=>q.note)])users.set(note.userId,(users.get(note.userId)??0)+1);
    const limit=Math.max(0,this.configuration.maxCards-this.state.cards.length-this.queue.length);
    for(const item of raw.slice(0,100)){
      if(historical.length>=limit)break;
      this.state.received=Math.min(Number.MAX_SAFE_INTEGER,this.state.received+1);
      const result=moderateMisskeyNote(item,this.configuration,now,true);
      if(!result.ok){
        this.audit(result.reason,rawMisskeyRejection(item,this.configuration.instanceUrl),now);
        this.state.rejected[result.reason]=Math.min(Number.MAX_SAFE_INTEGER,(this.state.rejected[result.reason]??0)+1);continue;
      }
      const {note,content,fingerprint,avatarSource}=result;
      if(ids.has(note.id)||this.removedIds.has(note.id)||this.seenIds.has(note.id)||fingerprints.has(fingerprint)||this.seenContents.has(fingerprint)){
        this.audit('duplicate',retainedMisskeyRejection(note,content),now);continue;
      }
      if((users.get(note.userId)??0)>=this.configuration.maxPerUser){this.audit('user-limit',retainedMisskeyRejection(note,content),now);continue;}
      const slot=this.allocateSlot(occupied);occupied.add(slot);
      historical.push({...note,shownAt:now,expiresAt:null,slot});
      ids.add(note.id);fingerprints.add(fingerprint);users.set(note.userId,(users.get(note.userId)??0)+1);
      this.activeFingerprints.set(note.id,fingerprint);if(avatarSource)this.activeAvatars.set(note.id,avatarSource);
      this.activeContents.set(note.id,content);
      this.remember(this.seenIds,note.id,now,DEDUPE_LIMIT);
      this.remember(this.seenContents,fingerprint,now,DEDUPE_LIMIT);
      this.state.accepted=Math.min(Number.MAX_SAFE_INTEGER,this.state.accepted+1);
    }
    // History is older than existing live arrivals; keep oldest-first eviction.
    if(historical.length)this.state.cards=[...historical.reverse(),...this.state.cards];
    this.changed(true);
    return this.state.cards.length+this.queue.length>=this.configuration.maxCards?'full':'more';
  }
  /** An edit notification does not prove the new visibility, sensitivity or
   * author policy. Remove immediately and keep a tombstone for recovery races. */
  update(id:string,_change:{text?:unknown;cw?:unknown}):void {this.remove(id);}
  remove(id:string):void {
    if(this.stopped||!validMisskeyId(id))return;
    this.removedIds.delete(id);this.remember(this.removedIds,id,this.time(),DEDUPE_LIMIT);
    const cards=this.state.cards.filter(card=>card.id!==id),queue=this.queue.filter(item=>item.note.id!==id);
    if(cards.length===this.state.cards.length&&queue.length===this.queue.length)return;
    this.forgetActive(id);this.state.cards=cards;this.queue=queue;this.changed(true);
  }
  /** Clear cancels pending history and retains deduplication until an explicit
   * resume starts a fresh display session. New live notes remain eligible. */
  clear():void {
    if(this.stopped)return;
    this.historyEpoch++;
    // Publish even an empty clear so the transport cancels an outstanding page.
    this.discardAll();this.changed(true);
  }
  setPaused(paused:boolean):void {
    if(this.stopped||this.state.paused===paused)return;
    // Every transition invalidates old HTTP work. Resume is an explicit request
    // to reload current history, so only deletion/edit tombstones survive it.
    this.historyEpoch++;
    if(!paused){
      this.seenIds.clear();this.seenContents.clear();this.users.clear();
      this.lastPromoted=-Infinity;this.nextSlot=0;
      this.ingressTokens=INGRESS_BURST;this.ingressAt=this.time();
    }
    this.state.paused=paused;this.discardAll();this.changed(true);
  }
  setConnection(status:MisskeyStatus,errorCode:string|null=null,retryAt:number|null=null):void {
    if(this.stopped)return;
    const next=this.configuration.enabled?status:'disabled';
    const error=errorCode&&/^[A-Z0-9_]{1,96}$/.test(errorCode)?errorCode:null;
    const retry=retryAt!==null&&Number.isSafeInteger(retryAt)&&retryAt>=0?retryAt:null;
    if(next===this.state.status&&error===this.state.errorCode&&retry===this.state.retryAt)return;
    if(next==='reconnecting'&&this.state.status!=='reconnecting')this.state.reconnects=Math.min(Number.MAX_SAFE_INTEGER,this.state.reconnects+1);
    this.state.status=next;this.state.errorCode=error;this.state.retryAt=retry;this.changed(true);
  }
  setRecoveryTruncated(value:boolean):void {
    if(this.stopped||this.state.recoveryTruncated===value)return;
    this.state.recoveryTruncated=value;this.changed();
  }
  tick():void {
    if(this.stopped)return;
    const now=this.time();this.maintain(now);this.promote(now);
    if(this.dirty&&now-this.lastPublished>=PUBLISH_INTERVAL)this.publish(now);
  }
  dispose():void {
    if(this.stopped)return;
    this.stopped=true;this.discardAll();this.clearRejections();this.state.queued=0;this.state.status='disabled';
    this.listeners.clear();this.seenIds.clear();this.seenContents.clear();this.removedIds.clear();this.users.clear();
  }
}
