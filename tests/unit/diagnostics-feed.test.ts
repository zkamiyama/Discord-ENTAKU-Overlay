import {expect,test} from 'bun:test';
import type {RuntimeDiagnostics} from '../../src/contracts/diagnostics.ts';
import {StudioClient} from '../../src/web/shared/client.ts';
import {DiagnosticsFeed} from '../../src/web/dock/diagnostics-feed.ts';

function fixture(){
 const client=new StudioClient(()=>({close(){},readyState:1} as unknown as WebSocket),()=> 'ws://127.0.0.1/test',5,10000,10);
 return {client,feed:DiagnosticsFeed.for(client)};
}

test('a stalled diagnostics body releases the shared poll and a later refresh can recover',async()=>{
 const original=globalThis.fetch,{client,feed}=fixture();let cancelled=false,outcome='pending';
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode('{'));},cancel(){cancelled=true;}});
 globalThis.fetch=(async()=>new Response(body)) as unknown as typeof fetch;
 try{
  const pending=feed.refresh();expect(feed.refresh()).toBe(pending);
  const completed=pending.then(()=>{outcome='success';},error=>{outcome=error.message;});
  await Bun.sleep(40);expect(outcome).toContain('タイムアウト');await completed;
  expect(cancelled).toBe(true);expect(body.locked).toBe(false);
  const diagnostics={source:'demo'} as RuntimeDiagnostics;
  globalThis.fetch=(async()=>Response.json(diagnostics)) as unknown as typeof fetch;
  await expect(feed.refresh()).resolves.toEqual(diagnostics);
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('diagnostics from a retired connection cannot become the next connection snapshot',async()=>{
 const original=globalThis.fetch,{client,feed}=fixture();let complete!:(response:Response)=>void;
 globalThis.fetch=(()=>new Promise<Response>(resolve=>{complete=resolve;})) as unknown as typeof fetch;
 try{
  client.connect();const pending=feed.refresh().then(value=>value,error=>error);
  client.connect();complete(Response.json({source:'ipc'}));
  expect(await pending).toBeInstanceOf(Error);
  const current={source:'demo'} as RuntimeDiagnostics;
  globalThis.fetch=(async()=>Response.json(current)) as unknown as typeof fetch;
  await expect(feed.refresh()).resolves.toEqual(current);
 }finally{globalThis.fetch=original;client.disconnect();}
});
