import {expect,test} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {startServer} from '../../src/server/app.ts';
import {StudioStore} from '../../src/studio/store.ts';

function fixture(){
 const engine=new AppEngine({source:'demo',serverEpoch:'camera-priority'}),studios=new StudioStore();
 for(const event of demoEvents())engine.apply(event);
 engine.tick(2000);
 let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const validate=studios.validateDraft.bind(studios);
 studios.validateDraft=async input=>{entered();await gate;return validate(input);};
 const app=startServer({engine,studioStore:studios,assets:{},port:0,now:()=>2000}),origin=`http://127.0.0.1:${app.server.port}`;
 const post=(command:Record<string,unknown>,signal?:AbortSignal)=>fetch(origin+'/api/commands',{
  method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
  body:JSON.stringify({expectedRevision:0,...command}),signal,
 });
 return {engine,app,post,release,started};
}

for(const command of [{type:'mode',mode:'HOLD'},{type:'wide'},{type:'overview'},{type:'single',userId:'100'}] as const){
 test(`on-air ${command.type} takes effect while an older studio transaction is waiting`,async()=>{
  const f=fixture(),pending=f.post({type:'studio-reset',requestId:'slow-studio'});
  try{
   await f.started;
   const urgent={...command,requestId:'on-air-camera'};
   const response=await f.post(urgent,AbortSignal.timeout(1000));
   expect(response.status).toBe(200);expect(await response.json()).toMatchObject({ok:true,revision:1});
   const state=f.engine.snapshot();
   if(command.type==='mode')expect(state.mode).toBe('HOLD');
   else if(command.type==='overview')expect(state).toMatchObject({mode:'HOLD',decision:{manualOverview:true},camera:{shot:{kind:'WIDE',userIds:[]},transition:'MOVE'}});
   else expect(state.camera.shot).toEqual(command.type==='wide'?{kind:'WIDE',userIds:[]}:{kind:'SINGLE',userIds:['100']});
   // A duplicate acknowledges the same operation without renewing a manual lease.
   expect((await f.post(urgent)).status).toBe(200);expect(f.engine.currentRevision).toBe(1);
   f.release();
   expect((await pending).status).toBe(409);
   expect(f.engine.snapshot().mode).toBe(state.mode);expect(f.engine.snapshot().camera).toEqual(state.camera);
  }finally{f.release();await pending;await f.app.stop();}
 });
}

test('an immediate camera operation cannot reuse the request ID of an active settings transaction',async()=>{
 const f=fixture(),pending=f.post({type:'studio-reset',requestId:'shared-id'});
 let matching:Promise<Response>|undefined;
 try{
  await f.started;
  matching=f.post({type:'studio-reset',requestId:'shared-id'});
  const response=await f.post({type:'mode',mode:'HOLD',requestId:'shared-id'},AbortSignal.timeout(1000));
  expect(response.status).toBe(409);expect(await response.json()).toEqual({error:'REQUEST_ID_CONFLICT'});
  expect(f.engine.currentRevision).toBe(0);expect(f.engine.snapshot().mode).toBe('AUTO');
  f.release();const original=await pending,shared=await matching;
  expect(original.status).toBe(200);expect(shared.status).toBe(200);
  expect(await original.json()).toEqual(await shared.json());expect(f.engine.currentRevision).toBe(1);
  const duplicate=await f.post({type:'studio-reset',requestId:'shared-id'});
  expect(duplicate.status).toBe(200);expect(await duplicate.json()).toMatchObject({ok:true,revision:1});
 }finally{f.release();await pending;await matching;await f.app.stop();}
});
