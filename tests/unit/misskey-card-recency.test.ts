import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {emptyMisskeyState,type MisskeyCard} from '../../src/contracts/misskey.ts';
import {MISSKEY_CARD_DEPTH_SPACING,misskeyCardPosition} from '../../src/geometry/misskey-card-layout.ts';
import {MisskeyCards} from '../../src/web/overlay/misskey-cards.ts';

type CardMesh=THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
function canvasFactory():HTMLCanvasElement {
 const context=new Proxy({measureText:(value:string)=>({width:value.length*20})},{get:(target,key)=>Reflect.get(target,key)??(()=>{})});
 return {width:0,height:0,getContext:()=>context} as unknown as HTMLCanvasElement;
}
function card(slot:number):MisskeyCard {
 return {id:`note-${slot}`,userId:`user-${slot}`,username:`author${slot}`,authorName:`投稿者${slot}`,text:'新着のカード',url:`https://otomad.site/notes/note-${slot}`,createdAt:new Date(1000).toISOString(),shownAt:1000,expiresAt:null,slot,truncated:false};
}
const state=(cards:MisskeyCard[])=>({...emptyMisskeyState(),status:'live' as const,cards});
const meshAt=(view:MisskeyCards,slot:number)=>view.root.getObjectByName(`Misskey card slot ${slot}`) as CardMesh;
function retreat(view:MisskeyCards,slot:number,length=6,offsetZ=0):number {
 const p=misskeyCardPosition(slot,length,offsetZ),mesh=meshAt(view,slot);
 return -(mesh.position.x-p.x)*p.inwardX-(mesh.position.z-p.z)*p.inwardZ;
}
function renderCard(scene:THREE.Scene,mesh:CardMesh,camera:THREE.Camera):THREE.Matrix4 {
 scene.updateMatrixWorld(true);camera.updateWorldMatrix(true,false);
 mesh.onBeforeRender({} as THREE.WebGLRenderer,scene,camera,mesh.geometry,mesh.material,mesh.parent as THREE.Group);
 return mesh.matrixWorld.clone();
}

test('foreground follows feed order across tied timestamps and reused storage slots, including 50 and 100 cards',()=>{
 for(const indices of [[19,3,11],Array.from({length:50},(_,i)=>49-i),Array.from({length:100},(_,i)=>(i*37)%100)]){
  const view=new MisskeyCards(canvasFactory),cards=indices.map(card);
  view.setState(state(cards));view.prepare(6,0,true,2000,0);
  cards.forEach((value,index)=>{
   const mesh=meshAt(view,value.slot),rank=cards.length-1-index,p=misskeyCardPosition(value.slot,6);
   expect(mesh.renderOrder).toBe(-1-rank);expect(mesh.renderOrder).toBeLessThan(0);
   expect(retreat(view,value.slot)).toBeCloseTo(rank*MISSKEY_CARD_DEPTH_SPACING,10);
   // Only move along the outward normal; neither angle nor height is reordered.
   expect((mesh.position.x-p.x)*p.inwardZ-(mesh.position.z-p.z)*p.inwardX).toBeCloseTo(0,10);
   expect(Math.abs(mesh.position.y-p.y)).toBeLessThan(.036);
   expect(mesh.position.toArray().every(Number.isFinite)).toBe(true);
  });
  expect(new Set(view.root.children.map(mesh=>mesh.position.toArray().join(','))).size).toBe(cards.length);
  expect(view.stats.allocated).toBe(cards.length);view.dispose();
 }
});

test('same-anchor arrivals can overlap for one frame without putting the old card in front',()=>{
 const view=new MisskeyCards(canvasFactory),old=card(0),newest=card(30);
 view.setState(state([old]));view.prepare(6,0,true,2000,0);
 view.setState(state([old,newest]));view.prepare(6,0,true,2000,0);
 expect(retreat(view,0)).toBeCloseTo(0,10);expect(retreat(view,30)).toBeCloseTo(0,10);
 expect(meshAt(view,0).renderOrder).toBeLessThan(meshAt(view,30).renderOrder);
 expect(meshAt(view,0).material.depthWrite).toBe(false);
 view.prepare(6,0,true,2000,50);expect(retreat(view,0)).toBeGreaterThan(retreat(view,30));
 view.dispose();
});

test('bursts continue from the current position while replacement starts in front and reuses its texture',()=>{
 const view=new MisskeyCards(canvasFactory),a=card(19),b=card(3),c=card(11);
 view.setState(state([a,b,c]));view.prepare(6,0,true,2000,0);
 const texture=meshAt(view,19).material.map,retainedTexture=meshAt(view,11).material.map;
 const d={...a,id:'new-a'};view.setState(state([b,c,d]));view.prepare(6,0,true,2000,0);
 expect(retreat(view,11)).toBeCloseTo(0,10);expect(retreat(view,19)).toBeCloseTo(0,10);
 expect(meshAt(view,19).renderOrder).toBe(-1);expect(meshAt(view,19).material.map).toBe(texture);
 view.prepare(6,0,true,2000,80);const middle=retreat(view,11);
 expect(middle).toBeGreaterThan(0);expect(middle).toBeLessThan(MISSKEY_CARD_DEPTH_SPACING);
 const e={...b,id:'new-b'};view.setState(state([c,d,e]));view.prepare(6,0,true,2000,80);
 expect(retreat(view,11)).toBeCloseTo(middle,10);expect(retreat(view,3)).toBeCloseTo(0,10);
 let previous=middle;
 for(let frame=160;frame<=2080;frame+=80){
  view.prepare(6,0,true,2000,frame);const current=retreat(view,11);
  expect(current).toBeGreaterThanOrEqual(previous-1e-12);expect(current).toBeLessThanOrEqual(2*MISSKEY_CARD_DEPTH_SPACING+1e-12);previous=current;
 }
 expect(previous).toBeCloseTo(2*MISSKEY_CARD_DEPTH_SPACING,4);
 expect(meshAt(view,11).material.map).toBe(retainedTexture);
 expect(view.stats.textureUpdates).toBe(5);expect(view.stats.allocated).toBe(3);view.dispose();
});

test('history, counters, and content edits preserve live recency while future and expired notes do not push it back',()=>{
 const view=new MisskeyCards(canvasFactory),a=card(4),b=card(27);
 view.setState(state([a,b]));view.prepare(6,0,true,2000,0);
 const before=[retreat(view,4),retreat(view,27)];
 const history=card(18),future={...card(8),shownAt:4000},expired={...card(9),expiresAt:1500};
 view.setState({...state([history,a,expired,b,future]),received:500});view.prepare(6,0,true,2000,50);
 expect(retreat(view,4)).toBeCloseTo(before[0]!,10);expect(retreat(view,27)).toBeCloseTo(before[1]!,10);
 expect(meshAt(view,27).renderOrder).toBe(-1);expect(view.stats.allocated).toBe(3);
 view.setState(state([history,{...a,text:'変更した本文'},b]));view.prepare(6,0,true,2000,100);
 expect(retreat(view,4)).toBeCloseTo(before[0]!,10);expect(retreat(view,27)).toBeCloseTo(before[1]!,10);
 expect(view.stats.textureUpdates).toBe(4);
 // Removing the newest closes the depth gap continuously, rather than jumping.
 view.setState(state([history,a]));view.prepare(6,0,true,2000,100);
 expect(retreat(view,4)).toBeCloseTo(before[0]!,10);expect(meshAt(view,4).renderOrder).toBe(-1);
 view.prepare(6,0,true,2000,150);expect(retreat(view,4)).toBeGreaterThan(0);expect(retreat(view,4)).toBeLessThan(before[0]!);
 view.dispose();
});

test('retreat is frame-rate independent and tolerates duplicate, regressing, invalid, and long-suspended frame clocks',()=>{
 const setup=()=>{
  const view=new MisskeyCards(canvasFactory),a=card(0);
  view.setState(state([a]));view.prepare(6,0,true,2000,0);
  view.setState(state([a,card(1)]));return view;
 };
 const a=setup(),b=setup();
 for(let frame=1;frame<=30;frame++)a.prepare(6,0,true,2000,frame*1000/30);
 for(let frame=1;frame<=60;frame++)b.prepare(6,0,true,2000,frame*1000/60);
 expect(retreat(a,0)).toBeCloseTo(retreat(b,0),10);
 const before=retreat(a,0);
 for(const frame of [1000,900,NaN,Infinity,1000])a.prepare(6,0,true,2000,frame);
 expect(retreat(a,0)).toBeCloseTo(before,10);
 a.dispose();b.dispose();
 const resumed=setup(),bounded=setup();resumed.prepare(6,0,true,3_602_000,3_600_000);bounded.prepare(6,0,true,2000,100);
 expect(retreat(resumed,0)).toBeCloseTo(retreat(bounded,0),10);
 expect(retreat(resumed,0)).toBeGreaterThan(0);expect(retreat(resumed,0)).toBeLessThan(MISSKEY_CARD_DEPTH_SPACING);
 resumed.dispose();bounded.dispose();
});

test('outward retreat preserves the inner near-side suppression plane',()=>{
 const view=new MisskeyCards(canvasFactory),cards=Array.from({length:50},(_,slot)=>card(slot));
 view.setState(state(cards));view.prepare(6,0,true,2000,0);
 const scene=new THREE.Scene();scene.add(view.root);const mesh=meshAt(view,0),p=misskeyCardPosition(0,6),camera=new THREE.PerspectiveCamera();
 // The eye is outside the inner tangent but inside this old card's new center.
 camera.position.set(p.x-p.inwardX*.5,p.y,p.z-p.inwardZ*.5);
 renderCard(scene,mesh,camera);expect(retreat(view,0)).toBeGreaterThan(.5);expect(mesh.material.opacity).toBe(0);
 camera.position.set(p.x+p.inwardX*2,p.y,p.z+p.inwardZ*2);
 renderCard(scene,mesh,camera);expect(mesh.material.opacity).toBe(1);view.dispose();
});

test('mid-retreat cards retain screen-parallel transforms and do not advance between SPLIT views',()=>{
 const view=new MisskeyCards(canvasFactory),a=card(0);
 view.setState(state([a]));view.prepare(6,2,true,2000,0);
 view.setState(state([a,card(1)]));view.prepare(6,2,true,2000,80);
 const scene=new THREE.Scene(),stage=new THREE.Group();scene.add(stage);stage.add(view.root);
 stage.position.set(12,4,-6);stage.rotation.set(.2,.7,-.1);stage.scale.set(1.7,.75,2.3);scene.updateMatrixWorld(true);
 const mesh=meshAt(view,0),local=mesh.position.clone(),center=local.clone().applyMatrix4(view.root.matrixWorld);
 const cameras=[new THREE.PerspectiveCamera(),new THREE.PerspectiveCamera()];
 cameras.forEach((camera,index)=>{camera.position.copy(center).add(new THREE.Vector3(index?-4:4,2,6));camera.lookAt(center);camera.rotateZ(index?-.3:.3);});
 const first=renderCard(scene,mesh,cameras[0]!),second=renderCard(scene,mesh,cameras[1]!);
 expect(renderCard(scene,mesh,cameras[1]!).elements).toEqual(second.elements);expect(renderCard(scene,mesh,cameras[0]!).elements).toEqual(first.elements);
 for(const [index,matrix] of [first,second].entries()){
  const modelView=new THREE.Matrix4().multiplyMatrices(cameras[index]!.matrixWorldInverse,matrix);
  for(let axis=0;axis<3;axis++)expect(new THREE.Vector3().setFromMatrixColumn(modelView,axis).normalize().distanceTo(new THREE.Vector3().setComponent(axis,1))).toBeLessThan(1e-10);
  expect(new THREE.Vector3().setFromMatrixPosition(matrix).distanceTo(center)).toBeLessThan(1e-9);
 }
 expect(mesh.position.toArray()).toEqual(local.toArray());expect(view.stats.textureUpdates).toBe(2);view.dispose();
});
