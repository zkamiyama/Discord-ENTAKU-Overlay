import {expect,test} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AppEngine} from '../../src/domain/engine.ts';
import {startServer} from '../../src/server/app.ts';
import {MisskeyFeed} from '../../src/misskey/feed.ts';
import {parseMisskeyRejectionLog} from '../../src/contracts/misskey.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {defaultSettings} from '../../src/storage/settings-schema.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {AvatarStore} from '../../src/assets/store.ts';
import {png} from '../helpers/png.ts';

const until=async(predicate:()=>boolean)=>{const limit=performance.now()+3000;while(!predicate()){if(performance.now()>limit)throw Error('MISSKEY_TEST_TIMEOUT');await Bun.sleep(5);}};
const BunWS=WebSocket as unknown as {new(url:string,options:{headers:Record<string,string>}):WebSocket};
function note(id='1'){return {id,user:{id:'u'+id,username:'user_'+id,name:'Synthetic author'},visibility:'public',text:'MISSKEY_PUBLIC_BODY '+id+' #音朝生',tags:['音朝生'],createdAt:new Date().toISOString(),cw:null,files:[]};}
function fixture(store?:SettingsStore,studioStore?:StudioStore,avatarStore?:AvatarStore,misskeyAvatarFetch?:typeof fetch){
 const engine=new AppEngine({source:'demo',serverEpoch:'misskey-test'});for(const e of demoEvents())engine.apply(e);
 const settingsStore=store??new SettingsStore(null,{...defaultSettings(),misskey:{...DEFAULT_MISSKEY_SETTINGS,enabled:true}});
 const feed=new MisskeyFeed(settingsStore.snapshot().misskey);feed.setConnection('live');
 const app=startServer({engine,assets:{},misskey:feed,misskeyStream:null,settingsStore,studioStore,avatarStore,misskeyAvatarFetch,port:0,now:()=>1000}),origin=`http://127.0.0.1:${app.server.port}`;
 const post=(path:string,data:unknown,from=origin)=>fetch(origin+path,{method:'POST',headers:{Origin:from,'Content-Type':'application/json'},body:JSON.stringify(data)});
 return {engine,settingsStore,feed,app,origin,post};
}
test('Misskey is an independently subscribed bounded feed, absent from voice state, diagnostics and presets',async()=>{
 const f=fixture(),packets:any[]=[],other:any[]=[];
 const ws=new BunWS(f.origin.replace('http:','ws:')+'/ws',{headers:{Origin:f.origin}}),idle=new BunWS(f.origin.replace('http:','ws:')+'/ws',{headers:{Origin:f.origin}});
 ws.onmessage=e=>packets.push(JSON.parse(String(e.data)));idle.onmessage=e=>other.push(JSON.parse(String(e.data)));
 try{
  await until(()=>packets.some(m=>m.type==='hello')&&other.some(m=>m.type==='hello'));
  ws.send(JSON.stringify({type:'misskey-subscribe'}));await until(()=>packets.some(m=>m.type==='misskey'));
  f.feed.ingest(note());await until(()=>packets.some(m=>m.type==='misskey'&&m.state.cards.length===1));
  const response=await fetch(f.origin+'/api/misskey');expect(response.headers.get('cache-control')).toBe('no-store');expect((await response.json()).cards).toHaveLength(1);
  expect(JSON.stringify(packets.filter(m=>m.type==='snapshot'||m.type==='snapshot-delta'))).not.toContain('MISSKEY_PUBLIC_BODY');
  expect(JSON.stringify(other)).not.toContain('MISSKEY_PUBLIC_BODY');expect(await (await fetch(f.origin+'/api/diagnostics')).text()).not.toContain('MISSKEY_PUBLIC_BODY');
  expect(JSON.stringify(capturePreset(f.engine.snapshot(),'dark'))).not.toContain('MISSKEY_PUBLIC_BODY');
  f.feed.update('1',{text:'changed'});await until(()=>packets.filter(m=>m.type==='misskey').at(-1).state.cards.length===0);
 }finally{ws.close();idle.close();await f.app.stop();}
});
test('rejected notes are available only through the dedicated no-store audit API, with private bodies masked',async()=>{
 let avatarRequests=0;
 const f=fixture(undefined,undefined,undefined,(async(_input:RequestInfo|URL):Promise<Response>=>{avatarRequests++;throw Error('UNEXPECTED_AVATAR_REQUEST');}) as typeof fetch),packets:any[]=[];
 const ws=new BunWS(f.origin.replace('http:','ws:')+'/ws',{headers:{Origin:f.origin}});
 ws.onmessage=event=>packets.push(JSON.parse(String(event.data)));
 try{
  await until(()=>packets.some(packet=>packet.type==='hello'));ws.send(JSON.stringify({type:'misskey-subscribe'}));
  expect((await f.post('/api/commands',{type:'record-start',requestId:'audit-record-start',expectedRevision:f.engine.currentRevision})).status).toBe(200);
  const excerpt='AUDIT_EXCERPT_ONLY 殺してやる #音朝生',privateBody='AUDIT_PRIVATE_BODY',cwBody='AUDIT_CW_BODY';
  f.feed.ingest({...note('rejected'),text:excerpt,url:'javascript:RAW_URL_SECRET',extra:{secret:'RAW_OBJECT_SECRET'},
   user:{...note('rejected').user,avatarUrl:'https://untrusted.example/AVATAR_SECRET'},files:[{url:'https://untrusted.example/FILE_SECRET'}]});
  f.feed.ingest({...note('private'),visibility:'followers',text:privateBody});
  f.feed.ingest({...note('cw'),cw:'AUDIT_CW_WARNING',text:cwBody});
  await until(()=>packets.some(packet=>packet.type==='misskey'&&packet.state.rejected.sensitive===1));
  const response=await fetch(f.origin+'/api/misskey/rejections');expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');expect(response.headers.get('access-control-allow-origin')).toBeNull();
  const text=await response.text(),log=parseMisskeyRejectionLog(JSON.parse(text));expect(log).not.toBeNull();
  expect(log!.entries.map(entry=>entry.reason)).toEqual(['sensitive','not-public','blocked-word']);
  expect(log!.entries[2]).toMatchObject({noteId:'rejected',username:'user_rejected',authorName:'Synthetic author',preview:excerpt,url:'https://otomad.site/notes/rejected'});
  for(const marker of [privateBody,cwBody,'AUDIT_CW_WARNING','RAW_URL_SECRET','RAW_OBJECT_SECRET','AVATAR_SECRET','FILE_SECRET'])expect(text).not.toContain(marker);
  expect(avatarRequests).toBe(0);
  expect((await f.post('/api/commands',{type:'record-stop',requestId:'audit-record-stop',expectedRevision:f.engine.currentRevision})).status).toBe(200);
  for(const path of ['/api/misskey','/api/diagnostics','/api/replay/export','/api/misskey/settings']){
   const result=await fetch(f.origin+path);expect(result.status).toBe(200);expect(await result.text()).not.toContain('AUDIT_EXCERPT_ONLY');
  }
  expect(JSON.stringify(packets)).not.toContain('AUDIT_EXCERPT_ONLY');
  expect(JSON.stringify(capturePreset(f.engine.snapshot(),'dark'))).not.toContain('AUDIT_EXCERPT_ONLY');
  expect(JSON.stringify(f.settingsStore.snapshot())).not.toContain('AUDIT_EXCERPT_ONLY');
  const logRevision=log!.revision;
  expect((await f.post('/api/misskey/control',{action:'clear'})).status).toBe(200);
  expect((await (await fetch(f.origin+'/api/misskey/rejections')).json()).revision).toBe(logRevision);
  expect((await f.post('/api/misskey/settings',{generation:f.settingsStore.generation,settings:{...f.feed.settings,hashtag:'NewSource'}})).status).toBe(200);
  expect(await (await fetch(f.origin+'/api/misskey/rejections')).json()).toMatchObject({instanceUrl:'https://otomad.site',hashtag:'NewSource',entries:[]});
 }finally{ws.close();await f.app.stop();}
});

test('rejection audit text never enters SQLite and a restarted service begins with an empty log',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-misskey-audit-')),store=new SettingsStore(directory);await store.initialize();
 const f=fixture(store);
 try{
  expect((await f.post('/api/misskey/settings',{generation:store.generation,settings:{...f.feed.settings,enabled:true}})).status).toBe(200);
  const marker='REJECTED_TEXT_MUST_NOT_PERSIST';f.feed.ingest({...note('persistent'),text:marker+' 殺してやる #音朝生'});
  expect((await (await fetch(f.origin+'/api/misskey/rejections')).json()).entries[0].preview).toContain(marker);
  const state=f.engine.snapshot();
  expect((await f.post('/api/commands',{type:'studio-set',scene:state.studio,requestId:'save-after-rejection',expectedRevision:state.revision})).status).toBe(200);
  const restored=await new SettingsStore(directory).initialize();expect(JSON.stringify(restored)).not.toContain(marker);
  expect(Buffer.from(await Bun.file(join(directory,'settings.sqlite')).arrayBuffer()).includes(Buffer.from(marker))).toBe(false);
  const restarted=new MisskeyFeed(restored.misskey);expect(restarted.rejections()).toMatchObject({revision:0,entries:[]});restarted.dispose();
 }finally{await f.app.stop();await rm(directory,{recursive:true,force:true});}
});
test('Misskey settings use durable generations, enforce Origin and preserve previous settings on write failure',async()=>{
 const f=fixture();
 try{
  const before=await (await fetch(f.origin+'/api/misskey/settings')).json();
  expect((await f.post('/api/misskey/settings',before,'https://untrusted.example')).status).toBe(403);
  const settings={...before.settings,hashtag:'#Next',maxCards:12,includeHome:true};
  const saved=await f.post('/api/misskey/settings',{settings,generation:before.generation});expect(saved.status).toBe(200);
  const result=await saved.json();expect(result.settings.hashtag).toBe('Next');expect(f.feed.settings.includeHome).toBe(true);
  expect((await f.post('/api/misskey/settings',{settings,generation:before.generation})).status).toBe(409);
  expect((await f.post('/api/misskey/settings',{settings:{...settings,instanceUrl:'https://127.0.0.1'},generation:result.generation})).status).toBe(422);
  const commit=f.settingsStore.commit.bind(f.settingsStore);f.settingsStore.commit=()=>{throw Error('SETTINGS_WRITE_FAILED');};
  const failed=await f.post('/api/misskey/settings',{settings:{...settings,hashtag:'Failed'},generation:result.generation});
  expect(failed.status).toBe(500);expect(f.feed.settings.hashtag).toBe('Next');f.settingsStore.commit=commit;
  expect((await f.post('/api/misskey/control',{action:'pause',paused:true})).status).toBe(200);expect(f.feed.snapshot().paused).toBe(true);
  expect((await f.post('/api/misskey/control',{action:'pause',paused:false})).status).toBe(200);
  expect((await f.post('/api/misskey/control',{action:'clear'})).status).toBe(200);
 }finally{await f.app.stop();}
});
test('Misskey configuration survives restart and an unrelated studio setting transaction',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-misskey-'));
 const store=new SettingsStore(directory);await store.initialize();const f=fixture(store);
 try{
  const initial=store.snapshot();const settings={...initial.misskey,maxCards:45,maxPerUser:7,lifetimeMs:300_000,maxCharacters:3000,blockedUsers:['abc123'],blockedWords:['custom phrase']};
  expect((await f.post('/api/misskey/settings',{settings,generation:initial.generation})).status).toBe(200);
  const state=f.engine.snapshot();
  const result=await f.post('/api/commands',{type:'studio-set',scene:state.studio,requestId:crypto.randomUUID(),expectedRevision:state.revision});expect(result.status).toBe(200);
  expect((await new SettingsStore(directory).initialize()).misskey).toEqual(settings);
 }finally{await f.app.stop();await rm(directory,{recursive:true,force:true});}
});

test('saving Misskey display settings preserves visible cards and broadcasts their updated text',async()=>{
 const f=fixture(),packets:any[]=[];
 const ws=new BunWS(f.origin.replace('http:','ws:')+'/ws',{headers:{Origin:f.origin}});
 ws.onmessage=event=>packets.push(JSON.parse(String(event.data)));
 try{
  await until(()=>packets.some(packet=>packet.type==='hello'));
  ws.send(JSON.stringify({type:'misskey-subscribe'}));
  const raw={...note('kept'),text:'w'.repeat(2500)+' #音朝生'};f.feed.ingest(raw);
  await until(()=>packets.some(packet=>packet.type==='misskey'&&packet.state.cards.length===1));
  const original=f.feed.snapshot().cards[0]!,settings={...f.feed.settings,maxCards:50,maxPerUser:5,maxCharacters:3000,lifetimeMs:300_000};
  const response=await f.post('/api/misskey/settings',{settings,generation:f.settingsStore.generation});
  expect(response.status).toBe(200);
  await until(()=>packets.filter(packet=>packet.type==='misskey').at(-1)?.state.cards[0]?.text===raw.text);
  const current=f.feed.snapshot().cards[0]!;
  expect(current).toMatchObject({id:original.id,slot:original.slot,shownAt:original.shownAt,text:raw.text,truncated:false});
  expect(current.expiresAt! - current.shownAt).toBeGreaterThanOrEqual(300_000);
  expect(packets.filter(packet=>packet.type==='misskey'&&packet.state.revision>1).every(packet=>packet.state.cards.length===1)).toBe(true);
  expect(JSON.stringify(f.settingsStore.snapshot())).not.toContain(raw.text);
 }finally{ws.close();await f.app.stop();}
});

for(const action of ['clear','pause'] as const)test(`on-air Misskey ${action} remains available while a settings transaction is pending`,async()=>{
 const studios=new StudioStore();let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const validate=studios.validateDraft.bind(studios);
 studios.validateDraft=async input=>{entered();await gate;return validate(input);};
 const f=fixture(undefined,studios);
 const pending=f.post('/api/commands',{type:'studio-reset',requestId:'slow-studio',expectedRevision:0});
 try{
  await started;
  f.feed.ingest(note(action));expect(f.feed.snapshot().cards).toHaveLength(1);
  const response=await fetch(f.origin+'/api/misskey/control',{method:'POST',
   headers:{Origin:f.origin,'Content-Type':'application/json'},body:JSON.stringify(action==='pause'?{action,paused:true}:{action}),
   signal:AbortSignal.timeout(1000)});
  expect(response.status).toBe(200);expect(f.feed.snapshot().cards).toHaveLength(0);
  expect(f.engine.currentRevision).toBe(0);expect(f.feed.snapshot().paused).toBe(action==='pause');
 }finally{release();await pending;await f.app.stop();}
});

test('an earlier queued scope change cannot release a later emergency pause',async()=>{
 const avatars=new AvatarStore();let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const importImage=avatars.importImage.bind(avatars);
 avatars.importImage=async bytes=>{entered();await gate;return importImage(bytes);};
 const f=fixture(undefined,undefined,avatars);
 const upload=fetch(f.origin+'/api/assets',{method:'POST',headers:{Origin:f.origin,'Content-Type':'image/png'},body:new Uint8Array(png())});
 let change:Promise<Response>|undefined;
 try{
  await started;
  change=f.post('/api/misskey/settings',{generation:f.settingsStore.generation,settings:{...f.feed.settings,hashtag:'AfterUpload'}});
  const paused=await f.post('/api/misskey/control',{action:'pause',paused:true});
  expect(paused.status).toBe(200);expect(f.feed.snapshot().paused).toBe(true);
  release();expect((await upload).status).toBe(201);expect((await change).status).toBe(200);
  expect(f.feed.snapshot()).toMatchObject({hashtag:'AfterUpload',paused:true,cards:[]});
  expect((await f.post('/api/misskey/control',{action:'pause',paused:false})).status).toBe(200);
  expect(f.feed.snapshot().paused).toBe(false);
 }finally{release();await upload;await change;await f.app.stop();}
});

test('avatar API serves only an active admitted key and rejects a late response after clear',async()=>{
 let resolve!:(response:Response)=>void,called=false;
 const f=fixture(undefined,undefined,undefined,((_input:RequestInfo|URL)=>new Promise<Response>(done=>{called=true;resolve=done;})) as typeof fetch);
 try{
  expect((await fetch(f.origin+'/api/misskey/avatars/'+'f'.repeat(64))).status).toBe(404);expect(called).toBe(false);
  const raw=note('avatar');f.feed.ingest({...raw,user:{...raw.user,avatarUrl:'https://cdn.example.com/avatar.gif'}});
  const key=f.feed.snapshot().cards[0]!.avatarKey!;
  expect(key).toMatch(/^[a-f0-9]{64}$/);expect(JSON.stringify(f.feed.snapshot())).not.toContain('cdn.example.com');
  const pending=fetch(f.origin+'/api/misskey/avatars/'+key);await until(()=>called);f.feed.clear();
  resolve(new Response(new Uint8Array(png(64,64)),{headers:{'Content-Type':'image/png'}}));
  expect((await pending).status).toBe(404);
 }finally{await f.app.stop();}
});
