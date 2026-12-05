import {expect,test} from 'bun:test';
import type {ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import type {CameraPlan,CameraPose,Vec3} from '../../src/contracts/domain.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {samplePlan} from '../../src/domain/camera-planner.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {protectStudioCamera} from '../../src/studio/camera-safety.ts';
import {DEFAULT_EXPOSURE} from '../../src/studio/exposure.ts';

function fixture(autoCamera=true):AppEngine {
 const engine=new AppEngine({source:'demo',serverEpoch:'auto-wide-test',autoCamera});
 for(const event of demoEvents())engine.apply(event);
 // Membership growth ends at 1700ms. Begin observing a settled automatic wide.
 engine.tick(2000);
 return engine;
}
function begin(engine=fixture()):{engine:AppEngine;entry:CameraPlan} {
 engine.tick(32000);
 const entry=engine.snapshot().camera;
 expect(entry.reason).toBe('AUTO_WIDE_MOTION');
 expect(entry.transition).toBe('MOVE');
 return {engine,entry};
}
function speak(engine:AppEngine,state:'active'|'inactive',at:number):void {
 engine.apply({type:'speaking',userId:'101',state,sourceGeneration:1,receivedAtMs:at});
}
function finite(pose:CameraPose):boolean {
 return [...pose.position,...pose.target,pose.fov].every(Number.isFinite);
}

test('automatic wide waits a continuous 30 seconds before an eight-second elevated entry',()=>{
 const engine=fixture(),before=engine.snapshot();
 engine.tick(31999);
 expect(engine.snapshot().camera).toEqual(before.camera);
 const {entry}=begin(engine);
 expect(entry.startMs).toBe(32000);
 expect(entry.durationMs).toBe(8000);
 expect(entry.from).toEqual(samplePlan(before.camera,32000));
 expect(samplePlan(entry,32000)).toEqual(entry.from);
 expect(samplePlan(entry,36000)).not.toEqual(entry.from);
 expect(samplePlan(entry,40000)).toEqual(entry.to);
 expect(entry.to.position[1]).toBeGreaterThan(entry.from.position[1]);
 expect(entry.to.position[2]).toBeGreaterThan(entry.to.target[2]);
 expect(engine.snapshot().mode).toBe('AUTO');
 expect(engine.snapshot().decision.shot.kind).toBe('WIDE');
});

test('the slow front-arc sweep repeats continuously with exact segment joins',()=>{
 const {engine,entry}=begin();
 engine.tick(40000);const outward=engine.snapshot().camera;
 expect(outward.reason).toBe('AUTO_WIDE_MOTION');
 expect(outward.durationMs).toBe(30000);
 expect(outward.from).toEqual(entry.to);
 expect(outward.to.position[0]*outward.from.position[0]).toBeLessThan(0);
 engine.tick(70000);const returning=engine.snapshot().camera;
 expect(returning.from).toEqual(outward.to);
 expect(returning.to).toEqual(entry.to);
 engine.tick(100000);const repeated=engine.snapshot().camera;
 expect(repeated.from).toEqual(returning.to);
 expect(repeated.to).toEqual(outward.to);
 for(const plan of [entry,outward,returning,repeated]){
  expect(plan.switchStyle).toBeUndefined();
  expect(samplePlan(plan,plan.startMs)).toEqual(plan.from);
  expect(samplePlan(plan,plan.startMs+plan.durationMs)).toEqual(plan.to);
  for(let i=0;i<=10;i++)expect(finite(samplePlan(plan,plan.startMs+plan.durationMs*i/10))).toBe(true);
 }
});

test('brief speech changes the wide decision reason without restarting its dwell',()=>{
 const engine=fixture();
 const silentReason=engine.snapshot().decision.reason;
 speak(engine,'active',10000);
 expect(engine.snapshot().decision.reason).not.toBe(silentReason);
 speak(engine,'inactive',10200);
 engine.tick(15000);
 expect(engine.snapshot().decision.shot.kind).toBe('WIDE');
 engine.tick(31999);expect(engine.snapshot().camera.reason).not.toBe('AUTO_WIDE_MOTION');
 begin(engine);
});

test('a qualified speaker interrupts a long sweep at the usual grace and the next wide waits again',()=>{
 const {engine}=begin();
 engine.tick(40000);const sweep=engine.snapshot().camera;
 speak(engine,'active',45000);
 engine.tick(45499);expect(engine.snapshot().camera.shot.kind).toBe('WIDE');
 engine.tick(45500);const single=engine.snapshot().camera;
 expect(single.shot).toEqual({kind:'SINGLE',userIds:['101']});
 expect(single.from).toEqual(single.to);
 expect(single.from).not.toEqual(samplePlan(sweep,45500));
 expect(single.switchStyle).toBeDefined();
 speak(engine,'inactive',47000);
 // Raw END confirmation (0.8s) and the ordinary 1.5-second end grace both apply.
 engine.tick(47800);engine.tick(49300);
 const wide=engine.snapshot().camera;
 expect(wide.shot.kind).toBe('WIDE');
 expect(wide.reason).not.toBe('AUTO_WIDE_MOTION');
 engine.tick(79299);expect(engine.snapshot().camera).toEqual(wide);
 engine.tick(79300);expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
});

test('HOLD freezes the sampled motion pose and AUTO starts a fresh 30-second dwell',()=>{
 const {engine,entry}=begin();
 const at=35000,pose=samplePlan(entry,at);
 engine.control({type:'mode',mode:'HOLD'},engine.currentRevision,at);
 const held=engine.snapshot().camera;
 expect(engine.snapshot().mode).toBe('HOLD');
 expect(samplePlan(held,at)).toEqual(pose);
 engine.tick(49000);expect(samplePlan(engine.snapshot().camera,49000)).toEqual(pose);
 engine.control({type:'mode',mode:'AUTO'},engine.currentRevision,50000);
 const resumed=engine.snapshot().camera;
 engine.tick(79999);expect(engine.snapshot().camera).toEqual(resumed);
 engine.tick(80000);expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
});

test('manual WIDE cancels a same-kind moving wide and remains frontal for its manual lease',()=>{
 const {engine}=begin();
 engine.control({type:'shot',shot:{kind:'WIDE',userIds:[]}},engine.currentRevision,35000);
 const manual=engine.snapshot();
 expect(manual.mode).toBe('MANUAL');
 expect(manual.autoResumeAtMs).toBe(45000);
 expect(manual.camera.reason).not.toBe('AUTO_WIDE_MOTION');
 expect(manual.camera.to.position[0]).toBe(0);
 expect(manual.camera.to.target[0]).toBe(0);
 engine.tick(44999);expect(engine.snapshot().camera).toEqual(manual.camera);
 engine.tick(45000);expect(engine.snapshot().mode).toBe('AUTO');
 const automatic=engine.snapshot().camera;
 engine.tick(74999);expect(engine.snapshot().camera).toEqual(automatic);
 engine.tick(75000);expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
});

test('manual overview enters from a speaker immediately and stays on the sweep throughout speech',()=>{
 const engine=fixture();
 speak(engine,'active',3000);engine.tick(3500);
 expect(engine.snapshot().camera.shot.kind).toBe('SINGLE');
 engine.control({type:'overview'},engine.currentRevision,4000);
 const pinned=engine.snapshot();
 expect(pinned.decision.manualOverview).toBe(true);
 expect(pinned.mode).toBe('HOLD');
 expect(pinned.autoResumeAtMs).toBeNull();
 expect(pinned.decision.shot.kind).toBe('WIDE');
 expect(pinned.camera.reason).toBe('AUTO_WIDE_MOTION');
 expect(pinned.camera.startMs).toBe(4000);
 expect(pinned.camera.durationMs).toBe(8000);
 engine.tick(12000);const sweep=engine.snapshot().camera;
 expect(sweep.from).toEqual(pinned.camera.to);
 engine.tick(42000);const returning=engine.snapshot().camera;
 expect(returning.from).toEqual(sweep.to);
 expect(returning.to).toEqual(sweep.from);
 expect(engine.snapshot().decision.manualOverview).toBe(true);

 engine.control({type:'mode',mode:'AUTO'},engine.currentRevision,43000);
 engine.tick(45000);
 expect(engine.snapshot().decision.manualOverview).toBeUndefined();
 expect(engine.snapshot().mode).toBe('AUTO');
 expect(engine.snapshot().camera.shot).toEqual({kind:'SINGLE',userIds:['101']});
});

test('pinning an automatic sweep or reselecting overview preserves the running plan',()=>{
 const {engine}=begin();
 engine.tick(40000);
 const sweep=engine.snapshot().camera;
 for(const at of [41000,45000]){
  engine.control({type:'overview'},engine.currentRevision,at);
  expect(engine.snapshot().camera).toEqual(sweep);
  expect(engine.snapshot().decision.manualOverview).toBe(true);
 }
 engine.control({type:'shot',shot:{kind:'WIDE',userIds:[]}},engine.currentRevision,47000);
 const wide=engine.snapshot();
 expect(wide.decision.manualOverview).toBeUndefined();
 expect(wide.mode).toBe('HOLD');
 expect(wide.camera.to.position[0]).toBe(0);
 engine.tick(100000);expect(engine.snapshot().camera).toEqual(wide.camera);
});

test('a pinned overview waits through layout changes and source loss, and a person button releases it',()=>{
 const engine=fixture();
 engine.control({type:'overview'},engine.currentRevision,3000);
 const {session}=engine.snapshot();
 engine.setSeatVisibility(session.channelId,session.sessionId,'100',false,engine.currentRevision,4000);
 expect(engine.snapshot().decision.manualOverview).toBe(true);
 expect(engine.snapshot().camera.reason).not.toBe('AUTO_WIDE_MOTION');
 engine.tick(6000);
 const entry=engine.snapshot().camera;
 expect(entry.reason).toBe('AUTO_WIDE_MOTION');
 expect(entry.startMs).toBe(6000);
 engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:7000});
 const frozen=engine.snapshot().camera;
 expect(frozen.durationMs).toBe(0);
 expect(frozen.to).toEqual(samplePlan(entry,7000));
 for(const event of demoEvents(10000))engine.apply(event);
 engine.tick(12000);
 expect(engine.snapshot().decision.manualOverview).toBe(true);
 expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');

 engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['101']}},engine.currentRevision,13000);
 const single=engine.snapshot();
 expect(single.decision.manualOverview).toBeUndefined();
 expect(single.mode).toBe('HOLD');
 expect(single.camera.shot).toEqual({kind:'SINGLE',userIds:['101']});
});

test('source loss stops motion and a confirmed reconnection starts a fresh dwell',()=>{
 const {engine}=begin();
 engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:35000});
 const unavailable=engine.snapshot().camera;
 expect(samplePlan(unavailable,36000)).toEqual(samplePlan(unavailable,100000));
 for(const event of demoEvents(40000))engine.apply(event);
 const ready=engine.snapshot().camera;
 engine.tick(69999);expect(engine.snapshot().camera).toEqual(ready);
 engine.tick(70000);expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
});

for(const interruption of ['HOLD','disconnect'] as const)test(`reserved members returning during ${interruption} are reframed before the next automatic loop`,()=>{
 const events=demoEvents(),members=events.find(event=>event.type==='snapshot')!;
 const profiles:ImageAvatarProfile[]=members.participants.slice(1).map(person=>({
  userId:person.userId,assetId:'a'.repeat(64),image:{width:500,height:1000,mime:'image/png'},
  faceRect:[.3,.6,.4,.2],scale:1.5,offsetX:0,offsetY:0,
 }));
 const engine=new AppEngine({source:'demo',serverEpoch:'returning-wide',avatarProfiles:profiles});
 for(const event of events)engine.apply(event);
 engine.tick(2000);
 const seated=engine.snapshot();
 // Ordinary departures retain their seats and table, but the wide can fit the
 // smaller visible group. Returning tall avatars need a new frame after HOLD.
 engine.apply({...members,participants:[members.participants[0]!],receivedAtMs:3000});
 engine.tick(33000);const entry=engine.snapshot().camera;
 expect(entry.reason).toBe('AUTO_WIDE_MOTION');
 const frozenPose=samplePlan(entry,33001);
 if(interruption==='HOLD')engine.control({type:'mode',mode:'HOLD'},engine.currentRevision,33001);
 else engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:33001});
 engine.apply({...members,receivedAtMs:40000});
 engine.tick(41000);
 const paused=engine.snapshot();
 expect(paused.straightLength).toBe(seated.straightLength);
 expect(paused.session.reservations).toEqual(seated.session.reservations);
 expect(samplePlan(paused.camera,41000)).toEqual(frozenPose);
 expect(samplePlan(paused.camera,100000)).toEqual(frozenPose);

 if(interruption==='HOLD')engine.control({type:'mode',mode:'AUTO'},engine.currentRevision,42000);
 else engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:42000});
 const reframed=engine.snapshot().camera;
 expect(reframed.shot.kind).toBe('WIDE');
 expect(reframed.to).not.toEqual(frozenPose);
 expect(reframed.to.position[0]).toBe(0);
 expect(reframed.to.target[0]).toBe(0);
 engine.tick(71999);expect(engine.snapshot().camera).toEqual(reframed);
 engine.tick(72000);
 expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
 expect(engine.snapshot().camera.from).toEqual(reframed.to);
});

test('geometry replacement cancels the old path and waits until the new layout has settled',()=>{
 const {engine}=begin(),session=engine.snapshot().session;
 engine.setSeatVisibility(session.channelId,session.sessionId,'100',false,engine.currentRevision,35000);
 expect(engine.snapshot().camera.reason).not.toBe('AUTO_WIDE_MOTION');
 engine.tick(37000);const settled=engine.snapshot().camera;
 engine.tick(66999);expect(engine.snapshot().camera).toEqual(settled);
 engine.tick(67000);expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
});

test('cosmetic studio changes preserve both the wide dwell and the running path',()=>{
 const engine=fixture();
 const changeExposure=(at:number,value:number)=>engine.setStudioScene({
  ...engine.snapshot().studio,exposure:{...DEFAULT_EXPOSURE,compensationEV:value},
 },engine.currentRevision,at);
 changeExposure(20000,1);
 const {entry}=begin(engine);
 changeExposure(35000,2);
 expect(engine.snapshot().camera).toEqual(entry);
 engine.tick(40000);
 expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
 expect(engine.snapshot().camera.from).toEqual(entry.to);
});

test('failed settings commits restore the dwell and the current loop segment',()=>{
 const engine=fixture();
 const failChange=(at:number)=>{
  const before=engine.snapshot();
  expect(()=>engine.setStudioScene({...before.studio,tableAnchor:{position:[1,0,0],yawDeg:0}},before.revision,at,()=>{throw new Error('WRITE_FAILED');})).toThrow('WRITE_FAILED');
  expect(engine.snapshot()).toEqual(before);
 };
 engine.tick(20000);failChange(20000);
 const {entry}=begin(engine);
 engine.tick(35000);failChange(35000);
 engine.tick(40000);
 expect(engine.snapshot().camera.from).toEqual(entry.to);
 expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
 expect(engine.snapshot().camera.durationMs).toBe(30000);
});

test('a skipped tick starts the next leg at the last displayed endpoint without a catch-up jump',()=>{
 const {engine,entry}=begin();
 const at=1_000_000;
 engine.tick(at);const next=engine.snapshot().camera;
 expect(next.reason).toBe('AUTO_WIDE_MOTION');
 expect(next.from).toEqual(samplePlan(entry,at));
 expect(samplePlan(next,at)).toEqual(entry.to);
 expect(next.durationMs).toBe(30000);
 engine.tick(at+1);
 expect(engine.snapshot().camera.id).toBe(next.id);
 expect(finite(samplePlan(next,at+1))).toBe(true);
});

test('a studio blocker crossing the entry path suppresses motion without snapping to its endpoint',()=>{
 const {entry}=begin(),middle=samplePlan(entry,36000).position;
 const corner=(delta:number):Vec3=>middle.map(n=>n+delta) as [number,number,number];
 const engine=fixture();
 engine.setStudioScene({...engine.snapshot().studio,camera:{blockers:[{
  id:'entry-wall',min:corner(-.02),max:corner(.02),
 }]}},engine.currentRevision,2100);
 engine.tick(4000);const fixed=engine.snapshot().camera;
 expect(fixed.studioHidden).not.toBe(true);
 engine.tick(34000);expect(engine.snapshot().camera.to).toEqual(fixed.to);
 expect(engine.snapshot().camera.reason).not.toBe('AUTO_WIDE_MOTION');
 engine.tick(100000);expect(engine.snapshot().camera.to).toEqual(fixed.to);
 engine.control({type:'overview'},engine.currentRevision,100001);
 expect(engine.snapshot().decision.manualOverview).toBe(true);
 expect(engine.snapshot().camera).toEqual(fixed);
 engine.setStudioScene({...engine.snapshot().studio,camera:{blockers:[]}},engine.currentRevision,100002);
 engine.tick(102000);
 expect(engine.snapshot().camera.reason).toBe('AUTO_WIDE_MOTION');
});

test('a blocker on only the later sweep prevents even a safe entry from starting',()=>{
 const reference=begin();
 reference.engine.tick(40000);const sweep=reference.engine.snapshot().camera;
 const point=samplePlan(sweep,sweep.startMs+sweep.durationMs*.75).position;
 expect(point[0]).toBeGreaterThan(.2);
 const corner=(delta:number):Vec3=>point.map(n=>n+delta) as [number,number,number];
 const engine=fixture(),scene={...engine.snapshot().studio,camera:{blockers:[{
  id:'sweep-wall',min:corner(-.02),max:corner(.02),
 }]}};
 const fixedPose=engine.snapshot().camera.to;
 // The entry stays left of the center axis; this blocker only intersects the
 // later rightward sweep. An endpoint-only/entry-only check would admit it.
 expect(protectStudioCamera(reference.entry,scene,fixedPose).transition).toBe('MOVE');
 expect(protectStudioCamera(sweep,scene,fixedPose).transition).toBe('CUT');
 engine.setStudioScene(scene,engine.currentRevision,2100);
 engine.tick(4000);const fixed=engine.snapshot().camera;
 engine.tick(34000);expect(engine.snapshot().camera).toEqual(fixed);
 engine.tick(100000);expect(engine.snapshot().camera).toEqual(fixed);
});

test('an empty stage and a manually held stage never begin automatic wide motion',()=>{
 const held=fixture(false);
 held.tick(200000);expect(held.snapshot().camera.reason).not.toBe('AUTO_WIDE_MOTION');
 const empty=new AppEngine({source:'demo',serverEpoch:'empty-stage'});
 empty.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
 empty.apply({type:'snapshot',channel:{channelId:'200',name:'Empty',kind:'guild-voice'},participants:[],sourceGeneration:1,receivedAtMs:0});
 empty.tick(2000);empty.tick(200000);
 expect(empty.snapshot().camera.reason).not.toBe('AUTO_WIDE_MOTION');
});
