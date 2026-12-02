import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {isGaussianProfile,isMeshProfile,validateProfile,type AvatarProfile} from '../../src/assets/avatar-profile.ts';
import {validateGaussianProfile} from '../../src/assets/gaussian-profile.ts';
import {defaultMeshProfile} from '../../src/assets/mesh-profile.ts';
import {CameraContext} from '../../src/domain/camera-context.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {makeSessionLayout} from '../../src/geometry/capsule.ts';
import {demoEvents,demoParticipant} from '../../src/replay/demo.ts';
import {DEFAULT_STUDIO_SCENE,STUDIO_COLLISION_VERSION,type StudioScene} from '../../src/studio/manifest.ts';
import {Avatar} from '../../src/web/overlay/avatar.ts';
import {AvatarEnvelope} from '../../src/web/overlay/avatar-envelope.ts';
import {cameraPose} from '../../src/web/overlay/stage-frame.ts';
import type {AppSnapshot,Participant,SeatTransform} from '../../src/contracts/domain.ts';
import {gaussianFixture} from '../helpers/gaussian.ts';

const profiles:AvatarProfile[]=[
 validateProfile({userId:'101',assetId:'a'.repeat(64),image:{width:512,height:512,mime:'image/png'},faceRect:[.25,.1,.5,.35],scale:.9,offsetX:.12,offsetY:-.1}),
 validateGaussianProfile({kind:'gaussian',userId:'102',assetId:'b'.repeat(64),manifest:gaussianFixture().manifest,scale:1,offsetX:.1,offsetY:.12,offsetZ:.2,yawRad:.4}),
 {...defaultMeshProfile('103','c'.repeat(64),{min:[-.3,0,-.15],max:[.3,1.6,.15]}),offsetX:-.14,offsetY:.05,offsetZ:-.2},
];

/** Exercise the production render path without constructing canvas labels or
 * loading assets. The same face placement is used by each body implementation. */
function renderAvatar(person:Participant,profile:AvatarProfile|undefined,state:()=>AppSnapshot):Avatar{
 const camera=new THREE.PerspectiveCamera();camera.position.set(4,2,5);
 return Object.assign(Object.create(Avatar.prototype),{
  root:new THREE.Group(),plate:new THREE.Group(),envelope:new AvatarEnvelope(),
  body:{visible:true,material:{uniforms:{opacity:{value:0}}}},
  outline:{visible:false,material:{uniforms:{strength:{value:0},glowScale:{value:4}}}},
  context:{camera,state},profile,user:person,mesh:null,gaussian:null,custom:null,
  externalMeshActive:false,gaussianFallback:false,
 }) as Avatar;
}

function expectedAnchor(seat:SeatTransform,profile?:AvatarProfile):number[]{
 const depth=isGaussianProfile(profile)||isMeshProfile(profile)?profile.offsetZ:0;
 return new THREE.Vector3(profile?.offsetX??0,profile?.offsetY??0,depth)
  .applyAxisAngle(new THREE.Vector3(0,1,0),seat.baseYawRad)
  .add(new THREE.Vector3(...seat.faceAnchor)).toArray();
}

function engine(studio=DEFAULT_STUDIO_SCENE):AppEngine{
 const result=new AppEngine({source:'demo',serverEpoch:'avatar-anchor',avatarProfiles:profiles,studio});
 for(const event of demoEvents())result.apply(event);
 result.tick(1500);return result;
}

test('legacy room-sized collision boxes never move icons, images, Gaussian or mesh avatars or their camera framing',()=>{
 const reference=engine().snapshot();
 for(const enabled of [true,false])for(const version of [undefined,STUDIO_COLLISION_VERSION]){
  const room:StudioScene={...DEFAULT_STUDIO_SCENE,avatarCollisionEnabled:enabled,objects:[
   {id:'room',kind:'model',bundleId:'d'.repeat(64),transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]},
    collisionBoxes:[{min:[-100,-1,-100],max:[100,6,100]}],...(version===undefined?{}:{collisionVersion:version})},
  ]};
  const current=engine(room),state=current.snapshot(),layout=makeSessionLayout(state.session);
  const byProfile=new Map(state.avatarProfiles.map(profile=>[profile.userId,profile]));
  const geometry=new CameraContext().geometry(()=>state.session,layout,new Map(state.participants.map(person=>[person.userId,person])),byProfile);
  expect(state.seats).toEqual(reference.seats);
  expect(state.camera.to).toEqual(reference.camera.to);
  // The disconnected/loading fallback uses the same face locations.
  expect(cameraPose(state,1500,false)).toEqual(cameraPose(reference,1500,false));
  const savedProfiles=structuredClone(state.avatarProfiles);
  for(const id of ['100','101','102','103']){
   const reservation=state.session.reservations.find(value=>value.userId===id)!;
   const seat=layout.seats[reservation.slotIndex]!,profile=byProfile.get(id),expected=expectedAnchor(seat,profile);
   const avatar=renderAvatar(demoParticipant(id),profile,()=>state);
   avatar.root.position.set(0,100,0);
   for(let frame=0;frame<20;frame++){
    avatar.render(seat,1/60,1500+frame*16,true);
    for(let axis=0;axis<3;axis++)expect(avatar.root.position.getComponent(axis)).toBeCloseTo(expected[axis]!,12);
    expect(avatar.root.position.toArray()).toEqual([...geometry.seats.get(id)!.faceAnchor]);
   }
  }
  expect(state.avatarProfiles).toEqual(savedProfiles);
 }
});

test('enabling legacy collision settings or replacing studio geometry preserves existing avatar positions',()=>{
 const current=engine(),before=current.snapshot();
 const room:StudioScene={...before.studio,avatarCollisionEnabled:true,objects:[
  {id:'solid-room',kind:'box',size:[40,12,40],color:'#ffffff',transform:{position:[0,5,0],yawDeg:45,scale:[1,1,1]}},
 ]};
 current.setStudioScene(room,before.revision,1500);
 const after=current.snapshot();
 expect(after.seats).toEqual(before.seats);
 expect(after.avatarProfiles).toEqual(before.avatarProfiles);
 expect(after.camera.to).toEqual(before.camera.to);
 current.setStudioScene({...room,avatarCollisionEnabled:false},after.revision,1500);
 expect(current.snapshot().camera.to).toEqual(before.camera.to);
});
