import {expect,test} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {commandRoute} from '../../src/server/routes/commands.ts';
import type {RouteContext} from '../../src/server/routes/context.ts';
import {WorkQueue} from '../../src/server/work-queue.ts';
import {json} from '../../src/server/http.ts';

const flush=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
function fixture(limit=2){
 const engine=new AppEngine({source:'demo',serverEpoch:'command-ownership'});
 for(const event of demoEvents())engine.apply(event);
 const queue=new WorkQueue(limit);let effects=0,stopping=false;
 const serial:RouteContext['serial']=async(work,signal)=>{
  const result=queue.tryRun(work,signal);
  if(!result)return json({error:stopping?'SERVER_STOPPING':'SERVER_BUSY'},503);
  try{return await result;}catch(error){
   if(error instanceof Error&&error.message==='WORK_CANCELLED')return json({error:signal?.aborted?'REQUEST_CANCELLED':'SERVER_STOPPING'},503);
   throw error;
  }
 };
 const route=commandRoute({options:{engine,retry:()=>{effects++;}},now:()=>2000,broadcast:()=>{},serial} as RouteContext);
 const post=(input:Record<string,unknown>,signal?:AbortSignal)=>{
  const request=new Request('http://127.0.0.1:31337/api/commands',{method:'POST',signal,
   headers:{Origin:'http://127.0.0.1:31337','Content-Type':'application/json'},body:JSON.stringify({expectedRevision:0,...input})});
  return route(request,new URL(request.url),31337) as Promise<Response>;
 };
 const close=()=>{stopping=true;return queue.close();};
 return {engine,queue,post,close,get effects(){return effects;}};
}
function occupy(queue:WorkQueue){
 let release!:()=>void;
 const done=queue.tryRun(()=>new Promise<void>(resolve=>{release=resolve;}))!;
 return {done,release:()=>release()};
}

test('an admitted queued command owns its ID before an immediate camera operation arrives',async()=>{
 const f=fixture(),held=occupy(f.queue);await flush();
 const queued=f.post({type:'retry',requestId:'shared'});await flush();expect(f.queue.size).toBe(2);
 try{
  const conflict=await f.post({type:'mode',mode:'HOLD',requestId:'shared'});
  expect(conflict.status).toBe(409);expect(await conflict.json()).toEqual({error:'REQUEST_ID_CONFLICT'});
  expect(f.engine.currentRevision).toBe(0);expect(f.effects).toBe(0);
  held.release();await held.done;expect((await queued).status).toBe(200);expect(f.effects).toBe(1);
 }finally{held.release();await held.done;await queued;await f.close();}
});

test('identical queued requests share a result without using more admission or consuming each other response',async()=>{
 const f=fixture(),held=occupy(f.queue);await flush();
 const command={type:'retry',requestId:'same'};
 const first=f.post(command);await flush();expect(f.queue.size).toBe(2);
 const second=f.post(command),third=f.post(command);await flush();expect(f.queue.size).toBe(2);
 try{
  held.release();await held.done;
  const responses=await Promise.all([first,second,third]);
  expect(responses.map(response=>response.status)).toEqual([200,200,200]);
  const bodies=await Promise.all(responses.map(response=>response.json()));
  expect(bodies[1]).toEqual(bodies[0]);expect(bodies[2]).toEqual(bodies[0]);expect(f.effects).toBe(1);
  expect(await (await f.post(command)).json()).toEqual(bodies[0]);expect(f.effects).toBe(1);
 }finally{held.release();await held.done;await Promise.all([first,second,third]);await f.close();}
});

for(const reason of ['full','abort','shutdown'] as const)test(`${reason} releases a request ID without running the rejected command`,async()=>{
 const f=fixture(reason==='full'?1:2),held=occupy(f.queue);await flush();
 const abort=new AbortController(),pending=f.post({type:'retry',requestId:'reusable'},abort.signal);
 await flush();
 if(reason==='abort')abort.abort();
 const stopped=reason==='shutdown'?f.close():undefined;
 try{
  expect((await pending).status).toBe(503);expect(f.effects).toBe(0);
  if(reason==='shutdown'){
   const next=await f.post({type:'record-stop',requestId:'reusable'});
   expect(next.status).toBe(503);expect(await next.json()).toEqual({error:'SERVER_STOPPING'});
  }else{
   const next=await f.post({type:'mode',mode:'HOLD',requestId:'reusable'});
   expect(next.status).toBe(200);expect(f.engine.snapshot().mode).toBe('HOLD');
  }
 }finally{held.release();await held.done;await pending;await stopped;await f.close();}
});
