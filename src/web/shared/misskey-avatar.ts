import {validMisskeyAvatarKey,MISSKEY_AVATAR_MAX_BYTES,MISSKEY_AVATAR_MAX_SIDE} from '../../contracts/misskey-avatar.ts';
import {readWithDeadline} from './request.ts';
import {decodeImage} from './image.ts';

export type MisskeyAvatarLoader=(key:string,signal:AbortSignal)=>Promise<HTMLCanvasElement>;

/** Decode one verified static image. The queue may contain 31 active
 * cards, so allow four parallel upstream requests eight seconds each. */
export const loadMisskeyAvatar:MisskeyAvatarLoader=async(key,signal)=>{
 if(!validMisskeyAvatarKey(key))throw Error('MISSKEY_AVATAR_INVALID');
 const blob=await readWithDeadline('/api/misskey/avatars/'+key,{signal,cache:'no-store'},async response=>{
  const mime=response.headers.get('content-type');
  if(!response.ok||!['image/png','image/webp'].includes(mime??'')||Number(response.headers.get('content-length'))>MISSKEY_AVATAR_MAX_BYTES)
   throw Error('MISSKEY_AVATAR_UNAVAILABLE');
  const value=await response.blob();if(value.size>MISSKEY_AVATAR_MAX_BYTES)throw Error('MISSKEY_AVATAR_TOO_LARGE');return value;
 },75000);
 const bitmap=await decodeImage(blob,signal,undefined,5000);
 try{
  signal.throwIfAborted();
  if(bitmap.width<1||bitmap.height<1||bitmap.width>MISSKEY_AVATAR_MAX_SIDE||bitmap.height>MISSKEY_AVATAR_MAX_SIDE)throw Error('MISSKEY_AVATAR_INVALID');
  const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('MISSKEY_AVATAR_CANVAS_UNAVAILABLE');
  const side=Math.min(bitmap.width,bitmap.height);
  ctx.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,64,64);
  return canvas;
 }finally{bitmap.close();}
};
type AvatarState={phase:'empty'}|{phase:'loading';key:string;controller:AbortController}|{phase:'ready';key:string;image:HTMLCanvasElement}|{phase:'failed';key:string};
/** Card-owned static pixels. A retired request may never paint its successor. */
export class StaticMisskeyAvatar {
 private state:AvatarState={phase:'empty'};
 constructor(private readonly changed:()=>void,private readonly loader:MisskeyAvatarLoader=loadMisskeyAvatar){}
 get image():HTMLCanvasElement|null{return this.state.phase==='ready'?this.state.image:null;}
 get key():string|undefined{return this.state.phase==='empty'?undefined:this.state.key;}
 set(key?:string):void{
  if(key===this.key)return;
  this.clear();if(!key||!validMisskeyAvatarKey(key))return;
  const pending={phase:'loading' as const,key,controller:new AbortController()};this.state=pending;
  void Promise.resolve().then(()=>{pending.controller.signal.throwIfAborted();return this.loader(key,pending.controller.signal);}).then(image=>{
   if(this.state!==pending){image.width=image.height=0;return;}
   this.state={phase:'ready',key,image};this.changed();
  },()=>{if(this.state===pending)this.state={phase:'failed',key};});
 }
 clear():void{
  const previous=this.state;this.state={phase:'empty'};
  if(previous.phase==='loading')previous.controller.abort();
  if(previous.phase==='ready')previous.image.width=previous.image.height=0;
 }
}
