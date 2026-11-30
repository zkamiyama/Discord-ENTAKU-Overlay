import {expect,test} from 'bun:test';
import {StudioClient} from '../../src/web/shared/client.ts';

test('closing the mesh editor aborts an import response body and does not accept its late result',async()=>{
  const original=globalThis.fetch,client=new StudioClient(),controller=new AbortController();
  let requested:AbortSignal|undefined,cancelled=false,calls=0;
  const body=new ReadableStream<Uint8Array>({
    start(stream){stream.enqueue(new TextEncoder().encode('{"bundleId":"'));},
    cancel(){cancelled=true;},
  });
  globalThis.fetch=(async(_url:unknown,init?:RequestInit)=>{calls++;requested=init?.signal??undefined;return new Response(body);}) as unknown as typeof fetch;
  try{
    const result=client.importStudio([new File(['model'],'avatar.glb')],undefined,controller.signal);
    await Bun.sleep(1);controller.abort(new Error('EDITOR_CLOSED'));
    await expect(result).rejects.toThrow('EDITOR_CLOSED');
    await Bun.sleep(1);
    expect(requested?.aborted).toBe(true);expect(cancelled).toBe(true);expect(calls).toBe(1);
  }finally{controller.abort();globalThis.fetch=original;}
});

test('a retired mesh editor never starts its queued file transfer',async()=>{
  const original=globalThis.fetch,client=new StudioClient(),controller=new AbortController();
  let calls=0;
  globalThis.fetch=(async()=>{calls++;return Response.json({});}) as unknown as typeof fetch;
  try{
    controller.abort(new Error('EDITOR_RETIRED'));
    await expect(client.importStudio([new File(['model'],'avatar.glb')],undefined,controller.signal)).rejects.toThrow('EDITOR_RETIRED');
    expect(calls).toBe(0);
  }finally{globalThis.fetch=original;}
});
