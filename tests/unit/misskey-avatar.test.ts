import {expect,test} from 'bun:test';
import {misskeyAvatarSource,staticMisskeyAvatarUrl} from '../../src/misskey/avatar-source.ts';
import {MisskeyAvatarCache} from '../../src/server/misskey-avatar-cache.ts';
import {png} from '../helpers/png.ts';
const origin='https://otomad.site';
const source=(url='https://cdn.example.com/avatar.gif')=>misskeyAvatarSource(url,origin)!;
const image=()=>new Response(new Uint8Array(png(64,64)),{headers:{'Content-Type':'image/png'}});
test('Misskey static avatar URL uses configured origin, unwraps the packed proxy and requests frame zero',()=>{
 const raw='https://cdn.example.com/avatar.gif?version=2',proxy='https://media.example.com/avatar.webp?avatar=1&url='+encodeURIComponent(raw);
 const avatar=source(proxy);expect(avatar.url).toBe(raw);expect(avatar.key).toBe(source(raw).key);
 const url=new URL(staticMisskeyAvatarUrl(avatar));
 expect(url.origin).toBe(origin);expect(url.pathname).toBe('/proxy/avatar.webp');
 expect(url.searchParams.get('url')).toBe(raw);expect(url.searchParams.get('static')).toBe('1');
 expect(url.searchParams.get('avatar')).toBe('1');expect(url.searchParams.get('origin')).toBe('1');
 expect(source('/identicon/a').url).toBe(origin+'/identicon/a');
 expect(misskeyAvatarSource(raw,'https://misskey.io')?.key).not.toBe(avatar.key);
});
test('unsafe, missing and recursive avatar URLs are rejected',()=>{
 for(const url of [null,{},'', 'data:image/png;base64,abc','http://example.com/a','//example.com/a','https://127.0.0.1/a','https://[::1]/a',
 'https://localhost/a','https://foo.internal/a','https://user:secret@example.com/a','https://example.com:443/a','https://example.com/a#x',
 'https://example.com\\@127.0.0.1/a','https://media.example.com/avatar.webp?url='+encodeURIComponent('https://127.0.0.1/a'),
 'https://media.example.com/avatar.webp?url='+encodeURIComponent('https://media.example.com/avatar.webp?url=https://cdn.example.com/a'),
 'https://otomad.site/proxy/other?url=https://example.com/a','https://example.com/'+ 'a'.repeat(2050)])expect(misskeyAvatarSource(url,origin)).toBeUndefined();
});
test('parallel requests share a single static image; retired keys and animated responses fail closed',async()=>{
 let calls=0,active=true;const cache=new MisskeyAvatarCache((async(input:RequestInfo|URL,init?:RequestInit)=>{
  calls++;expect(new URL(String(input)).searchParams.get('static')).toBe('1');
  expect(init?.redirect).toBe('error');expect(init?.credentials).toBe('omit');return image();
 }) as unknown as typeof fetch);
 try{
  const a=source(),[first,second]=await Promise.all([cache.get(a,()=>active),cache.get(a,()=>active)]);
  expect(first?.mime).toBe('image/png');expect(first).toEqual(second);expect(calls).toBe(1);
  expect(await cache.get(a,()=>active)).toEqual(first);expect(calls).toBe(1);
  active=false;expect(await cache.get(a,()=>active)).toBeNull();
 }finally{cache.dispose();}
 const animated=new MisskeyAvatarCache((async()=>new Response(new Uint8Array(png(64,64,true)),{headers:{'Content-Type':'image/png'}})) as unknown as typeof fetch);
 try{expect(await animated.get(source(),()=>true)).toBeNull();}finally{animated.dispose();}
});
test('retired queued sources and late results do not publish stale avatars',async()=>{
 const pending:Array<{resolve:(r:Response)=>void;signal:AbortSignal}>=[],active=new Set<string>();
 const cache=new MisskeyAvatarCache(((_input:RequestInfo|URL,options?:RequestInit)=>new Promise<Response>(resolve=>pending.push({resolve,signal:options!.signal!}))) as unknown as typeof fetch);
 try{
  const items=Array.from({length:6},(_,i)=>source('https://cdn.example.com/'+i+'.gif'));items.forEach(x=>active.add(x.key));
  const results=items.map(x=>cache.get(x,()=>active.has(x.key)));
  expect(pending).toHaveLength(4);active.delete(items[4]!.key);active.delete(items[0]!.key);
  pending[0]!.resolve(image());expect(await results[0]).toBeNull();
  for(let i=0;i<10;i++)await Promise.resolve();expect(pending).toHaveLength(5);expect(await results[4]).toBeNull();
  cache.dispose();expect(await Promise.all(results.slice(1))).toEqual([null,null,null,null,null]);
  expect(pending.slice(1).every(item=>item.signal.aborted)).toBe(true);
  for(const item of pending.slice(1))item.resolve(image());
 }finally{cache.dispose();}
});
test('byte, dimension, type and 429 limits remain bounded',async()=>{
 for(const response of [
  ()=>new Response(new Uint8Array(512*1024+1),{headers:{'Content-Type':'image/png'}}),
  ()=>new Response('<svg/>',{headers:{'Content-Type':'image/svg+xml'}}),
  ()=>new Response(new Uint8Array(png(1025,1)),{headers:{'Content-Type':'image/png'}}),
  ()=>new Response('GIF89a',{headers:{'Content-Type':'image/gif'}}),
 ]){
  const cache=new MisskeyAvatarCache((async()=>response()) as unknown as typeof fetch);
  try{expect(await cache.get(source(),()=>true)).toBeNull();}finally{cache.dispose();}
 }
 let calls=0;const cache=new MisskeyAvatarCache((async()=>{calls++;return new Response(null,{status:429,headers:{'Retry-After':'120'}});}) as unknown as typeof fetch);
 try{expect(await cache.get(source(),()=>true)).toBeNull();expect(await cache.get(source('https://cdn.example.com/other.gif'),()=>true)).toBeNull();expect(calls).toBe(1);}finally{cache.dispose();}
});
