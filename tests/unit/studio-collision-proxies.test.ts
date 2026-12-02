import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {collectStudioCollisionBoxes,hideStudioCollisionMarkers} from '../../src/web/studio/collision-proxies.ts';
import type {StudioCollisionBox} from '../../src/studio/manifest.ts';

const material=new THREE.MeshBasicMaterial();
const vec=(x:number,y:number,z:number)=>new THREE.Vector3(x,y,z);
const boxes=(proxies:StudioCollisionBox[])=>proxies.map(b=>new THREE.Box3(vec(...b.min),vec(...b.max)));
const empty=(proxies:StudioCollisionBox[],min:[number,number,number],max:[number,number,number])=>boxes(proxies).every(box=>!box.intersectsBox(new THREE.Box3(vec(...min),vec(...max))));
function horizontal(width:number,depth:number,y=0):THREE.BufferGeometry{
 const x=width/2,z=depth/2;
 return new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute([-x,y,-z,x,y,-z,x,y,z,-x,y,-z,x,y,z,-x,y,z],3));
}
function dispose(root:THREE.Object3D):void{
 const geometries=new Set<THREE.BufferGeometry>();root.traverse(object=>{if(object instanceof THREE.Mesh)geometries.add(object.geometry);});
 for(const geometry of geometries)geometry.dispose();
}

test('small joined room shells preserve the empty interior without a mesh-size threshold',async()=>{
 const root=new THREE.Group(),room=new THREE.Mesh(new THREE.BoxGeometry(3,2.5,3),material);room.position.y=1.25;root.add(room);
 try{
  const result=await collectStudioCollisionBoxes(root);
  expect(result.length).toBeGreaterThan(1);
  expect(empty(result,[-.5,.5,-.5],[.5,2,.5])).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(0,0,0)))).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(0,2.5,0)))).toBe(true);
 }finally{dispose(root);}
});

test('over 64 separated fixtures and a room retain their surfaces without filling the seats',async()=>{
 const root=new THREE.Group(),room=new THREE.Mesh(new THREE.BoxGeometry(12,6,12),material),fixture=new THREE.BoxGeometry(.12,.12,.12);
 room.position.y=3;root.add(room);
 for(const side of [-1,1])for(let row=0;row<5;row++)for(let column=0;column<10;column++){
  const mesh=new THREE.Mesh(fixture,material);mesh.position.set(side*4,.7+row*.6,-4+column*.8);root.add(mesh);
 }
 try{
  const result=await collectStudioCollisionBoxes(root);
  expect(result.length).toBeGreaterThan(64);
  expect(empty(result,[-2,.2,-2],[2,4,2])).toBe(true);
  expect(empty(result,[3.9,.9,-4.1],[4.1,1.1,-3.9])).toBe(true);
  for(const side of [-1,1])for(let row=0;row<5;row++)for(let column=0;column<10;column++)expect(boxes(result).some(box=>box.containsPoint(vec(side*4+.06,.7+row*.6,-4+column*.8)))).toBe(true);
 }finally{dispose(root);}
});

test('disconnected faces in the same normal slab do not become one solid band',async()=>{
 const left=horizontal(2,2,1).translate(-3,0,0),right=horizontal(2,2,1).translate(3,0,0),merged=mergeGeometries([left,right]);
 left.dispose();right.dispose();
 const root=new THREE.Mesh(merged,material);
 try{
  const result=await collectStudioCollisionBoxes(root);
  expect(result).toHaveLength(2);
  expect(empty(result,[-1,.8,-1],[1,1.2,1])).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(-3,1,0)))).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(3,1,0)))).toBe(true);
 }finally{dispose(root);}
});

test('coplanar adjacent surface cells compact exactly and preserve a thin floor and ceiling',async()=>{
 const floor=horizontal(8,8),ceiling=horizontal(8,8,3),merged=mergeGeometries([floor,ceiling]);floor.dispose();ceiling.dispose();
 const root=new THREE.Mesh(merged,material);
 try{
  const result=await collectStudioCollisionBoxes(root,2);
  expect(result).toHaveLength(2);
  for(const box of result){expect(box.max[1]-box.min[1]).toBeCloseTo(.01,6);expect(box.max[0]-box.min[0]).toBe(8);expect(box.max[2]-box.min[2]).toBe(8);}
  expect(empty(result,[-1,.05,-1],[1,2.95,1])).toBe(true);
 }finally{dispose(root);}
});

test('triangular and slanted surfaces leave nonintersecting cells empty regardless of winding',async()=>{
 const vertices=[0,0,0,4,0,0,0,4,4],forward=new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(vertices,3)),material);
 const backward=new THREE.Mesh(forward.geometry.clone().setIndex([2,1,0]),material);
 try{
  const a=await collectStudioCollisionBoxes(forward),b=await collectStudioCollisionBoxes(backward);
  expect(a).toEqual(b);
  expect(empty(a,[3,3,3],[3.5,3.5,3.5])).toBe(true);
  expect(empty(a,[1,0,2],[1.25,.25,2.25])).toBe(true);
  expect(boxes(a).some(box=>box.containsPoint(vec(1,1,1)))).toBe(true);
 }finally{dispose(forward);dispose(backward);}
});

test('instance transforms are applied separately in model-local coordinates',async()=>{
 const parent=new THREE.Group(),root=new THREE.Group(),geometry=new THREE.BoxGeometry(.5,1,.5),instances=new THREE.InstancedMesh(geometry,material,2);
 parent.position.set(30,2,-40);root.position.set(10,5,-20);root.rotation.y=.8;root.scale.set(2,1,3);parent.add(root);
 instances.setMatrixAt(0,new THREE.Matrix4().makeTranslation(-3,1,0));instances.setMatrixAt(1,new THREE.Matrix4().makeTranslation(3,1,0));root.add(instances);
 try{
  const result=await collectStudioCollisionBoxes(root);
  expect(empty(result,[-1,.2,-1],[1,2,1])).toBe(true);
  const bounds=boxes(result);expect(bounds.some(box=>box.containsPoint(vec(-3.25,1,0)))).toBe(true);expect(bounds.some(box=>box.containsPoint(vec(3.25,1,0)))).toBe(true);
  expect(result.every(box=>box.min[0]>-4&&box.max[0]<4)).toBe(true);
 }finally{dispose(root);}
});

test('morph and skin vertex positions are used instead of undeformed geometry bounds',async()=>{
 const morphed=horizontal(1,1,1),target=(morphed.getAttribute('position') as THREE.BufferAttribute).clone();
 for(let i=0;i<target.count;i++)target.setX(i,target.getX(i)+3);
 morphed.morphAttributes.position=[target];const morphMesh=new THREE.Mesh(morphed,material);morphMesh.morphTargetInfluences![0]=1;
 const skinned=horizontal(1,1,1),indices=new Uint16Array(6*4),weights=new Float32Array(6*4);for(let i=0;i<6;i++)weights[i*4]=1;
 skinned.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(indices,4));skinned.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
 const skinMesh=new THREE.SkinnedMesh(skinned,material),bone=new THREE.Bone();skinMesh.add(bone);skinMesh.bind(new THREE.Skeleton([bone]));bone.position.x=-3;
 const root=new THREE.Group();root.add(morphMesh,skinMesh);
 try{
  const result=await collectStudioCollisionBoxes(root);
  expect(empty(result,[-1,.5,-1],[1,1.5,1])).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(3,1,0)))).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(-3,1,0)))).toBe(true);
 }finally{skinMesh.skeleton.dispose();dispose(root);}
});

test('each instance uses its own morph weights when generating surface cells',async()=>{
 const geometry=horizontal(1,1,1),target=(geometry.getAttribute('position') as THREE.BufferAttribute).clone();
 for(let i=0;i<target.count;i++)target.setX(i,target.getX(i)+3);
 geometry.morphAttributes.position=[target];
 const root=new THREE.InstancedMesh(geometry,material,2),pose=new THREE.Mesh(geometry,material);
 root.setMatrixAt(0,new THREE.Matrix4().makeTranslation(-3,0,0));root.setMorphAt(0,pose);
 pose.morphTargetInfluences![0]=1;root.setMorphAt(1,pose);
 try{
  const result=await collectStudioCollisionBoxes(root);
  expect(empty(result,[-1,.5,-1],[1,1.5,1])).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(-3,1,0)))).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(3,1,0)))).toBe(true);
 }finally{root.dispose();dispose(root);}
});

test('explicit markers remain solid, override automatic meshes, and keep instance gaps',async()=>{
 const root=new THREE.Group(),room=new THREE.Mesh(new THREE.BoxGeometry(20,10,20),material),group=new THREE.Group(),instances=new THREE.InstancedMesh(new THREE.BoxGeometry(1,2,1),material,2);
 group.name='COLLIDER_furniture';group.visible=false;group.add(instances);root.add(room,group);
 instances.setMatrixAt(0,new THREE.Matrix4().makeTranslation(-3,1,0));instances.setMatrixAt(1,new THREE.Matrix4().makeTranslation(3,1,0));
 try{
  const result=await collectStudioCollisionBoxes(root,2);
  expect(result).toHaveLength(2);
  expect(boxes(result).some(box=>box.containsPoint(vec(-3,1,0)))).toBe(true);
  expect(boxes(result).some(box=>box.containsPoint(vec(3,1,0)))).toBe(true);
  expect(empty(result,[-1,0,-1],[1,2,1])).toBe(true);
  hideStudioCollisionMarkers(root);expect(group.visible).toBe(false);expect(room.visible).toBe(true);
 }finally{dispose(root);}
});

test('insufficient proxy budgets fail instead of unioning disconnected automatic or explicit surfaces',async()=>{
 const root=new THREE.Group();for(const x of [-3,3]){const mesh=new THREE.Mesh(horizontal(1,1,1),material);mesh.position.x=x;root.add(mesh);}
 try{
  await expect(collectStudioCollisionBoxes(root,1)).rejects.toThrow('STUDIO_COLLISION_COMPLEXITY_LIMIT');
  root.children[0]!.name='COLLIDER_left';root.children[1]!.name='COLLIDER_right';
  await expect(collectStudioCollisionBoxes(root,1)).rejects.toThrow('STUDIO_COLLISION_COMPLEXITY_LIMIT');
 }finally{dispose(root);}
});

test('oversized triangle workloads fail without producing a room-sized fallback box',async()=>{
 const root=new THREE.Mesh(horizontal(10000,10000),material);
 try{await expect(collectStudioCollisionBoxes(root)).rejects.toThrow('STUDIO_COLLISION_COMPLEXITY_LIMIT');}finally{dispose(root);}
});

test('surface generation yields and honours cancellation without returning partial geometry',async()=>{
 const root=new THREE.Mesh(horizontal(40,40),material),controller=new AbortController(),reason=new Error('cancel-collision-build');
 const timeout=setTimeout(()=>controller.abort(reason),0);
 try{await expect(collectStudioCollisionBoxes(root,2048,controller.signal)).rejects.toThrow('cancel-collision-build');}finally{clearTimeout(timeout);dispose(root);}
});

test('only drawn triangles contribute and invalid vertex coordinates fail safely',async()=>{
 const a=horizontal(1,1),b=horizontal(1,1,3),geometry=mergeGeometries([a,b]);a.dispose();b.dispose();geometry.setDrawRange(0,6);
 const root=new THREE.Mesh(geometry,material);
 try{
  const result=await collectStudioCollisionBoxes(root);expect(result).toHaveLength(1);expect(result[0]!.max[1]).toBeCloseTo(.005);
  geometry.setDrawRange(100,3);expect(await collectStudioCollisionBoxes(root)).toEqual([]);
  geometry.setDrawRange(0,6);geometry.getAttribute('position').setX(0,NaN);
  await expect(collectStudioCollisionBoxes(root)).rejects.toThrow('STUDIO_COLLISION_BOUNDS_INVALID');
 }finally{dispose(root);}
});
