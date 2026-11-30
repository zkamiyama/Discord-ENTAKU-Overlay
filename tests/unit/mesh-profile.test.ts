import {expect,test} from 'bun:test';
import {Box3,Vector3} from 'three';
import {defaultMeshProfile,meshBounds,validateMeshProfile} from '../../src/assets/mesh-profile.ts';
import {avatarEnvelopeBounds,avatarFramingBounds,backProfile,isImageProfile,isMeshProfile,requiredAvatarPitch,validateProfile} from '../../src/assets/avatar-profile.ts';
import {avatarCollisionBounds,desiredAvatarAnchor,resolveAvatarAnchor} from '../../src/studio/avatar-collision.ts';
import {CameraContext} from '../../src/domain/camera-context.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {makeSessionLayout} from '../../src/geometry/capsule.ts';
import type {SeatTransform} from '../../src/contracts/domain.ts';

const sourceBounds={min:[-50,-10,-20] as const,max:[50,190,20] as const};
const profile=()=>defaultMeshProfile('100','a'.repeat(64),sourceBounds);

test('mesh defaults preserve source coordinates and normalize a centimetre-sized body around the face',()=>{
  const p=profile(),b=meshBounds(p);
  expect(p.scale).toBe(.008);expect(p.bounds).toEqual(sourceBounds);expect(p.faceAnchor).toEqual([0,166,0]);
  expect(b.left).toBeCloseTo(-.4);expect(b.right).toBeCloseTo(.4);
  expect(b.top-b.bottom).toBeCloseTo(1.6);expect(b.top).toBeCloseTo(.192);expect(b.back).toBeCloseTo(-.16);
  const turned=meshBounds({...p,yawRad:Math.PI/2});
  expect(turned.left).toBeCloseTo(-.16);expect(turned.right).toBeCloseTo(.16);expect(turned.front).toBeCloseTo(.4);
  expect(isMeshProfile(validateProfile(p))).toBe(true);expect(isImageProfile(p)).toBe(false);expect(backProfile(p)).toBeNull();
  expect(avatarEnvelopeBounds(p)).toEqual(b);expect(avatarFramingBounds(p)).toEqual(b);
});

test('wide source geometry can enter the editor with a valid initial scale',()=>{
  const p=defaultMeshProfile('100','a'.repeat(64),{min:[-5,0,0],max:[5,1,0]}),b=meshBounds(p);
  expect(b.right-b.left).toBeCloseTo(2.8);expect(b.top-b.bottom).toBeCloseTo(.28);
});

test('3D offsets and yaw accept finite values beyond slider ranges while rail growth stays bounded',()=>{
  const p=validateMeshProfile({...profile(),offsetX:10000,offsetY:-20,offsetZ:30,yawRad:Math.PI*20});
  expect(p.offsetX).toBe(10000);expect(p.offsetY).toBe(-20);expect(p.offsetZ).toBe(30);expect(p.yawRad).toBe(Math.PI*20);
  expect(requiredAvatarPitch(p)).toBeCloseTo(2.92);
});

test('mesh profiles reject non-renderable transforms, empty height and mixed avatar payloads',()=>{
  const p=profile();
  for(const key of ['scale','yawRad','offsetX','offsetY','offsetZ'] as const)for(const value of [NaN,Infinity,-Infinity,1e100]){
    expect(()=>validateMeshProfile({...p,[key]:value})).toThrow('MESH_TRANSFORM_INVALID');
  }
  for(const scale of [0,-1,Number.MIN_VALUE])expect(()=>validateMeshProfile({...p,scale})).toThrow('MESH_TRANSFORM_INVALID');
  expect(()=>validateMeshProfile({...p,bounds:{min:[0,1,0],max:[1,1,1]}})).toThrow('MESH_BOUNDS_INVALID');
  expect(()=>validateMeshProfile({...p,bounds:{min:[1,0,0],max:[0,1,1]}})).toThrow('MESH_BOUNDS_INVALID');
  expect(()=>validateMeshProfile({...p,bounds:{min:[-3e38,0,0],max:[3e38,1,1]},scale:2})).toThrow('MESH_TRANSFORM_INVALID');
  expect(()=>validateMeshProfile({...p,faceAnchor:[NaN,0,0]})).toThrow('MESH_TRANSFORM_INVALID');
  expect(()=>validateMeshProfile({...p,image:{width:64,height:64,mime:'image/png'}})).toThrow('INVALID_AVATAR_PROFILE');
});

test('mesh offsets follow seat axes and collision displacement uses the actual volume without mutating settings',()=>{
  const seat:SeatTransform={slotIndex:0,position:[0,0,0],baseYawRad:Math.PI/2,faceAnchor:[0,1.25,0],inward:[1,0,0]};
  const moved={...profile(),offsetX:2,offsetY:1,offsetZ:3};
  const desired=desiredAvatarAnchor(seat,moved);expect(desired[0]).toBeCloseTo(3);expect(desired[1]).toBeCloseTo(2.25);expect(desired[2]).toBeCloseTo(-2);
  const p=profile(),floor=new Box3(new Vector3(-5,-.2,-5),new Vector3(5,0,5)),anchor=resolveAvatarAnchor(seat,p,[floor]);
  const body=avatarCollisionBounds(seat,p).translate(new Vector3(...anchor));
  expect(body.intersectsBox(floor)).toBe(false);expect(anchor[1]).toBeGreaterThan(seat.faceAnchor[1]);
  expect(p.offsetY).toBe(0);expect(p.bounds).toEqual(sourceBounds);
});

test('camera framing follows mesh scale, face anchor and depth in the shared domain geometry',()=>{
  const engine=new AppEngine({source:'demo',serverEpoch:'mesh-camera'});for(const event of demoEvents())engine.apply(event);
  const state=engine.snapshot(),layout=makeSessionLayout(state.session),id=state.participants[0]!.userId;
  const p={...profile(),userId:id,offsetY:.2,offsetZ:.4},b=meshBounds(p);
  const geometry=new CameraContext().geometry(()=>state.session,layout,new Map(state.participants.map(p=>[p.userId,p])),new Map([[id,p]]));
  const extent=geometry.extents.get(id)!;
  expect(extent.faceHalfHeight).toBeCloseTo(.14);expect(extent.bodyBack).toBeCloseTo(b.back);expect(extent.bodyFront).toBeCloseTo(b.front);
  expect(extent.topY).toBeCloseTo(geometry.seats.get(id)!.faceAnchor[1]+b.top);
});
