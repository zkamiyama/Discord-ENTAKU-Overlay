import {expect,test,type Page} from './fixtures.ts';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
let source='';
test.beforeAll(()=>{
 mkdirSync('.work/mesh-speech',{recursive:true});
 execFileSync('bun',['build','tests/helpers/mesh-speech-probe.ts','--target=browser','--outfile=.work/mesh-speech/probe.js']);
 source=readFileSync('.work/mesh-speech/probe.js','utf8');
});
async function setup(page:Page){
 const errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'||m.text().includes('QUALITY_EFFECTS_FAILED'))errors.push(m.text());});
 await page.route('**/mesh-speech-probe',r=>r.fulfill({contentType:'text/html',body:'<body style="margin:0"><canvas></canvas><script type="module" src="/static/mesh-speech-probe.js"></script>'}));
 await page.route('**/static/mesh-speech-probe.js',r=>r.fulfill({contentType:'text/javascript',body:source}));
 await page.goto('/mesh-speech-probe');
 await page.waitForFunction(()=>!!(window as any).meshSpeechProbe,{timeout:60000});
 return errors;
}
test('3D mesh avatar shows a speaking rim with scene occlusion, scale and speech-stop restoration',async({page})=>{
 test.setTimeout(120000);const errors=await setup(page);
 const data=await page.evaluate(async()=>{
  const p=(window as any).meshSpeechProbe;
  await p.settle({strength:0});p.save('off');p.saveCoverage('body');
  const enabled=await p.settle({strength:1,scale:4});p.save('on');
  const active=p.compare('off','on');
  const body=p.compareCoverage('off','on','body');
  const scaled=await p.settle({strength:1,scale:8});p.save('wide');
  const width=p.compare('on','wide');
  await p.settle({strength:0});p.save('stop');
  const stopped=p.compare('off','stop');
  await p.settle({strength:0,blocker:true});p.save('blockedOff');p.saveCoverage('occluders','occluders');
  await p.settle({strength:1,blocker:true});p.save('blockedOn');
  const blocked=p.compare('blockedOff','blockedOn');
  const occlusion=p.compareCoverage('blockedOff','blockedOn','occluders');
  await p.settle({strength:0,opacity:.35});p.save('fadedOff');p.saveCoverage('fadedBody');
  await p.settle({strength:1,opacity:.35});p.save('fadedOn');
  const faded=p.compareCoverage('fadedOff','fadedOn','fadedBody');
  await p.settle({strength:0,image:true});p.save('imageOff');p.saveCoverage('imageBody','image');
  await p.settle({strength:1,image:true});p.save('imageOn');
  const image=p.compareCoverage('imageOff','imageOn','imageBody');
  return {enabled,scaled,active,width,stopped,blocked,body,occlusion,faded,image};
 });
 await page.locator('canvas').screenshot({path:'.work/mesh-speech/image-cutout.png',omitBackground:true});
 writeFileSync('.work/mesh-speech/results.json',JSON.stringify(data,null,2));
 expect(data.enabled.active).toBe(true);
 expect(data.enabled.error).toBe(0);
 expect(data.active.changed).toBeGreaterThan(100);
 expect(data.active.green).toBeGreaterThan(1000);
 expect(data.width.changed).toBeGreaterThan(50);
 expect(data.stopped.max).toBeLessThanOrEqual(2);
 expect(data.blocked.changed).toBeGreaterThan(50);
 for(const covered of [data.body,data.occlusion,data.faded,data.image]){
  expect(covered.covered,JSON.stringify(covered)).toBeGreaterThan(1000);
  expect(covered.interiorChanged,JSON.stringify(covered)).toBe(0);
  expect(covered.maxInteriorDelta,JSON.stringify(covered)).toBeLessThanOrEqual(2);
 }
 expect(data.body.exteriorChanged).toBeGreaterThan(100);
 expect(data.faded.exteriorChanged).toBeGreaterThan(100);
 expect(data.image.exteriorChanged).toBeGreaterThan(100);
 expect(errors).toEqual([]);
});
test('3D mesh avatar glow follows SPLIT render resolution, cameras and post quality',async({page})=>{
 test.setTimeout(120000);const errors=await setup(page);
 const result=await page.evaluate(async()=>{
  const p=(window as any).meshSpeechProbe;
  const a=await p.settle({split:true,width:640,height:360,strength:1,scale:4});
  const b=await p.settle({split:true,width:1000,height:540,distance:2.5,strength:1,scale:8});
  const c=await p.settle({width:800,height:450,strength:1,scale:4,post:true});
  await p.settle({split:true,width:641,strength:0});p.save('splitOff');p.saveCoverage('splitBody');
  await p.settle({split:true,width:641,strength:1});p.save('splitOn');
  const interior=p.compareCoverage('splitOff','splitOn','splitBody');
  const splitPng=document.querySelector('canvas')!.toDataURL();
  await p.settle({width:800,height:450,post:true,strength:0});p.save('postOff');p.saveCoverage('postBody');
  await p.settle({width:800,height:450,post:true,strength:1});p.save('postOn');
  const postInterior=p.compareCoverage('postOff','postOn','postBody'),postPng=document.querySelector('canvas')!.toDataURL();
  const allPost={width:800,height:450,post:true,postOverrides:{excludeAvatars:false,bloom:true,bloomThreshold:.15,bloomStrength:.5,bloomRadius:.4,dof:true,focusMode:'manual',focusDistance:2,focusRange:.05,aperture:.015,maxBlur:6}};
  await p.settle({...allPost,strength:0});p.save('allPostOff');p.saveCoverage('allPostBody');p.saveCoverage('nativePostBody','body',true);
  const allPostState=await p.settle({...allPost,strength:1});p.save('allPostOn');
  const allPostNative=p.compareCoverage('allPostOff','allPostOn','nativePostBody'),allPostFiltered=p.compareCoverage('allPostOff','allPostOn','allPostBody'),allPostPng=document.querySelector('canvas')!.toDataURL();
  await p.settle({...allPost,split:true,width:641,strength:0});p.save('allPostSplitOff');p.saveCoverage('nativePostSplitBody','body',true);
  const allPostSplitState=await p.settle({...allPost,split:true,width:641,strength:1});p.save('allPostSplitOn');
  return {a,b,c,allPostState,allPostSplitState,changed:p.compare('splitOff','splitOn'),interior,postInterior,allPostNative,allPostFiltered,allPostSplitNative:p.compareCoverage('allPostSplitOff','allPostSplitOn','nativePostSplitBody'),splitPng,postPng,allPostPng,allPostSplitPng:document.querySelector('canvas')!.toDataURL()};
 });
 const {splitPng,postPng,allPostPng,allPostSplitPng,...measurements}=result;
 writeFileSync('.work/mesh-speech/split.png',Buffer.from(splitPng.split(',')[1]!,'base64'));
 writeFileSync('.work/mesh-speech/post.png',Buffer.from(postPng.split(',')[1]!,'base64'));
 writeFileSync('.work/mesh-speech/all-post.png',Buffer.from(allPostPng.split(',')[1]!,'base64'));
 writeFileSync('.work/mesh-speech/all-post-split.png',Buffer.from(allPostSplitPng.split(',')[1]!,'base64'));
 writeFileSync('.work/mesh-speech/views.json',JSON.stringify(measurements,null,2));
 expect(result.changed.changed).toBeGreaterThan(50);
 for(const interior of [result.interior,result.postInterior,result.allPostNative,result.allPostSplitNative]){
  expect(interior.covered).toBeGreaterThan(1000);
  expect(interior.interiorChanged,JSON.stringify(interior)).toBe(0);
  expect(interior.maxInteriorDelta,JSON.stringify(interior)).toBeLessThanOrEqual(2);
  expect(interior.exteriorChanged).toBeGreaterThan(50);
 }
 for(const status of [result.a,result.b,result.c,result.allPostState,result.allPostSplitState])expect(status.error).toBe(0);
 expect(errors).toEqual([]);
});
