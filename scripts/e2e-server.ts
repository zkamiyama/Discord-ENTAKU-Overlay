import {png} from '../tests/helpers/png.ts';
import {moderateMisskeyNote} from '../src/misskey/moderation.ts';
import {VcChatFeed} from '../src/chat/vc-chat-feed.ts';
import { AppEngine } from '../src/domain/engine.ts';
import { startServer,type WebAssets } from '../src/server/app.ts';
import { demoEvents } from '../src/replay/demo.ts';
import {MisskeyFeed} from '../src/misskey/feed.ts';
import {MisskeyStream} from '../src/misskey/stream.ts';
import {MisskeyStreamFixture} from '../tests/helpers/misskey-stream-fixture.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../src/misskey/settings.ts';
import {SettingsStore} from '../src/storage/settings-store.ts';
import {defaultSettings} from '../src/storage/settings-schema.ts';
import {NoteIntroductionFeed} from '../src/note-introduction/feed.ts';
const start=performance.now();
const engine=new AppEngine({source:'demo',serverEpoch:'e2e-only'});
for(const event of demoEvents())engine.apply(event);
// This entry point never reads Discord or persistent user data.
const vcChat=new VcChatFeed('unavailable');
const syntheticMisskey=process.env.ENTAKU_E2E_MISSKEY==='1';
const misskeyTransport=syntheticMisskey&&process.env.ENTAKU_E2E_MISSKEY_STREAM==='1'?new MisskeyStreamFixture():null;
let misskeyClock=Date.now()-20_000,misskeyId=0;
const misskeySettings={...DEFAULT_MISSKEY_SETTINGS,enabled:syntheticMisskey,
 ...(syntheticMisskey?{lifetimeMs:misskeyTransport?0:120_000}:{})};
const misskey=new MisskeyFeed(misskeySettings,syntheticMisskey&&!misskeyTransport?()=>misskeyClock:Date.now);
const settingsStore=new SettingsStore(null,{...defaultSettings(),misskey:misskeySettings});
const syntheticIntroductions=process.env.ENTAKU_E2E_NOTE_INTRODUCTION==='1';
const introductionNotes=new Map<string,{note:unknown;delayMs:number;status:number;headers:Record<string,string>}>();
const introductionRequests:Array<{id:string;url:string;at:number}>=[];
const noteIntroduction=syntheticIntroductions?new NoteIntroductionFeed(settingsStore.snapshot().noteIntroduction,{
 fetch:(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const {noteId}=JSON.parse(String(init?.body)),fixture=introductionNotes.get(noteId);
  introductionRequests.push({id:String(noteId),url:String(input),at:performance.now()});
  // Deliberately ignore abort here, so browser tests can exercise stale results.
  if(fixture?.delayMs)await Bun.sleep(fixture.delayMs);
  return Response.json(fixture?.note??{id:noteId,user:{id:'note-author',username:'creator',name:'映像実験室'},
   visibility:'public',cw:null,files:[],createdAt:'2026-11-28T00:00:00.000Z',text:`音と映像が重なる、この瞬間が好き。 #${DEFAULT_MISSKEY_SETTINGS.hashtag} (${noteId})`},
   {status:fixture?.status??200,headers:fixture?.headers??{}});
 }) as typeof fetch,
}):undefined;
if(syntheticMisskey&&!misskeyTransport)misskey.setConnection('live');
const assets:WebAssets=await Bun.file('.generated/web-assets.json').json();
const syntheticWebBuild=process.env.ENTAKU_E2E_WEB_BUILD==='1',staleWebPages=new Set<string>();
if(syntheticWebBuild){
 // Serve the old document over real HTTP. Fulfilling a navigation through
 // browser interception changes its address space and blocks loopback sockets.
 for(const path of ['/overlay','/dock']){
  const asset=assets[path]!,body=asset.body;
  Object.defineProperty(asset,'body',{get:()=>staleWebPages.delete(path)?body.replace(/(<meta name="entaku-web-build" content=")[a-f0-9]{64}/,(_match,prefix:string)=>prefix+'0'.repeat(64)):body});
 }
}
if(syntheticIntroductions){
 // Serve the lightweight DOM/transport probe through real loopback HTTP so
 // Chromium assigns the same network address space as the production pages.
 // This E2E-only entry point also preserves the app's CSP without inline JS.
 const result=await Bun.build({entrypoints:['tests/helpers/note-introduction-probe.ts'],target:'browser',format:'esm'});
 if(!result.success)throw new Error(result.logs.map(String).join('\n'));
 const script=result.outputs.find(output=>output.kind==='entry-point');if(!script)throw new Error('NOTE_INTRODUCTION_PROBE_BUILD_FAILED');
 assets['/static/note-introduction-layout-probe.js']={body:await script.text(),type:'text/javascript; charset=utf-8'};
 assets['/note-introduction-layout-probe']={type:'text/html; charset=utf-8',body:'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/static/overlay.css"></head><body><section id="note-introduction-layer"></section><script type="module" src="/static/note-introduction-layout-probe.js"></script></body></html>'};
}
const liveAvatarProbe=process.env.ENTAKU_LIVE_MISSKEY_AVATAR==='1';
const app=startServer({vcChat,engine,misskey,misskeyStream:misskeyTransport?new MisskeyStream(misskey,misskeyTransport.dependencies):null,noteIntroduction,settingsStore,assets,port:31339,now:()=>performance.now()-start,
 misskeyAvatarFetch:liveAvatarProbe?fetch:(async(input:RequestInfo|URL)=>{
  const url=new URL(String(input));if(url.origin!=='https://otomad.site'||url.pathname!=='/proxy/avatar.webp'||url.searchParams.get('static')!=='1'||url.searchParams.get('avatar')!=='1'||url.searchParams.get('origin')!=='1')return new Response(null,{status:400});
  return new Response(new Uint8Array(png(64,64)),{headers:{'Content-Type':'image/png'}});
 }) as typeof fetch});

// Synthetic chat controller exists only in this E2E entry point, never in the app.
let controller:ReturnType<typeof Bun.serve>|undefined;
let misskeyController:ReturnType<typeof Bun.serve>|undefined;
let introductionController:ReturnType<typeof Bun.serve>|undefined;
let webBuildController:ReturnType<typeof Bun.serve>|undefined;
if(syntheticWebBuild){
 webBuildController=Bun.serve({hostname:'127.0.0.1',port:31343,maxRequestBodySize:1024,async fetch(request){
  if(request.method!=='POST')return new Response('',{status:405});
  const data=await request.json();
  if(data.path!=='/overlay'&&data.path!=='/dock')return new Response('',{status:422});
  staleWebPages.add(data.path);return Response.json({ok:true});
 }});
}
if(syntheticIntroductions){
 introductionController=Bun.serve({hostname:'127.0.0.1',port:31342,maxRequestBodySize:128*1024,async fetch(request){
  if(request.method==='GET')return Response.json({requests:introductionRequests,state:noteIntroduction!.snapshot()});
  if(request.method!=='POST')return new Response('',{status:405});
  const data=await request.json();
  if(data.action!=='seed'||typeof data.id!=='string')return Response.json({error:'FIXTURE_REQUEST_INVALID'},{status:422});
  introductionNotes.set(data.id,{note:data.note??{id:data.id,user:{id:'note-author',username:'creator',name:'映像実験室'},visibility:'public',cw:null,
   files:[],createdAt:'2026-11-28T00:00:00.000Z',text:data.text??'合成ノート'},delayMs:Math.max(0,Math.min(8000,Number(data.delayMs)||0)),status:data.status??200,headers:data.headers??{}});
  return Response.json({ok:true});
 }});
}
if(syntheticMisskey){
 misskeyController=Bun.serve({hostname:'127.0.0.1',port:31341,maxRequestBodySize:65536,async fetch(request){
  if(request.method==='GET'&&misskeyTransport)return Response.json({requests:misskeyTransport.requests});
  if(request.method!=='POST')return new Response('',{status:405});const data=await request.json();
  if(data.action==='history'&&misskeyTransport){misskeyTransport.notes=data.notes;return Response.json({ok:true});}
  if(data.action==='live-avatar-probe'&&liveAvatarProbe){
   // Explicit opt-in, read-only. Use the real API, normal moderation and feed,
   // then let the overlay fetch the same avatar route as production.
   const response=await fetch('https://otomad.site/api/notes/search-by-tag',{method:'POST',
    headers:{'Content-Type':'application/json',Accept:'application/json','User-Agent':'ENTAKU-Overlay avatar probe'},
    body:JSON.stringify({tag:DEFAULT_MISSKEY_SETTINGS.hashtag,limit:20}),redirect:'error',signal:AbortSignal.timeout(10000)});
   if(!response.ok){void response.body?.cancel().catch(()=>{});return Response.json({stage:'search',status:response.status},{status:502});}
   const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
   if(!reader)return Response.json({stage:'empty-body'},{status:502});
   try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>2*1024*1024)throw Error('PROBE_RESPONSE_TOO_LARGE');chunks.push(part.value);}}
   finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
   const notes:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(!Array.isArray(notes)||notes.length>20)return Response.json({stage:'invalid-notes'},{status:502});
   misskeyClock=Date.now()-1000;
   const settings={...misskey.settings,includeHome:true,lifetimeMs:0,maxCards:3};
   misskey.configure(settings);
   const candidates=notes.filter(note=>{const checked=moderateMisskeyNote(note,settings,misskeyClock,true);return checked.ok&&!!checked.avatarSource;});
   misskey.seedLatest(candidates,misskey.historyGeneration);
   const cards=misskey.snapshot().cards;
   // Do not print public note text, account IDs, image URLs or keys.
   return Response.json({stage:'seeded',searched:notes.length,eligible:candidates.length,cards:cards.length});
  }
  if(data.action==='seed'){
   const count=Math.min(100,Math.max(1,Number(data.count)||1));
   for(let i=0;i<count;i++){
    misskeyClock+=500;const id=String(++misskeyId);
    misskey.ingest({id,user:{id:'user'+id,username:'guest_'+id,avatarUrl:data.avatarUrl,name:['音楽と映像','Geometry Nodes','映像実験室','ENTAKUの視聴者'][i%4]},
     visibility:'public',createdAt:new Date(misskeyClock).toISOString(),cw:null,tags:[misskey.settings.hashtag],files:[],
     text:data.text??`#${misskey.settings.hashtag} ${['この瞬間の音と映像が好き。次の展開も楽しみ！','画面の奥に言葉が浮かんで、みんなで観ている感じがする。','今日の作品もすごい。細かいところまで見返したくなる。','色もリズムもぴったり。新しい表現にわくわくします。'][i%4]} ${id}`});
    misskey.tick();
   }
  }else if(data.action==='note'){misskey.ingest(data.note);misskeyClock+=250;misskey.tick();}
  else if(data.action==='delete')misskey.remove(String(data.id));
  else if(data.action==='edit')misskey.update(String(data.id),{text:data.text,cw:null});
  else if(data.action==='live')misskey.setConnection('live');
  else if(data.action==='disconnect'){misskey.clear();misskey.setConnection('reconnecting');}
  return Response.json({ok:true,state:misskey.snapshot()});
 }});
}
if(process.env.ENTAKU_E2E_CHAT==='1'){
 const listeners=new Set<(p:Record<string,unknown>)=>void>();
 const rpc={onEvent:(f:(p:Record<string,unknown>)=>void)=>{listeners.add(f);return()=>{listeners.delete(f);};},request:async(_cmd:string,_args:unknown,evt?:string)=>({evt})};
 await vcChat.start(rpc,{id:'200',name:'テストVC',type:2});
 controller=Bun.serve({hostname:'127.0.0.1',port:31340,maxRequestBodySize:65536,async fetch(request){
  if(request.method!=='POST')return new Response('',{status:405});const data=await request.json();
  if(data.action==='move')await vcChat.start(rpc,{id:data.channelId,name:'別のテストVC',type:2});
  else if(data.action==='disconnect')vcChat.disconnect();
  else for(const listener of listeners)listener(data);
  return Response.json({ok:true});
 }});
}
console.log('ENTAKU_E2E_READY');
const stop=()=>{void controller?.stop(true);void misskeyController?.stop(true);void introductionController?.stop(true);void webBuildController?.stop(true);void app.stop().then(()=>process.exit(0));};
process.on('SIGTERM',stop);process.on('SIGINT',stop);
