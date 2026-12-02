import {expect,spyOn,test} from 'bun:test';
import type {ServerWebSocket} from 'bun';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AppSnapshot} from '../../src/contracts/domain.ts';
import {StateReceiver} from '../../src/contracts/state-stream.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {startServer} from '../../src/server/app.ts';
import {MAX_COMMAND_BYTES,MAX_SOCKET_BACKPRESSURE_BYTES,MAX_STUDIO_COMMAND_BYTES} from '../../src/server/payload-limits.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {DEFAULT_STUDIO_SCENE,MAX_MODEL_COLLISION_BOXES,MAX_STUDIO_COLLISION_BOXES,MAX_STUDIO_OBJECTS,STUDIO_COLLISION_VERSION,validateStudioScene} from '../../src/studio/manifest.ts';
import {StudioStore} from '../../src/studio/store.ts';

// DOM typings omit Bun's client-header extension.
const BunWebSocket=WebSocket as unknown as {new(url:string,options:{headers:Record<string,string>}):WebSocket};
async function until(predicate:()=>boolean):Promise<void>{
 const deadline=performance.now()+3000;
 while(!predicate()&&performance.now()<deadline)await Bun.sleep(5);
 expect(predicate()).toBe(true);
}

function maximumCollisionScene(bundleId:string){
 // Both negative coordinates serialize to 25 bytes: longer than ordinary
 // integer coordinates or scientific notation. Fill both schema count limits.
 const lo=-1.2345678901234567e-6,hi=-1.0000000000000002e-6;
 const box={min:[lo,lo,lo],max:[hi,hi,hi]};
 return validateStudioScene({...DEFAULT_STUDIO_SCENE,cardCollisionEnabled:true,
  objects:Array.from({length:MAX_STUDIO_OBJECTS},(_,i)=>({
   id:`room-${i}`.padEnd(48,'x'),kind:'model',bundleId,
   transform:{position:[lo,lo,lo],yawDeg:lo,scale:[1.0000000000000002,1.0000000000000002,1.0000000000000002]},
   speakerUserId:'9'.repeat(20),collisionVersion:STUDIO_COLLISION_VERSION,
   collisionBoxes:Array.from({length:Math.min(MAX_MODEL_COLLISION_BOXES,Math.max(0,MAX_STUDIO_COLLISION_BOXES-i*MAX_MODEL_COLLISION_BOXES))},()=>box),
  })),
  camera:{blockers:Array.from({length:64},(_,i)=>({id:`block-${i}`.padEnd(48,'x'),...box}))},
  broadcast:{enabled:true,title:'\u0000'.repeat(24),subtitle:'\u0000'.repeat(40)},
 });
}

test('the maximum legal collision scene survives HTTP save, SQLite reload and WebSocket delta/full snapshots',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-studio-payload-'));
 const settings=new SettingsStore(directory),studios=new StudioStore(directory);
 await settings.initialize();await studios.initialize();
 const bundle=await studios.importFiles([{path:'room.gltf',bytes:new TextEncoder().encode(JSON.stringify({asset:{version:'2.0'},scenes:[{nodes:[]}],scene:0}))}]);
 const engine=new AppEngine({source:'demo',serverEpoch:'studio-payload'});
 const app=startServer({engine,settingsStore:settings,studioStore:studios,assets:{},port:0,now:()=>100,misskeyStream:null});
 const origin=`http://127.0.0.1:${app.server.port}`,receiver=new StateReceiver();
 const ws=new BunWebSocket(origin.replace('http:','ws:')+'/ws',{headers:{Origin:origin}});
 let state:AppSnapshot|null=null,rejected=0;
 const packets:Array<{type:string;bytes:number;studioRevision:number}>=[];
 ws.onmessage=event=>{
  const raw=String(event.data),packet=JSON.parse(raw);
  if(packet.type==='snapshot'||packet.type==='snapshot-delta'){
   const next=receiver.accept(packet);if(next)state=next;else rejected++;
   packets.push({type:packet.type,bytes:Buffer.byteLength(raw),studioRevision:next?.studio.revision??-1});
  }
 };
 try{
  await until(()=>state!==null);
  const scene=maximumCollisionScene(bundle.bundleId);
  expect(scene.objects).toHaveLength(MAX_STUDIO_OBJECTS);
  expect(scene.objects.reduce((n,object)=>n+(object.kind==='model'?object.collisionBoxes?.length??0:0),0)).toBe(MAX_STUDIO_COLLISION_BOXES);
  const body=JSON.stringify({type:'studio-set',scene,requestId:'s'.repeat(80),expectedRevision:0});
  expect(Buffer.byteLength(body)).toBeGreaterThan(1024*1024);
  expect(Buffer.byteLength(body)).toBeLessThan(MAX_STUDIO_COMMAND_BYTES);
  const response=await fetch(origin+'/api/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body});
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({ok:true,revision:1});
  await until(()=>state?.studio.revision===1);
  const saved={...scene,revision:1};
  expect(state!.studio).toEqual(saved);
  expect(packets.some(packet=>packet.type==='snapshot-delta'&&packet.studioRevision===1&&packet.bytes>1024*1024)).toBe(true);
  const restored=await new SettingsStore(directory).initialize();
  expect(restored.generation).toBe(1);expect(restored.studio).toEqual(saved);
  const restarted=new AppEngine({source:'demo',serverEpoch:'restored-studio',studio:restored.studio,avatarProfiles:restored.avatarProfiles});
  expect(restarted.snapshot().studio).toEqual(saved);
  ws.send(JSON.stringify({type:'resync'}));
  await until(()=>packets.some(packet=>packet.type==='snapshot'&&packet.studioRevision===1&&packet.bytes>1024*1024));
  engine.control({type:'mode',mode:'HOLD'},engine.currentRevision,100);app.broadcast();
  await until(()=>state?.mode==='HOLD');
  expect(state!.studio).toEqual(saved);expect(rejected).toBe(0);expect(ws.readyState).toBe(WebSocket.OPEN);
 }finally{ws.close();await app.stop();await rm(directory,{recursive:true,force:true});}
});

test('studio commands remain bounded at 2 MiB and other commands retain their 256 KiB limit',async()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'payload-limits'}),settings=new SettingsStore();
 const app=startServer({engine,settingsStore:settings,assets:{},port:0,now:()=>100,misskeyStream:null}),origin=`http://127.0.0.1:${app.server.port}`;
 const post=(body:string)=>fetch(origin+'/api/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body});
 try{
  const oversizedStudio=JSON.stringify({type:'studio-set',scene:DEFAULT_STUDIO_SCENE,requestId:'studio-too-large',expectedRevision:0}).padEnd(MAX_STUDIO_COMMAND_BYTES+1,' ');
  const studioResponse=await post(oversizedStudio);expect(studioResponse.status).toBe(413);expect(await studioResponse.json()).toEqual({error:'COMMAND_TOO_LARGE'});
  const mode=JSON.stringify({type:'mode',mode:'HOLD',requestId:'bounded-mode',expectedRevision:0});
  const modeResponse=await post(mode.padEnd(MAX_COMMAND_BYTES+1,' '));expect(modeResponse.status).toBe(413);expect(await modeResponse.json()).toEqual({error:'COMMAND_TOO_LARGE'});
  expect(settings.generation).toBe(0);expect(engine.currentRevision).toBe(0);
  expect((await post(mode.padEnd(MAX_COMMAND_BYTES,' '))).status).toBe(200);expect(engine.currentRevision).toBe(1);
 }finally{await app.stop();}
});

test('large outgoing studios do not increase the WebSocket incoming message allowance',async()=>{
 const app=startServer({engine:new AppEngine({source:'demo',serverEpoch:'ws-input-limit'}),assets:{},port:0,misskeyStream:null});
 const origin=`http://127.0.0.1:${app.server.port}`,ws=new BunWebSocket(origin.replace('http:','ws:')+'/ws',{headers:{Origin:origin}});
 try{
  await until(()=>ws.readyState===WebSocket.OPEN);
  const close=new Promise<CloseEvent>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error('WS_CLOSE_TIMEOUT')),3000);
   ws.onclose=event=>{clearTimeout(timer);resolve(event);};
  });
  ws.send(' '.repeat(1024*1024+1));
  expect((await close).code).toBe(1009);
 }finally{ws.close();await app.stop();}
});

test('outgoing state has room beyond the old 1 MiB threshold but still disconnects a stalled client',async()=>{
 let serverSocket:ServerWebSocket<unknown>|undefined;
 const serve=Bun.serve.bind(Bun);
 // Capture the real connection while keeping the actual app handlers and
 // WebSocket transport. Inject a backlog instead of relying on OS buffer sizes.
 const capture=spyOn(Bun,'serve').mockImplementation((options:any)=>{
  const open=options.websocket.open;
  options.websocket.open=(socket:ServerWebSocket<unknown>)=>{serverSocket=socket;open(socket);};
  return serve(options);
 });
 let app:ReturnType<typeof startServer>;
 try{app=startServer({engine:new AppEngine({source:'demo',serverEpoch:'ws-backpressure'}),assets:{},port:0,misskeyStream:null});}
 finally{capture.mockRestore();}
 const origin=`http://127.0.0.1:${app.server.port}`,ws=new BunWebSocket(origin.replace('http:','ws:')+'/ws',{headers:{Origin:origin}});
 let frames=0;
 ws.onmessage=event=>{const packet=JSON.parse(String(event.data));if(packet.type==='snapshot'||packet.type==='snapshot-delta')frames++;};
 try{
  await until(()=>frames===1&&!!serverSocket);
  serverSocket!.getBufferedAmount=()=>1024*1024+1;
  app.broadcast();await until(()=>frames>=2);
  const close=new Promise<CloseEvent>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error('WS_CLOSE_TIMEOUT')),3000);
   ws.onclose=event=>{clearTimeout(timer);resolve(event);};
  });
  serverSocket!.getBufferedAmount=()=>MAX_SOCKET_BACKPRESSURE_BYTES+1;
  app.broadcast();const event=await close;
  expect(event.code).toBe(1013);expect(event.reason).toBe('SLOW_CLIENT');
 }finally{ws.close();await app.stop();}
});
