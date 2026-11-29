import {expect,test,type Page} from './fixtures.ts';
import {personAction} from './controls.ts';
import {gaussianFixture} from '../tests/helpers/gaussian.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import type {AppSnapshot} from '../src/contracts/domain.ts';
import type {StoredGaussianAsset} from '../src/assets/gaussian-store.ts';
import {DEFAULT_EXPOSURE} from '../src/studio/exposure.ts';

async function snapshot(page:Page):Promise<AppSnapshot>{
 return page.evaluate(()=>new Promise<any>((resolve,reject)=>{
  const ws=new WebSocket('ws://'+location.host+'/ws'),timer=setTimeout(()=>{ws.close();reject(new Error('SNAPSHOT_TIMEOUT'));},10000);
  ws.onmessage=event=>{const m=JSON.parse(String(event.data));if(m.type==='snapshot'){clearTimeout(timer);ws.close();resolve(m.state);}};
 }));
}
async function command(page:Page,value:Record<string,unknown>){
 const state=await snapshot(page);
 const response=await page.evaluate(async({value,revision})=>{
  const r=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...value,expectedRevision:revision,requestId:crypto.randomUUID()})});
  return {status:r.status,body:await r.text()};
 },{value,revision:state.revision});expect(response.status,response.body).toBe(200);
}
async function importAsset(page:Page,index:number,proxy=true):Promise<StoredGaussianAsset>{
 return page.evaluate(async bytes=>{
  const form=new FormData();form.set('archive',new File([new Uint8Array(bytes)],'resource-fixture.entaku.zip',{type:'application/zip'}));
  const r=await fetch('/api/gaussian-assets/import',{method:'POST',body:form});if(!r.ok)throw new Error(await r.text());return r.json();
 },Array.from(gaussianFixture(index,{proxy}).archive));
}
const profile=(asset:StoredGaussianAsset,userId:string)=>({kind:'gaussian',userId,assetId:asset.assetId,manifest:asset.manifest,scale:1,offsetX:0,offsetY:0,offsetZ:0,yawRad:0});
const diagnostics=(page:Page)=>page.evaluate(()=>(window as any).entakuGaussianDiagnostics());
const resources=(page:Page)=>page.evaluate(()=>(window as any).entakuResourceProbe());
async function ready(page:Page,instances:number,splatCount?:number,viewCount=1,timeout=60000){
 await page.bringToFront();
 await expect.poll(async()=>{
  const d=await diagnostics(page),active=d.views.filter((v:any)=>v.active);
  return d.instances===instances&&d.assets.length===(instances?1:0)&&d.assets.every((a:any)=>a.phase==='ready'&&(splatCount===undefined||a.inputSplats===splatCount))&&
   !d.renderFailed&&(instances?d.activeViewCount===viewCount&&active.length===viewCount&&active.every((v:any)=>v.ready&&v.selectedSplats>0):d.views.length===0);
 },{timeout,intervals:[100,250,500]}).toBe(true);
 // Sample after several completed frames, rather than while a retired sorter
 // or a WebGL context-loss event is still being cleaned up.
 await page.evaluate(async()=>{for(let i=0;i<6;i++)await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));});
}

for(const withProxy of [true,false])test(`repeated ${withProxy?'proxy':'native'} shared assets and editor lifetimes release workers, textures and framebuffers`,async({page,context})=>{
 test.setTimeout(240000);
 await context.addInitScript(()=>{
  // Count browser resource lifecycle through public APIs only. A context loss
  // releases its outstanding GPU handles even when no delete call is needed.
  const NativeWorker=window.Worker,workers=new Set<Worker>();let createdWorkers=0,terminatedWorkers=0,lostContexts=0;
  class CountedWorker extends NativeWorker{
   constructor(url:string|URL,options?:WorkerOptions){super(url,options);workers.add(this);createdWorkers++;}
   override terminate(){if(workers.delete(this))terminatedWorkers++;super.terminate();}
  }
  window.Worker=CountedWorker;
  const textures=new Set<WebGLTexture>(),framebuffers=new Set<WebGLFramebuffer>();
  let createdTextures=0,deletedTextures=0,createdFramebuffers=0,deletedFramebuffers=0;
  type State={textures:Set<WebGLTexture>;framebuffers:Set<WebGLFramebuffer>};
  const states=new WeakMap<WebGLRenderingContext|WebGL2RenderingContext,State>();
  function state(gl:WebGLRenderingContext|WebGL2RenderingContext){
   let s=states.get(gl);if(s)return s;
   s={textures:new Set(),framebuffers:new Set()};states.set(gl,s);const own=s;
   gl.canvas.addEventListener('webglcontextlost',()=>{
    lostContexts++;for(const t of own.textures)textures.delete(t);for(const f of own.framebuffers)framebuffers.delete(f);own.textures.clear();own.framebuffers.clear();
   });return s;
  }
  for(const prototype of [WebGLRenderingContext.prototype,WebGL2RenderingContext.prototype]){
   const makeTexture=prototype.createTexture,dropTexture=prototype.deleteTexture,makeFramebuffer=prototype.createFramebuffer,dropFramebuffer=prototype.deleteFramebuffer;
   prototype.createTexture=function(){const t=makeTexture.call(this);if(t){state(this).textures.add(t);textures.add(t);createdTextures++;}return t;};
   prototype.deleteTexture=function(t){if(t){state(this).textures.delete(t);if(textures.delete(t))deletedTextures++;}return dropTexture.call(this,t);};
   prototype.createFramebuffer=function(){const f=makeFramebuffer.call(this);if(f){state(this).framebuffers.add(f);framebuffers.add(f);createdFramebuffers++;}return f;};
   prototype.deleteFramebuffer=function(f){if(f){state(this).framebuffers.delete(f);if(framebuffers.delete(f))deletedFramebuffers++;}return dropFramebuffer.call(this,f);};
  }
  (window as any).entakuResourceProbe=()=>({workers:{created:createdWorkers,terminated:terminatedWorkers,live:workers.size},textures:{created:createdTextures,deleted:deletedTextures,live:textures.size},framebuffers:{created:createdFramebuffers,deleted:deletedFramebuffers,live:framebuffers.size},lostContexts});
 });
 const errors:string[]=[];
 const watch=(p:Page,label:string)=>{p.on('pageerror',e=>errors.push(label+': '+e.message));p.on('console',m=>{if(m.type()==='error'||m.text().includes('QUALITY_EFFECTS_FAILED'))errors.push(label+': '+m.text());});};
 watch(page,'dock');await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 const state=await snapshot(page);
 await command(page,{type:'studio-set',scene:{...state.studio,quality:{...state.studio.quality,shadows:withProxy?'off':'soft',shadowLights:1,ao:'off',reflections:!withProxy,gi:'off',msaa:0,fxaa:false},post:{...state.studio.post,enabled:false},exposure:{...DEFAULT_EXPOSURE,...state.studio.exposure,mode:'manual',manualExposure:1}}});
 const a=await importAsset(page,0,withProxy),b=await importAsset(page,1,withProxy);
 const overlay=await context.newPage();watch(overlay,'overlay');await overlay.setViewportSize({width:640,height:360});await overlay.goto('/overlay');
 await expect(overlay.locator('#scene')).toHaveAttribute('data-gaussian-instances','0');
 let sourceRequests=0;overlay.on('request',r=>{if(r.url().includes(`/api/gaussian-assets/${a.assetId}/file?`))sourceRequests++;});
 const initial={dock:await resources(page),overlay:await resources(overlay)},cycles:any[]=[];
 // Keep both variants and retain evidence even if a later assertion fails.
 const evidencePath='.work/gaussian/resource-lifetimes-'+(withProxy?'proxy':'native')+'.json';
 mkdirSync('.work/gaussian',{recursive:true});
 const saveEvidence=()=>writeFileSync(evidencePath,JSON.stringify({initial,cycles,measurement:'Public Worker lifecycle + WebGL handle counts + Three renderer.info; not GPU memory bytes'},null,2));
 saveEvidence();
 for(let cycle=0;cycle<3;cycle++){
  await command(page,{type:'avatar-set',profile:profile(a,'101')});await command(page,{type:'avatar-set',profile:profile(a,'102')});await ready(overlay,2,a.splatCount);
  const shared=await diagnostics(overlay),requestsBefore=sourceRequests;expect(shared.assets[0].references).toBe(2);if(!withProxy)expect(shared.nativeSurfaces.instances).toBe(2);
  // Exercise the production director and render path, including its two panel
  // targets. This pair is nonadjacent in the demo layout, so dialogue uses SPLIT.
  for(const userId of ['101','102'])await command(page,{type:'demo-speaking',userId,active:true});
  await command(page,{type:'mode',mode:'AUTO'});
  await expect(overlay.locator('#scene')).toHaveAttribute('data-split-count','2',{timeout:30000});
  // A native selection can exist while preparation still hides the draw node.
  // Warm both completed views and their first color/halo draws before comparing
  // resource counts; a cold selection omits lazily allocated render targets.
  await ready(overlay,2,a.splatCount,2,30000);
  const splitDiagnostics=await diagnostics(overlay),splitResources=await resources(overlay);
  expect(splitDiagnostics.views.length).toBeLessThanOrEqual(3);
  await command(page,{type:'single',userId:'101'});
  await command(page,{type:'mode',mode:'HOLD'});
  for(const userId of ['101','102'])await command(page,{type:'demo-speaking',userId,active:false});
  await expect(overlay.locator('#scene')).toHaveAttribute('data-split-count','1');await ready(overlay,2,a.splatCount);
  const singleDiagnostics=await diagnostics(overlay),singleResources=await resources(overlay);
  expect(singleDiagnostics.activeViewCount).toBe(1);expect(singleDiagnostics.views.filter((v:any)=>v.active)).toHaveLength(1);
  expect(singleDiagnostics.views.length).toBeLessThanOrEqual(3);
  expect(singleDiagnostics.assets[0].loadMs).toBe(shared.assets[0].loadMs);
  expect(singleDiagnostics.assets[0].decodeAndLodMs).toBe(shared.assets[0].decodeAndLodMs);expect(sourceRequests).toBe(requestsBefore);
  await command(page,{type:'avatar-reset',userId:'101'});await ready(overlay,1,a.splatCount);
  const survivor=await diagnostics(overlay);expect(survivor.assets[0].references).toBe(1);
  expect(survivor.assets[0].loadMs).toBe(shared.assets[0].loadMs);expect(survivor.assets[0].decodeAndLodMs).toBe(shared.assets[0].decodeAndLodMs);expect(sourceRequests).toBe(requestsBefore);
  // A different asset replaces the surviving instance; repeated swaps must
  // retire the old source instead of appending another cache entry each time.
  await command(page,{type:'avatar-set',profile:profile(b,'102')});await ready(overlay,1,b.splatCount);
  const swapped=await diagnostics(overlay);expect(swapped.assets).toHaveLength(1);expect(swapped.assets[0].references).toBe(1);
  await page.bringToFront();await personAction(page,page.locator('.person[data-user-id="102"]'),'アバターを調整');
  await expect(page.locator('#gaussian-status')).toHaveAttribute('data-phase','ready',{timeout:60000});await expect(page.locator('#avatar-apply')).toBeEnabled();
  // A second character in the same editor forces preview asset replacement too.
  await page.locator('#gaussian-assets').selectOption(a.assetId);await expect(page.locator('#gaussian-assets')).toHaveValue(a.assetId);
  await expect(page.locator('#gaussian-status')).toHaveAttribute('data-phase','ready',{timeout:60000});
  // Ready means decoding finished. Wait for the view's sorter/LoD workers too,
  // so closing before its first draw cannot accidentally test only the pool.
  await expect.poll(async()=>(await resources(page)).workers.live,{timeout:15000}).toBeGreaterThan(1);
  const editorOpen=await resources(page);await page.locator('#avatar-cancel').click();await expect(page.locator('#avatar-editor')).not.toBeVisible();
  await expect.poll(async()=>(await resources(page)).textures.live,{timeout:15000}).toBeLessThanOrEqual(initial.dock.textures.live);
  await expect.poll(async()=>(await resources(page)).framebuffers.live,{timeout:15000}).toBeLessThanOrEqual(initial.dock.framebuffers.live);
  await expect.poll(async()=>(await resources(page)).workers.live,{timeout:15000}).toBeLessThan(editorOpen.workers.live);
  const editorClosed=await resources(page);
  expect(editorClosed.workers.live).toBeLessThan(editorOpen.workers.live);
  await command(page,{type:'avatar-reset',userId:'102'});await ready(overlay,0);
  const cleared=await diagnostics(overlay),overlayResources=await resources(overlay);
  expect(cleared.instances).toBe(0);expect(cleared.assets).toEqual([]);expect(cleared.views).toEqual([]);expect(cleared.nativeSurfaces.instances).toBe(0);
  cycles.push({cycle,shared,splitDiagnostics,splitResources,singleDiagnostics,singleResources,survivor,swapped,editorOpen,editorClosed,cleared,overlayResources});
  saveEvidence();
  if(cycle>0){
   const warm=cycles[0];
   for(const [current,first] of [[splitResources,warm.splitResources],[singleResources,warm.singleResources]]){
    expect(current.workers.live).toBeLessThanOrEqual(first.workers.live);
    expect(current.textures.live).toBeLessThanOrEqual(first.textures.live+2);
    expect(current.framebuffers.live).toBeLessThanOrEqual(first.framebuffers.live+1);
   }
   // Spark retains a bounded decoder-worker pool; compare with a warmed, empty
   // runtime, not an unsupported claim that every shared worker must be zero.
   expect(editorClosed.workers.live).toBeLessThanOrEqual(warm.editorClosed.workers.live);
   expect(overlayResources.workers.live).toBeLessThanOrEqual(warm.overlayResources.workers.live);
   expect(overlayResources.textures.live).toBeLessThanOrEqual(warm.overlayResources.textures.live+2);
   expect(overlayResources.framebuffers.live).toBeLessThanOrEqual(warm.overlayResources.framebuffers.live+1);
   expect(cleared.rendererMemory.textures).toBeLessThanOrEqual(warm.cleared.rendererMemory.textures+2);
   expect(cleared.rendererMemory.geometries).toBeLessThanOrEqual(warm.cleared.rendererMemory.geometries+2);
   expect(cleared.rendererMemory.programs).toBeLessThanOrEqual(warm.cleared.rendererMemory.programs+2);
  }
 }
 saveEvidence();
 expect(errors).toEqual([]);
});
