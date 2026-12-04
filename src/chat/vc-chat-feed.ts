import {CHAT_LIMIT,CHAT_BYTE_LIMIT,emptyVcChat,type ChatChange,type VcChatMessage,type VcChatState,type VcChatStatus} from '../contracts/vc-chat.ts';
import type {RpcClient} from '../discord/rpc-client.ts';
import {DiscordError} from '../discord/errors.ts';
import {isForward,snapshotContent,forwardReference,resolveForwardReference,FORWARD_LOOKUP_LIMITS,type ForwardReference,type ForwardLookupResult} from './forward-reference.ts';
type Packet=Record<string,unknown>;
type ChatRpc=Pick<RpcClient,'request'|'onEvent'>;
const record=(value:unknown):Packet|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Packet:null;
const id=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,20}$/.test(value);
const text=(value:string,limit:number)=>value.slice(0,limit).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'');
const date=(value:unknown):string|null=>typeof value==='string'&&value.length<80&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
function normalize(raw:unknown,channelId:string,previous?:VcChatMessage,knownForward=false):VcChatMessage|null {
  const m=record(raw);if(!m||!id(m.id)||m.blocked===true||(m.channel_id!=null&&m.channel_id!==channelId))return null;
  const a=record(m.author),member=record(m.member),authorId=a?.id??previous?.authorId;
  if(!id(authorId))return null;
  const name=[member?.nick,m.nick,a?.global_name,a?.username,previous?.authorName].find(v=>typeof v==='string'&&v.length) as string|undefined;
  const timestamp=date(m.timestamp)??previous?.timestamp;if(!timestamp||!name)return null;
  const forwarded=knownForward||previous?.forwarded===true||isForward(m);
  const snapshot=forwarded?snapshotContent(m):undefined;
  // A partial update may contain the empty outer content but omit the immutable snapshot.
  const retain=forwarded? snapshot===undefined&&previous?.forwarded===true : typeof m.content!=='string';
  const content=retain?previous?.content:snapshot??(typeof m.content==='string'?m.content:forwarded?'':undefined);
  if(content===undefined)return null;
  return {id:m.id,channelId,authorId,authorName:text(name,100),content:text(content,4000),timestamp,
    ...(forwarded?{forwarded:true as const}:{}),
    editedTimestamp:m.edited_timestamp===undefined?previous?.editedTimestamp??null:date(m.edited_timestamp),
    attachmentCount:Array.isArray(m.attachments)?Math.min(100,m.attachments.length):previous?.attachmentCount??0,
    truncated:content.length>4000||(retain&&previous?.truncated===true)};
}
/** One selected VC, bounded RAM only. Errors cannot interrupt the voice session. */
export class VcChatFeed {
  private state:VcChatState;
  private listeners=new Set<(state:VcChatState)=>void>();
  private changes=new Set<(change:ChatChange)=>void>();
  private off:(()=>void)|null=null;private generation=0;
  private client:ChatRpc|null=null;
  private forwardLog:((result:ForwardLookupResult)=>void)|undefined;
  private forwardJobs=new Map<string,{ref:ForwardReference;generation:number}>();
  private activeLookups=0;
  private reportForward(result:ForwardLookupResult):void {
    try{this.forwardLog?.({status:result.status,...(result.rpcCode!==undefined?{rpcCode:result.rpcCode}:{})});}catch{/* Diagnostics cannot interrupt chat. */}
  }
  private beginForward(message:VcChatMessage,ref:ForwardReference):void {
    const client=this.client;if(!client)return;
    if(this.activeLookups>=FORWARD_LOOKUP_LIMITS.concurrent){this.reportForward({status:'busy'});return;}
    const job={ref,generation:this.generation};this.forwardJobs.set(message.id,job);this.activeLookups++;
    const current=()=>this.generation===job.generation&&this.forwardJobs.get(message.id)===job&&!this.deleted.has(message.id);
    this.change({type:'forward-pending',message});
    void (async()=>{
      let result:ForwardLookupResult;
      try{result=await resolveForwardReference(client,ref,message.timestamp,{channelId:message.channelId,messageId:message.id},current);}
      catch{result={status:'invalid-response'};}
      finally{this.activeLookups--;}
      if(!current())return;
      this.forwardJobs.delete(message.id);this.reportForward(result);
      const previous=this.state.messages.find(m=>m.id===message.id);
      if(!previous)return; // A bounded-away row cannot resurrect a card.
      const next={...previous,content:result.content??''};
      if(next.content!==previous.content){
        this.replace(this.state.messages.map(m=>m.id===message.id?next:m));this.publish();
      }
      if(this.generation===job.generation&&!this.deleted.has(message.id))this.change({type:'forward-resolved',message:next});
    })();
  }
  // Live changes win over GET_CHANNEL responses already in flight.
  private touched=new Set<string>();private deleted=new Set<string>();
  // Keep only bounded forward IDs after chat rows are evicted. No source-channel history or raw payloads.
  private forwardedIds=new Set<string>();
  private rememberForward(message:VcChatMessage):void {
    if(!message.forwarded)return;
    this.forwardedIds.add(message.id);
    if(this.forwardedIds.size>1000)this.forwardedIds.delete(this.forwardedIds.values().next().value!);
  }
  constructor(status:VcChatStatus='connecting',private readonly sinceUtcMs=Date.now()){this.state=emptyVcChat(status);}
  snapshot():VcChatState{return structuredClone(this.state);}
  observe(listener:(state:VcChatState)=>void):()=>void{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};}
  observeChanges(listener:(change:ChatChange)=>void):()=>void{this.changes.add(listener);return()=>{this.changes.delete(listener);};}
  private change(value:ChatChange):void {
    for(const listener of this.changes)try{listener(structuredClone(value));}catch{/* Read-only consumers cannot close RPC. */}
  }
  private publish():void {
    this.state.revision++;
    for(const listener of this.listeners)try{listener(this.snapshot());}catch{/* A UI consumer must not close RPC. */}
  }
  disconnect(status:VcChatStatus='disconnected'):void {
    ++this.generation;this.off?.();this.off=null;this.touched.clear();this.deleted.clear();this.forwardedIds.clear();this.forwardJobs.clear();this.client=null;this.forwardLog=undefined;
    const revision=this.state.revision;this.state={...emptyVcChat(status),revision};this.publish();this.change({type:'reset'});
  }
  /** Returns the CREATE subscription so the optional terminal probe shares it. */
  start(client:ChatRpc,selection:unknown,rawChannel?:unknown,forwardLog?:(result:ForwardLookupResult)=>void):Promise<unknown>|undefined {
    this.disconnect('subscribing');const channel=record(selection);
    if(selection===null){this.state.status='no-channel';this.publish();return;}
    if(!channel||channel.type!==2||!id(channel.id)){this.state.status='unsupported';this.publish();return;}
    const generation=this.generation;this.client=client;this.forwardLog=forwardLog;
    this.state.channelId=channel.id;this.state.channelName=typeof channel.name==='string'?text(channel.name,100):'VC';
    this.mergeHistory(rawChannel);
    this.off=client.onEvent(packet=>{if(generation!==this.generation)return;try{this.receive(packet);}catch{/* Reject malformed chat without affecting voice. */}});
    this.publish();
    const subscribed=client.request('SUBSCRIBE',{channel_id:channel.id},'MESSAGE_CREATE').then(raw=>{
      if(record(raw)?.evt!=='MESSAGE_CREATE')throw new DiscordError('CHAT_SUBSCRIBE_ACK_INVALID');return raw;
    });
    void subscribed.then(async()=>{
      if(generation!==this.generation)return;
      this.state.status='live';this.publish();
      for(const [event,field] of [['MESSAGE_UPDATE','updates'],['MESSAGE_DELETE','deletions']] as const){
        if(generation!==this.generation)return;
        let supported=false;
        try{supported=record(await client.request('SUBSCRIBE',{channel_id:channel.id},event))?.evt===event;}catch{/* New messages still work without optional events. */}
        if(generation!==this.generation)return;
        this.state[field]=supported;this.publish();
      }
    }).catch(error=>{
      if(generation!==this.generation)return;
      this.state.status='error';this.state.errorCode=error instanceof DiscordError&&/^[A-Z_0-9]{1,80}$/.test(error.code)?error.code:'CHAT_SUBSCRIBE_FAILED';
      this.state.rpcCode=error instanceof DiscordError&&Number.isSafeInteger(error.rpcCode)?error.rpcCode!:null;
      // Without the primary subscription, source edits/deletions are no longer
      // reliable. Withdraw dependent content and invalidate queued callbacks.
      ++this.generation;this.off?.();this.off=null;this.forwardJobs.clear();this.client=null;this.change({type:'reset'});this.publish();
    });
    return subscribed;
  }
  /** The existing voice GET_CHANNEL supplies a limited history; no extra polling. */
  mergeHistory(raw:unknown):void {
    const channel=record(raw),channelId=this.state.channelId;
    if(!channelId||channel?.id!==channelId||channel.type!==2||!Array.isArray(channel.messages))return;
    const before=JSON.stringify(this.state.messages),messages=new Map(this.state.messages.map(m=>[m.id,m]));
    for(const rawMessage of channel.messages.slice(0,500)){
      const message=normalize(rawMessage,channelId);if(!message||Date.parse(message.timestamp)<this.sinceUtcMs||this.touched.has(message.id)||this.deleted.has(message.id))continue;
      this.rememberForward(message);messages.set(message.id,message);
    }
    this.replace([...messages.values()]);if(JSON.stringify(this.state.messages)!==before)this.publish();
  }
  private replace(messages:VcChatMessage[]):void {
    messages.sort((a,b)=>a.timestamp.localeCompare(b.timestamp)||(a.id.length-b.id.length)||a.id.localeCompare(b.id));
    this.state.messages=messages.slice(-CHAT_LIMIT);
    let size=0;const keep:VcChatMessage[]=[];
    for(let i=this.state.messages.length-1;i>=0;i--){const message=this.state.messages[i]!;size+=Buffer.byteLength(JSON.stringify(message));if(size>CHAT_BYTE_LIMIT)break;keep.push(message);}
    this.state.messages=keep.reverse();
  }
  private receive(packet:Packet):void {
    if(packet.cmd!=='DISPATCH'||!['MESSAGE_CREATE','MESSAGE_UPDATE','MESSAGE_DELETE'].includes(String(packet.evt))||!this.state.channelId)return;
    const data=record(packet.data),m=record(data?.message);if(!data||!m||!id(m.id))return;
    const outer=data.channel_id,inner=m.channel_id,channel=outer??inner;
    if(channel!==this.state.channelId||(outer!=null&&inner!=null&&outer!==inner))return;
    if(this.deleted.has(m.id))return;
    const previous=this.state.messages.find(p=>p.id===m.id);
    if(packet.evt==='MESSAGE_CREATE'&&(this.touched.has(m.id)&&isForward(m)||previous&&!isForward(m)))return;
    const remove=packet.evt==='MESSAGE_DELETE'||m.blocked===true;
    const forward=this.forwardedIds.has(m.id)||previous?.forwarded===true||isForward(m);
    const forwardedText=forward?snapshotContent(m):undefined;
    // An unretained forward with an omitted snapshot is not an edit to the copied text.
    if(!remove&&packet.evt==='MESSAGE_UPDATE'&&!previous&&forward&&forwardedText===undefined)return;
    const next=remove?null:normalize(m,this.state.channelId,previous,forward);
    if(!remove&&(!next||Date.parse(next.timestamp)<this.sinceUtcMs)){
      const content=forward?forwardedText:m.content;
      if(packet.evt==='MESSAGE_UPDATE'&&!previous&&(forward?content!==undefined:Object.hasOwn(m,'content'))){
        this.touched.add(m.id);if(this.touched.size>1000)this.touched.delete(this.touched.values().next().value!);
        this.change({type:'invalidate',messageId:m.id,channelId:this.state.channelId,...(typeof content==='string'?{content:text(content,4000)}:{})});
      }
      return;
    }
    this.touched.add(m.id);if(this.touched.size>1000)this.touched.delete(this.touched.values().next().value!);
    if(remove){this.forwardJobs.delete(m.id);this.deleted.add(m.id);if(this.deleted.size>1000)this.deleted.delete(this.deleted.values().next().value!);if(previous){this.state.messages=this.state.messages.filter(p=>p.id!==m.id);this.publish();}this.change({type:'delete',messageId:m.id,channelId:this.state.channelId});return;}
    this.rememberForward(next!);
    // A late snapshot is preferable to an in-flight live source lookup.
    const job=this.forwardJobs.get(m.id);
    if(packet.evt==='MESSAGE_UPDATE'&&job){
      if(forwardedText!==undefined)this.forwardJobs.delete(m.id);
      else if(m.message_reference!=null){
        const updatedRef=forwardReference(m);
        if(!updatedRef||updatedRef.channelId!==job.ref.channelId||updatedRef.messageId!==job.ref.messageId||
          updatedRef.guildId!==job.ref.guildId){
          this.forwardJobs.delete(m.id);this.reportForward({status:'invalid-response'});
          if(previous)this.change({type:'forward-resolved',message:previous});
        }
      }
    }
    const ref=packet.evt==='MESSAGE_CREATE'&&forward&&forwardedText===undefined&&!next!.content?forwardReference(m):null;
    if(previous&&JSON.stringify(next)===JSON.stringify(previous)&&!ref)return;
    const generation=this.generation;
    this.replace([...this.state.messages.filter(p=>p.id!==m.id),next!]);this.publish();
    if(generation!==this.generation)return;
    this.change({type:packet.evt==='MESSAGE_CREATE'?'create':'update',message:next!,...(previous?{previous}:{})});
    if(ref&&generation===this.generation&&this.state.messages.some(p=>p.id===m.id))this.beginForward(next!,ref);
  }
}
