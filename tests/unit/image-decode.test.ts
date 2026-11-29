import {expect,test} from 'bun:test';
import {decodeImage} from '../../src/web/shared/image.ts';

test('a stalled local bitmap decode releases its caller and disposes a late successful result',async()=>{
 const original=globalThis.createImageBitmap;let complete!:(bitmap:ImageBitmap)=>void,closed=0,outcome='pending';
 globalThis.createImageBitmap=(()=>new Promise<ImageBitmap>(resolve=>{complete=resolve;})) as typeof createImageBitmap;
 try{
  const pending=decodeImage(new Blob(),undefined,undefined,10).then(()=>{outcome='published';},error=>{outcome=error.message;});
  await Bun.sleep(40);expect(outcome).toBe('REQUEST_TIMEOUT');await pending;
  complete({close(){closed++;}} as ImageBitmap);await Bun.sleep(0);
  expect(closed).toBe(1);expect(outcome).toBe('REQUEST_TIMEOUT');
 }finally{globalThis.createImageBitmap=original;}
});

test('cancellation between native decode completion and delivery closes the unpublished bitmap',async()=>{
 const original=globalThis.createImageBitmap,owner=new AbortController();let closed=0;
 globalThis.createImageBitmap=(async()=>({close(){closed++;}} as ImageBitmap)) as typeof createImageBitmap;
 try{
  const pending=decodeImage(new Blob(),owner.signal);
  queueMicrotask(()=>owner.abort(new Error('EDITOR_CLOSED')));
  await expect(pending).rejects.toThrow('EDITOR_CLOSED');expect(closed).toBe(1);
 }finally{globalThis.createImageBitmap=original;}
});

test('successful decode transfers bitmap ownership and later cancellation never closes it',async()=>{
 const original=globalThis.createImageBitmap,owner=new AbortController();let closed=0,calls=0;
 const bitmap={close(){closed++;}} as ImageBitmap;
 globalThis.createImageBitmap=(async()=>{calls++;return bitmap;}) as typeof createImageBitmap;
 try{
  expect(await decodeImage(new Blob(),owner.signal)).toBe(bitmap);
  owner.abort(new Error('EDITOR_CLOSED'));expect(closed).toBe(0);
  await expect(decodeImage(new Blob(),owner.signal)).rejects.toThrow('EDITOR_CLOSED');expect(calls).toBe(1);
  bitmap.close();expect(closed).toBe(1);
 }finally{globalThis.createImageBitmap=original;}
});
