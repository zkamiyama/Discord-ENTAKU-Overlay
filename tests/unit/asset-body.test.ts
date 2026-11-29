import {expect,test} from 'bun:test';
import {AvatarStore} from '../../src/assets/store.ts';
import {MAX_IMAGE_BYTES} from '../../src/assets/image.ts';
import {GAUSSIAN_LIMITS} from '../../src/assets/gaussian-profile.ts';
import {assetRoutes} from '../../src/server/routes/assets.ts';
import type {RouteContext} from '../../src/server/routes/context.ts';

for(const kind of ['image','manifest'] as const)test(`oversized streaming ${kind} is rejected before the sender finishes`,async()=>{
 const store=new AvatarStore();let imported=false,cancelled=false,controller!:ReadableStreamDefaultController<Uint8Array>;
 store.importImage=async()=>{imported=true;throw Error('INVALID_IMAGE');};
 const route=assetRoutes({customAssets:store,options:{engine:{}},serial:(work:()=>Promise<Response>)=>work()} as unknown as RouteContext);
 const limit=kind==='image'?MAX_IMAGE_BYTES:GAUSSIAN_LIMITS.manifestBytes;
 const stream=new ReadableStream<Uint8Array>({start(value){controller=value;value.enqueue(new Uint8Array(limit+1));},cancel(){cancelled=true;}});
 const path=kind==='image'?'/api/assets':'/api/gaussian-assets/'+'a'.repeat(64)+'/export';
 const request=new Request('http://127.0.0.1:31337'+path,{method:'POST',
  headers:{Origin:'http://127.0.0.1:31337','Content-Type':kind==='image'?'image/png':'application/json'},body:stream});
 const response=route(request,new URL(request.url),31337);
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const outcome=await Promise.race([response,new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),1000);})]);
  expect(outcome?.status).toBe(413);
  expect(await outcome!.json()).toEqual({error:kind==='image'?'IMAGE_TOO_LARGE':'GAUSSIAN_FILE_TOO_LARGE'});
  expect(cancelled).toBe(true);expect(imported).toBe(false);
 }finally{clearTimeout(timer);try{controller.close();}catch{}await response;}
});
