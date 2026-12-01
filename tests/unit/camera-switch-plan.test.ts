import {expect,test} from 'bun:test';
import type {CameraPlan,CameraSwitchStyle,Shot} from '../../src/contracts/domain.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {planCamera,samplePlan,shotPose,widePose} from '../../src/domain/camera-planner.ts';
import {CAMERA_SWITCH_DURATION_MS,CAMERA_SWITCH_MIN_DURATION_MS,CAMERA_SWITCH_MAX_DURATION_MS,CAMERA_SWITCH_STYLES,chooseCameraSwitchStyle,withCameraSwitch} from '../../src/domain/camera-switch.ts';
import {makeLayout} from '../../src/geometry/capsule.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {protectStudioCamera} from '../../src/studio/camera-safety.ts';
import {DEFAULT_STUDIO_SCENE} from '../../src/studio/manifest.ts';

function cut(id=1):CameraPlan {
 return {id,shot:{kind:'SINGLE',userIds:['101']},reason:'SPEAKER_QUALIFIED',transition:'CUT',
  from:{position:[-2,2,3],target:[-1,1,0],fov:45},to:{position:[2,2,3],target:[1,1,0],fov:25},startMs:1000,durationMs:0};
}
function fixture(epoch='switch-test'):AppEngine {
 const engine=new AppEngine({source:'demo',serverEpoch:epoch});
 for(const event of demoEvents())engine.apply(event);
 engine.tick(2000);
 return engine;
}

test('shot style selection is stateless, reproducible and evenly covers all four entrances',()=>{
 const counts=new Map<CameraSwitchStyle,number>(CAMERA_SWITCH_STYLES.map(style=>[style,0]));
 for(let id=1;id<=10000;id++){
  const style=chooseCameraSwitchStyle('live-epoch',id);
  expect(chooseCameraSwitchStyle('live-epoch',id)).toBe(style);
  counts.set(style,counts.get(style)!+1);
 }
 for(const count of counts.values()){expect(count).toBeGreaterThan(2200);expect(count).toBeLessThan(2800);}
 const sequence=(seed:string)=>Array.from({length:32},(_,id)=>chooseCameraSwitchStyle(seed,id));
 expect(sequence('first')).not.toEqual(sequence('second'));
 // This is a mixed selection rather than a fixed repeating four-item cycle.
 expect(sequence('live-epoch').some((style,i,all)=>i>=4&&style!==all[i-4])).toBe(true);
});

test('each selected entrance has a fixed destination and bounded strength and duration',()=>{
 const seen=new Set<CameraSwitchStyle>();
 for(let id=1;id<=100;id++){
  const original=cut(id),before=structuredClone(original),plan=withCameraSwitch(original,'switch-test');
  expect(original).toEqual(before);
  seen.add(plan.switchStyle!);
  expect(plan.from).toBe(original.to);expect(plan.to).toBe(original.to);expect(plan.via).toBeUndefined();
  expect(plan.transition).toBe(plan.switchStyle==='CUT'?'CUT':'MOVE');
  if(plan.switchStyle==='CUT'){
   expect(plan.durationMs).toBe(0);expect(plan.switchAmplitude).toBeUndefined();
  }else{
   expect(plan.durationMs).toBeGreaterThanOrEqual(CAMERA_SWITCH_MIN_DURATION_MS);
   expect(plan.durationMs).toBeLessThanOrEqual(CAMERA_SWITCH_MAX_DURATION_MS);
   expect(plan.switchAmplitude!).toBeGreaterThanOrEqual(.5);expect(plan.switchAmplitude!).toBeLessThanOrEqual(1.5);
  }
  expect(withCameraSwitch(original,'switch-test')).toEqual(plan);
  for(const now of [1000,1000+plan.durationMs/2,1000+plan.durationMs,2000])expect(samplePlan(plan,now)).toBe(original.to);
 }
 expect([...seen].sort()).toEqual([...CAMERA_SWITCH_STYLES].sort());
});

test('strength and speed vary independently across the full range for every moving style',()=>{
 const values=new Map<CameraSwitchStyle,{amplitudes:number[];speeds:number[];combinations:Set<string>}>();
 for(let id=1;id<=4000;id++){
  const plan=withCameraSwitch(cut(id),'variation-test');
  if(plan.switchStyle==='CUT')continue;
  const amplitude=plan.switchAmplitude!,speed=CAMERA_SWITCH_DURATION_MS/plan.durationMs;
  const entry=values.get(plan.switchStyle!)??{amplitudes:[],speeds:[],combinations:new Set<string>()};
  entry.amplitudes.push(amplitude);entry.speeds.push(speed);
  entry.combinations.add(`${amplitude<1}:${speed<1}`);values.set(plan.switchStyle!,entry);
 }
 expect(values.size).toBe(3);
 for(const entry of values.values()){
  for(const samples of [entry.amplitudes,entry.speeds]){
   expect(Math.min(...samples)).toBeGreaterThanOrEqual(.5);expect(Math.min(...samples)).toBeLessThan(.55);
   expect(Math.max(...samples)).toBeGreaterThan(1.45);expect(Math.max(...samples)).toBeLessThanOrEqual(1.5);
   expect(new Set(samples).size).toBeGreaterThan(900);
  }
  expect(entry.combinations.size).toBe(4);
 }
 const sequence=(seed:string)=>Array.from({length:32},(_,id)=>withCameraSwitch(cut(id),seed));
 expect(sequence('variation-test')).toEqual(sequence('variation-test'));
 expect(sequence('another-live-run')).not.toEqual(sequence('variation-test'));
});

test('safe related pair moves retain their complete long interpolation',()=>{
 const layout=makeLayout(6),seats=new Map(layout.seats.map((seat,i)=>[String(i),seat]));
 const single:Shot={kind:'SINGLE',userIds:['1']},pose=shotPose(single,seats,layout.straightLength);
 const previous:CameraPlan={...cut(),shot:single,from:pose,to:pose};
 const pair=planCamera(previous,{kind:'TWO_SHOT',userIds:['1','2']},'BALANCED_DIALOGUE',seats,layout.straightLength,2000);
 expect(pair.transition).toBe('MOVE');expect(pair.durationMs).toBeGreaterThanOrEqual(1200);
 const decorated=withCameraSwitch(pair,'switch-test');
 expect(decorated).toBe(pair);expect(decorated.switchStyle).toBeUndefined();
 expect(samplePlan(decorated,2000)).toEqual(pair.from);
 expect(samplePlan(decorated,2000+pair.durationMs/2)).not.toEqual(pair.to);
 expect(samplePlan(decorated,2000+pair.durationMs)).toEqual(pair.to);
 const narrowed=planCamera(pair,single,'SPEECH_ENDED',seats,layout.straightLength,5000);
 expect(narrowed.transition).toBe('MOVE');expect(narrowed.durationMs).toBeGreaterThanOrEqual(950);
 expect(withCameraSwitch(narrowed,'switch-test')).toBe(narrowed);
});

test('tight shoulder portraits cut when a neighbouring move would crop the preceding speaker',()=>{
 const larger=makeLayout(16),nearby=new Map(larger.seats.map((seat,i)=>[String(i),seat]));
 const first:Shot={kind:'SINGLE',userIds:['3']},firstPose=shotPose(first,nearby,larger.straightLength);
 const adjacent=planCamera({...cut(),shot:first,from:firstPose,to:firstPose},
  {kind:'SINGLE',userIds:['5']},'SPEAKER_QUALIFIED',nearby,larger.straightLength,2000);
 expect(adjacent.transition).toBe('CUT');expect(adjacent.durationMs).toBe(0);
 expect(samplePlan(adjacent,2450)).toEqual(adjacent.to);
});

test('safety fallbacks and the continuous wide loop never gain an entrance',()=>{
 for(const patch of [
  {reason:'AUTO_WIDE_MOTION',transition:'MOVE' as const,durationMs:30000},
  {safetyReason:'STUDIO_PATH_BLOCKED'}, {studioHidden:true},
  {visibilityReason:'NO_CLEAR_COMPOSITION'}, {visibilityReason:'TARGET_UNAVAILABLE'},
 ]){
  const plan={...cut(),...patch};expect(withCameraSwitch(plan,'switch-test')).toBe(plan);
 }
 const scene=structuredClone(DEFAULT_STUDIO_SCENE);
 scene.camera={blockers:[{id:'enclosed',min:[-100,-100,-100],max:[100,100,100]}]};
 const protectedPlan=protectStudioCamera(cut(),scene,widePose(0));
 expect(protectedPlan.safetyReason).toBeDefined();
 expect(withCameraSwitch(protectedPlan,'switch-test').switchStyle).toBeUndefined();
});

test('split cuts preserve both panel poses under one shared selection and clock',()=>{
 const first=cut(),panels:NonNullable<CameraPlan['panels']>=[
  {userId:'101',pose:first.to},{userId:'102',pose:first.from},
 ];
 const plan=withCameraSwitch({...first,shot:{kind:'SPLIT',userIds:['101','102']},composition:'SPLIT',panels},'split-test');
 expect(plan.panels).toBe(panels);expect(plan.startMs).toBe(1000);
 expect(plan.switchStyle).toBe(chooseCameraSwitchStyle('split-test',first.id));
});

test('actual automatic and manual cuts select once while ordinary ticks retain the plan',()=>{
 const engine=fixture();
 expect(engine.snapshot().camera.switchStyle).toBeUndefined();
 engine.apply({type:'speaking',userId:'101',state:'active',sourceGeneration:1,receivedAtMs:4000});
 engine.tick(5500);
 const automatic=engine.snapshot().camera;
 expect(automatic.shot).toEqual({kind:'SINGLE',userIds:['101']});
 expect(automatic.switchStyle).toBe(chooseCameraSwitchStyle('switch-test',automatic.id));
 engine.tick(5550);engine.tick(5600);expect(engine.snapshot().camera).toEqual(automatic);
 engine.control({type:'shot',shot:{kind:'WIDE',userIds:[]}},engine.currentRevision,5650);
 const manual=engine.snapshot().camera;
 expect(manual.switchStyle).toBe(chooseCameraSwitchStyle('switch-test',manual.id));
 expect(manual.from).toEqual(manual.to);
 expect(manual.startMs).toBe(5650);
 engine.tick(5700);expect(engine.snapshot().camera).toEqual(manual);
});

test('a queued manual shot gets an entrance only after layout settles',()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'pending-switch'});
 for(const event of demoEvents())engine.apply(event);
 engine.tick(600);
 engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['101']}},engine.currentRevision,600);
 expect(engine.snapshot().camera.switchStyle).toBeUndefined();
 engine.tick(2000);
 const plan=engine.snapshot().camera;
 expect(plan.shot).toEqual({kind:'SINGLE',userIds:['101']});
 expect(plan.switchStyle).toBe(chooseCameraSwitchStyle('pending-switch',plan.id));
 expect(plan.startMs).toBe(2000);
});

test('source loss and structural replanning discard a previous entrance',()=>{
 const engine=fixture();
 engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['101']}},engine.currentRevision,2000);
 expect(engine.snapshot().camera.switchStyle).toBeDefined();
 engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:2100});
 expect(engine.snapshot().camera.switchStyle).toBeUndefined();
 const next=fixture();
 next.control({type:'shot',shot:{kind:'SINGLE',userIds:['101']}},next.currentRevision,2000);
 next.control({type:'new-session'},next.currentRevision,2100);
 expect(next.snapshot().camera.switchStyle).toBeUndefined();
});
