import { copyFile, chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type {AppSnapshot} from '../src/contracts/domain.ts';
import {rgbaPng,silhouetteWebps} from '../tests/helpers/image-silhouette.ts';
import {Database} from 'bun:sqlite';
const directory=await mkdtemp(join(tmpdir(),'entaku-standalone-'));
const executable=join(directory,process.platform==='win32'?'ENTAKU-Overlay.exe':'entaku-overlay');
const env={...process.env,PATH:''}; // No Bun, Node, package manager or browser is on the child PATH.
let server:ReturnType<typeof Bun.spawn>|null=null;
async function run(args:string[]):Promise<string>{
  const child=Bun.spawn([executable,...args],{cwd:directory,env,stdout:'pipe',stderr:'ignore'});
  const timeout=setTimeout(()=>child.kill(),10000);
  try{const out=await new Response(child.stdout).text();const code=await child.exited;if(code!==0)throw new Error('COMPILED_COMMAND_FAILED');return out;}
  finally{clearTimeout(timeout);child.kill();await child.exited;}
}
async function snapshot(origin:string):Promise<AppSnapshot>{
  const LocalWebSocket=WebSocket as unknown as {new(url:string,options:{headers:Record<string,string>}):WebSocket};
  const socket=new LocalWebSocket(origin.replace('http:','ws:')+'/ws',{headers:{Origin:origin}});
  try{return await new Promise<AppSnapshot>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('COMPILED_STATE_TIMEOUT')),5000);
    socket.onerror=()=>{clearTimeout(timer);reject(new Error('COMPILED_STATE_FAILED'));};
    socket.onclose=()=>{clearTimeout(timer);reject(new Error('COMPILED_STATE_CLOSED'));};
    socket.onmessage=event=>{const packet=JSON.parse(String(event.data));if(packet.type==='snapshot'){clearTimeout(timer);resolve(packet.state);}};
  });}finally{socket.onmessage=socket.onclose=socket.onerror=null;socket.close();}
}
async function persistentStartup():Promise<string>{
  const child=Bun.spawn([executable,'--demo','--port','0'],{cwd:directory,env,stdout:'pipe',stderr:'ignore'});server=child;
  const timer=setTimeout(()=>child.kill(),15000),reader=child.stdout.getReader();let text='';
  try{
    for(;;){
      const {value,done}=await reader.read();if(done)throw new Error('COMPILED_PERSISTENT_START_FAILED');
      text+=new TextDecoder().decode(value);const origin=/Overlay: (http:\/\/127\.0\.0\.1:\d+)\/overlay(?:\s|$)/.exec(text)?.[1];
      if(origin)return origin;
    }
  }finally{clearTimeout(timer);reader.releaseLock();}
}
try{
  await copyFile(resolve(process.platform==='win32'?'dist/ENTAKU-Overlay.exe':'dist/entaku-overlay'),executable);
  if(process.platform!=='win32')await chmod(executable,0o755);
  if(!(await run(['--help'])).includes('ENTAKU'))throw new Error('COMPILED_HELP_FAILED');
  const doctor=JSON.parse(await run(['--doctor']));
  if(doctor.compiled!==true||doctor.platform!==process.platform||doctor.authorization!=='not-attempted')throw new Error('COMPILED_DOCTOR_FAILED');
  const child=Bun.spawn([executable,'--demo','--safe-mode','--port','0'],{cwd:directory,env,stdout:'pipe',stderr:'ignore'});server=child;
  const timer=setTimeout(()=>child.kill(),15000);
  const reader=child.stdout.getReader();let text='';
  try{
    for(;;){const {value,done}=await reader.read();if(done)throw new Error('COMPILED_SERVER_EXITED');text+=new TextDecoder().decode(value);if(/Dock:/.test(text))break;}
    const origin=/Overlay: (http:\/\/127\.0\.0\.1:\d+)\/overlay(?:\s|$)/.exec(text)?.[1];if(!origin||text.includes('#key='))throw new Error('COMPILED_SERVER_URL_INVALID');
    const health=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(5000)});
    const overlay=await fetch(origin+'/overlay',{signal:AbortSignal.timeout(5000)});
    const dock=await fetch(origin+'/dock',{signal:AbortSignal.timeout(5000)});
    const bundle=await fetch(origin+'/static/overlay.js',{signal:AbortSignal.timeout(5000)});
    if(!health.ok||!overlay.ok||!dock.ok||!bundle.ok||(await bundle.text()).length<100000)throw new Error('EMBEDDED_WEB_ASSETS_MISSING');
    for(const path of ['/static/avatar-field.js','/static/decoders/draco/draco_decoder.wasm','/static/decoders/basis/basis_transcoder.wasm']){
      const response=await fetch(origin+path,{signal:AbortSignal.timeout(5000)}),bytes=new Uint8Array(await response.arrayBuffer());
      if(!response.ok||bytes.length<100)throw new Error('EMBEDDED_DECODER_MISSING');
      if(path.endsWith('.wasm')&&(bytes[0]!==0||bytes[1]!==97||bytes[2]!==115||bytes[3]!==109))throw new Error('EMBEDDED_WASM_INVALID');
    }
    // The copied executable must carry the image decoder itself: no package
    // directory, native codec, worker script or external WASM may be needed.
    for(const bytes of [rgbaPng(8,8,(x,y)=>x>=2&&x<6&&y>=1&&y<7?255:0),...silhouetteWebps]){
      const response=await fetch(origin+'/api/assets',{method:'POST',signal:AbortSignal.timeout(5000),
        headers:{Origin:origin,'Content-Type':bytes[0]===137?'image/png':'image/webp'},body:new Uint8Array(bytes)});
      const info=await response.json();
      if(response.status!==201||JSON.stringify(info.alphaBounds)!==JSON.stringify([.25,.125,.5,.75]))throw new Error('COMPILED_IMAGE_SILHOUETTE_FAILED');
    }
    // Consume HTTP bodies before stopping the child; no fetch stream is left open.
    await health.arrayBuffer();await overlay.arrayBuffer();await dock.arrayBuffer();
    if(await Bun.file(join(directory,'data','access-keys.json')).exists())throw new Error('OBSOLETE_ACCESS_KEYS_CREATED');
  }finally{clearTimeout(timer);reader.releaseLock();child.kill();await child.exited;server=null;}
  if(await Bun.file(join(directory,'data','settings.sqlite')).exists())throw new Error('SAFE_MODE_WROTE_SETTINGS');
  // Exercise bundled bun:sqlite with PATH empty, including initial publication
  // and restart. The safe-mode HTTP smoke alone would never open the database.
  let sessionId='';
  for(let attempt=0;attempt<2;attempt++){
    const origin=await persistentStartup(),state=await snapshot(origin);
    if(attempt===0){
      sessionId=state.session.sessionId;
      const scene={...state.studio,post:{...state.studio.post,speechGlowScale:6}};
      const response=await fetch(origin+'/api/commands',{method:'POST',signal:AbortSignal.timeout(5000),
        headers:{Origin:origin,'Content-Type':'application/json'},
        body:JSON.stringify({type:'studio-set',scene,expectedRevision:state.revision,requestId:'standalone-persistence'})});
      if(!response.ok)throw new Error('COMPILED_SETTINGS_WRITE_FAILED');await response.arrayBuffer();
      const imported=await fetch(origin+'/api/assets',{method:'POST',signal:AbortSignal.timeout(5000),headers:{Origin:origin,'Content-Type':'image/png'},
        body:new Uint8Array(rgbaPng(16,32,(x,y)=>x>=4&&x<12&&y>=4&&y<28?255:0))});
      if(imported.status!==201)throw new Error('COMPILED_IMAGE_IMPORT_FAILED');
      const image=await imported.json(),current=await snapshot(origin);
      const assigned=await fetch(origin+'/api/commands',{method:'POST',signal:AbortSignal.timeout(5000),headers:{Origin:origin,'Content-Type':'application/json'},
        body:JSON.stringify({type:'avatar-set',profile:{userId:current.participants[0]!.userId,assetId:image.assetId,faceRect:[.25,.125,.5,.25],scale:1,offsetX:0,offsetY:0},
          expectedRevision:current.revision,requestId:'standalone-image-persistence'})});
      if(!assigned.ok)throw new Error('COMPILED_IMAGE_ASSIGN_FAILED');await assigned.arrayBuffer();
    }else{
      if(state.studio.post?.speechGlowScale!==6||state.session.sessionId!==sessionId)throw new Error('COMPILED_SETTINGS_RESTART_FAILED');
      const profile=state.avatarProfiles[0];
      if(!profile||profile.kind==='mesh'||profile.kind==='gaussian'||JSON.stringify(profile.image.alphaBounds)!==JSON.stringify([.25,.125,.5,.75]))throw new Error('COMPILED_SILHOUETTE_MIGRATION_FAILED');
    }
    const running=server!;running.kill();await running.exited;server=null;
    if(attempt===0){
      // Model a schema-1 profile saved before silhouettes existed. The next
      // startup must hydrate it from the copied asset and preserve the session.
      const db=new Database(join(directory,'data','settings.sqlite'));
      try{
        const row=db.query<{document:string},[]>('SELECT document FROM settings WHERE id=1').get()!;
        const saved=JSON.parse(row.document);delete saved.avatarProfiles[0].image.alphaBounds;
        db.query('UPDATE settings SET document=? WHERE id=1').run(JSON.stringify(saved));
      }finally{db.close();}
    }
  }
  if(!await Bun.file(join(directory,'data','settings.sqlite')).exists())throw new Error('COMPILED_DATABASE_MISSING');
}finally{
  if(server){server.kill();await server.exited;}
  // Windows may retain executable/directory handles briefly after process exit.
  // Retry only the documented transient rm errors; never hide a persistent failure.
  await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
console.log(`Standalone smoke passed: ${process.platform}, PATH empty, copied executable only, HTTP + embedded assets + PNG/WebP silhouettes + SQLite settings/session restart, temporary directory removed, no Discord authorization.`);
