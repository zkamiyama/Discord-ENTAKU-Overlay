import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {defaultMeshProfile,type MeshAvatarProfile} from '../../src/assets/mesh-profile.ts';
import {MeshAvatarVisual,measureMeshBounds,meshLocalTransform,meshLoadErrorCode,type MeshLoadStatus} from '../../src/web/mesh/avatar-visual.ts';
import {StudioModelRegistry} from '../../src/web/studio/model-registry.ts';
import {meshSpeechGlowForObject} from '../../src/web/studio/mesh-speech.ts';

const id=(digit:string)=>digit.repeat(64);
function asset(){
  const root=new THREE.Group(),geometry=new THREE.BoxGeometry(.6,1.6,.3);
  const texture=new THREE.Texture(),material=new THREE.MeshStandardMaterial({color:0x5a87bc,metalness:.7,roughness:.2,map:texture});
  const mesh=new THREE.Mesh(geometry,material);mesh.position.y=.8;root.add(mesh);
  let geometryDisposals=0,textureDisposals=0;
  geometry.addEventListener('dispose',()=>geometryDisposals++);texture.addEventListener('dispose',()=>textureDisposals++);
  return {root,mesh,geometry,material,texture,geometryDisposals:()=>geometryDisposals,textureDisposals:()=>textureDisposals};
}
const profile=(assetId=id('a')):MeshAvatarProfile=>defaultMeshProfile('100',assetId,{min:[-.3,0,-.15],max:[.3,1.6,.15]});
const tick=()=>Bun.sleep(0);

test('mesh avatar preserves authored transforms and PBR, with independent speech and shared environment',async()=>{
  const source=asset(),environment=new THREE.Texture();let loads=0,environmentDisposals=0;
  source.root.position.set(2,3,4);source.root.rotation.set(.1,.2,.3);source.root.scale.set(2,3,4);
  source.root.updateMatrix();const authored=source.root.matrix.clone();
  environment.addEventListener('dispose',()=>environmentDisposals++);
  const registry=new StudioModelRegistry(async()=>{loads++;return source.root;});
  const left=new MeshAvatarVisual(registry,undefined,environment),right=new MeshAvatarVisual(registry,undefined,environment);
  try{
    const p=profile();await Promise.all([left.setProfile(p),right.setProfile({...p,userId:'101'})]);
    expect(loads).toBe(1);expect(registry.diagnostics()[0]?.references).toBe(2);
    const l=left.geometryRoot!.children[0] as THREE.Mesh,r=right.geometryRoot!.children[0] as THREE.Mesh;
    const lm=l.material as THREE.MeshStandardMaterial,rm=r.material as THREE.MeshStandardMaterial;
    expect(left.geometryRoot!.matrix.equals(authored)).toBe(true);
    expect(l.geometry).toBe(source.geometry);expect(r.geometry).toBe(source.geometry);
    expect(lm).not.toBe(source.material);expect(lm).not.toBe(rm);
    expect(lm).toBeInstanceOf(THREE.MeshStandardMaterial);expect(lm.metalness).toBe(.7);expect(lm.roughness).toBe(.2);
    expect(lm.map).toBe(source.texture);expect(lm.envMap).toBe(environment);expect(source.material.envMap).toBeNull();
    expect(l.layers.isEnabled(0)).toBe(true);expect(l.layers.isEnabled(1)).toBe(false);
    left.update(.4,1,4);right.update(1,0,4);
    expect(lm.opacity).toBeCloseTo(.4);expect(rm.opacity).toBe(1);expect(source.material.opacity).toBe(1);
    expect(l.children).toHaveLength(0);expect(r.children).toHaveLength(0);
    expect(meshSpeechGlowForObject(left.geometryRoot!)?.active).toBe(true);
    expect(meshSpeechGlowForObject(right.geometryRoot!)?.active).toBe(false);
    const changed={...p,scale:2,yawRad:Math.PI/2,faceAnchor:[.3,.5,.7] as const};
    await left.setProfile(changed);expect(loads).toBe(1);
    const anchored=new THREE.Vector3(...changed.faceAnchor).applyMatrix4(left.model.matrix);
    expect(anchored.length()).toBeLessThan(1e-10);
    expect(left.model.matrix.equals(meshLocalTransform(changed))).toBe(true);
    expect(left.geometryRoot!.matrix.equals(authored)).toBe(true);
    left.dispose();expect(source.geometryDisposals()).toBe(0);expect(source.textureDisposals()).toBe(0);
    expect(environmentDisposals).toBe(0);expect(registry.diagnostics()[0]?.references).toBe(1);
  }finally{left.dispose();right.dispose();registry.dispose();}
  expect(source.geometryDisposals()).toBe(1);expect(source.textureDisposals()).toBe(1);expect(environmentDisposals).toBe(0);
  environment.dispose();
});

test('different asset loading uses fallback and reverting cancels it without reloading the active asset',async()=>{
  const first=asset(),late=asset();let resolve!:(value:THREE.Group)=>void,loads=0;
  const registry=new StudioModelRegistry(async key=>{loads++;return key===id('a')?first.root:new Promise(done=>{resolve=done;});});
  const visual=new MeshAvatarVisual(registry);
  try{
    const p=profile();await visual.setProfile(p);const active=visual.geometryRoot;
    const pending=visual.setProfile(profile(id('b')));await tick();
    expect(visual.status.phase).toBe('loading');expect(visual.geometryRoot).toBeUndefined();expect(visual.model.visible).toBe(false);
    await visual.setProfile({...p,scale:1.1});
    expect(visual.status.phase).toBe('ready');expect(visual.geometryRoot).toBe(active);expect(visual.model.visible).toBe(true);
    resolve(late.root);await pending;await tick();
    expect(late.geometryDisposals()).toBe(1);expect(visual.geometryRoot).toBe(active);expect(loads).toBe(2);
    expect(first.geometryDisposals()).toBe(0);expect(registry.diagnostics()).toHaveLength(1);
  }finally{visual.dispose();registry.dispose();}
});

test('late replacements and dispose cannot attach old models or leave references',async()=>{
  const pending=new Map<string,(root:THREE.Group)=>void>();
  const registry=new StudioModelRegistry(async key=>new Promise(resolve=>pending.set(key,resolve)));
  const statuses:MeshLoadStatus[]=[],visual=new MeshAvatarVisual(registry,value=>statuses.push(value));
  const a=asset(),b=asset(),c=asset();
  const old=visual.setProfile(profile(id('a')));await tick();
  const latest=visual.setProfile(profile(id('b')));await tick();
  pending.get(id('b'))!(b.root);await latest;
  pending.get(id('a'))!(a.root);await old;await tick();
  expect(a.geometryDisposals()).toBe(1);expect(b.geometryDisposals()).toBe(0);expect(visual.status.phase).toBe('ready');
  const active=visual.geometryRoot;
  const closing=visual.setProfile(profile(id('c')));await tick();visual.dispose();const count=statuses.length;
  pending.get(id('c'))!(c.root);await closing;await tick();
  expect(c.geometryDisposals()).toBe(1);expect(b.geometryDisposals()).toBe(1);expect(registry.size).toBe(0);
  expect(statuses).toHaveLength(count);expect(visual.root.children).toHaveLength(0);expect(active?.parent).toBeNull();
  registry.dispose();
});

test('failed replacement reports safe error, supports retry, and releases previous asset on success',async()=>{
  const first=asset(),second=asset();let attempts=0;
  const registry=new StudioModelRegistry(async key=>{
    if(key===id('a'))return first.root;
    if(++attempts===1)throw Error('http://private/model.glb?secret=credential');
    return second.root;
  });
  const visual=new MeshAvatarVisual(registry);
  try{
    await visual.setProfile(profile());
    await expect(visual.setProfile(profile(id('b')))).rejects.toThrow();
    expect(visual.status).toEqual({phase:'error',code:'MESH_LOAD_FAILED'});
    expect(visual.geometryRoot).toBeUndefined();expect(first.geometryDisposals()).toBe(0);
    await visual.setProfile(profile(id('b')));expect(attempts).toBe(2);
    expect(visual.status.phase).toBe('ready');expect(first.geometryDisposals()).toBe(1);
  }finally{visual.dispose();registry.dispose();}
  expect(second.geometryDisposals()).toBe(1);
});

test('transforms edited during one unfinished load are applied to the completed model',async()=>{
  const source=asset();let resolve!:(root:THREE.Group)=>void,loads=0;
  const registry=new StudioModelRegistry(async()=>{loads++;return new Promise(done=>{resolve=done;});});
  const visual=new MeshAvatarVisual(registry),p=profile();
  try{
    const first=visual.setProfile(p);await tick();
    const current={...p,scale:1.4,yawRad:.5};const second=visual.setProfile(current);
    expect(second).toBe(first);resolve(source.root);await second;
    expect(loads).toBe(1);expect(visual.model.matrix.equals(meshLocalTransform(current))).toBe(true);
  }finally{visual.dispose();registry.dispose();}
});

test('authored avatar lights are disabled without hiding descendant geometry or changing cached source',async()=>{
  const source=asset(),light=new THREE.PointLight(0xffffff,20);light.add(source.mesh);source.root.add(light);
  const registry=new StudioModelRegistry(async()=>source.root),visual=new MeshAvatarVisual(registry);
  try{
    await visual.setProfile(profile());
    const copy=visual.geometryRoot!.children[0] as THREE.PointLight;
    expect(copy.intensity).toBe(0);expect(copy.layers.mask).toBe(0);expect(copy.visible).toBe(true);
    expect(copy.children[0]!.visible).toBe(true);expect(light.intensity).toBe(20);
    visual.update(0,1);expect(visual.geometryRoot!.visible).toBe(false);expect(visual.model.visible).toBe(false);
    visual.update(1,1);expect(visual.geometryRoot!.visible).toBe(true);
  }finally{visual.dispose();registry.dispose();}
});

test('precise mesh bounds include authored nested transforms and reject empty or invalid geometry',()=>{
  const source=asset();source.root.position.set(2,3,4);source.mesh.scale.set(2,3,4);
  const bounds=measureMeshBounds(source.root);
  expect(bounds.min[0]).toBeCloseTo(1.4);expect(bounds.max[0]).toBeCloseTo(2.6);
  expect(bounds.min[1]).toBeCloseTo(1.4);expect(bounds.max[1]).toBeCloseTo(6.2);
  expect(()=>measureMeshBounds(new THREE.Group())).toThrow('MESH_GEOMETRY_MISSING');
  source.geometry.getAttribute('position').setY(0,NaN);
  expect(()=>measureMeshBounds(source.root)).toThrow('MESH_BOUNDS_INVALID');
  source.geometry.dispose();source.material.dispose();source.texture.dispose();
  expect(meshLoadErrorCode(Error('STUDIO_DEPENDENCY_MISSING'))).toBe('STUDIO_DEPENDENCY_MISSING');
});

test('skin clones and bones remain independent while borrowing the source geometry',async()=>{
  const source=asset(),geometry=source.geometry;
  const count=geometry.getAttribute('position').count,indices=new Uint16Array(count*4),weights=new Float32Array(count*4);
  for(let i=0;i<weights.length;i+=4)weights[i]=1;
  geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(indices,4));geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
  const bone=new THREE.Bone(),skin=new THREE.SkinnedMesh(geometry,source.material);skin.add(bone);skin.bind(new THREE.Skeleton([bone]));source.root.remove(source.mesh);source.root.add(skin);
  const registry=new StudioModelRegistry(async()=>source.root),a=new MeshAvatarVisual(registry),b=new MeshAvatarVisual(registry);
  try{
    await Promise.all([a.setProfile(profile()),b.setProfile({...profile(),userId:'101'})]);
    const left=a.geometryRoot!.children[0] as THREE.SkinnedMesh,right=b.geometryRoot!.children[0] as THREE.SkinnedMesh;
    expect(left.skeleton).not.toBe(skin.skeleton);expect(left.skeleton).not.toBe(right.skeleton);
    expect(left.skeleton.bones[0]).not.toBe(right.skeleton.bones[0]);expect(left.geometry).toBe(geometry);
    left.skeleton.bones[0]!.position.x=2;
    expect(right.skeleton.bones[0]!.position.x).toBe(0);expect(bone.position.x).toBe(0);
  }finally{a.dispose();b.dispose();registry.dispose();}
});
