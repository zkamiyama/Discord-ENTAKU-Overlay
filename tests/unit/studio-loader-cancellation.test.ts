import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';
import {StudioClient} from '../../src/web/shared/client.ts';
import {loadStudioBundle} from '../../src/web/studio/loader.ts';

type NativeDraco={
 decoderPending:Promise<void>;
 decodeDracoFile:(buffer:ArrayBuffer,onLoad:(geometry:THREE.BufferGeometry)=>void,ids:unknown,types:unknown,space:unknown,onError:(error:unknown)=>void)=>Promise<unknown>;
};
const nativeDraco=DRACOLoader.prototype as unknown as NativeDraco;
const dracoDocument={asset:{version:'2.0'},extensionsUsed:['KHR_draco_mesh_compression'],extensionsRequired:['KHR_draco_mesh_compression'],
 scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0},extensions:{KHR_draco_mesh_compression:{bufferView:0,attributes:{POSITION:0}}}}]}],
 buffers:[{byteLength:4,uri:'data:application/octet-stream;base64,AAAAAA=='}],bufferViews:[{buffer:0,byteOffset:0,byteLength:4}],
 accessors:[{componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}]};
const compressedClient=()=>({localJson:async()=>({bundleId:'test',entry:'model.gltf',files:[{path:'model.gltf'}]}),localBlob:async()=>new Blob([JSON.stringify(dracoDocument)])} as unknown as StudioClient);

test('a stalled studio file releases validation instead of leaving the import controls busy forever',async()=>{
 const originalFetch=globalThis.fetch,originalLocation=Object.getOwnPropertyDescriptor(globalThis,'location');
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('http://127.0.0.1/dock')});
 const client=new StudioClient(undefined,undefined,5,10000,10,10);
 let cancelled=false,outcome='pending';
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array([1]));},cancel(){cancelled=true;}});
 globalThis.fetch=(async(url:unknown)=>String(url).includes('/file?')?new Response(body):Response.json({bundleId:'test',entry:'empty.gltf',files:[{path:'empty.gltf'}]})) as unknown as typeof fetch;
 try{
  const pending=loadStudioBundle(client,undefined,'test').then(()=>{outcome='success';},error=>{outcome=error.message;});
  await Bun.sleep(40);expect(outcome).toContain('タイムアウト');await pending;
  expect(cancelled).toBe(true);expect(body.locked).toBe(false);
 }finally{
  globalThis.fetch=originalFetch;client.disconnect();
  if(originalLocation)Object.defineProperty(globalThis,'location',originalLocation);else Reflect.deleteProperty(globalThis,'location');
 }
});

test('native Draco waits are bounded, abort decoder fetches and dispose a model that finishes after retirement',async()=>{
 const originalLocation=Object.getOwnPropertyDescriptor(globalThis,'location'),originalProgress=Object.getOwnPropertyDescriptor(globalThis,'ProgressEvent');
 const originalDecode=nativeDraco.decodeDracoFile,originalPreload=DRACOLoader.prototype.preload,originalDispose=DRACOLoader.prototype.dispose;
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('http://127.0.0.1/dock')});
 Object.defineProperty(globalThis,'ProgressEvent',{configurable:true,value:class extends Event{constructor(type:string,options:unknown){super(type);Object.assign(this,options);}}});
 // Let the official parser traverse a compressed primitive. Only the native
 // decoder callback is held; fetching, dependency resolution and scene creation
 // still run through GLTFLoader rather than a stubbed loadAsync implementation.
 const client=compressedClient();
 try{
  for(const mode of ['abort','timeout','late-rejection']){
   let complete:((geometry:THREE.BufferGeometry)=>void)|undefined,fail:((error:unknown)=>void)|undefined,decoderSignal:AbortSignal|undefined;
   let disposed=0,released=0,outcome='pending';const owner=new AbortController();
   DRACOLoader.prototype.dispose=function(){disposed++;return originalDispose.call(this);};
   nativeDraco.decodeDracoFile=function(_buffer,onLoad,_ids,_types,_space,onError){decoderSignal=(this as unknown as DRACOLoader).manager.abortController.signal;complete=onLoad;fail=onError;return new Promise(()=>{});};
   const pending=loadStudioBundle(client,undefined,'test',owner.signal,50).then(()=>{outcome='published';},error=>{outcome=error.message;});
   for(let i=0;i<100&&!complete&&outcome==='pending';i++)await Bun.sleep(1);
   expect(complete).toBeFunction();
   if(mode==='abort')owner.abort(new Error('CANDIDATE_RETIRED'));
   await Bun.sleep(mode==='abort'?10:70);
   try{
    expect(outcome).toBe(mode==='abort'?'CANDIDATE_RETIRED':'REQUEST_TIMEOUT');
    expect(disposed).toBe(1);expect(decoderSignal?.aborted).toBe(true);
   }finally{
    if(mode==='late-rejection')fail?.(new Error('LATE_DRACO_FAILURE'));
    else{
     const geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
     geometry.addEventListener('dispose',()=>{released++;});complete?.(geometry);
    }
    await pending;await Bun.sleep(0);
   }
   expect(outcome).toBe(mode==='abort'?'CANDIDATE_RETIRED':'REQUEST_TIMEOUT');
   expect(released).toBe(mode==='late-rejection'?0:1);expect(disposed).toBe(1);
  }
 }finally{
  nativeDraco.decodeDracoFile=originalDecode;DRACOLoader.prototype.preload=originalPreload;DRACOLoader.prototype.dispose=originalDispose;
  if(originalLocation)Object.defineProperty(globalThis,'location',originalLocation);else Reflect.deleteProperty(globalThis,'location');
  if(originalProgress)Object.defineProperty(globalThis,'ProgressEvent',originalProgress);else Reflect.deleteProperty(globalThis,'ProgressEvent');
 }
});

test('native Draco codec fetches use their fixed library paths outside the model URL remapping',async()=>{
 const originalLocation=Object.getOwnPropertyDescriptor(globalThis,'location'),originalProgress=Object.getOwnPropertyDescriptor(globalThis,'ProgressEvent');
 const OriginalRequest=globalThis.Request,originalFetch=globalThis.fetch,originalDecode=nativeDraco.decodeDracoFile,originalPreload=DRACOLoader.prototype.preload;
 const fetched:string[]=[];
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('http://127.0.0.1/dock')});
 Object.defineProperty(globalThis,'ProgressEvent',{configurable:true,value:class extends Event{constructor(type:string,options:unknown){super(type);Object.assign(this,options);}}});
 // Browser Request resolves relative fixed decoder URLs against this page.
 Object.defineProperty(globalThis,'Request',{configurable:true,value:class extends OriginalRequest{constructor(input:string|URL|Request,init?:RequestInit){super(typeof input==='string'?new URL(input,location.href).href:input,init);}}});
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  if(url.includes('/static/decoders/')){fetched.push(new URL(url).pathname);return new Response(url.endsWith('.wasm')?new Uint8Array([0]):'// native codec fixture');}
  return originalFetch(input,init);
 }) as typeof fetch;
 nativeDraco.decodeDracoFile=function(_buffer,onLoad,_ids,_types,_space,onError){
  originalPreload.call(this as unknown as DRACOLoader);
  return this.decoderPending.then(()=>onLoad(new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3))),onError);
 };
 try{
  const model=await loadStudioBundle(compressedClient(),undefined,'test');
  expect(model.children).toHaveLength(1);
  expect(fetched.sort()).toEqual(['/static/decoders/draco/draco_decoder.wasm','/static/decoders/draco/draco_wasm_wrapper.js']);
  const mesh=model.children[0] as THREE.Mesh;mesh.geometry.dispose();(mesh.material as THREE.Material).dispose();
 }finally{
  nativeDraco.decodeDracoFile=originalDecode;DRACOLoader.prototype.preload=originalPreload;globalThis.fetch=originalFetch;
  Object.defineProperty(globalThis,'Request',{configurable:true,value:OriginalRequest});
  if(originalLocation)Object.defineProperty(globalThis,'location',originalLocation);else Reflect.deleteProperty(globalThis,'location');
  if(originalProgress)Object.defineProperty(globalThis,'ProgressEvent',originalProgress);else Reflect.deleteProperty(globalThis,'ProgressEvent');
 }
});

test('cancelling before a Draco buffer arrives does not leave a detached codec preload rejection',async()=>{
 const originalLocation=Object.getOwnPropertyDescriptor(globalThis,'location'),originalProgress=Object.getOwnPropertyDescriptor(globalThis,'ProgressEvent');
 const OriginalRequest=globalThis.Request,originalFetch=globalThis.fetch,owner=new AbortController();
 let bufferRequested=false,codecRequests=0,cancelled=0;
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('http://127.0.0.1/dock')});
 Object.defineProperty(globalThis,'ProgressEvent',{configurable:true,value:class extends Event{constructor(type:string,options:unknown){super(type);Object.assign(this,options);}}});
 Object.defineProperty(globalThis,'Request',{configurable:true,value:class extends OriginalRequest{constructor(input:string|URL|Request,init?:RequestInit){super(typeof input==='string'?new URL(input,location.href).href:input,init);}}});
 globalThis.fetch=((input:RequestInfo|URL,init?:RequestInit)=>{
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  if(url.startsWith('data:')||url.includes('/static/decoders/')){
   if(url.startsWith('data:'))bufferRequested=true;else codecRequests++;
   const signal=typeof input==='object'&&'signal' in input?input.signal:init?.signal;
   return new Promise<Response>((_resolve,reject)=>signal?.addEventListener('abort',()=>{cancelled++;reject(signal.reason);},{once:true}));
  }
  return originalFetch(input,init);
 }) as typeof fetch;
 const pending=loadStudioBundle(compressedClient(),undefined,'test',owner.signal).then(()=>new Error('UNEXPECTED_MODEL'),error=>error);
 try{
  for(let i=0;i<100&&!bufferRequested;i++)await Bun.sleep(1);
  expect(bufferRequested).toBe(true);owner.abort(new Error('CANDIDATE_RETIRED'));
  expect((await pending).message).toBe('CANDIDATE_RETIRED');await Bun.sleep(10);
  expect(codecRequests).toBe(0);expect(cancelled).toBe(1);
 }finally{
  owner.abort();await pending;
  globalThis.fetch=originalFetch;Object.defineProperty(globalThis,'Request',{configurable:true,value:OriginalRequest});
  if(originalLocation)Object.defineProperty(globalThis,'location',originalLocation);else Reflect.deleteProperty(globalThis,'location');
  if(originalProgress)Object.defineProperty(globalThis,'ProgressEvent',originalProgress);else Reflect.deleteProperty(globalThis,'ProgressEvent');
 }
});
