import type {RpcClient} from '../discord/rpc-client.ts';
import {DiscordError} from '../discord/errors.ts';
import {noteTargets} from '../note-introduction/targets.ts';
type Packet=Record<string,unknown>;
const record=(value:unknown):Packet|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Packet:null;
const id=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,20}$/.test(value);
// Discord forwards carry an immutable copy, not the live referenced_message used by replies.
const HAS_SNAPSHOT=1<<14;
export function isForward(m:Packet):boolean {
  const type=record(m.message_reference)?.type;
  if(typeof type==='number')return type===1;
  return (typeof m.flags==='number'&&(m.flags&HAS_SNAPSHOT)!==0)||
    (Array.isArray(m.message_snapshots)&&m.message_snapshots.length>0);
}
export function snapshotContent(m:Packet,depth=0):string|undefined {
  // Discord currently sends one snapshot. Bound even malformed/nested payloads.
  if(depth>=4||!Array.isArray(m.message_snapshots))return undefined;
  const snapshot=record(record(m.message_snapshots[0])?.message);
  if(!snapshot||snapshot.blocked===true)return undefined;
  if(isForward(snapshot)){
    const nested=snapshotContent(snapshot,depth+1);if(nested!==undefined)return nested;
  }
  return typeof snapshot.content==='string'?snapshot.content:undefined;
}

export interface ForwardReference {channelId:string;messageId:string;guildId?:string}
export type ForwardLookupStatus='resolved'|'no-note-url'|'not-found'|'invalid-response'|'rpc-error'|'blocked'|'edited-after-forward'|'cycle'|'limit'|'cancelled'|'busy';
export interface ForwardLookupResult {status:ForwardLookupStatus;content?:string;rpcCode?:number}
export const FORWARD_LOOKUP_LIMITS=Object.freeze({hops:4,concurrent:4,history:500,timeoutMs:8000,requestTimeoutMs:2500});
/** Only an explicit forward may cause a cross-channel read; replies never do.
 * A present snapshot is authoritative, even when empty or malformed. */
export function forwardReference(m:Packet):ForwardReference|null {
  if(!isForward(m)||m.blocked===true||
    (m.message_snapshots!=null&&(!Array.isArray(m.message_snapshots)||m.message_snapshots.length>0)))return null;
  const ref=record(m.message_reference);
  if(!ref||!id(ref.channel_id)||!id(ref.message_id)||
    (ref.guild_id!=null&&!id(ref.guild_id)))return null;
  return {channelId:ref.channel_id,messageId:ref.message_id,...(id(ref.guild_id)?{guildId:ref.guild_id}:{})};
}
const stamp=(value:unknown):number=>typeof value==='string'&&value.length<80?Date.parse(value):NaN;
function urls(content:string):ForwardLookupResult {
  // Never copy a source channel's unrelated text, identities, files or embeds into VC.
  const selected:string[]=[];let size=0;
  for(const target of noteTargets(content).reverse()){
    const next=size+target.url.length+(selected.length?1:0);if(next>4000)break;
    selected.push(target.url);size=next;
  }
  return selected.length?{status:'resolved',content:selected.reverse().join('\n')}:{status:'no-note-url'};
}
/** Use only the existing authorized IPC GET_CHANNEL and the exact referenced ID.
 * A live source is not an immutable snapshot: fail closed if edited after forwarding. */
export async function resolveForwardReference(
 client:Pick<RpcClient,'request'>,initial:ForwardReference,forwardedAt:string,outer:ForwardReference,current:()=>boolean
):Promise<ForwardLookupResult>{
  const started=performance.now(),visited=new Set<string>([outer.channelId+':'+outer.messageId]);
  let ref=initial,cutoff=stamp(forwardedAt);
  if(!Number.isFinite(cutoff))return {status:'invalid-response'};
  for(let hop=0;hop<FORWARD_LOOKUP_LIMITS.hops;hop++){
    if(!current())return {status:'cancelled'};
    const key=ref.channelId+':'+ref.messageId;
    if(visited.has(key))return {status:'cycle'};visited.add(key);
    const remaining=FORWARD_LOOKUP_LIMITS.timeoutMs-(performance.now()-started);
    if(remaining<=0)return {status:'limit'};
    let raw:unknown;
    try{raw=await client.request('GET_CHANNEL',{channel_id:ref.channelId},undefined,Math.max(1,Math.min(FORWARD_LOOKUP_LIMITS.requestTimeoutMs,Math.ceil(remaining))));}
    catch(error){return {status:'rpc-error',...(error instanceof DiscordError&&Number.isSafeInteger(error.rpcCode)?{rpcCode:error.rpcCode!}:{})};}
    if(!current())return {status:'cancelled'};
    const channel=record(raw);
    if(!channel||channel.id!==ref.channelId||
      (ref.guildId&&channel.guild_id!=null&&channel.guild_id!==ref.guildId)||
      !Array.isArray(channel.messages))return {status:'invalid-response'};
    const matches=channel.messages.slice(0,FORWARD_LOOKUP_LIMITS.history).map(record).filter(m=>m?.id===ref.messageId);
    if(!matches.length)return {status:'not-found'};
    const source=matches[0];
    if(matches.length!==1||!source||(source.channel_id!=null&&source.channel_id!==ref.channelId)||
      (ref.guildId&&source.guild_id!=null&&source.guild_id!==ref.guildId))return {status:'invalid-response'};
    if(source.blocked===true)return {status:'blocked'};
    const created=stamp(source.timestamp),edited=source.edited_timestamp==null?null:stamp(source.edited_timestamp);
    if(!Number.isFinite(created)||created>cutoff||(edited!==null&&!Number.isFinite(edited)))return {status:'invalid-response'};
    if(edited!==null&&edited>cutoff)return {status:'edited-after-forward'};
    if(isForward(source)){
      const snapshot=snapshotContent(source);
      if(snapshot!==undefined)return urls(snapshot);
      const next=forwardReference(source);
      if(!next)return {status:'no-note-url'};
      ref=next;cutoff=created;continue;
    }
    return typeof source.content==='string'?urls(source.content):{status:'no-note-url'};
  }
  return {status:'limit'};
}
