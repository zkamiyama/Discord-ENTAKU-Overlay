import {expect,test} from 'bun:test';
import {PerspectiveCamera,Vector3} from 'three';
import {makeLayout} from '../../src/geometry/capsule.ts';
import {planCamera,splitPanelCameras,widePose,type AvatarExtent} from '../../src/domain/camera-planner.ts';
import {subjectsVisible,avatarOccluder,DEFAULT_EXTENT} from '../../src/domain/camera-composition.ts';
import type {CameraPlan,CameraPose,SeatTransform,Shot} from '../../src/contracts/domain.ts';
function scene(count=6){const l=makeLayout(count),m=new Map(l.seats.map((s,i)=>[String(i),s]));const pose=widePose(l.straightLength);const old:CameraPlan={id:0,shot:{kind:'WIDE',userIds:[]},reason:'BOOT',transition:'CUT',from:pose,to:pose,startMs:0,durationMs:0};return {l,m,old};}
function cameraFor(pose:CameraPose,aspect=16/9):PerspectiveCamera {
 const camera=new PerspectiveCamera(pose.fov,aspect,.15,1000);
 camera.position.fromArray(pose.position);camera.lookAt(...pose.target);camera.updateMatrixWorld(true);return camera;
}
function faceHeight(pose:CameraPose,seat:SeatTransform):number {
 const camera=cameraFor(pose),top=new Vector3().fromArray(seat.faceAnchor).add(new Vector3(0,.17,0)).project(camera);
 const bottom=new Vector3().fromArray(seat.faceAnchor).add(new Vector3(0,-.17,0)).project(camera);
 return (top.y-bottom.y)/2;
}
function foregroundArea(pose:CameraPose,seat:SeatTransform,extent=DEFAULT_EXTENT,aspect=16/9):number {
 const camera=cameraFor(pose,aspect),box=avatarOccluder(seat,extent),points:Vector3[]=[];
 for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z])points.push(new Vector3(x,y,z).project(camera));
 const width=Math.max(0,Math.min(1,Math.max(...points.map(p=>p.x)))-Math.max(-1,Math.min(...points.map(p=>p.x))));
 const height=Math.max(0,Math.min(1,Math.max(...points.map(p=>p.y)))-Math.max(-1,Math.min(...points.map(p=>p.y))));
 return width*height/4;
}
test('single speaker is filmed from behind the opposing seat, never the table centre',()=>{
 const {l,m,old}=scene();const shot:Shot={kind:'SINGLE',userIds:['1']};const p=planCamera(old,shot,'TEST',m,l.straightLength,0);
 expect(p.composition).toBe('SINGLE_OTS');expect(p.foregroundUserId).toBe('2');expect(p.to.position[0]).toBeGreaterThan(m.get('2')!.position[0]);
 expect(subjectsVisible(p.to,shot.userIds,m,new Map())).toBe(true);
});
test('telephoto shoulder shots enlarge the speaking face while retaining a bounded foreground edge',()=>{
 for(const count of [4,6,10,16]){
  const {l,m,old}=scene(count);
  for(const id of ['1','2']){
   const p=planCamera(old,{kind:'SINGLE',userIds:[id]},'TEST',m,l.straightLength,0),seat=m.get(id)!;
   expect(p.composition).toBe('SINGLE_OTS');expect(p.foregroundUserId).toBeDefined();
   // Compare actual Three.js projections with the former 22-degree view from
   // the same tripod, aimed just below the speaking face.
   const previous:CameraPose={position:p.to.position,target:[seat.faceAnchor[0],seat.faceAnchor[1]-.08,seat.faceAnchor[2]],fov:22};
   expect(faceHeight(p.to,seat)/faceHeight(previous,seat)).toBeGreaterThan(1.4);
   expect(faceHeight(p.to,seat)).toBeGreaterThan(.20);
   expect(faceHeight(p.to,seat)).toBeLessThan(.24);
   expect(p.to.fov).toBeLessThan(16);
   expect(subjectsVisible(p.to,[id],m,new Map())).toBe(true);
   const area=foregroundArea(p.to,m.get(p.foregroundUserId!)!);
   expect(area).toBeGreaterThanOrEqual(.01);expect(area).toBeLessThanOrEqual(.38);
  }
 }
});
test('moderator single shots never introduce an opposing shoulder, including reassigned hosts and split panels',()=>{
 for(const count of [4,8,16])for(const hosts of [[0],[1,3]]){
  const l=makeLayout(count,1.1,hosts),m=new Map(l.seats.map((seat,i)=>[String(i),seat])),pose=widePose(l.straightLength);
  const old:CameraPlan={id:0,shot:{kind:'WIDE',userIds:[]},reason:'BOOT',transition:'CUT',from:pose,to:pose,startMs:0,durationMs:0};
  for(const slot of hosts){
   const id=String(slot),p=planCamera(old,{kind:'SINGLE',userIds:[id]},'TEST',m,l.straightLength,0);
   expect(p.shot).toEqual({kind:'SINGLE',userIds:[id]});expect(p.composition).toBe('MODERATOR_SINGLE');
   expect(p.foregroundUserId).toBeUndefined();expect(subjectsVisible(p.to,[id],m,new Map())).toBe(true);
   const guest=[...m].find(([,seat])=>seat.zone!=='moderator')![0];
   const panels=splitPanelCameras([id,guest],m,l.straightLength)!;
   expect(panels).not.toBeNull();expect(panels[0].foregroundUserId).toBeUndefined();
   expect(subjectsVisible(panels[0].pose,[id],m,new Map(),.15,8/9)).toBe(true);
  }
 }
});
test('telephoto framing keeps large subject envelopes and narrow split views clear',()=>{
 const {l,m,old}=scene(10);
 const extent:AvatarExtent={halfWidth:.7,topY:2.6,bottomY:.65,back:-.4,front:.35,faceHalfWidth:.25,faceHalfHeight:.3};
 const extents=new Map([['1',extent]]);
 const p=planCamera(old,{kind:'SINGLE',userIds:['1']},'TEST',m,l.straightLength,0,extents);
 expect(p.shot).toEqual({kind:'SINGLE',userIds:['1']});expect(subjectsVisible(p.to,['1'],m,extents)).toBe(true);
 const panels=splitPanelCameras(['1','3'],m,l.straightLength,extents)!;expect(panels).not.toBeNull();
 for(const panel of panels){
  expect(subjectsVisible(panel.pose,[panel.userId],m,extents,.15,8/9)).toBe(true);
  if(panel.foregroundUserId){
   const area=foregroundArea(panel.pose,m.get(panel.foregroundUserId)!,extents.get(panel.foregroundUserId)??DEFAULT_EXTENT,8/9);
   expect(area).toBeGreaterThanOrEqual(.01);expect(area).toBeLessThanOrEqual(.38);
  }
 }
 // A still wider asset blocks the neighbouring panel's line of sight. Keep
 // the safety fallback instead of cropping or selecting a hidden subject.
 const blocked=new Map([['1',{...extent,halfWidth:.85}]]);
 const fallback=planCamera(old,{kind:'SPLIT',userIds:['1','3']},'TEST',m,l.straightLength,0,blocked);
 expect(fallback.shot.kind).toBe('WIDE');expect(fallback.panels).toBeUndefined();
 expect(fallback.visibilityReason).toBe('NO_CLEAR_COMPOSITION');
});
test('a tall wide foreground is moved around using the full image envelope, not its camera crop',()=>{
 const {l,m,old}=scene();const extents=new Map<string,AvatarExtent>([['2',{halfWidth:.2,topY:1.5,bottomY:1,bodyHalfWidth:1.25,bodyTopY:2.8,bodyBottomY:.75}]]);
 const p=planCamera(old,{kind:'SINGLE',userIds:['1']},'TEST',m,l.straightLength,0,extents);
 expect(subjectsVisible(p.to,['1'],m,extents)).toBe(true);
 expect(avatarOccluder(m.get('2')!,extents.get('2')!).max.y).toBe(2.8);
 expect(p.visibilityReason).not.toBe('NO_CLEAR_COMPOSITION');
});
test('absent participants cannot be selected as a foreground and single fallback is clear',()=>{
 const {l,m,old}=scene();m.delete('2');m.delete('4');m.delete('0');m.delete('5');
 const p=planCamera(old,{kind:'SINGLE',userIds:['1']},'TEST',m,l.straightLength,0);
 expect(p.foregroundUserId).toBeUndefined();expect(p.composition).toBe('SINGLE_CLEAN');expect(subjectsVisible(p.to,['1'],m,new Map())).toBe(true);
});
