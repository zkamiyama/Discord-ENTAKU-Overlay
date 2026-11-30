import type {CameraPlan,Decision,DirectorMode,SeatTransform} from '../contracts/domain.ts';
import type {DirectionSettings} from '../studio/direction.ts';
import {SpeakerTracker,type ConversationStats} from './speaker-tracker.ts';

export interface ReactionCandidate {listenerUserId:string;kind:'CLOSE'|'WIDE'}
interface ReactionTurn {speakerUserId:string;episodeStart:number;nextSpeechMs:number}
interface ActiveReaction {speakerUserId:string;listenerUserId:string;episodeStart:number;planId:number;endMs:number}
interface ReturningCamera {speakerUserId:string;episodeStart:number;planId:number;untilMs:number;startSpeechMs:number;durationMs:number}
export interface ReactionContext {
 now:number;mode:DirectorMode;sourceReady:boolean;layoutMoving:boolean;decision:Decision;camera:CameraPlan;
 seats:ReadonlyMap<string,SeatTransform>;tracker:SpeakerTracker;settings:DirectionSettings;seed:string;
}
export type ReactionAction={type:'START';speakerUserId:string;candidates:ReactionCandidate[]}|{type:'RETURN'};

function seedOffset(seed:string):number {
 let hash=0x811c9dc5;
 for(let i=0;i<seed.length;i++)hash=Math.imul(hash^seed.charCodeAt(i),0x01000193);
 return (hash^(hash>>>16))>>>0;
}

/** Roles come from the current visible seats, including their configured hosts.
 * Each round rotates host close-up, opposite close-up and the shared wider view;
 * alternate candidates let the planner reject an obstructed angle. */
export function reactionCandidates(speakerUserId:string,seats:ReadonlyMap<string,SeatTransform>,seed:string,round:number):ReactionCandidate[] {
 const speaker=seats.get(speakerUserId);if(!speaker)return [];
 const others=[...seats].filter(([id])=>id!==speakerUserId).sort((a,b)=>a[1].slotIndex-b[1].slotIndex);
 const hosts=others.filter(([,seat])=>seat.zone==='moderator').map(([id])=>id);
 const exact=others.find(([,seat])=>seat.slotIndex===speaker.oppositeSlot)?.[0];
 // Hosts do not have an oppositeSlot. Prefer the guest whose seat faces them
 // across the table, rather than assuming a particular slot or Discord id.
 const facing=others.map(([id,seat])=>{
  const dx=seat.faceAnchor[0]-speaker.faceAnchor[0],dz=seat.faceAnchor[2]-speaker.faceAnchor[2],distance=Math.hypot(dx,dz)||1;
  const score=(dx*(speaker.inward[0]-seat.inward[0])+dz*(speaker.inward[2]-seat.inward[2]))/distance;
  return {id,score,slot:seat.slotIndex};
 }).filter(item=>item.score>.1).sort((a,b)=>b.score-a.score||a.slot-b.slot);
 const opposite=exact??facing[0]?.id;
 const listeners=[...new Set([...hosts,...(opposite?[opposite]:[])])];
 const groups:ReactionCandidate[][]=[];
 if(hosts.length)groups.push(hosts.map(listenerUserId=>({listenerUserId,kind:'CLOSE'})));
 if(opposite&&!hosts.includes(opposite))groups.push([{listenerUserId:opposite,kind:'CLOSE'}]);
 if(listeners.length)groups.push(listeners.map(listenerUserId=>({listenerUserId,kind:'WIDE'})));
 if(!groups.length)return [];
 const offset=(seedOffset(seed)+round)%groups.length,result:ReactionCandidate[]=[];
 for(let i=0;i<groups.length;i++){
  const group=groups[(offset+i)%groups.length]!,start=round%group.length;
  for(let j=0;j<group.length;j++)result.push(group[(start+j)%group.length]!);
 }
 return result;
}

/** Temporary program pictures never replace ShotDirector's conversational shot.
 * Speech totals exclude pauses; a confirmed END creates a new counted turn. */
export class ReactionDirector {
 private turn:ReactionTurn|null=null;
 private active:ActiveReaction|null=null;
 private returning:ReturningCamera|null=null;
 private resetAtMs=-Infinity;
 private round=0;
 clone():ReactionDirector{return Object.assign(new ReactionDirector(),structuredClone(this));}
 get current():Readonly<ActiveReaction>|null{return this.active;}
 reset(now:number):void {this.turn=null;this.active=null;this.returning=null;this.resetAtMs=now;}

 private postpone(stats:ConversationStats,settings:DirectionSettings):void {
  this.turn={speakerUserId:stats.userId,episodeStart:stats.episodeStart,nextSpeechMs:stats.activeMs+settings.reactionIntervalSeconds*1000};
 }
 finish(context:ReactionContext):void {
  const speaker=this.active?.speakerUserId;this.active=null;this.returning=null;
  if(speaker&&context.seats.has(speaker))this.postpone(context.tracker.conversationStats(speaker,context.now),context.settings);
  else this.turn=null;
 }
 returned(plan:CameraPlan,context:ReactionContext):void {
  if(this.turn&&plan.durationMs>0&&plan.shot.kind==='SINGLE'&&plan.shot.userIds[0]===this.turn.speakerUserId){
   this.returning={speakerUserId:this.turn.speakerUserId,episodeStart:this.turn.episodeStart,planId:plan.id,untilMs:plan.startMs+plan.durationMs,
    startSpeechMs:context.tracker.conversationStats(this.turn.speakerUserId,context.now).activeMs,durationMs:plan.durationMs};
  }
 }
 skip(context:ReactionContext,speakerUserId:string):void {
  this.postpone(context.tracker.conversationStats(speakerUserId,context.now),context.settings);this.round++;
 }
 begin(plan:CameraPlan,candidate:ReactionCandidate,context:ReactionContext):void {
  const reaction=plan.reaction;if(!reaction)throw new Error('REACTION_PLAN_REQUIRED');
  const stats=context.tracker.conversationStats(reaction.speakerUserId,context.now);
  this.active={speakerUserId:reaction.speakerUserId,listenerUserId:candidate.listenerUserId,
   episodeStart:stats.episodeStart,planId:plan.id,endMs:reaction.endMs};
  this.round++;
 }

 update(context:ReactionContext):ReactionAction|null {
  const {now,mode,sourceReady,layoutMoving,decision,camera,seats,tracker,settings}=context;
  // A manual operation, structural replan or real speaker change already owns
  // the new camera. Never restore a stale picture over that replacement.
  if(this.active&&camera.id!==this.active.planId)this.reset(now);
  if(this.returning){
   const returning=this.returning,stats=tracker.conversationStats(returning.speakerUserId,now);
   if(camera.id!==returning.planId||stats.episodeStart!==returning.episodeStart)this.returning=null;
   else if(now<returning.untilMs)return null;
   else {
    // A late tick must not restart the 15 seconds at its own arrival. The exact
    // intervals cover ordinary delays; the total supplies a conservative bound
    // if a very long delay has already pruned completed intervals.
    const recent=tracker.intervals(returning.speakerUserId,now,now-returning.untilMs).reduce((n,segment)=>n+segment.end-segment.start,0);
    const sinceReturn=Math.max(recent,stats.activeMs-returning.startSpeechMs-returning.durationMs,0);
    this.turn={speakerUserId:stats.userId,episodeStart:stats.episodeStart,nextSpeechMs:stats.activeMs-sinceReturn+settings.reactionIntervalSeconds*1000};
    this.returning=null;
   }
  }
  const enabled=mode==='AUTO'&&sourceReady&&!layoutMoving&&settings.reactionIntervalSeconds>0;
  if(this.active){
   const active=this.active,stats=tracker.conversationStats(active.speakerUserId,now);
   const sameSource=decision.shot.kind==='SINGLE'&&decision.shot.userIds[0]===active.speakerUserId;
   if(!enabled||!sameSource||!seats.has(active.speakerUserId)||!seats.has(active.listenerUserId)||
    stats.episodeStart!==active.episodeStart||stats.state!=='active'||now>=active.endMs)return {type:'RETURN'};
   return null;
  }
  if(!enabled){this.reset(now);return null;}
  if(decision.shot.kind!=='SINGLE'){
   if(this.turn){this.turn=null;this.resetAtMs=now;}
   return null;
  }
  const speakerUserId=decision.shot.userIds[0];if(!seats.has(speakerUserId))return null;
  const stats=tracker.conversationStats(speakerUserId,now);
  if(!this.turn||this.turn.speakerUserId!==speakerUserId||this.turn.episodeStart!==stats.episodeStart){
   this.turn={speakerUserId,episodeStart:stats.episodeStart,
    nextSpeechMs:(stats.episodeStart<this.resetAtMs?stats.activeMs:0)+settings.reactionIntervalSeconds*1000};
  }
  if(stats.rawState!=='active'||!stats.qualified||decision.pendingShot||
   decision.phase==='END_CONFIRMING'||decision.phase==='END_GRACE'||
   now<camera.startMs+camera.durationMs||stats.activeMs<this.turn.nextSpeechMs)return null;
  const candidates=reactionCandidates(speakerUserId,seats,context.seed,this.round);
  if(!candidates.length){this.skip(context,speakerUserId);return null;}
  return {type:'START',speakerUserId,candidates};
 }
}
