import {mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {resolve} from 'node:path';

const path=resolve('.generated/web-assets.json');
const previous=await readFile(path).catch(error=>{
  if((error as NodeJS.ErrnoException).code==='ENOENT')return null;
  throw error;
});
const stale=JSON.stringify({'/dock':{body:'<input id="misskey-lifetime" min="5">',type:'text/html'}});
await mkdir('.generated',{recursive:true});
let child:ReturnType<typeof Bun.spawn>|undefined;
try{
  // Simulate a checkout updated without regenerating the previous build.
  await writeFile(path,stale);
  const args=['run','scripts/start-source.ts','--demo','--no-open','--safe-mode','--port','0'];
  const server=Bun.spawn([process.execPath,...args],{stdout:'pipe',stderr:'inherit'});
  child=server;
  const timer=setTimeout(()=>server.kill(),30_000),reader=server.stdout.getReader();
  try{
    let output='';
    for(;;){
      const {value,done}=await reader.read();
      if(done)throw new Error('SOURCE_STARTUP_FAILED');
      output+=new TextDecoder().decode(value);
      const origin=/Overlay: (http:\/\/127\.0\.0\.1:\d+)\/overlay(?:\s|$)/.exec(output)?.[1];
      if(!origin)continue;
      const dock=await fetch(origin+'/dock',{signal:AbortSignal.timeout(5000)});
      const html=await dock.text();
      if(!dock.ok||!/<input\b[^>]*\bid="misskey-lifetime"[^>]*\bmin="0"/.test(html)||!html.includes('misskey-lifetime-help'))
        throw new Error('SOURCE_DOCK_STALE');
      const js=await fetch(origin+'/static/dock.js',{signal:AbortSignal.timeout(5000)});
      if(!js.ok||(await js.text()).length<1000)throw new Error('SOURCE_DOCK_SCRIPT_MISSING');
      const before=await (await fetch(origin+'/api/misskey/settings',{signal:AbortSignal.timeout(5000)})).json() as {generation:number;settings:Record<string,unknown>};
      const response=await fetch(origin+'/api/misskey/settings',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
        body:JSON.stringify({generation:before.generation,settings:{...before.settings,lifetimeMs:0}}),signal:AbortSignal.timeout(5000)});
      const saved=await response.json() as {settings?:{lifetimeMs?:number}};
      if(!response.ok||saved.settings?.lifetimeMs!==0)throw new Error('SOURCE_ZERO_LIFETIME_REJECTED');
      if(await readFile(path,'utf8')!==stale)throw new Error('SOURCE_STALE_ARTIFACT_MODIFIED');
      break;
    }
  }finally{clearTimeout(timer);reader.releaseLock();}
}finally{
  if(child){child.kill();await child.exited;}
  if(previous===null)await rm(path,{force:true});else await writeFile(path,previous);
}
console.log('Source startup smoke passed: ignored stale generated Dock, served current min=0, saved zero lifetime.');
