import { expect,test } from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { AppEngine } from '../../src/domain/engine.ts';
import { startServer } from '../../src/server/app.ts';
import { DEFAULT_STUDIO_SCENE } from '../../src/studio/manifest.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {meshAvatarFixture} from '../helpers/mesh-avatar.ts';
test('studio API imports and applies on the same origin without an access key',async()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'test'});
 const app=startServer({engine,assets:{},port:0,now:()=>100});
 const origin=`http://127.0.0.1:${app.server.port}`;
 try{
  const form=new FormData();form.set('file:room.gltf',new Blob([JSON.stringify({asset:{version:'2.0'},scenes:[{nodes:[]}],scene:0})]),'room.gltf');
  expect((await fetch(origin+'/api/studio/import',{method:'POST',body:form})).status).toBe(403);
  const response=await fetch(origin+'/api/studio/import',{method:'POST',headers:{Origin:origin},body:form});
  expect(response.status).toBe(201);const bundle=await response.json();
  expect(engine.snapshot().studio.objects).toEqual([]);
  expect((await fetch(origin+'/api/studio/bundles/'+bundle.bundleId)).status).toBe(200);
  const scene=structuredClone(DEFAULT_STUDIO_SCENE);scene.objects.push({id:'room',kind:'model',bundleId:bundle.bundleId,transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}});
  const command={type:'studio-set',scene,expectedRevision:0,requestId:'studio-1'};
  const apply=()=>fetch(origin+'/api/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(command)});
  expect((await apply()).status).toBe(200);expect(engine.snapshot().studio.revision).toBe(1);
  expect(engine.snapshot().studio.objects).toHaveLength(1);
  expect((await apply()).status).toBe(200);
  expect(engine.snapshot().studio.revision).toBe(1);
 }finally{await app.stop();}
});

test('studio API accepts a GLB larger than the old 32 MiB cap and restores its bytes after restart',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-large-mesh-')),studioStore=new StudioStore(directory);
 await studioStore.initialize();
 const source=meshAvatarFixture(true).files['avatar.glb']!,bytes=new Uint8Array(33*1024*1024);
 bytes.set(source);const header=new DataView(bytes.buffer);header.setUint32(8,bytes.length,true);
 // Unknown GLB chunks are legal and ignored by GLTFLoader. Keep the model
 // fixture small while exercising the real multipart and persistent paths.
 header.setUint32(source.length,bytes.length-source.length-8,true);header.setUint32(source.length+4,0x54455354,true);
 const hash=(input:Uint8Array)=>createHash('sha256').update(input).digest('hex');
 const expected=hash(bytes),engine=new AppEngine({source:'demo',serverEpoch:'large-mesh'}),app=startServer({engine,studioStore,assets:{},port:0});
 const origin=`http://127.0.0.1:${app.server.port}`;
 try{
  const form=new FormData();form.set('file:avatar.glb',new Blob([bytes]),'avatar.glb');
  const response=await fetch(origin+'/api/studio/import',{method:'POST',headers:{Origin:origin},body:form});
  expect(response.status).toBe(201);const bundle=await response.json();
  expect(bundle.byteLength).toBe(bytes.length);expect(bundle.files[0].hash).toBe(expected);
  const restored=await new StudioStore(directory).file(bundle.bundleId,'avatar.glb');
  expect(restored.bytes.length).toBe(bytes.length);expect(hash(restored.bytes)).toBe(expected);
 }finally{await app.stop();await rm(directory,{recursive:true,force:true});}
});
