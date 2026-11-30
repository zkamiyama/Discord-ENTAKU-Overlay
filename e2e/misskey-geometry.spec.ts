import {expect,test,type Page} from './fixtures.ts';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';

async function openGeometryProbe(page:Page){
 mkdirSync('.work/misskey-cards',{recursive:true});
 execFileSync('bun',['build','experiments/misskey-cards/probe.ts','--target=browser','--outfile=.work/misskey-cards/geometry-probe.js']);
 const bundle=readFileSync('.work/misskey-cards/geometry-probe.js','utf8'),errors:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/misskey-geometry-probe',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><canvas></canvas><script type="module" src="/static/misskey-geometry-probe.js"></script></body></html>'}));
 await page.route('**/static/misskey-geometry-probe.js',route=>route.fulfill({contentType:'text/javascript',body:bundle}));
 await page.goto('/misskey-geometry-probe');
 await page.waitForFunction(()=>typeof (window as any).inspectMisskeyGeometryViews==='function');
 return errors;
}

test('card meshes stay screen-parallel at the center and edges through camera motion and split views',async({page})=>{
 test.setTimeout(90000);
 const errors=await openGeometryProbe(page);
 const result=await page.evaluate(()=>(window as any).inspectMisskeyGeometryViews());
 writeFileSync('.work/misskey-cards/geometry-views.json',JSON.stringify(result,null,2));
 expect(result.mesh).toBe(true);expect(result.geometry).toBe('PlaneGeometry');
 for(const frame of [...result.animation,...result.framing,...result.rollOnly,...result.forward.views,...result.reverse.views,result.restored]){
  expect(frame.viewAlignmentError).toBeLessThan(1e-6);
  expect(frame.centerError).toBeLessThan(1e-6);expect(frame.orthogonality).toBeLessThan(1e-6);
  expect(frame.depthRange).toBeLessThan(1e-6);
  expect(frame.projectedHorizontalError).toBeLessThan(1e-6);expect(frame.projectedVerticalError).toBeLessThan(1e-6);
  expect(frame.projectedWidth).toBeGreaterThan(0);expect(frame.projectedHeight).toBeGreaterThan(0);
 }
 for(const frame of [...result.animation,...result.framing])expect(frame.white).toBeGreaterThan(1000);
 expect(result.framing[0].projectedCenter[0]).toBeCloseTo(0,6);expect(result.framing[0].projectedCenter[1]).toBeCloseTo(0,6);
 expect(result.framing[1].projectedCenter[0]).toBeLessThan(-.5);expect(result.framing[1].projectedCenter[1]).toBeLessThan(-.3);
 expect(result.framing[2].projectedCenter[0]).toBeGreaterThan(.5);expect(result.framing[2].projectedCenter[1]).toBeGreaterThan(.3);
 for(let index=1;index<result.animation.length;index++){
  const before=result.animation[index-1].normal,after=result.animation[index].normal;
  expect(before.reduce((sum:number,value:number,axis:number)=>sum+value*after[axis],0)).toBeGreaterThan(.9);
 }
 for(const frame of result.rollOnly)expect(frame.white).toBeGreaterThan(1000);
 const rollBefore=result.rollOnly[0].up,rollAfter=result.rollOnly[1].up;
 expect(rollBefore.reduce((sum:number,value:number,axis:number)=>sum+value*rollAfter[axis],0)).toBeLessThan(.98);
 for(let panel=0;panel<2;panel++){
  expect(result.forward.panels[panel].white).toBeGreaterThan(1000);
  expect(result.reverse.panels[panel]).toEqual(result.forward.panels[panel]);
  expect(result.reverse.views[panel].matrix).toEqual(result.forward.views[panel].matrix);
 }
 expect(result.forward.views[0].matrix).not.toEqual(result.forward.views[1].matrix);
 expect(result.restored.hash).toBe(result.animation[0].hash);
 expect(result.stats.textureUpdates).toBe(1);expect(result.stats.allocated).toBe(1);
 expect(result.memoryAfterDispose.textures).toBe(0);expect(result.memoryAfterDispose.geometries).toBe(0);
 expect(errors).toEqual([]);
 await page.evaluate(()=>(window as any).disposeMisskeyBenchmark());
});

test('new cards draw in front while retained cards retreat smoothly through arrivals and split views',async({page},testInfo)=>{
 test.setTimeout(90000);
 const errors=await openGeometryProbe(page);
 const result=await page.evaluate(()=>(window as any).inspectMisskeyRecencyViews());
 type ObservedCard={id:string;slot:number;position:number[];outward:number;order:number;texture:string;depthWrite:boolean};
 const card=(frame:{cards:ObservedCard[]},id:string)=>frame.cards.find(card=>card.id===id)!;
 const initialIds=['synthetic-0-60','synthetic-0-0','synthetic-0-30'];
 const firstIds=['synthetic-0-0','synthetic-0-30','synthetic-1-60'];
 const secondIds=['synthetic-0-30','synthetic-1-60','synthetic-2-0'];
 for(const [frames,ids] of [
  [[result.initial],initialIds],[[result.firstStart,...result.firstMotion],firstIds],
  [[result.secondStart,...result.secondMotion,result.unchanged],secondIds],
 ] as const)for(const frame of frames){
  expect(frame.cards.map((card:ObservedCard)=>card.id)).toEqual(ids);
  expect(new Set(frame.cards.map((card:ObservedCard)=>card.slot)).size).toBe(3);
  expect(frame.cards.map((card:ObservedCard)=>card.order)).toEqual([-3,-2,-1]);
  expect(frame.cards.every((card:ObservedCard)=>card.position.every(Number.isFinite)&&!card.depthWrite)).toBe(true);
  expect(frame.drawn).toEqual(ids);expect(frame.stats.visible).toBe(3);expect(frame.stats.allocated).toBe(3);
  expect(card(frame,ids[2]!).outward).toBeCloseTo(0,8);
 }
 for(const id of firstIds.slice(0,2))expect(card(result.firstStart,id).position).toEqual(card(result.initial,id).position);
 expect(card(result.firstStart,'synthetic-1-60').texture).toBe(card(result.initial,'synthetic-0-60').texture);
 const increasing=(frames:Array<{cards:ObservedCard[]}>,id:string,start:number,limit:number)=>{
  let previous=start;
  for(const frame of frames){const offset=card(frame,id).outward;expect(offset).toBeGreaterThan(previous);expect(offset).toBeLessThan(limit);previous=offset;}
 };
 increasing(result.firstMotion,'synthetic-0-0',card(result.firstStart,'synthetic-0-0').outward,card(result.initial,'synthetic-0-60').outward);
 increasing(result.firstMotion,'synthetic-0-30',0,card(result.initial,'synthetic-0-0').outward);
 const beforeSecond=result.firstMotion.at(-1);
 for(const id of secondIds.slice(0,2))expect(card(result.secondStart,id).position).toEqual(card(beforeSecond,id).position);
 expect(card(result.secondStart,'synthetic-2-0').texture).toBe(card(result.initial,'synthetic-0-0').texture);
 increasing(result.secondMotion,'synthetic-0-30',card(result.secondStart,'synthetic-0-30').outward,card(result.initial,'synthetic-0-60').outward);
 increasing(result.secondMotion,'synthetic-1-60',0,card(result.initial,'synthetic-0-0').outward);
 expect(result.unchanged).toEqual(result.secondMotion.at(-1));
 expect(result.initial.stats.textureUpdates).toBe(3);
 for(const frame of [result.firstStart,...result.firstMotion])expect(frame.stats.textureUpdates).toBe(4);
 for(const frame of [result.secondStart,...result.secondMotion,result.unchanged])expect(frame.stats.textureUpdates).toBe(5);
 for(let panel=0;panel<2;panel++){
  const forward=result.forward[panel];expect(forward.drawn).toEqual(secondIds);
  // The newest blue card is deliberately farther away. Its visible pixel
  // must still win against the nearer red and green cards.
  expect(forward.cards[2].depth).toBeGreaterThan(forward.cards[0].depth);
  expect(forward.pixel[0]).toBeLessThan(10);expect(forward.pixel[1]).toBeLessThan(10);
  expect(forward.pixel[2]).toBeGreaterThan(200);expect(forward.pixel[3]).toBe(255);
  expect(result.reverse[panel]).toEqual(forward);
 }
 expect(result.forward[0].cards[0].matrix).not.toEqual(result.forward[1].cards[0].matrix);
 expect(result.positionsAfterSplit).toEqual(result.overlapPositions);
 expect(result.stats.textureUpdates).toBe(5);expect(result.stats.allocated).toBe(3);
 expect(result.memoryAfterDispose.textures).toBe(0);expect(result.memoryAfterDispose.geometries).toBe(0);

 const captures=[];
 for(const count of [50,100]){
  const capture=await page.evaluate(count=>(window as any).captureMisskeyCards(null,count,960),count);
  expect(capture.stats.visible).toBe(count);expect(capture.stats.allocated).toBe(count);expect(capture.stats.textureUpdates).toBe(count);
  expect(capture.uniquePositions).toBe(count);expect(capture.uniqueTextures).toBe(count);expect(capture.finitePositions).toBe(true);
  expect(capture.white).toBeGreaterThan(1000);expect(capture.drawCalls).toBeGreaterThanOrEqual(count);
  await page.locator('canvas').screenshot({path:`.work/misskey-recency-${count}.png`});captures.push({count,...capture});
 }
 mkdirSync(testInfo.outputDir,{recursive:true});writeFileSync(testInfo.outputPath('misskey-recency.json'),JSON.stringify({result,captures},null,2));
 expect(errors).toEqual([]);
 await page.evaluate(()=>(window as any).disposeMisskeyBenchmark());
});
