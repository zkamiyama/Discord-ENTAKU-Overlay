import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {defaultMeshProfile,type MeshAvatarProfile} from '../../src/assets/mesh-profile.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import type {AppSnapshot,Participant,SeatTransform} from '../../src/contracts/domain.ts';
import {MeshAvatarVisual} from '../../src/web/mesh/avatar-visual.ts';
import {StudioModelRegistry} from '../../src/web/studio/model-registry.ts';
import {Avatar} from '../../src/web/overlay/avatar.ts';
import {AvatarEnvelope} from '../../src/web/overlay/avatar-envelope.ts';
import {OverlayScene} from '../../src/web/overlay/scene.ts';
import {avatarFacingYaw} from '../../src/geometry/avatar-facing.ts';

const profile=(userId='100')=>defaultMeshProfile(userId,'a'.repeat(64),{min:[-.3,0,-.15],max:[.3,1.6,.15]});
const person=(userId:string):Participant=>({userId,channelId:'1',username:userId,displayName:userId,presence:'present',speaking:'inactive',voice:{selfMute:false,selfDeaf:false,serverMute:false,serverDeaf:false}});
const seat:SeatTransform={slotIndex:0,position:[0,0,0],baseYawRad:0,faceAnchor:[0,1.25,0],inward:[0,0,1]};
const tick=()=>Bun.sleep(0);
function source(){
  const root=new THREE.Group(),geometry=new THREE.BoxGeometry(.6,1.6,.3),material=new THREE.MeshStandardMaterial();
  root.add(new THREE.Mesh(geometry,material));return root;
}
/** Skip canvas-backed labels while exercising the production render owner. */
function avatar(visual:MeshAvatarVisual,p:MeshAvatarProfile):Avatar{
  const camera=new THREE.PerspectiveCamera();camera.position.set(10,2,10);
  const result=Object.assign(Object.create(Avatar.prototype),{
    root:new THREE.Group(),plate:new THREE.Group(),envelope:new AvatarEnvelope(),
    body:{visible:true,material:{uniforms:{opacity:{value:0}}}},
    outline:{visible:false,material:{uniforms:{strength:{value:0},glowScale:{value:4}}}},
    context:{camera,state:()=>null},profile:p,user:person(p.userId),mesh:visual,gaussian:null,custom:null,
    externalMeshActive:false,gaussianFallback:false,
  }) as Avatar;
  result.root.add(visual.root);return result;
}

test('live mesh retries stop after 500/2000 ms attempts; operator revision restores identical profiles with one shared load',async()=>{
  let now=0,loads=0,repaired=false;
  const registry=new StudioModelRegistry(async()=>{loads++;if(!repaired)throw Error('STUDIO_FILE_CORRUPT');return source();});
  const a=new MeshAvatarVisual(registry,undefined,undefined,()=>now),b=new MeshAvatarVisual(registry,undefined,undefined,()=>now);
  const pa=profile(),pb=profile('101'),left=avatar(a,pa),right=avatar(b,pb),avatars=new Map([[pa.userId,left],[pb.userId,right]]);
  const frame=(connected=true)=>{for(const item of avatars.values())item.render(seat,1/60,now,connected);};
  try{
    await Promise.allSettled([a.setProfile(pa),b.setProfile(pb)]);expect(loads).toBe(1);
    now=499;for(let i=0;i<100;i++)frame();await tick();expect(loads).toBe(1);
    now=500;frame(false);await tick();expect(loads).toBe(1);
    for(let i=0;i<100;i++)frame();await tick();expect(loads).toBe(2);
    now=2499;frame();await tick();expect(loads).toBe(2);
    now=2500;for(let i=0;i<100;i++)frame();await tick();expect(loads).toBe(3);
    expect(a.status.phase).toBe('error');expect(b.status.phase).toBe('error');expect(registry.size).toBe(0);
    const initial=new AppEngine({source:'demo',serverEpoch:'mesh-retry',avatarProfiles:[pa,pb]}).snapshot();
    // StatePublisher may keep all structurally equal references on a save.
    // A revision-only snapshot must still reset failed visuals' retry budgets.
    const world=Object.assign(Object.create(OverlayScene.prototype),{stopped:false,state:initial,studio:{update:async()=>{}},roster:{avatars,sync:()=>{}}}) as OverlayScene;
    now=60000;
    for(let i=1;i<=100;i++){
      world.apply({...initial,seq:i});
      left.user={...left.user,speaking:i%2?'active':'inactive'};frame();
    }
    await tick();expect(loads).toBe(3);
    repaired=true;world.apply({...initial,seq:101,revision:initial.revision+1});
    for(let i=0;i<100;i++)frame();await tick();
    expect(loads).toBe(4);expect(a.status.phase).toBe('ready');expect(b.status.phase).toBe('ready');
    expect(registry.diagnostics()[0]?.references).toBe(2);
    expect(a.geometryRoot).not.toBe(b.geometryRoot);
    world.apply({...initial,seq:102,revision:initial.revision+2});frame();await tick();expect(loads).toBe(4);
  }finally{a.dispose();b.dispose();registry.dispose();}
});

test('a repair revision during an unfinished retry keeps its single request and permits recovery from its late failure',async()=>{
  let now=0,loads=0,reject!:(reason:Error)=>void,repaired=false;
  const registry=new StudioModelRegistry(async()=>{
    loads++;
    if(repaired)return source();
    if(loads===3)return new Promise((_resolve,fail)=>{reject=fail;});
    throw Error('STUDIO_FILE_CORRUPT');
  });
  const visual=new MeshAvatarVisual(registry,undefined,undefined,()=>now);
  try{
    await expect(visual.setProfile(profile())).rejects.toThrow('STUDIO_FILE_CORRUPT');
    now=500;visual.retry();await tick();expect(loads).toBe(2);
    now=2500;visual.retry();await tick();expect(loads).toBe(3);expect(visual.status.phase).toBe('loading');
    visual.resetRetryBudget();for(let i=0;i<100;i++)visual.retry();await tick();expect(loads).toBe(3);
    repaired=true;reject(Error('STUDIO_FILE_CORRUPT'));await tick();expect(visual.status.phase).toBe('error');
    now=2999;visual.retry();await tick();expect(loads).toBe(3);
    now=3000;visual.retry();await tick();expect(loads).toBe(4);expect(visual.status.phase).toBe('ready');
    visual.dispose();visual.resetRetryBudget();now=100000;visual.retry();await tick();expect(loads).toBe(4);
  }finally{visual.dispose();registry.dispose();}
});

test('fallback icon follows the camera until mesh loading succeeds, then the model stays aligned with the seat',async()=>{
  let resolve!:(root:THREE.Group)=>void;
  const registry=new StudioModelRegistry(async()=>new Promise(done=>{resolve=done;}));
  const visual=new MeshAvatarVisual(registry),p=profile(),item=avatar(visual,p),camera=new THREE.Vector3(10,2,10);
  try{
    const pending=visual.setProfile(p);await tick();
    item.render(seat,1/60,0,false);item.faceCamera(camera);
    expect(item.root.rotation.y).toBeCloseTo(avatarFacingYaw(seat.baseYawRad,10,10));
    resolve(source());await pending;item.render(seat,1/60,1,false);item.faceCamera(camera);
    expect(item.root.rotation.y).toBe(seat.baseYawRad);
    const failed=new StudioModelRegistry(async()=>{throw Error('STUDIO_FILE_CORRUPT');});
    const unavailable=new MeshAvatarVisual(failed);item.mesh=unavailable;
    try{
      await expect(unavailable.setProfile(p)).rejects.toThrow();item.render(seat,1/60,2,false);item.faceCamera(camera);
      expect(item.root.rotation.y).toBeCloseTo(avatarFacingYaw(seat.baseYawRad,10,10));
    }finally{unavailable.dispose();failed.dispose();}
  }finally{visual.dispose();registry.dispose();}
});

test('voice events and automatic camera ticks keep the operator revision stable',()=>{
  const engine=new AppEngine({source:'demo',serverEpoch:'mesh-operator-revision'});for(const event of demoEvents())engine.apply(event);
  const before:AppSnapshot=engine.snapshot(),userId=before.participants[0]!.userId;
  for(let i=0;i<20;i++){
    expect(engine.apply({type:'speaking',userId,state:i%2?'inactive':'active',sourceGeneration:1,receivedAtMs:1000+i*1000})).toBe(true);
    engine.tick(1000+i*1000);
    expect(engine.currentRevision).toBe(before.revision);
  }
  engine.setAvatarProfiles([profile(userId)],engine.currentRevision,21000);
  expect(engine.currentRevision).toBe(before.revision+1);
  engine.setAvatarProfiles([profile(userId)],engine.currentRevision,22000);
  expect(engine.currentRevision).toBe(before.revision+2);
});
