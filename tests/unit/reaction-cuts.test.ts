import {expect,test} from 'bun:test';
import {Vector3} from 'three';
import type {CameraPlan,Vec3} from '../../src/contracts/domain.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {samplePlan} from '../../src/domain/camera-planner.ts';
import {reactionCandidates} from '../../src/domain/reaction-director.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {parseReplay,ReplayPlayer} from '../../src/replay/player.ts';
import {DEFAULT_DIRECTION,type DirectionSettings} from '../../src/studio/direction.ts';
import {DEFAULT_STUDIO_SCENE,type StudioScene} from '../../src/studio/manifest.ts';
import {protectStudioCamera} from '../../src/studio/camera-safety.ts';
import {DEFAULT_EXPOSURE} from '../../src/studio/exposure.ts';
import {sampleCameraSwitch} from '../../src/web/overlay/camera-switch.ts';

function fixture(epoch='reaction-test',direction:Partial<DirectionSettings>={},camera?:StudioScene['camera']):AppEngine {
 const engine=new AppEngine({source:'demo',serverEpoch:epoch,
  studio:{...structuredClone(DEFAULT_STUDIO_SCENE),direction:{...DEFAULT_DIRECTION,...direction},...(camera?{camera}:{})}});
 for(const event of demoEvents())engine.apply(event);
 engine.tick(2000);return engine;
}
function speech(engine:AppEngine,id:string,state:'active'|'inactive',at:number):void {
 engine.apply({type:'speaking',userId:id,state,sourceGeneration:1,receivedAtMs:at});
}
function speaking(epoch='reaction-test',direction:Partial<DirectionSettings>={}):AppEngine {
 const engine=fixture(epoch,direction);speech(engine,'101','active',3000);engine.tick(3500);
 expect(engine.snapshot().decision.shot).toEqual({kind:'SINGLE',userIds:['101']});return engine;
}
function begin(epoch='reaction-test') {
 const engine=speaking(epoch);engine.tick(18000);
 const plan=engine.snapshot().camera;expect(plan.reaction).toBeDefined();return {engine,plan};
}

test('15 seconds of the same real speech inserts one five-second picture without changing the speech leader',()=>{
 const engine=speaking();engine.tick(17999);expect(engine.snapshot().camera.reaction).toBeUndefined();
 engine.tick(18000);const state=engine.snapshot(),plan=state.camera;
 expect(plan.reaction).toEqual({speakerUserId:'101',kind:'CLOSE',endMs:18000+plan.durationMs+5000});
 expect(plan.shot).toEqual({kind:'SINGLE',userIds:['102']});
 expect(state.decision.shot).toEqual({kind:'SINGLE',userIds:['101']});expect(state.decision.leaderUserId).toBe('101');
 expect(state.speech.find(s=>s.userId==='101')?.activeMs).toBe(15000);
 expect(state.participants.find(p=>p.userId==='102')?.speaking).not.toBe('active');
 engine.tick(plan.reaction!.endMs-1);expect(engine.snapshot().camera).toEqual(plan);
 engine.tick(plan.reaction!.endMs);const returned=engine.snapshot();
 expect(returned.camera.reaction).toBeUndefined();expect(returned.camera.shot).toEqual(state.decision.shot);
 expect(returned.camera.reason).toBe('REACTION_RETURN');
});

test('another insertion waits 15 seconds of actual speech after the return camera settles, even with skipped ticks',()=>{
 const {engine,plan}=begin();engine.tick(plan.reaction!.endMs);
 const returned=engine.snapshot().camera,ready=returned.startMs+returned.durationMs;
 engine.tick(ready+14999);expect(engine.snapshot().camera.reaction).toBeUndefined();
 engine.tick(ready+15000);expect(engine.snapshot().camera.reaction).toBeDefined();
 expect(engine.snapshot().camera.startMs).toBe(ready+15000);
});

test('host, opposite listener and a shared wider view rotate using visible seat relationships',()=>{
 const engine=fixture(),state=engine.snapshot();
 const seats=new Map(state.session.reservations.map(reservation=>[reservation.userId,state.seats[reservation.slotIndex]!]));
 const choices=[0,1,2].map(round=>reactionCandidates('101',seats,'reaction-test',round)[0]!);
 expect(choices).toContainEqual({listenerUserId:'100',kind:'CLOSE'});
 expect(choices).toContainEqual({listenerUserId:'102',kind:'CLOSE'});
 expect(choices.some(choice=>choice.kind==='WIDE')).toBe(true);
 expect(reactionCandidates('101',seats,'reaction-test',0)).toEqual(reactionCandidates('101',seats,'reaction-test',0));
 seats.delete('100');seats.delete('102');
 expect(reactionCandidates('101',seats,'reaction-test',0).every(choice=>seats.has(choice.listenerUserId)&&choice.listenerUserId!=='101')).toBe(true);
 expect(reactionCandidates('101',new Map([['101',seats.get('101')!]]),'reaction-test',0)).toEqual([]);
});

test('reaction group pictures retain the existing long shared-camera movement and never lock speech for their five seconds',()=>{
 const {engine,plan}=begin('hold');
 expect(plan.reaction?.kind).toBe('WIDE');expect(plan.shot).toEqual({kind:'TWO_SHOT',userIds:['101','100']});
 expect(plan.durationMs).toBeGreaterThanOrEqual(1200);expect(plan.switchStyle).toBeUndefined();
 expect(plan.reaction?.slideTo).toBeDefined();
 expect(samplePlan(plan,plan.startMs+plan.durationMs/2)).not.toEqual(plan.to);
 speech(engine,'101','inactive',18100);speech(engine,'103','active',18100);engine.tick(18900);
 const interrupted=engine.snapshot();
 expect(interrupted.decision.shot).toEqual({kind:'SINGLE',userIds:['103']});
 expect(interrupted.camera.reaction).toBeUndefined();expect(interrupted.camera.shot).toEqual(interrupted.decision.shot);
 expect(interrupted.camera.startMs).toBeLessThan(plan.reaction!.endMs);
});

test('the studio checks the entire later slide and chooses shorter safe travel without changing the entrance',()=>{
 const {plan}=begin('hold'),start=new Vector3(...plan.to.position),end=new Vector3(...plan.reaction!.slideTo!);
 const axis=end.clone().sub(start).normalize();
 const blockers=[-1,1].map(sign=>{
  const center=start.clone().addScaledVector(axis,.45*sign);
  return {id:`slide-wall-${sign}`,min:center.clone().addScalar(-.015).toArray() as Vec3,max:center.clone().addScalar(.015).toArray() as Vec3};
 });
 const scene={...structuredClone(DEFAULT_STUDIO_SCENE),camera:{blockers}};
 expect(protectStudioCamera(plan,scene,plan.to).safetyReason).toBeUndefined();
 const full:CameraPlan={...plan,reaction:undefined,via:undefined,from:plan.to,to:{...plan.to,position:plan.reaction!.slideTo!},durationMs:5000};
 expect(protectStudioCamera(full,scene,plan.to).safetyReason).toBeDefined();
 const engine=fixture('hold',{},scene.camera);speech(engine,'101','active',3000);engine.tick(3500);engine.tick(18000);
 const selected=engine.snapshot().camera;
 expect(selected.to).toEqual(plan.to);expect(selected.durationMs).toBe(plan.durationMs);
 expect(selected.reaction?.kind).toBe('WIDE');expect(selected.reaction?.slideTo).toBeDefined();
 const distance=new Vector3(...selected.reaction!.slideTo!).distanceTo(start);
 expect(distance).toBeGreaterThan(0);expect(distance).toBeLessThan(.6);
 const short={...full,to:{...selected.to,position:selected.reaction!.slideTo!}};
 expect(protectStudioCamera(short,scene,plan.to).safetyReason).toBeUndefined();
});

test('return and delayed return start from the last displayed slide endpoint',()=>{
 for(const delay of [0,2000]){
  const {engine,plan}=begin('hold'),at=plan.reaction!.endMs+delay;
  const endpoint=samplePlan(plan,at);expect(endpoint.position).toEqual(plan.reaction!.slideTo!);
  engine.tick(at);const returned=engine.snapshot().camera;
  expect(returned.reaction).toBeUndefined();expect(returned.from).toEqual(endpoint);
  expect(returned.reason).toBe('REACTION_RETURN');
 }
});

test('brief interjections preserve the real leader and the current reaction',()=>{
 const {engine,plan}=begin();
 speech(engine,'103','active',18100);speech(engine,'103','inactive',18300);engine.tick(18500);
 expect(engine.snapshot().decision.shot).toEqual({kind:'SINGLE',userIds:['101']});
 expect(engine.snapshot().camera).toEqual(plan);
});

test('short pauses remain one counted turn but their silence never pays the 15-second interval',()=>{
 const engine=speaking();speech(engine,'101','inactive',8000);speech(engine,'101','active',8500);
 engine.tick(18000);expect(engine.snapshot().camera.reaction).toBeUndefined();
 engine.tick(18500);expect(engine.snapshot().camera.reaction?.speakerUserId).toBe('101');
});

test('a confirmed END resets the continuous speech interval',()=>{
 const engine=speaking();speech(engine,'101','inactive',8000);engine.tick(8800);speech(engine,'101','active',9000);
 engine.tick(23999);expect(engine.snapshot().camera.reaction).toBeUndefined();
 engine.tick(24000);expect(engine.snapshot().camera.reaction?.speakerUserId).toBe('101');
});

test('manual selection of the unchanged real speaker immediately replaces a reaction',()=>{
 const {engine}=begin();
 engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['101']}},engine.currentRevision,18100);
 const state=engine.snapshot();expect(state.mode).toBe('MANUAL');
 expect(state.camera.reaction).toBeUndefined();expect(state.camera.shot).toEqual({kind:'SINGLE',userIds:['101']});
 expect(state.camera.reason).toBe('MANUAL_OVERRIDE');
 engine.tick(24000);expect(engine.snapshot().camera).toEqual(state.camera);
});

test('HOLD fixes either the entrance or subsequent slide beyond the automatic return time',()=>{
 for(const phase of ['entrance','slide'] as const){
 const {engine,plan}=begin('hold'),at=plan.startMs+(phase==='entrance'?500:plan.durationMs+2000);
 const pose=samplePlan(plan,at),motion=sampleCameraSwitch(plan,at);
 engine.control({type:'mode',mode:'HOLD'},engine.currentRevision,at);
 const held=engine.snapshot();expect(held.camera.id).toBeGreaterThan(plan.id);
 expect(held.camera.reaction?.frozenAtMs).toBe(at);expect(held.camera.startMs).toBe(plan.startMs);
 expect(held.decision.shot).toEqual(held.camera.shot);
 engine.control({type:'mode',mode:'HOLD'},engine.currentRevision,at+1000);
 const repeated=engine.snapshot();expect(repeated.camera.reaction?.frozenAtMs).toBe(at);
 expect(repeated.camera.reaction?.slideTo).toEqual(plan.reaction?.slideTo);
 expect(samplePlan(repeated.camera,at+1000)).toEqual(pose);expect(sampleCameraSwitch(repeated.camera,at+1000)).toEqual(motion);
 engine.tick(50000);const later=engine.snapshot();
 expect(later.camera).toEqual(repeated.camera);expect(samplePlan(later.camera,50000)).toEqual(pose);
 expect(sampleCameraSwitch(later.camera,50000)).toEqual(motion);
 engine.control({type:'mode',mode:'AUTO'},engine.currentRevision,51000);engine.tick(51500);
 expect(engine.snapshot().camera.reaction).toBeUndefined();
 }
});

test('AUTO requested during a reaction restores the real shot and cannot orphan its deadline',()=>{
 const {engine}=begin();engine.control({type:'mode',mode:'AUTO'},engine.currentRevision,18100);
 expect(engine.snapshot().camera.reaction).toBeUndefined();
 expect(engine.snapshot().camera.shot).toEqual({kind:'SINGLE',userIds:['101']});
 engine.tick(30000);expect(engine.snapshot().camera.reaction).toBeUndefined();
});

test('an expiring MANUAL lease unfreezes a listener who has become the actual speaker',()=>{
 const {engine}=begin();engine.control({type:'mode',mode:'MANUAL'},engine.currentRevision,18100);
 expect(engine.snapshot().camera.reaction?.frozenAtMs).toBe(18100);
 speech(engine,'101','inactive',18500);speech(engine,'102','active',18500);
 engine.tick(28099);expect(engine.snapshot().mode).toBe('MANUAL');
 engine.tick(28100);const state=engine.snapshot();
 expect(state.mode).toBe('AUTO');expect(state.decision.shot).toEqual({kind:'SINGLE',userIds:['102']});
 expect(state.camera.reaction).toBeUndefined();expect(state.camera.reason).toBe('AUTO_RESUMED');
});

test('a departing listener returns to the speaker, while a departing speaker falls back to wide',()=>{
 for(const id of ['102','101']){
  const {engine}=begin();engine.apply({type:'participant-left',userId:id,sourceGeneration:1,receivedAtMs:18100});
  const camera=engine.snapshot().camera;expect(camera.reaction).toBeUndefined();
  expect(camera.shot).toEqual(id==='101'?{kind:'WIDE',userIds:[]}:{kind:'SINGLE',userIds:['101']});
  expect(camera.shot.userIds).not.toContain(id);
 }
});

test('source loss and structural replans remove reaction deadlines and cannot restore an old picture',()=>{
 for(const change of ['source','geometry'] as const){
  const {engine}=begin();
  if(change==='source')engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:18100});
  else engine.setStudioScene({...engine.snapshot().studio,tableAnchor:{position:[1,0,0],yawDeg:0}},engine.currentRevision,18100);
  expect(engine.snapshot().camera.reaction).toBeUndefined();
  engine.tick(30000);expect(engine.snapshot().camera.reaction).toBeUndefined();
 }
});

test('cosmetic changes preserve the running cut; disabling reactions returns immediately',()=>{
 const {engine,plan}=begin();
 engine.setStudioScene({...engine.snapshot().studio,exposure:{...DEFAULT_EXPOSURE,compensationEV:1}},engine.currentRevision,18100);
 expect(engine.snapshot().camera).toEqual(plan);
 engine.setStudioScene({...engine.snapshot().studio,direction:{...DEFAULT_DIRECTION,reactionIntervalSeconds:0}},engine.currentRevision,18200);
 expect(engine.snapshot().camera.reaction).toBeUndefined();expect(engine.snapshot().camera.shot).toEqual({kind:'SINGLE',userIds:['101']});
 engine.tick(100000);expect(engine.snapshot().camera.reaction).toBeUndefined();
});

test('a failed settings commit restores both the displayed reaction and its scheduled return',()=>{
 const {engine,plan}=begin();engine.tick(18100);const before=engine.snapshot();
 expect(()=>engine.setStudioScene({...before.studio,direction:{...DEFAULT_DIRECTION,closeupScale:1.4}},engine.currentRevision,18100,()=>{throw new Error('WRITE_FAILED');})).toThrow('WRITE_FAILED');
 expect(engine.snapshot()).toEqual(before);
 engine.tick(plan.reaction!.endMs-1);expect(engine.snapshot().camera).toEqual(plan);
 engine.tick(plan.reaction!.endMs);expect(engine.snapshot().camera.reaction).toBeUndefined();
 expect(engine.snapshot().camera.shot).toEqual({kind:'SINGLE',userIds:['101']});
});

test('sustained paired discussion does not insert an unrelated listener',()=>{
 const engine=fixture();speech(engine,'101','active',3000);speech(engine,'102','active',3000);
 for(const time of [3500,6000,6500,18000,40000]){
  engine.tick(time);const state=engine.snapshot();
  expect(['TWO_SHOT','SPLIT']).toContain(state.decision.shot.kind);expect(state.camera.reaction).toBeUndefined();
 }
});

test('replay, accelerated playback and seeking reproduce the same reaction choices',async()=>{
 const replay=parseReplay([JSON.stringify({kind:'header',schemaVersion:1,originMs:0,durationMs:50000}),
  ...demoEvents().map(event=>JSON.stringify({kind:'provider',atMs:0,event})),
  JSON.stringify({kind:'provider',atMs:3000,event:{type:'speaking',userId:'101',state:'active',sourceGeneration:1,receivedAtMs:3000}}),
 ].join('\n'));
 const create=()=>new AppEngine({source:'replay',serverEpoch:'reaction-replay',utcNow:()=> '2026-12-01T00:00:00Z',sessionId:()=> 'fixture'});
 const first=create(),second=create(),a=new ReplayPlayer(replay,first),b=new ReplayPlayer(replay,second);
 for(let t=0;t<=18000;t+=50)a.advanceTo(t);b.advanceTo(18000);
 expect(first.snapshot()).toEqual(second.snapshot());expect(first.snapshot().camera.reaction).toBeDefined();
 const camera=first.snapshot().camera;await a.seekTo(18000);expect(first.snapshot().camera).toEqual(camera);
});
