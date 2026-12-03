import {inspectImage} from '../assets/image.ts';
import {MISSKEY_AVATAR_MAX_BYTES,MISSKEY_AVATAR_MAX_SIDE} from '../contracts/misskey-avatar.ts';
import {staticMisskeyAvatarUrl,type MisskeyAvatarSource} from '../misskey/avatar-source.ts';
import {runWithDeadline} from '../web/shared/request.ts';

export interface MisskeyAvatarImage {bytes:Uint8Array;mime:'image/png'|'image/webp'}
interface Job {source:MisskeyAvatarSource;current:()=>boolean;resolve:(value:MisskeyAvatarImage|null)=>void}
const MAX_CACHE=32,MAX_PENDING=32,MAX_CONCURRENT=4,TTL=300_000,FAILURE_TTL=30_000,DEADLINE=8000;
/** Bounded in-memory static images. Concurrent consumers share one download. */
export class MisskeyAvatarCache {
 private readonly cache=new Map<string,{image:MisskeyAvatarImage|null;until:number}>();
 private readonly pending=new Map<string,Promise<MisskeyAvatarImage|null>>();
 private readonly queue:Job[]=[];
 private readonly lifetime=new AbortController();
 private readonly cooldowns=new Map<string,number>();
 private active=0;
 constructor(private readonly fetcher:typeof fetch=fetch,private readonly now:()=>number=Date.now){}
 get(source:MisskeyAvatarSource,current:()=>boolean):Promise<MisskeyAvatarImage|null>{
  if(this.lifetime.signal.aborted||!current())return Promise.resolve(null);
  const cached=this.cache.get(source.key);
  if(cached&&cached.until>this.now()){
   this.cache.delete(source.key);this.cache.set(source.key,cached);return Promise.resolve(cached.image);
  }
  this.cache.delete(source.key);
  const pending=this.pending.get(source.key);if(pending)return pending;
  if(this.pending.size>=MAX_PENDING||(this.cooldowns.get(source.origin)??0)>this.now())return Promise.resolve(null);
  let resolve!:(value:MisskeyAvatarImage|null)=>void;
  const promise=new Promise<MisskeyAvatarImage|null>(done=>{resolve=done;});
  this.pending.set(source.key,promise);this.queue.push({source,current,resolve});this.pump();return promise;
 }
 private pump():void{
  while(!this.lifetime.signal.aborted&&this.active<MAX_CONCURRENT&&this.queue.length){
   const job=this.queue.shift()!;
   if(!job.current()||(this.cooldowns.get(job.source.origin)??0)>this.now()){
    this.pending.delete(job.source.key);job.resolve(null);continue;
   }
   this.active++;
   void this.load(job.source).catch(()=>null).then(image=>{
    const current=!this.lifetime.signal.aborted&&job.current();
    if(current){
     this.cache.set(job.source.key,{image,until:this.now()+(image?TTL:FAILURE_TTL)});
     if(this.cache.size>MAX_CACHE)this.cache.delete(this.cache.keys().next().value!);
    }
    this.pending.delete(job.source.key);job.resolve(current?image:null);
   }).finally(()=>{this.active--;this.pump();});
  }
 }
 private async load(source:MisskeyAvatarSource):Promise<MisskeyAvatarImage>{
  return runWithDeadline(async signal=>{
   const response=await this.fetcher(staticMisskeyAvatarUrl(source),{redirect:'error',credentials:'omit',cache:'no-store',
    headers:{Accept:'image/webp,image/png','User-Agent':'ENTAKU-Overlay'},signal});
   if(signal.aborted){void response.body?.cancel().catch(()=>{});signal.throwIfAborted();}
   const mime=response.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase();
   if(response.status===429){
    const header=response.headers.get('retry-after')??'',time=this.now();
    const parsed=/^\d+(?:\.\d+)?$/.test(header)?time+Number(header)*1000:Date.parse(header);
    this.cooldowns.delete(source.origin);this.cooldowns.set(source.origin,Math.min(8.64e15,Number.isNaN(parsed)?time+60_000:Math.max(time+1000,parsed)));
    if(this.cooldowns.size>32)this.cooldowns.delete(this.cooldowns.keys().next().value!);
   }
   if(!response.ok||!response.body||!['image/png','image/webp'].includes(mime??'')||Number(response.headers.get('content-length'))>MISSKEY_AVATAR_MAX_BYTES){
    void response.body?.cancel().catch(()=>{});throw Error('MISSKEY_AVATAR_UNAVAILABLE');
   }
   const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
   const abort=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',abort,{once:true});
   try{
    signal.throwIfAborted();
    for(;;){const part=await reader.read();signal.throwIfAborted();if(part.done)break;
     size+=part.value.length;if(size>MISSKEY_AVATAR_MAX_BYTES)throw Error('MISSKEY_AVATAR_TOO_LARGE');chunks.push(part.value);}
   }finally{signal.removeEventListener('abort',abort);void reader.cancel().catch(()=>{});reader.releaseLock();}
   const bytes=Buffer.concat(chunks),info=inspectImage(bytes);
   if((info.mime!=='image/png'&&info.mime!=='image/webp')||info.mime!==mime||info.width>MISSKEY_AVATAR_MAX_SIDE||info.height>MISSKEY_AVATAR_MAX_SIDE)throw Error('MISSKEY_AVATAR_INVALID');
   return {bytes,mime:info.mime};
  },DEADLINE,this.lifetime.signal);
 }
 dispose():void{
  if(this.lifetime.signal.aborted)return;
  this.lifetime.abort();this.cache.clear();this.cooldowns.clear();
  for(const job of this.queue.splice(0)){this.pending.delete(job.source.key);job.resolve(null);}
 }
}
