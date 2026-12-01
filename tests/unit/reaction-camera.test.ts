import {expect,test} from 'bun:test';
import {MathUtils,PerspectiveCamera,Vector3} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Shot} from '../../src/contracts/domain.ts';
import {makeLayout} from '../../src/geometry/capsule.ts';
import {DEFAULT_DIRECTION} from '../../src/studio/direction.ts';
import {avatarOccluder,DEFAULT_EXTENT,subjectsVisible} from '../../src/domain/camera-composition.ts';
import {avatarFramePoints,fitsCameraFrame,moderatorRearLimit,planCamera,samplePlan,splitPanelCameras,widePose,type AvatarExtent} from '../../src/domain/camera-planner.ts';
import {planReactionCamera,reactionSlideCandidates} from '../../src/domain/reaction-camera.ts';
import {TABLE} from '../../src/domain/defaults.ts';

function fixture(count=6){
 const layout=makeLayout(count),seats=new Map(layout.seats.map((seat,index)=>[String(index),seat]));
 const pose=widePose(layout.straightLength);
 const boot:CameraPlan={id:0,shot:{kind:'WIDE',userIds:[]},reason:'TEST',transition:'CUT',from:pose,to:pose,startMs:0,durationMs:0};
 return {layout,seats,boot};
}
const slope=(fov:number)=>Math.tan(MathUtils.degToRad(fov)/2);
function faceHeight(pose:CameraPose,seat:SeatTransform):number {
 const camera=new PerspectiveCamera(pose.fov,16/9,.15,1000);
 camera.position.fromArray(pose.position);camera.lookAt(...pose.target);camera.updateMatrixWorld(true);
 const top=new Vector3().fromArray(seat.faceAnchor).add(new Vector3(0,.17,0)).project(camera);
 const bottom=new Vector3().fromArray(seat.faceAnchor).add(new Vector3(0,-.17,0)).project(camera);
 return top.y-bottom.y;
}

test('an ordinary clean close-up magnifies 1.3x optically while keeping the face and nameplate safe',()=>{
 const {layout,seats,boot}=fixture(),only=new Map([['0',seats.get('0')!]]),shot:Shot={kind:'SINGLE',userIds:['0']};
 const base=planCamera(boot,shot,'TEST',only,layout.straightLength,0,new Map(),0,{...DEFAULT_DIRECTION,closeupScale:1});
 const close=planCamera(boot,shot,'TEST',only,layout.straightLength,0);
 expect(close.foregroundUserId).toBeUndefined();expect(close.to.position).toEqual(base.to.position);
 expect(slope(base.to.fov)/slope(close.to.fov)).toBeCloseTo(1.3,12);
 expect(close.to.fov).toBeCloseTo(17,1);
 expect(faceHeight(close.to,only.get('0')!)/faceHeight(base.to,only.get('0')!)).toBeCloseTo(1.3,1);
 expect(subjectsVisible(close.to,shot.userIds,only,new Map())).toBe(true);
 expect(fitsCameraFrame(close.to,avatarFramePoints(only.get('0')!,{halfWidth:.28,topY:1.53,bottomY:.97}))).toBe(true);
});

test('clean magnification keeps guest shoulders unchanged and applies to the moderator clean shot',()=>{
 const {layout,seats,boot}=fixture();
 for(const id of ['0','1']){
  const shot:Shot={kind:'SINGLE',userIds:[id]};
  const base=planCamera(boot,shot,'TEST',seats,layout.straightLength,0,new Map(),0,{...DEFAULT_DIRECTION,closeupScale:1});
  const close=planCamera(boot,shot,'TEST',seats,layout.straightLength,0,new Map(),0,{...DEFAULT_DIRECTION,closeupScale:2});
  if(id==='0'){
   expect(base.foregroundUserId).toBeUndefined();expect(close.foregroundUserId).toBeUndefined();
   expect(close.composition).toBe('MODERATOR_SINGLE');expect(close.to.fov).toBeLessThan(base.to.fov);
   expect(subjectsVisible(close.to,[id],seats,new Map())).toBe(true);
  }else{
   expect(base.foregroundUserId).toBeDefined();expect(close.to).toEqual(base.to);
   expect(close.composition).toBe(base.composition);expect(close.foregroundUserId).toBe(base.foregroundUserId);
  }
 }
});

test('clean split panels apply optical magnification within their real portrait frame',()=>{
 const {layout,seats}=fixture(),sameSide=new Map([...seats].filter(([id])=>id==='1'||id==='3'));
 const base=splitPanelCameras(['1','3'],sameSide,layout.straightLength,new Map(),0,{...DEFAULT_DIRECTION,closeupScale:1})!;
 const close=splitPanelCameras(['1','3'],sameSide,layout.straightLength)!;
 expect(close).not.toBeNull();
 close.forEach((panel,index)=>{
  expect(panel.foregroundUserId).toBeUndefined();expect(panel.pose.position).toEqual(base[index]!.pose.position);
  expect(slope(base[index]!.pose.fov)/slope(panel.pose.fov)).toBeGreaterThan(1.2);
  expect(slope(base[index]!.pose.fov)/slope(panel.pose.fov)).toBeLessThanOrEqual(1.3);
  expect(subjectsVisible(panel.pose,[panel.userId],sameSide,new Map(),.15,8/9)).toBe(true);
 });
});

test('large clean portraits reduce magnification before cropping configured geometry',()=>{
 const {layout,seats,boot}=fixture(),only=new Map([['0',seats.get('0')!]]),shot:Shot={kind:'SINGLE',userIds:['0']};
 const extent:AvatarExtent={halfWidth:1.8,topY:3.4,bottomY:.5,faceHalfWidth:.4,faceHalfHeight:.6,back:-.8,front:.8};
 const extents=new Map([['0',extent]]);
 const base=planCamera(boot,shot,'TEST',only,layout.straightLength,0,extents,0,{...DEFAULT_DIRECTION,closeupScale:1});
 const close=planCamera(boot,shot,'TEST',only,layout.straightLength,0,extents,0,{...DEFAULT_DIRECTION,closeupScale:2});
 expect(close.to.position).toEqual(base.to.position);
 expect(slope(base.to.fov)/slope(close.to.fov)).toBeGreaterThanOrEqual(1);
 expect(slope(base.to.fov)/slope(close.to.fov)).toBeLessThan(2);
 expect(subjectsVisible(close.to,shot.userIds,only,extents)).toBe(true);
 expect(fitsCameraFrame(close.to,avatarFramePoints(only.get('0')!,extent))).toBe(true);
});

test('clean close-ups retain the established related pair MOVE in both directions',()=>{
 const {layout,seats,boot}=fixture(8),sameSide=new Map([...seats].filter(([id])=>id==='3'||id==='5'));
 const solo=planCamera(boot,{kind:'SINGLE',userIds:['3']},'TEST',sameSide,layout.straightLength,0);
 const pair=planCamera(solo,{kind:'TWO_SHOT',userIds:['3','5']},'TEST',sameSide,layout.straightLength,2000);
 expect(solo.composition).toBe('SINGLE_CLEAN');expect(pair.transition).toBe('MOVE');expect(pair.durationMs).toBeGreaterThanOrEqual(1200);
 const back=planCamera(pair,{kind:'SINGLE',userIds:['3']},'TEST',sameSide,layout.straightLength,5000);
 expect(back.transition).toBe('MOVE');expect(back.durationMs).toBeGreaterThanOrEqual(950);
 for(const plan of [pair,back]){
  expect(samplePlan(plan,plan.startMs+500)).not.toEqual(plan.to);
  expect(samplePlan(plan,plan.startMs+plan.durationMs)).toEqual(plan.to);
 }
});

test('reaction close-up shows a present listener without introducing a foreground shoulder',()=>{
 const {layout,seats,boot}=fixture();
 const speaker=planCamera(boot,{kind:'SINGLE',userIds:['1']},'TEST',seats,layout.straightLength,0);
 for(const listener of ['0','2']){
  const reaction=planReactionCamera(speaker,'1',listener,'CLOSE',seats,layout.straightLength,20000)!;
  expect(reaction).not.toBeNull();expect(reaction.shot).toEqual({kind:'SINGLE',userIds:[listener]});
  expect(reaction.foregroundUserId).toBeUndefined();expect(reaction.reaction).toBeUndefined();
  expect(reaction.to.position[2]).toBeGreaterThanOrEqual(moderatorRearLimit(layout.straightLength));
  expect(subjectsVisible(reaction.to,[listener],seats,new Map())).toBe(true);
 }
 expect(planReactionCamera(speaker,'1','1','CLOSE',seats,layout.straightLength,20000)).toBeNull();
 expect(planReactionCamera(speaker,'1','99','CLOSE',seats,layout.straightLength,20000)).toBeNull();
});

test('wider reaction centers the speaker, retains both subjects and uses only safe related moves',()=>{
 const {layout,seats,boot}=fixture();
 const speaker=planCamera(boot,{kind:'SINGLE',userIds:['1']},'TEST',seats,layout.straightLength,0);
 for(const listener of ['0','2']){
  const pair:Shot={kind:'TWO_SHOT',userIds:['1',listener]};
  const ordinary=planCamera(speaker,pair,'TEST',seats,layout.straightLength,20000);
  const reaction=planReactionCamera(speaker,'1',listener,'WIDE',seats,layout.straightLength,20000)!;
  expect(reaction).not.toBeNull();expect(reaction.shot).toEqual(pair);expect(reaction.foregroundUserId).toBeUndefined();
  expect(reaction.to.target).toEqual(seats.get('1')!.faceAnchor);
  expect(slope(reaction.to.fov)/slope(ordinary.to.fov)).toBeCloseTo(1.2,12);
  expect(subjectsVisible(reaction.to,pair.userIds,seats,new Map())).toBe(true);
  if(listener==='0'){
   expect(reaction.transition).toBe('MOVE');expect(reaction.durationMs).toBeGreaterThanOrEqual(1200);
  }else{
   // The closer speaker-anchored view is clear, but its entrance from this OTS
   // cannot clear all bodies. Keep the ordinary safe CUT policy for that path.
   expect(reaction.transition).toBe('CUT');expect(reaction.durationMs).toBe(0);
  }
 }
});

test('a held reaction freezes physical interpolation at the supplied server timestamp',()=>{
 const {layout,seats,boot}=fixture(),speaker=planCamera(boot,{kind:'SINGLE',userIds:['1']},'TEST',seats,layout.straightLength,0);
 const reaction=planReactionCamera(speaker,'1','0','WIDE',seats,layout.straightLength,20000)!;
 expect(reaction.transition).toBe('MOVE');
 const frozenAtMs=reaction.startMs+reaction.durationMs/3;
 const held:CameraPlan={...reaction,reaction:{speakerUserId:'1',kind:'WIDE',endMs:reaction.startMs+reaction.durationMs+5000,frozenAtMs}};
 expect(samplePlan(held,100000)).toEqual(samplePlan(reaction,frozenAtMs));
 expect(samplePlan(held,100000)).not.toEqual(reaction.to);
});

function expectCentered(pose:CameraPose,seat:SeatTransform):void {
 const camera=new PerspectiveCamera(pose.fov,16/9,.15,1000);
 camera.position.fromArray(pose.position);camera.lookAt(...pose.target);camera.updateMatrixWorld(true);
 const face=new Vector3().fromArray(seat.faceAnchor).project(camera);
 expect(face.x).toBeCloseTo(0,10);expect(face.y).toBeCloseTo(0,10);
}
function slideFixture(){
 const seat=(x:number,z:number,slotIndex:number):SeatTransform=>({slotIndex,position:[x,0,z],faceAnchor:[x,1.25,z],inward:[0,0,1],baseYawRad:0});
 const seats=new Map([['speaker',seat(0,0,0)],['listener',seat(1.2,0,1)]]);
 const pose:CameraPose={position:[0,1.25,8],target:seats.get('speaker')!.faceAnchor,fov:45};
 const plan:CameraPlan={id:7,shot:{kind:'TWO_SHOT',userIds:['speaker','listener']},reason:'REACTION_WIDE',transition:'MOVE',
  from:pose,to:pose,startMs:1000,durationMs:600,composition:'TWO_SHOT'};
 return {seats,plan,seat};
}
const thinExtent:AvatarExtent={halfWidth:.008,topY:1.26,bottomY:1.24,bodyBack:-.005,bodyFront:.005};

test('reaction travel uses one lateral direction and camera lookAt keeps the real speaker centered',()=>{
 const {layout,seats,boot}=fixture();
 const plan=planReactionCamera(boot,'1','0','WIDE',seats,layout.straightLength,20000)!;
 const candidate=reactionSlideCandidates(plan,'1','0',seats,layout.straightLength)[0]!;
 expect(candidate).toBeDefined();expect(candidate.startMs).toBe(plan.startMs+plan.durationMs);
 expect(candidate.durationMs).toBe(5000);
 const reaction:CameraPlan={...plan,reaction:{speakerUserId:'1',kind:'WIDE',slideTo:candidate.to.position,endMs:candidate.startMs+candidate.durationMs}};
 const start=new Vector3().fromArray(plan.to.position),delta=new Vector3().fromArray(candidate.to.position).sub(start),direction=delta.clone().normalize();
 expect(delta.length()).toBeCloseTo(DEFAULT_DIRECTION.reactionSlideDistance,12);
 let previous=-1;
 for(let i=0;i<=50;i++){
  const pose=samplePlan(reaction,candidate.startMs+candidate.durationMs*i/50),travel=new Vector3().fromArray(pose.position).sub(start);
  expect(travel.dot(direction)).toBeGreaterThanOrEqual(previous-1e-12);previous=travel.dot(direction);
  expect(travel.clone().cross(direction).length()).toBeLessThan(1e-10);
  expect(pose.position[1]).toBe(plan.to.position[1]);expect(pose.target).toEqual(seats.get('1')!.faceAnchor);expect(pose.fov).toBe(plan.to.fov);
  expectCentered(pose,seats.get('1')!);expect(subjectsVisible(pose,['1','0'],seats,new Map())).toBe(true);
 }
 expect(samplePlan(reaction,candidate.startMs+candidate.durationMs+100000).position).toEqual(candidate.to.position);
});

test('the per-cut direction and alternate distances are repeatable and strip all entrance metadata',()=>{
 const {seats,plan}=slideFixture();
 const decorated:CameraPlan={...plan,switchStyle:'LEFT_IN',switchAmplitude:1.3,via:[0,6,8],
  reaction:{speakerUserId:'speaker',kind:'WIDE',endMs:10000,frozenAtMs:1200}};
 const candidates=reactionSlideCandidates(decorated,'speaker','listener',seats,0,new Map(),0,DEFAULT_DIRECTION,'replay');
 expect(candidates).toEqual(reactionSlideCandidates(decorated,'speaker','listener',seats,0,new Map(),0,DEFAULT_DIRECTION,'replay'));
 expect(candidates.map(p=>p.to.position[0])).toEqual([.6,-.6,.3,-.3,.15,-.15]);
 for(const candidate of candidates){
  expect(candidate.transition).toBe('MOVE');expect(candidate.from).toEqual(plan.to);
  expect(candidate.startMs).toBe(1600);expect(candidate.durationMs).toBe(5000);
  expect(candidate.switchStyle).toBeUndefined();expect(candidate.switchAmplitude).toBeUndefined();expect(candidate.via).toBeUndefined();expect(candidate.reaction).toBeUndefined();
 }
 const directions=new Set(Array.from({length:16},(_,id)=>Math.sign(reactionSlideCandidates({...plan,id},'speaker','listener',seats,0,new Map(),0,DEFAULT_DIRECTION,'replay')[0]!.to.position[0])));
 expect(directions.size).toBe(2);
});

test('a thin avatar crossing the camera segment rejects that direction even when both endpoints are clear',()=>{
 const {seats,plan,seat}=slideFixture();seats.set('blocker',seat(.3,8,2));
 const extents=new Map([['blocker',thinExtent]]),box=avatarOccluder(seats.get('blocker')!,thinExtent).expandByScalar(.08);
 const end:CameraPose={...plan.to,position:[.6,1.25,8]};
 expect(box.containsPoint(new Vector3().fromArray(plan.to.position))).toBe(false);
 expect(box.containsPoint(new Vector3().fromArray(end.position))).toBe(false);
 expect(subjectsVisible(plan.to,['speaker','listener'],seats,extents)).toBe(true);
 expect(subjectsVisible(end,['speaker','listener'],seats,extents)).toBe(true);
 const candidates=reactionSlideCandidates(plan,'speaker','listener',seats,0,extents,0,DEFAULT_DIRECTION,'replay');
 expect(candidates[0]!.to.position[0]).toBe(-.6);
 expect(candidates.some(p=>p.to.position[0]===.6)).toBe(false);
});

test('a mid-path face occlusion rejects a slide whose starting and final pictures both look clear',()=>{
 const {seats,plan,seat}=slideFixture();seats.set('blocker',seat(.15,4,2));
 const extents=new Map([['blocker',thinExtent]]),end:CameraPose={...plan.to,position:[.6,1.25,8]};
 expect(subjectsVisible(plan.to,['speaker','listener'],seats,extents)).toBe(true);
 expect(subjectsVisible(end,['speaker','listener'],seats,extents)).toBe(true);
 expect(subjectsVisible({...plan.to,position:[.3,1.25,8]},['speaker','listener'],seats,extents)).toBe(false);
 const candidates=reactionSlideCandidates(plan,'speaker','listener',seats,0,extents,0,DEFAULT_DIRECTION,'replay');
 expect(candidates[0]!.to.position[0]).toBe(-.6);
 expect(candidates.some(p=>p.to.position[0]===.6)).toBe(false);
});

test('shorter one-way travel remains available when both full-distance paths hit avatars',()=>{
 const {seats,plan,seat}=slideFixture();
 seats.set('right',seat(.5,8,2));seats.set('left',seat(-.5,8,3));
 const extents=new Map([['right',thinExtent],['left',thinExtent]]);
 const candidates=reactionSlideCandidates(plan,'speaker','listener',seats,0,extents,0,DEFAULT_DIRECTION,'replay');
 expect(candidates.map(p=>p.to.position[0])).toEqual([.3,-.3,.15,-.15]);
});

test('slide planning respects an opt-out, missing subjects, unsafe poses and an unchanged speaker target',()=>{
 const {seats,plan}=slideFixture();
 expect(reactionSlideCandidates(plan,'speaker','listener',seats,0,new Map(),0,{...DEFAULT_DIRECTION,reactionSlideDistance:0})).toEqual([]);
 expect(reactionSlideCandidates(plan,'speaker','missing',seats,0)).toEqual([]);
 expect(reactionSlideCandidates({...plan,studioHidden:true},'speaker','listener',seats,0)).toEqual([]);
 expect(reactionSlideCandidates({...plan,to:{...plan.to,target:[.5,1.25,0]}},'speaker','listener',seats,0)).toEqual([]);
 expect(reactionSlideCandidates({...plan,to:{...plan.to,position:[0,TABLE.topY+.1,8]}},'speaker','listener',seats,0)).toEqual([]);
 expect(reactionSlideCandidates({...plan,to:{...plan.to,position:[0,1.25,moderatorRearLimit(0)-.1]}},'speaker','listener',seats,0)).toEqual([]);
});

test('small and large layouts retain both subjects along slides with icons and configured GS depth',()=>{
 const gaussian:AvatarExtent={halfWidth:.42,topY:2.1,bottomY:.65,back:-.45,front:.55,
  bodyHalfWidth:.5,bodyTopY:2.25,bodyBottomY:.45,bodyBack:-.6,bodyFront:.65,
  faceHalfWidth:.23,faceHalfHeight:.3,faceBack:-.15,faceFront:.2};
 for(const count of [4,8,16,32])for(const useGaussian of [false,true]){
  const {layout,seats:original,boot}=fixture(count),offsetZ=useGaussian?2.25:0;
  const seats=new Map([...original].map(([id,seat]):[string,SeatTransform]=>[id,{...seat,
   position:[seat.position[0],seat.position[1],seat.position[2]+offsetZ],faceAnchor:[seat.faceAnchor[0],seat.faceAnchor[1],seat.faceAnchor[2]+offsetZ]}]));
  const extents=useGaussian?new Map([['1',gaussian],['0',gaussian]]):new Map<string,AvatarExtent>();
  const plan=planReactionCamera(boot,'1','0','WIDE',seats,layout.straightLength,5000,extents,offsetZ)!;
  expect(plan).not.toBeNull();expect(plan.foregroundUserId).toBeUndefined();expect(plan.to.target).toEqual(seats.get('1')!.faceAnchor);
  const candidates=reactionSlideCandidates(plan,'1','0',seats,layout.straightLength,extents,offsetZ);
  expect(candidates.length).toBeGreaterThan(0);
  const candidate=candidates[0]!,contact=[...seats].map(([id,seat])=>avatarOccluder(seat,extents.get(id)??DEFAULT_EXTENT).expandByScalar(.08));
  for(let i=0;i<=40;i++){
   const pose=samplePlan(candidate,candidate.startMs+candidate.durationMs*i/40),position=new Vector3().fromArray(pose.position);
   expect(pose.position[2]).toBeGreaterThanOrEqual(moderatorRearLimit(layout.straightLength,offsetZ));
   expect(pose.position[1]).toBeGreaterThan(TABLE.topY+.12);
   expect(contact.some(box=>box.containsPoint(position))).toBe(false);
   expect(subjectsVisible(pose,['1','0'],seats,extents)).toBe(true);expectCentered(pose,seats.get('1')!);
  }
 }
});
