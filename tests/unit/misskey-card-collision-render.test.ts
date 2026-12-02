import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {emptyMisskeyState,type MisskeyCard} from '../../src/contracts/misskey.ts';
import {DEFAULT_STUDIO_SCENE,STUDIO_COLLISION_VERSION,type StudioScene} from '../../src/studio/manifest.ts';
import {misskeyCardPosition} from '../../src/geometry/misskey-card-layout.ts';
import {MisskeyCards} from '../../src/web/overlay/misskey-cards.ts';

type CardMesh=THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
function canvas():HTMLCanvasElement{
 const context=new Proxy({measureText:(text:string)=>({width:[...text].length*20})},{get:(target,key)=>Reflect.get(target,key)??(()=>{})});
 return {width:0,height:0,getContext:()=>context} as unknown as HTMLCanvasElement;
}
function note(slot:number):MisskeyCard{
 return {id:'card-'+slot,userId:'user-'+slot,username:'author',authorName:'投稿者',text:'短い本文',url:'https://example.test/notes/'+slot,createdAt:new Date(1000).toISOString(),shownAt:1000,expiresAt:null,slot,truncated:false};
}
function room(ceiling=3.2):StudioScene{
 const tableAnchor={position:[10,2,-3] as const,yawDeg:37};
 return {...DEFAULT_STUDIO_SCENE,broadcast:{enabled:false,title:'',subtitle:''},tableAnchor,objects:[{
  id:'room',kind:'model',bundleId:'a'.repeat(64),transform:{...tableAnchor,scale:[1,1,1]},collisionVersion:STUDIO_COLLISION_VERSION,
  collisionBoxes:[
   {min:[-5.1,-.1,-8.1],max:[5.1,0,8.1]},
   {min:[-5.1,ceiling,-8.1],max:[5.1,ceiling+.1,8.1]},
   {min:[-5.1,0,-8.1],max:[-5,ceiling,8.1]},
   {min:[5,0,-8.1],max:[5.1,ceiling,8.1]},
   {min:[-5,0,-8.1],max:[5,ceiling,-8]},
   {min:[-5,0,8],max:[5,ceiling,8.1]},
  ],
 }]};
}
function setup(studio:StudioScene,count=90){
 const view=new MisskeyCards(canvas),scene=new THREE.Scene(),stage=new THREE.Group();
 stage.position.fromArray(studio.tableAnchor.position);stage.rotation.y=studio.tableAnchor.yawDeg*Math.PI/180;scene.add(stage);stage.add(view.root);
 view.setState({...emptyMisskeyState(),status:'live',cards:Array.from({length:count},(_,slot)=>note(slot))});
 view.prepare(4,0,true,2000,100,studio);scene.updateMatrixWorld(true);
 const camera=new THREE.PerspectiveCamera(45,16/9,.1,100);
 camera.position.copy(new THREE.Vector3(0,1.5,0).applyMatrix4(stage.matrixWorld));
 camera.lookAt(new THREE.Vector3(0,1.5,-8).applyMatrix4(stage.matrixWorld));camera.updateMatrixWorld(true);
 return {view,scene,stage,camera};
}
function render(scene:THREE.Scene,mesh:CardMesh,camera:THREE.Camera):THREE.Matrix4{
 camera.updateMatrixWorld(true);scene.updateMatrixWorld(true);
 mesh.onBeforeRender({} as THREE.WebGLRenderer,scene,camera,mesh.geometry,mesh.material,mesh.parent as THREE.Group);
 return mesh.matrixWorld.clone();
}
function expectInside(matrix:THREE.Matrix4,stage:THREE.Group,ceiling:number):void{
 const local=new THREE.Matrix4().multiplyMatrices(stage.matrixWorld.clone().invert(),matrix);
 for(const x of [-.5,.5])for(const y of [-.5,.5]){
  const point=new THREE.Vector3(x,y,0).applyMatrix4(local);
  expect(point.x).toBeGreaterThan(-5);expect(point.x).toBeLessThan(5);
  expect(point.z).toBeGreaterThan(-8);expect(point.z).toBeLessThan(8);
  expect(point.y).toBeGreaterThan(0);expect(point.y).toBeLessThan(ceiling);
 }
}

test('the rendered card rectangle stays inside walls and the ceiling while outward layout and recency remain intact',()=>{
 const studio=room(),{view,scene,stage,camera}=setup(studio);
 try{
  const oldest=view.root.children[0] as CardMesh,before=oldest.position.clone(),orders=view.root.children.map(mesh=>mesh.renderOrder);
  expect(Math.abs(before.x)>5||Math.abs(before.z)>8).toBe(true);
  const textures=view.stats.textureUpdates;
  for(const index of [0,1,9,10,20,30,60,89]){
   const mesh=view.root.children[index] as CardMesh,authored=mesh.position.clone();
   const matrix=render(scene,mesh,camera);
   expect(mesh.material.opacity).toBeGreaterThan(.9);expectInside(matrix,stage,3.2);
   expect(mesh.position.toArray()).toEqual(authored.toArray());
  }
  expect(view.root.children.map(mesh=>mesh.renderOrder)).toEqual(orders);
  expect(view.stats.textureUpdates).toBe(textures);
  expect(oldest.position.toArray()).toEqual(before.toArray());
 }finally{view.dispose();}
});

test('collision placement is independent of split-view order, camera roll and prior rendered corrections',()=>{
 const studio=room(),{view,scene,stage,camera}=setup(studio);
 try{
  const mesh=view.root.children[20] as CardMesh,second=camera.clone();
  second.position.copy(new THREE.Vector3(.6,1.8,.4).applyMatrix4(stage.matrixWorld));
  const p=misskeyCardPosition(20,4);second.lookAt(new THREE.Vector3(p.x,1.8,p.z).applyMatrix4(stage.matrixWorld));second.rotateZ(Math.PI/3);
  const a=render(scene,mesh,camera),b=render(scene,mesh,second);
  expect(mesh.material.opacity).toBeGreaterThan(.9);expectInside(a,stage,3.2);expectInside(b,stage,3.2);
  expect(render(scene,mesh,second).elements).toEqual(b.elements);
  expect(render(scene,mesh,camera).elements).toEqual(a.elements);
  for(let i=0;i<10;i++)expect(render(scene,mesh,camera).elements).toEqual(a.elements);
 }finally{view.dispose();}
});

test('disabling card protection or using an unversioned proxy restores the existing card layout',()=>{
 for(const studio of [{...room(),cardCollisionEnabled:false},{...room(),objects:room().objects.map(object=>object.kind==='model'?{...object,collisionVersion:undefined}:object)}]){
  const {view,scene,stage,camera}=setup(studio);
  try{
   const mesh=view.root.children[0] as CardMesh,matrix=render(scene,mesh,camera);
   const center=new THREE.Vector3().setFromMatrixPosition(matrix).applyMatrix4(stage.matrixWorld.clone().invert());
   expect(center.distanceTo(mesh.position)).toBeLessThan(1e-10);
  }finally{view.dispose();}
 }
});

test('a card that cannot fit remains available and reappears when the collision option is disabled',()=>{
 const studio=room(2.4),{view,scene,camera}=setup(studio,1);
 try{
  view.setState({...emptyMisskeyState(),status:'live',cards:[{...note(0),text:Array(30).fill('長い本文').join('\n')}]});
  view.prepare(4,0,true,2000,100,studio);
  const mesh=view.root.children[0] as CardMesh,texture=mesh.material.map;
  render(scene,mesh,camera);expect(mesh.material.opacity).toBe(0);
  expect(view.stats.allocated).toBe(1);expect(mesh.material.map).toBe(texture);
  view.prepare(4,0,true,2000,100,{...studio,cardCollisionEnabled:false});
  render(scene,mesh,camera);expect(mesh.material.opacity).toBeGreaterThan(.9);expect(mesh.material.map).toBe(texture);
 }finally{view.dispose();}
});
