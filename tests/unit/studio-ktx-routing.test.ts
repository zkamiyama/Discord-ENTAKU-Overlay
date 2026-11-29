import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {WorkerPool} from 'three/addons/utils/WorkerPool.js';
import {loadStudioBundle,disposeObject} from '../../src/web/studio/loader.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';
import {studioFixture} from '../helpers/gltf.ts';

// A 4x4 KTX2 container with a UASTC descriptor and one placeholder block.
// The official KTX parser reads it; only the native block transcode is replaced.
const ktx=Buffer.from('q0tUWCAyMLsNChoKAAAAAAEAAAAEAAAABAAAAAAAAAAAAAAAAQAAAAEAAAAAAAAAaAAAABwAAACEAAAAIAAAAAAAAAAAAAAAAAAAAAAAAACkAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAcAAAAAAAAAAIAGACmAQIAAAAAAAAAAAAAAAAAGwAAAEtUWHdyaXRlcgBLVFgtUGFyc2UgdjEuMC4xAAAAAAAAAAAAAAAAAAAAAAAA','base64');
function fixture(uri:string){
 const source=studioFixture(),document=JSON.parse(source['models/room.gltf'].toString());
 document.images=[{uri}];
 document.textures=[{extensions:{KHR_texture_basisu:{source:0}}}];
 document.extensionsUsed=document.extensionsRequired=['KHR_texture_basisu'];
 const files:Record<string,Uint8Array>={'models/room.gltf':new TextEncoder().encode(JSON.stringify(document)),
  'shared/triangle.bin':source['shared/triangle.bin'],'textures/cutout.ktx2':ktx};
 return {localJson:async()=>({bundleId:'ktx-routing',entry:'models/room.gltf',files:Object.keys(files).map(path=>({path}))}),
  localBlob:async(url:string)=>new Blob([new Uint8Array(files[new URL(url,location.origin).searchParams.get('path')!]!)]),
 } as unknown as StudioClient;
}

for(const kind of ['bundled','missing','external','transcode-failure'] as const)test(`KTX2 ${kind} references use the model boundary while codec libraries retain their fixed URLs`,async()=>{
 const saved=new Map(['location','ProgressEvent','Request','self'].map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
 const originalFetch=globalThis.fetch,OriginalRequest=globalThis.Request,originalPost=WorkerPool.prototype.postMessage;
 const fetched:string[]=[];let transcodes=0,model:THREE.Group|undefined;
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('http://127.0.0.1/dock')});
 Object.defineProperty(globalThis,'self',{configurable:true,value:globalThis});
 Object.defineProperty(globalThis,'ProgressEvent',{configurable:true,value:class extends Event{constructor(type:string,options:unknown){super(type);Object.assign(this,options);}}});
 // Reproduce browser resolution of the fixed relative transcoder URLs.
 Object.defineProperty(globalThis,'Request',{configurable:true,value:class extends OriginalRequest{constructor(input:string|URL|Request,init?:RequestInit){super(typeof input==='string'?new URL(input,location.href).href:input,init);}}});
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;fetched.push(url);
  if(url.startsWith('blob:'))return originalFetch(input,init);
  if(url==='http://127.0.0.1/static/decoders/basis/basis_transcoder.js')return new Response('// native transcoder fixture');
  if(url==='http://127.0.0.1/static/decoders/basis/basis_transcoder.wasm')return new Response(new Uint8Array([0]));
  throw Error('UNMAPPED_MODEL_URL: '+url);
 }) as typeof fetch;
 WorkerPool.prototype.postMessage=async function(message){
  expect(message.type).toBe('transcode');transcodes++;
  if(kind==='transcode-failure')throw new Error('NATIVE_TRANSCODE_FAILED');
  return new MessageEvent('message',{data:{type:'transcode',data:{width:4,height:4,format:THREE.RGBA_S3TC_DXT5_Format,
   type:THREE.UnsignedByteType,dfdFlags:0,faces:[{mipmaps:[{data:new Uint8Array(16),width:4,height:4}]}]}}});
 };
 try{
  const renderer={extensions:{has:()=>false}} as unknown as THREE.WebGLRenderer;
  const uri=kind==='missing'?'../textures/missing.ktx2':kind==='external'?'https://untrusted.example/texture.ktx2':'../textures/cutout.ktx2';
  const loading=loadStudioBundle(fixture(uri),renderer,'ktx-routing',undefined,1000).then(value=>{model=value;return value;});
  if(kind==='missing'||kind==='external'){
   await expect(loading).rejects.toThrow('STUDIO_');
   expect(fetched.filter(url=>!url.startsWith('blob:'))).toEqual([]);expect(transcodes).toBe(0);return;
  }
  if(kind==='transcode-failure')await expect(loading).rejects.toThrow('STUDIO_TEXTURE_LOAD_FAILED');
  else{
   model=await loading;
   const mesh=model.children[0] as THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>;
   expect(mesh.material.map).toBeInstanceOf(THREE.CompressedTexture);
  }
  expect(transcodes).toBe(1);
  expect(fetched.filter(url=>!url.startsWith('blob:')).sort()).toEqual([
   'http://127.0.0.1/static/decoders/basis/basis_transcoder.js',
   'http://127.0.0.1/static/decoders/basis/basis_transcoder.wasm',
  ]);
 }finally{
  if(model)disposeObject(model);globalThis.fetch=originalFetch;WorkerPool.prototype.postMessage=originalPost;
  for(const [name,descriptor] of saved)if(descriptor)Object.defineProperty(globalThis,name,descriptor);else Reflect.deleteProperty(globalThis,name);
 }
});
