import {expect,test} from './fixtures.ts';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';

let source='',worker='';
test.beforeAll(()=>{
 mkdirSync('.work/avatar-speech-cutout',{recursive:true});
 execFileSync('bun',['build','tests/helpers/avatar-speech-cutout-probe.ts','--target=browser','--outfile=.work/avatar-speech-cutout/probe.js']);
 execFileSync('bun',['build','src/web/workers/alpha-field.ts','--target=browser','--outfile=.work/avatar-speech-cutout/worker.js']);
 source=readFileSync('.work/avatar-speech-cutout/probe.js','utf8');worker=readFileSync('.work/avatar-speech-cutout/worker.js','utf8');
});
test('2D avatar glow always excludes image coverage despite reversed draw order, translucency and back faces',async({page})=>{
 const errors:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
 await page.route('**/avatar-speech-cutout-probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><link rel="icon" href="data:,"></head><body style="margin:0"><canvas></canvas><script type="module" src="/static/avatar-speech-cutout-probe.js"></script></body></html>'}));
 await page.route('**/static/avatar-speech-cutout-probe.js',route=>route.fulfill({contentType:'text/javascript',body:source}));
 await page.route('**/static/avatar-field.js',route=>route.fulfill({contentType:'text/javascript',body:worker}));
 await page.goto('/avatar-speech-cutout-probe');
 await page.waitForFunction(()=>!!(window as any).avatarSpeechCutoutProbe);
 const results=await page.evaluate(()=>{
  const probe=(window as any).avatarSpeechCutoutProbe,results=[];
  for(const side of ['front','back'])for(const opacity of [1,.35])for(const order of [-50,50])results.push(probe.exercise(side,opacity,order));
  const masks=[];
  for(const side of ['front','back'])for(const floor of [-10,0])masks.push(probe.maskCoverage(side,.35,floor));
  probe.exercise('back',.35,50);
  return {images:results,masks};
 });
 writeFileSync('.work/avatar-speech-cutout/results.json',JSON.stringify(results,null,2));
 await page.locator('canvas').screenshot({path:'.work/avatar-speech-cutout/back-faded-after.png',omitBackground:true});
 for(const result of results.images){
  expect(result.interiorPixels,JSON.stringify(result)).toBeGreaterThan(1000);
  expect(result.translucentPixels,JSON.stringify(result)).toBeGreaterThan(500);
  expect(result.outsideGlow,JSON.stringify(result)).toBeGreaterThan(100);
  expect(result.interiorChanged,JSON.stringify(result)).toBe(0);
  expect(result.maxInteriorDelta,JSON.stringify(result)).toBeLessThanOrEqual(2);
  expect(result.error).toBe(0);
 }
 for(const mask of results.masks){
  expect(mask.seed[0]).toBeGreaterThan(0);expect(mask.seed[1]).toBeGreaterThan(0);expect(mask.seed[2]).toBeGreaterThan(0);expect(mask.seed[3]).toBe(0);
  expect(mask.covered,JSON.stringify(mask)).toBeGreaterThan(1000);
  expect(mask.rgbChanged,JSON.stringify(mask)).toBe(0);
  expect(mask.missing,JSON.stringify(mask)).toBe(0);
  expect(mask.extra,JSON.stringify(mask)).toBe(0);
  expect(mask.error).toBe(0);
 }
 expect(errors).toEqual([]);
});
