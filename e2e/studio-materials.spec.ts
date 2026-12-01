import {expect,test} from './fixtures.ts';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
let script='';test.beforeAll(()=>{execFileSync('bun',['build','tests/helpers/studio-material-probe.ts','--target=browser','--outfile=.work/studio-material-probe.js']);script=readFileSync('.work/studio-material-probe.js','utf8');});
async function open(page:any){const errors:string[]=[];page.on('console',(m:any)=>{if(m.type()==='error'||m.text().includes('QUALITY_EFFECTS_FAILED'))errors.push(m.text());});await page.route('**/material-probe',(r:any)=>r.fulfill({contentType:'text/html',body:'<canvas></canvas><script type="module" src="/static/material-probe.js"></script>'}));await page.route('**/static/material-probe.js',(r:any)=>r.fulfill({contentType:'text/javascript',body:script}));await page.goto('/material-probe');await page.waitForFunction(()=>!!(window as any).studioMaterialProbe);return errors;}
test('GLTFLoader unlit art retains color at low exposure with independent studio post and avatar exclusion',async({page})=>{
 const errors=await open(page);const result=await page.evaluate(async()=>{const p=(window as any).studioMaterialProbe;const material=await p.fixture();p.render(1);const a=p.pixel([0,0,0]);p.render(.00255);const b=p.pixel([0,0,0]),avatar=p.pixel([-1.7,0,.2]);p.render(.00255,{}, {saturation:0,excludeAvatars:true});const gray=p.pixel([0,0,0]),protectedAvatar=p.pixel([-1.7,0,.2]);p.render(.00255,{}, {enabled:false,saturation:2,contrast:1.4});const disabled=p.pixel([0,0,0]);p.render(.00255,{msaa:0,ao:'off',reflections:false,fxaa:false},{enabled:false});const direct=p.pixel([0,0,0]);return {a,b,gray,avatar,protectedAvatar,disabled,direct,material};});
 console.log('unlit RGB',result);expect(result.material).toEqual({type:true,alphaTest:0});expect(result.b).toEqual(result.a);expect(result.disabled).toEqual(result.a);expect(result.b[0]).toBeGreaterThan(200);expect(Math.abs(result.gray[0]-result.gray[1])).toBeLessThan(2);expect(result.protectedAvatar).toEqual(result.avatar);for(let i=0;i<3;i++)expect(Math.abs(result.direct[i]-result.b[i])).toBeLessThanOrEqual(2);expect(errors).toEqual([]);await page.screenshot({path:'.work/rc13-unlit.png'});
});
for(const mode of ['BLEND','MASK'] as const)test(`PCF respects ${mode} texture holes without changing visible transparency`,async({page})=>{
 const errors=await open(page);const result=await page.evaluate(mode=>{const p=(window as any).studioMaterialProbe;const original=p.shadow(mode);p.render(1,{shadows:'off'});const clear=p.pixel([-.5,0,0]),hole=p.pixel([-1.15,.65,0]);p.render(1,{shadows:'soft',shadowSize:1024,shadowLights:1});return {original,current:p.artState(),clear,hole,shadow:p.pixel([-.5,0,0]),litHole:p.pixel([-1.15,.65,0])};},mode);
 console.log(mode+' PCF',result);expect(result.shadow[0]).toBeLessThan(result.clear[0]-30);expect(Math.abs(result.litHole[0]-result.hole[0])).toBeLessThan(5);expect(result.current.alphaTest).toBe(result.original.alphaTest);expect(errors).toEqual([]);await page.screenshot({path:`.work/rc13-shadow-${mode}.png`});
});

for(const split of [false,true])test(`background studio artwork stays behind Misskey cards and depth-writing foreground still occludes in ${split?'split':'single'} views`,async({page})=>{
 const errors=await open(page);
 const result=await page.evaluate(async split=>{
  const p=(window as any).studioMaterialProbe,cases=[],foregroundBlend=[];
  for(const [mode,opacity] of [['BLEND',1],['BLEND',.5],['MASK',1],['OPAQUE',1]] as const){
   const material=await p.displayOrderFixture(mode,opacity),frames=[];
   for(const position of mode==='BLEND'?['behind']:['behind','front'])for(const exclude of [true,false])frames.push(p.displayOrderFrame(position,exclude,split));
   // BLEND has no depth writes. The renderer intentionally stages studio art
   // before display bodies; arbitrary foreground BLEND interleaving is an
   // existing limitation, recorded here rather than claimed as depth success.
   if(mode==='BLEND')for(const exclude of [true,false])foregroundBlend.push({opacity,frame:p.displayOrderFrame('front',exclude,split)});
   cases.push({mode,opacity,material,frames});
  }
  return {cases,foregroundBlend};
 },split);
 console.log('display order pixels',JSON.stringify({split,cases:result.cases}));
 console.log('foreground BLEND diagnostics (existing studio-before-display limitation)',JSON.stringify({split,frames:result.foregroundBlend}));
 // Keep the precise reported failure visible even when a later assertion fails.
 await page.evaluate(async split=>{const p=(window as any).studioMaterialProbe;await p.displayOrderFixture();p.displayOrderFrame('behind',false,split);},split);
 await page.locator('canvas').screenshot({path:`.work/studio-card-order-${split?'split':'single'}.png`});
 for(const sample of result.cases){
  expect(sample.material.card).toEqual({renderOrder:-1,depthWrite:false,transparent:true});expect(sample.material.allocated).toBe(1);
  expect(sample.material.art).toMatchObject({type:'MeshBasicMaterial',opacity:sample.opacity,transparent:sample.mode==='BLEND',depthWrite:sample.mode!=='BLEND',alphaTest:sample.mode==='MASK'?.5:0});
  for(const frame of sample.frames){
   expect(frame.report.qualityStatus).toBe('EFFECTS');expect(frame.cardOrder).toBe(-1);expect(frame.actual).toHaveLength(split?2:1);
   for(let panel=0;panel<frame.actual.length;panel++)for(const point of ['cover','hole'] as const){
    const actual=frame.actual[panel][point] as number[],reference=frame.reference[panel][point] as number[];
    const detail=`${sample.mode} alpha=${sample.opacity}, ${frame.position}, exclude=${frame.excludeAvatars}, panel=${panel}, ${point}`;
    for(let channel=0;channel<4;channel++)expect(Math.abs(actual[channel]!-reference[channel]!),detail).toBeLessThanOrEqual(2);
   }
  }
 }
 expect(errors).toEqual([]);
});

test('direct rendering keeps background BLEND art behind Misskey cards without changing card recency or material flags',async({page})=>{
 const errors=await open(page);
 const result=await page.evaluate(async()=>{
  const p=(window as any).studioMaterialProbe,cases=[];
  for(const opacity of [1,.5]){
   const material=await p.displayOrderFixture('BLEND',opacity);
   cases.push({material,frames:[true,false].map(exclude=>p.displayOrderFrame('behind',exclude,false,false))});
  }
  return cases;
 });
 console.log('direct background BLEND pixels',JSON.stringify(result));
 for(const sample of result){
  expect(sample.material.card).toEqual({renderOrder:-1,depthWrite:false,transparent:true});expect(sample.material.art).toMatchObject({transparent:true,depthWrite:false,alphaTest:0});
  for(const frame of sample.frames){
   expect(frame.report.qualityStatus).toBe('DIRECT');expect(frame.cardOrder).toBe(-1);
   for(const point of ['cover','hole'])for(let channel=0;channel<4;channel++)expect(Math.abs(frame.actual[0][point][channel]-frame.reference[0][point][channel])).toBeLessThanOrEqual(2);
  }
 }
 expect(errors).toEqual([]);
});
