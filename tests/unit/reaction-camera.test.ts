import {expect,test} from 'bun:test';
import {MathUtils,PerspectiveCamera,Vector3} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Shot} from '../../src/contracts/domain.ts';
import {makeLayout} from '../../src/geometry/capsule.ts';
import {DEFAULT_DIRECTION} from '../../src/studio/direction.ts';
import {subjectsVisible} from '../../src/domain/camera-composition.ts';
import {avatarFramePoints,fitsCameraFrame,moderatorRearLimit,planCamera,samplePlan,splitPanelCameras,widePose,type AvatarExtent} from '../../src/domain/camera-planner.ts';
import {planReactionCamera} from '../../src/domain/reaction-camera.ts';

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

test('changing clean magnification leaves guest and moderator shoulder compositions unchanged',()=>{
 const {layout,seats,boot}=fixture();
 for(const id of ['0','1']){
  const shot:Shot={kind:'SINGLE',userIds:[id]};
  const base=planCamera(boot,shot,'TEST',seats,layout.straightLength,0,new Map(),0,{...DEFAULT_DIRECTION,closeupScale:1});
  const close=planCamera(boot,shot,'TEST',seats,layout.straightLength,0,new Map(),0,{...DEFAULT_DIRECTION,closeupScale:2});
  expect(base.foregroundUserId).toBeDefined();expect(close.to).toEqual(base.to);
  expect(close.composition).toBe(base.composition);expect(close.foregroundUserId).toBe(base.foregroundUserId);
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

test('wider reaction keeps speaker and listener clear, with a 1.2x wider lens and the existing long MOVE',()=>{
 const {layout,seats,boot}=fixture();
 const speaker=planCamera(boot,{kind:'SINGLE',userIds:['1']},'TEST',seats,layout.straightLength,0);
 for(const listener of ['0','2']){
  const pair:Shot={kind:'TWO_SHOT',userIds:['1',listener]};
  const ordinary=planCamera(speaker,pair,'TEST',seats,layout.straightLength,20000);
  const reaction=planReactionCamera(speaker,'1',listener,'WIDE',seats,layout.straightLength,20000)!;
  expect(reaction).not.toBeNull();expect(reaction.shot).toEqual(pair);expect(reaction.foregroundUserId).toBeUndefined();
  expect(reaction.to.position).toEqual(ordinary.to.position);expect(reaction.to.target).toEqual(ordinary.to.target);
  expect(slope(reaction.to.fov)/slope(ordinary.to.fov)).toBeCloseTo(1.2,12);
  expect(subjectsVisible(reaction.to,pair.userIds,seats,new Map())).toBe(true);
  expect(reaction.transition).toBe('MOVE');expect(reaction.durationMs).toBeGreaterThanOrEqual(1200);
 }
});

test('a held reaction freezes physical interpolation at the supplied server timestamp',()=>{
 const {layout,seats,boot}=fixture(),speaker=planCamera(boot,{kind:'SINGLE',userIds:['1']},'TEST',seats,layout.straightLength,0);
 const reaction=planReactionCamera(speaker,'1','2','WIDE',seats,layout.straightLength,20000)!;
 const frozenAtMs=reaction.startMs+reaction.durationMs/3;
 const held:CameraPlan={...reaction,reaction:{speakerUserId:'1',kind:'WIDE',endMs:reaction.startMs+reaction.durationMs+5000,frozenAtMs}};
 expect(samplePlan(held,100000)).toEqual(samplePlan(reaction,frozenAtMs));
 expect(samplePlan(held,100000)).not.toEqual(reaction.to);
});
