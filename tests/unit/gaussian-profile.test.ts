import {defaultGaussianManifest} from '../../src/assets/gaussian-store.ts';
import {gaussianNormalization} from '../../src/web/gaussian/transform.ts';
import {Box3,Vector3} from 'three';
import {expect,test} from 'bun:test';
import {validateProfile,avatarEnvelopeBounds,avatarFramingBounds,requiredAvatarPitch,isGaussianProfile} from '../../src/assets/avatar-profile.ts';
import {validateGaussianManifest,validateGaussianSettings,gaussianFaceSize,safeGaussianPath} from '../../src/assets/gaussian-profile.ts';
import {CameraContext} from '../../src/domain/camera-context.ts';
import {gaussianFixture} from '../helpers/gaussian.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {makeSessionLayout} from '../../src/geometry/capsule.ts';
const manifest=gaussianFixture().manifest;
const profile=()=>validateProfile({kind:'gaussian',userId:'1',assetId:'a'.repeat(64),manifest,scale:1,offsetX:0,offsetY:0,offsetZ:0,yawRad:0});
test('Gaussian geometry uses real face anchor, rotated 3D body and crop without image fields',()=>{
  const p=profile();expect(isGaussianProfile(p)).toBe(true);expect(p).not.toHaveProperty('faceRect');expect(p).not.toHaveProperty('image');
  const body=avatarEnvelopeBounds(p);expect(body.top).toBeCloseTo(.30);expect(body.bottom).toBeCloseTo(-1.41);expect(requiredAvatarPitch(p)).toBeCloseTo(.88);
  const rotated=validateProfile({...p,yawRad:Math.PI/2});expect(avatarEnvelopeBounds(rotated).right).toBeCloseTo(.29);expect(requiredAvatarPitch(rotated)).toBeCloseTo(.70);
  const crop=validateProfile({...p,manifest:{...manifest,framingBounds:{min:[-.31,1.05,-.30],max:[.31,1.65,.30]}}});expect(avatarFramingBounds(crop).bottom).toBeCloseTo(-.30);expect(avatarEnvelopeBounds(crop).bottom).toBeCloseTo(-1.41);
  if(!isGaussianProfile(p))throw new Error();expect(gaussianFaceSize(p)).toEqual({halfWidth:.30,halfHeight:expect.closeTo(.30,7)});
});
test('invalid canonical geometry, source axes, nonuniform scale and identities are rejected',()=>{
  expect(()=>validateGaussianManifest({...manifest,userId:'123'})).toThrow('GAUSSIAN_MANIFEST_INVALID');
  expect(()=>validateGaussianManifest({...manifest,coordinates:{units:'m',up:'+Y',forward:'-Y'}})).toThrow('GAUSSIAN_COORDINATES_INVALID');
  expect(()=>validateGaussianManifest({...manifest,normalization:{...manifest.normalization,scale:[1,2,1]}})).toThrow('GAUSSIAN_TRANSFORM_INVALID');
  expect(()=>validateGaussianManifest({...manifest,normalization:{...manifest.normalization,rotation:[NaN,0,0]}})).toThrow('GAUSSIAN_TRANSFORM_INVALID');
  expect(()=>validateGaussianManifest({...manifest,bodyBounds:{min:[0,0,0],max:[0,1,1]}})).toThrow('GAUSSIAN_BOUNDS_INVALID');
  expect(()=>validateGaussianManifest({...manifest,faceAnchor:[20,0,0]})).toThrow('GAUSSIAN_FACE_OUTSIDE_BOUNDS');
  expect(()=>validateGaussianManifest({...manifest,framingBounds:{min:[-1,0,-1],max:[1,.9,1]}})).toThrow('GAUSSIAN_FACE_OUTSIDE_BOUNDS');
  expect(()=>validateProfile({...profile(),scale:Infinity})).toThrow('GAUSSIAN_TRANSFORM_INVALID');
  expect(()=>validateProfile({...profile(),kind:'vrm'})).toThrow('INVALID_AVATAR_PROFILE');
});
test('placement roundtrips without a user identity and budget is one finite integer',()=>{
  const placement={scale:.8,offsetX:.1,offsetY:-.1,offsetZ:.2,yawRad:.5};
  expect(validateGaussianManifest({...manifest,placement}).placement).toEqual(placement);
  expect(validateGaussianSettings()).toEqual({lodSplatCount:500000});
  for(const n of [999,8_000_001,NaN,Infinity,1000.5])expect(()=>validateGaussianSettings({lodSplatCount:n})).toThrow();
});
test('bundle paths reject traversal, URI references, control characters and ambiguous encodings',()=>{
  for(const path of ['../avatar.ply','/avatar.ply','C:\\avatar.ply','x//a.ply','x/./a.ply','https://evil/avatar.ply','x/%2e%2e/a.ply','x\0.ply','x/a.ply?x','x/a.ply '])expect(()=>safeGaussianPath(path)).toThrow('GAUSSIAN_PATH_REJECTED');
  expect(safeGaussianPath('character/avatar.ply')).toBe('character/avatar.ply');
});
test('camera context applies seat-local offsets and uses Gaussian face dimensions for all shot planners',()=>{
  const engine=new AppEngine({source:'demo',serverEpoch:'test'});for(const e of demoEvents())engine.apply(e);const state=engine.snapshot();
  const participant=state.participants.find(p=>p.presence==='present')!,id=participant.userId,p=validateProfile({...profile(),userId:id,offsetX:.1,offsetY:.2,offsetZ:.25});
  const layout=makeSessionLayout(state.session),context=new CameraContext();
  const geometry=context.geometry(()=>state.session,layout,new Map(state.participants.map(p=>[p.userId,p])),new Map([[id,p]]));
  const reservation=state.session.reservations.find(r=>r.userId===id)!,seat=layout.seats[reservation.slotIndex]!,actual=geometry.seats.get(id)!;
  expect(actual.faceAnchor[0]).toBeCloseTo(seat.faceAnchor[0]+Math.cos(seat.baseYawRad)*.1+Math.sin(seat.baseYawRad)*.25);
  expect(actual.faceAnchor[1]).toBeCloseTo(seat.faceAnchor[1]+.2);
  expect(geometry.extents.get(id)?.faceHalfWidth).toBeCloseTo(.30);expect(geometry.extents.get(id)?.faceHalfHeight).toBeCloseTo(.30);
});

test('new raw imports use +Z up and -X forward before fitting source bounds',()=>{
 const source={format:'ply' as const,splatCount:100,bounds:{min:[10,20,30] as const,max:[12,21,34] as const}};
 const m=validateGaussianManifest(defaultGaussianManifest('character.ply',source));
 expect(m.coordinates).toEqual({units:'m',up:'+Z',forward:'-X'});
 expect(m.normalization.scale).toBeCloseTo(.4);
 const box=new Box3(new Vector3(...source.bounds.min),new Vector3(...source.bounds.max)).applyMatrix4(gaussianNormalization(m));
 expect(box.min.toArray()).toEqual([expect.closeTo(-.2),expect.closeTo(0),expect.closeTo(-.4)]);
 expect(box.max.toArray()).toEqual([expect.closeTo(.2),expect.closeTo(1.6),expect.closeTo(.4)]);
 expect(m.faceAnchor[1]).toBeCloseTo(1.48);
 expect(new Vector3(0,0,1).transformDirection(gaussianNormalization(m)).toArray()).toEqual([0,1,0]);
 expect(new Vector3(-1,0,0).transformDirection(gaussianNormalization(m)).toArray()).toEqual([0,0,1]);
});
test('manual offsets outside the slider survive profile and portable placement without growing the desk past its limit',()=>{
 const placement={scale:1,offsetX:2.123456,offsetY:-4,offsetZ:10,yawRad:0};
 const p=validateProfile({...profile(),...placement,manifest:{...manifest,placement}});
 expect(p).toMatchObject(placement);expect(p.manifest.placement).toEqual(placement);
 expect(requiredAvatarPitch(p)).toBeCloseTo(2.92);
 const engine=new AppEngine({source:'demo',serverEpoch:'manual-offsets'});for(const e of demoEvents())engine.apply(e);
 const id=engine.snapshot().participants[0]!.userId;
 engine.setAvatarProfiles([{...p,userId:id}],engine.snapshot().revision,1000);
 expect(engine.snapshot().avatarProfiles[0]).toMatchObject(placement);
 for(const value of [NaN,Infinity,-Infinity,Number.MAX_VALUE])expect(()=>validateProfile({...p,offsetX:value})).toThrow('GAUSSIAN_TRANSFORM_INVALID');
});
