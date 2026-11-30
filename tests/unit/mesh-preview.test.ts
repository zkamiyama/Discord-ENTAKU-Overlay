import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {MeshPreview,type MeshPreviewDependencies} from '../../src/web/dock/mesh-preview.ts';
import {defaultMeshProfile} from '../../src/assets/mesh-profile.ts';
import type {MeshLoadStatus} from '../../src/web/mesh/avatar-visual.ts';
import type {PreviewStage} from '../../src/web/studio/preview.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';
import {DEFAULT_QUALITY} from '../../src/studio/quality.ts';
import {DEFAULT_POST} from '../../src/studio/post-effects.ts';

const id=(digit:string)=>digit.repeat(64),tick=()=>Bun.sleep(0);
function fixture(load:MeshPreviewDependencies['load']){
  const scene=new THREE.Scene(),texture=new THREE.Texture();let stageDisposals=0,envDisposals=0;
  const stage={scene,renderer:{} as THREE.WebGLRenderer,camera:new THREE.PerspectiveCamera(),controls:{target:new THREE.Vector3(),update(){}},qualitySettings:{...DEFAULT_QUALITY},postSettings:{...DEFAULT_POST},dispose(){stageDisposals++;}} as unknown as PreviewStage;
  const statuses:MeshLoadStatus[]=[];
  const preview=new MeshPreview({} as HTMLCanvasElement,{} as StudioClient,status=>statuses.push(status),{stage:()=>stage,load,environment:()=>({texture,dispose(){envDisposals++;texture.dispose();}})});
  return {preview,stage,statuses,stageDisposals:()=>stageDisposals,envDisposals:()=>envDisposals};
}
function asset(){
  const root=new THREE.Group(),geometry=new THREE.BoxGeometry(.6,1.6,.3),material=new THREE.MeshStandardMaterial();
  const mesh=new THREE.Mesh(geometry,material);mesh.position.y=.8;root.add(mesh);
  let disposed=0;geometry.addEventListener('dispose',()=>disposed++);
  return {root,disposed:()=>disposed};
}

test('preview measures source vertices and hands its retained asset to the visual without decoding again',async()=>{
  const model=asset();let loads=0;
  const f=fixture(async()=>{loads++;return model.root;});
  try{
    const bounds=await f.preview.inspect(id('a'));
    expect(bounds.min[1]).toBeCloseTo(0);expect(bounds.max[1]).toBeCloseTo(1.6);
    const profile=defaultMeshProfile('100',id('a'),bounds);
    f.preview.update(profile);await tick();
    expect(loads).toBe(1);expect(f.statuses.at(-1)?.phase).toBe('ready');
    const loading=f.statuses.filter(value=>value.phase==='loading').length;
    f.preview.update({...profile,scale:profile.scale*1.2,offsetX:.4});await tick();
    expect(loads).toBe(1);expect(f.statuses.filter(value=>value.phase==='loading')).toHaveLength(loading);
    expect(f.stage.scene.children[0]!.position.x).toBe(-.4);expect(model.disposed()).toBe(0);
    expect(f.stage.qualitySettings).toMatchObject({ao:'off',gi:'off',reflections:false});expect(DEFAULT_QUALITY.reflections).toBe(true);
  }finally{f.preview.dispose();f.preview.dispose();}
  expect(model.disposed()).toBe(1);expect(f.stageDisposals()).toBe(1);expect(f.envDisposals()).toBe(1);
  expect(f.stage.scene.children).toHaveLength(0);
});

test('cancelled and superseded inspections cannot replace the newest candidate',async()=>{
  const pending=new Map<string,(value:THREE.Group)=>void>(),a=asset(),b=asset();
  const f=fixture(async(_client,_renderer,key)=>new Promise(resolve=>pending.set(key,resolve)));
  try{
    const old=f.preview.inspect(id('a'));const caught=old.catch(error=>error);await tick();
    const latest=f.preview.inspect(id('b'));await tick();
    pending.get(id('b'))!(b.root);const bounds=await latest;
    pending.get(id('a'))!(a.root);await caught;await tick();
    expect(a.disposed()).toBe(1);expect(b.disposed()).toBe(0);expect(f.statuses.at(-1)?.phase).toBe('ready');
    f.preview.update(defaultMeshProfile('100',id('b'),bounds));await tick();
    expect(f.statuses.at(-1)?.phase).toBe('ready');expect(b.disposed()).toBe(0);
  }finally{f.preview.dispose();}
  expect(b.disposed()).toBe(1);
});

test('closing during inspection aborts work, releases a late scene, and never notifies the closed editor',async()=>{
  let resolve!:(value:THREE.Group)=>void;const model=asset(),f=fixture(async()=>new Promise(done=>{resolve=done;}));
  const inspection=f.preview.inspect(id('a')).catch(error=>error);await tick();
  f.preview.dispose();const count=f.statuses.length;resolve(model.root);await inspection;await tick();
  expect(model.disposed()).toBe(1);expect(f.statuses).toHaveLength(count);expect(f.stageDisposals()).toBe(1);expect(f.envDisposals()).toBe(1);
});

test('external inspection cancellation settles immediately and frees the delayed result',async()=>{
  let resolve!:(value:THREE.Group)=>void;const model=asset(),f=fixture(async()=>new Promise(done=>{resolve=done;}));
  const controller=new AbortController(),job=f.preview.inspect(id('a'),controller.signal).catch(error=>error);await tick();
  controller.abort();const error=await job;expect(error).toBeInstanceOf(Error);
  resolve(model.root);await tick();expect(model.disposed()).toBe(1);expect(f.statuses.some(status=>status.phase==='error')).toBe(false);
  f.preview.dispose();
});

test('a previous visual completing after failed inspection cannot overwrite that candidate error',async()=>{
  let resolve!:(value:THREE.Group)=>void;const model=asset();
  const f=fixture(async(_client,_renderer,key)=>{
    if(key===id('b'))throw Error('STUDIO_DEPENDENCY_MISSING');
    return new Promise(done=>{resolve=done;});
  });
  try{
    f.preview.update(defaultMeshProfile('100',id('a'),{min:[-.3,0,-.15],max:[.3,1.6,.15]}));await tick();
    await expect(f.preview.inspect(id('b'))).rejects.toThrow('STUDIO_DEPENDENCY_MISSING');
    const last=f.statuses.at(-1),count=f.statuses.length;
    expect(last).toEqual({phase:'error',code:'STUDIO_DEPENDENCY_MISSING'});
    resolve(model.root);await tick();expect(f.statuses).toHaveLength(count);expect(f.statuses.at(-1)).toBe(last);
  }finally{f.preview.dispose();}
  expect(model.disposed()).toBe(1);
});
