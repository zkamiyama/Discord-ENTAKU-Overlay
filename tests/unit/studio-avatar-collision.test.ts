import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {avatarCollisionBounds,desiredAvatarAnchor,resolveAvatarAnchor,studioAvatarColliders} from '../../src/studio/avatar-collision.ts';
import {DEFAULT_STUDIO_SCENE,validateStudioScene,type StudioScene} from '../../src/studio/manifest.ts';
import type {SeatTransform} from '../../src/contracts/domain.ts';
import {collectStudioCollisionBoxes,hideStudioCollisionMarkers} from '../../src/web/studio/collision-proxies.ts';
import {gaussianFixture} from '../helpers/gaussian.ts';
import {validateGaussianProfile} from '../../src/assets/gaussian-profile.ts';
import {CameraContext} from '../../src/domain/camera-context.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {makeSessionLayout} from '../../src/geometry/capsule.ts';

const vec=(a:number,b:number,c:number)=>new THREE.Vector3(a,b,c);
const box=(a:[number,number,number],b:[number,number,number])=>new THREE.Box3(vec(...a),vec(...b));
const seat:SeatTransform={slotIndex:0,position:[0,0,0],baseYawRad:0,faceAnchor:[0,1.25,0],inward:[0,0,1]};
const profile=validateGaussianProfile({kind:'gaussian',assetId:'a'.repeat(64),userId:'100',manifest:gaussianFixture(0).manifest,scale:1,offsetX:0,offsetY:0,offsetZ:0,yawRad:0});
function free(s:SeatTransform,p:typeof profile|undefined,obstacles:THREE.Box3[]){
 const resolved=resolveAvatarAnchor(s,p,obstacles),body=avatarCollisionBounds(s,p).translate(new THREE.Vector3(...resolved));
 expect(obstacles.every(o=>!o.intersectsBox(body))).toBe(true);return resolved;
}
test('collision resolves a floor upward, overlapping walls in one escape and preserves safe positions',()=>{
 const floor=box([-5,-.2,-5],[5,0,5]),at=free(seat,profile,[floor]);
 expect(at[0]).toBe(0);expect(at[2]).toBe(0);expect(at[1]).toBeGreaterThan(1.25);
 const obstacles=[box([-.6,.1,-1],[.2,2,1]),box([.1,.1,-1],[.6,2,1]),floor];
 const a=free(seat,undefined,obstacles);expect(a).toEqual(resolveAvatarAnchor(seat,undefined,obstacles));
 const safe={...seat,faceAnchor:[4,1.25,0] as const};expect(resolveAvatarAnchor(safe,undefined,obstacles)).toEqual(safe.faceAnchor);
 expect(resolveAvatarAnchor(seat,profile,[])).toEqual(desiredAvatarAnchor(seat,profile));
});
test('model transform and table anchor are applied once and hidden studios have no colliders',()=>{
 const scene:StudioScene={...DEFAULT_STUDIO_SCENE,tableAnchor:{position:[10,2,3],yawDeg:90},objects:[
  {id:'wall',kind:'model',bundleId:'a'.repeat(64),transform:{position:[10,2,3],yawDeg:90,scale:[2,1,1]},collisionBoxes:[{min:[-1,0,-.5],max:[1,3,.5]}]},
  {id:'actor',kind:'model',speakerUserId:'100',bundleId:'b'.repeat(64),transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]},collisionBoxes:[{min:[-1,0,-1],max:[1,2,1]}]}
 ]};
 const colliders=studioAvatarColliders(validateStudioScene(scene),0);
 expect(colliders).toHaveLength(1);expect(colliders[0]!.min.x).toBeCloseTo(-2);expect(colliders[0]!.max.z).toBeCloseTo(.5);
 free(seat,profile,colliders);
 expect(studioAvatarColliders({...scene,avatarCollisionEnabled:false},0)).toEqual([]);
 expect(studioAvatarColliders(scene,17)).toEqual([]);
});
test('camera subject uses the identical displaced face and saved profile is not changed',()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'collision-test'});
 for(const event of demoEvents())engine.apply(event);
 const state=engine.snapshot(),layout=makeSessionLayout(state.session),id=state.participants[0]!.userId;
 const rawSeat=layout.seats[state.session.reservations.find(r=>r.userId===id)!.slotIndex]!;
 const p={...profile,userId:id};
 const scene:StudioScene={...DEFAULT_STUDIO_SCENE,objects:[{id:'floor',kind:'plane',size:[50,50],color:'#ffffff',transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}}]};
 const geometry=new CameraContext().geometry(()=>state.session,layout,new Map(state.participants.map(p=>[p.userId,p])),new Map([[id,p]]),scene);
 expect(geometry.seats.get(id)!.faceAnchor).toEqual(free(rawSeat,p,studioAvatarColliders(scene,layout.straightLength)));
 expect(geometry.extents.get(id)!.bodyBottomY).toBeGreaterThan(0);
 expect(p.offsetY).toBe(0);
});
test('merged room shell leaves interior free; explicit collision meshes override visible geometry',async()=>{
 const root=new THREE.Group(),geometry=new THREE.BoxGeometry(12,6,12),material=new THREE.MeshBasicMaterial(),room=new THREE.Mesh(geometry,material);
 room.position.y=3;root.add(room);
 try{
  const generated=await collectStudioCollisionBoxes(root);
  expect(generated.length).toBeGreaterThan(1);
  const colliders=generated.map(b=>new THREE.Box3(new THREE.Vector3(...b.min),new THREE.Vector3(...b.max)));
  expect(resolveAvatarAnchor(seat,undefined,colliders)).toEqual(seat.faceAnchor);
  const proxy=new THREE.Mesh(new THREE.BoxGeometry(1,2,1),material);proxy.name='COLLIDER_wall';proxy.position.set(2,1,0);root.add(proxy);
  const explicit=await collectStudioCollisionBoxes(root);
  expect(explicit).toEqual([{min:[1.5,0,-.5],max:[2.5,2,.5]}]);
  hideStudioCollisionMarkers(root);expect(proxy.visible).toBe(false);expect(room.visible).toBe(true);
  proxy.geometry.dispose();
 }finally{geometry.dispose();material.dispose();}
});
test('coalesced proxy budget keeps every mesh covered in model-local space',async()=>{
 const root=new THREE.Group(),geometry=new THREE.BoxGeometry(.2,.2,.2),material=new THREE.MeshBasicMaterial();
 root.position.set(10,5,-20);
 for(let i=0;i<100;i++){const mesh=new THREE.Mesh(geometry,material);mesh.position.set(i*.25,0,0);root.add(mesh);}
 try{
  const boxes=await collectStudioCollisionBoxes(root,16);
  expect(boxes.length).toBeLessThanOrEqual(16);
  for(let i=0;i<100;i++)expect(boxes.some(b=>b.min[0]<=i*.25&&b.max[0]>=i*.25&&b.min[1]<=0&&b.max[1]>=0)).toBe(true);
 }finally{geometry.dispose();material.dispose();}
});
