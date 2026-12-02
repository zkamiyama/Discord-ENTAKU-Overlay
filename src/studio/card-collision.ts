import {Box3,Matrix4,Quaternion,Vector3} from 'three';
import {OBB} from 'three/addons/math/OBB.js';
import {STUDIO_COLLISION_VERSION,type StudioScene} from './manifest.ts';

export const STUDIO_CARD_CLEARANCE=.015;
export const STUDIO_CARD_MAX_VERTICAL_SHIFT=1.5;
const UP=new Vector3(0,1,0),EPSILON=1e-10,RETREAT=.0001;
type HalfAxes=readonly [Vector3,Vector3,Vector3];
/** Built once per studio/layout change. OBB orientation is retained; bounds is
 * only a broad-phase box and must never become the collision shape. */
export interface StudioCardCollider{
 readonly obb:OBB;
 readonly halfAxes:HalfAxes;
 readonly axes:HalfAxes;
 readonly bounds:Box3;
}
interface IndexNode{bounds:Box3;left?:IndexNode;right?:IndexNode;items?:readonly StudioCardCollider[]}
const indices=new WeakMap<readonly StudioCardCollider[],IndexNode>();
function index(items:readonly StudioCardCollider[]):IndexNode{
 const bounds=new Box3();for(const item of items)bounds.union(item.bounds);
 if(items.length<=8)return {bounds,items};
 const size=bounds.getSize(new Vector3()),axis=size.x>=size.y&&size.x>=size.z?0:size.y>=size.z?1:2;
 const ordered=[...items].sort((a,b)=>a.obb.center.getComponent(axis)-b.obb.center.getComponent(axis)),middle=Math.floor(ordered.length/2);
 return {bounds,left:index(ordered.slice(0,middle)),right:index(ordered.slice(middle))};
}
function nearby(colliders:readonly StudioCardCollider[],bounds:Box3):StudioCardCollider[]{
 if(colliders.length<=16)return colliders.filter(collider=>collider.bounds.intersectsBox(bounds));
 let tree=indices.get(colliders);if(!tree){tree=index(colliders);indices.set(colliders,tree);}
 const result:StudioCardCollider[]=[],stack=[tree];
 while(stack.length){
  const node=stack.pop()!;if(!node.bounds.intersectsBox(bounds))continue;
  if(node.items){for(const item of node.items)if(item.bounds.intersectsBox(bounds))result.push(item);}
  else{if(node.left)stack.push(node.left);if(node.right)stack.push(node.right);}
 }
 return result;
}
function collider(box:Box3,matrix:Matrix4):StudioCardCollider{
 const obb=new OBB().fromBox3(box).applyMatrix4(matrix),axes:HalfAxes=[new Vector3(),new Vector3(),new Vector3()];
 // r187 OBB.applyMatrix4 only adds translation to center. Model-local boxes
 // can be off-origin, so rotate/scale their center explicitly exactly once.
 box.getCenter(obb.center).applyMatrix4(matrix);
 obb.rotation.extractBasis(...axes);
 const halfAxes:HalfAxes=[axes[0].clone().multiplyScalar(obb.halfSize.x),axes[1].clone().multiplyScalar(obb.halfSize.y),axes[2].clone().multiplyScalar(obb.halfSize.z)];
 const extent=new Vector3();for(const half of halfAxes)extent.add(new Vector3(Math.abs(half.x),Math.abs(half.y),Math.abs(half.z)));
 return {obb,axes,halfAxes,bounds:new Box3(obb.center.clone().sub(extent),obb.center.clone().add(extent))};
}

/** Scene objects are world-space; cards use the table's coordinate frame.
 * BroadcastSet is already attached to the table anchor, so its structural
 * walls/floor are defined directly in table-local coordinates. */
export function buildStudioCardColliders(scene:StudioScene,straightLength:number,offsetZ=0):StudioCardCollider[]{
 if(scene.cardCollisionEnabled===false||straightLength>scene.tableEnvelope.maxStraightLength&&scene.tableEnvelope.overflow==='hide-studio')return [];
 const inverse=new Matrix4().makeRotationY(scene.tableAnchor.yawDeg*Math.PI/180).setPosition(...scene.tableAnchor.position).invert();
 const result:StudioCardCollider[]=[];
 for(const object of scene.objects){
  if(object.kind==='point-light'||object.kind==='model'&&(object.speakerUserId||object.collisionVersion!==STUDIO_COLLISION_VERSION))continue;
  const transform=object.transform,matrix=new Matrix4().compose(new Vector3(...transform.position),new Quaternion().setFromAxisAngle(UP,transform.yawDeg*Math.PI/180),new Vector3(...transform.scale)).premultiply(inverse);
  if(object.kind==='model'){
   for(const box of object.collisionBoxes??[])result.push(collider(new Box3(new Vector3(...box.min),new Vector3(...box.max)),matrix));
  }else{
   const half=object.kind==='box'?new Vector3(...object.size).multiplyScalar(.5):new Vector3(object.size[0]/2,.005,object.size[1]/2);
   result.push(collider(new Box3(half.clone().negate(),half),matrix));
  }
 }
 if(scene.broadcast?.enabled){
  const identity=new Matrix4(),rear=offsetZ-straightLength/2-3.7,halfLength=(straightLength+14)/2;
  result.push(collider(new Box3(new Vector3(-10,-.05,rear-.11),new Vector3(10,6.95,rear+.11)),identity));
  for(const side of [-1,1])result.push(collider(new Box3(new Vector3(side*7-.09,-.05,offsetZ-halfLength),new Vector3(side*7+.09,3.95,offsetZ+halfLength)),identity));
  result.push(collider(new Box3(new Vector3(-12,-.05,offsetZ-halfLength),new Vector3(12,-.04,offsetZ+halfLength)),identity));
 }
 if(result.length>16)indices.set(result,index(result));
 return result;
}

const radius=(halfAxes:HalfAxes,axis:Vector3)=>Math.abs(halfAxes[0].dot(axis))+Math.abs(halfAxes[1].dot(axis))+Math.abs(halfAxes[2].dot(axis));
function addAxis(axes:Vector3[],axis:Vector3):void{
 const length=axis.length();if(length<EPSILON)return;axis.divideScalar(length);
 if(!axes.some(existing=>Math.abs(existing.dot(axis))>1-EPSILON))axes.push(axis);
}
export interface StudioCardSweepInterval{enter:number;exit:number}
/** Intersect the times at which projected intervals overlap on every SAT axis.
 * This is continuous translation, so even a very thin wall cannot fall between
 * sampled positions. It also works for a sheared card's non-orthogonal axes. */
function projectedInterval(center:Vector3,halfAxes:HalfAxes,movement:Vector3,obstacle:StudioCardCollider,axes:readonly Vector3[],clearance:number):StudioCardSweepInterval|undefined{
 const delta=center.clone().sub(obstacle.obb.center);let enter=0,exit=1;
 for(const axis of axes){
  const distance=delta.dot(axis),speed=movement.dot(axis),extent=radius(halfAxes,axis)+radius(obstacle.halfAxes,axis)+clearance;
  if(Math.abs(speed)<EPSILON){if(Math.abs(distance)>extent)return;continue;}
  let first=(-extent-distance)/speed,last=(extent-distance)/speed;if(first>last)[first,last]=[last,first];
  enter=Math.max(enter,first);exit=Math.min(exit,last);if(enter>exit)return;
 }
 return {enter,exit};
}
/** Three.js OBB supports static overlap for orthogonal boxes, but has no swept
 * query and cannot represent inverse-parent shear. Use its collider axes plus
 * the complete parallelepiped SAT axes for the missing continuous query. */
export function studioCardSweepInterval(center:Vector3,halfAxes:HalfAxes,movement:Vector3,obstacle:StudioCardCollider,clearance=0):StudioCardSweepInterval|undefined{
 const axes:Vector3[]=[];
 for(let i=0;i<3;i++)addAxis(axes,new Vector3().crossVectors(halfAxes[(i+1)%3]!,halfAxes[(i+2)%3]!));
 for(const axis of obstacle.axes)addAxis(axes,axis.clone());
 for(const edge of halfAxes)for(const axis of obstacle.axes)addAxis(axes,new Vector3().crossVectors(edge,axis));
 return projectedInterval(center,halfAxes,movement,obstacle,axes,clearance);
}
function horizontalInterval(center:Vector3,halfAxes:HalfAxes,movement:Vector3,obstacle:StudioCardCollider,cardAxes:readonly Vector3[]):StudioCardSweepInterval|undefined{
 const axes=cardAxes.map(axis=>axis.clone());
 for(const axis of obstacle.axes)addAxis(axes,new Vector3(axis.x,0,axis.z));
 return projectedInterval(center,halfAxes,movement,obstacle,axes,STUDIO_CARD_CLEARANCE);
}
const finite=(v:Vector3)=>Number.isFinite(v.x)&&Number.isFinite(v.y)&&Number.isFinite(v.z);
export interface StudioCardFit{
 desired:Vector3;
 inner:Vector3;
 halfAxes:HalfAxes;
 colliders:readonly StudioCardCollider[];
 /** A point known to be inside the studio, independent of a tall card's size. */
 referenceY?:number;
}
interface Constraint{enter:number;lower:number;upper:number}

/** Move only along the bounded inner-to-desired XZ segment and adjust Y by at
 * most 1.5m. Keep the whole card's projected footprint in the same vertical
 * cavity as referenceY: it may neither pass over a roof nor under a floor just
 * because its endpoint no longer overlaps that surface. The swept vertical
 * prism is conservative for pitched/sheared cards and includes every corner.
 * Inputs are never changed and no previous frame or camera enters the result. */
export function fitStudioCard({desired,inner,halfAxes,colliders,referenceY=1.25}:StudioCardFit):{position:Vector3;visible:boolean}{
 const hidden=()=>({position:finite(desired)?desired.clone():finite(inner)?inner.clone():new Vector3(0,1.25,0),visible:false});
 if(!finite(desired)||!finite(inner)||!Number.isFinite(referenceY)||halfAxes.some(axis=>!finite(axis)))return hidden();
 if(!colliders.length)return {position:desired.clone(),visible:true};
 const extent=new Vector3();for(const axis of halfAxes)extent.add(new Vector3(Math.abs(axis.x),Math.abs(axis.y),Math.abs(axis.z)));
 if(!finite(extent))return hidden();
 const start=new Vector3(inner.x,desired.y,inner.z),movement=new Vector3(desired.x-inner.x,0,desired.z-inner.z);
 const query=new Box3().setFromPoints([start,desired]);
 query.min.x-=extent.x+STUDIO_CARD_CLEARANCE;query.max.x+=extent.x+STUDIO_CARD_CLEARANCE;
 query.min.z-=extent.z+STUDIO_CARD_CLEARANCE;query.max.z+=extent.z+STUDIO_CARD_CLEARANCE;
 query.min.y=Math.min(referenceY,desired.y-STUDIO_CARD_MAX_VERTICAL_SHIFT-extent.y)-STUDIO_CARD_CLEARANCE;
 query.max.y=Math.max(referenceY,desired.y+STUDIO_CARD_MAX_VERTICAL_SHIFT+extent.y)+STUDIO_CARD_CLEARANCE;
 if(!finite(query.min)||!finite(query.max)||!finite(movement))return hidden();
 const candidates=nearby(colliders,query),cardAxes:Vector3[]=[];
 for(const half of halfAxes)addAxis(cardAxes,new Vector3(-half.z,0,half.x));
 const constraints:Constraint[]=[];
 for(const obstacle of candidates){
  const interval=horizontalInterval(start,halfAxes,movement,obstacle,cardAxes);if(!interval)continue;
  if(obstacle.bounds.max.y<referenceY-STUDIO_CARD_CLEARANCE){
   constraints.push({enter:interval.enter,lower:obstacle.bounds.max.y+extent.y+STUDIO_CARD_CLEARANCE,upper:Infinity});
  }else if(obstacle.bounds.min.y>referenceY+STUDIO_CARD_CLEARANCE){
   constraints.push({enter:interval.enter,lower:-Infinity,upper:obstacle.bounds.min.y-extent.y-STUDIO_CARD_CLEARANCE});
  }else constraints.push({enter:interval.enter,lower:Infinity,upper:-Infinity});
 }
 constraints.sort((a,b)=>a.enter-b.enter);
 let lower=desired.y-STUDIO_CARD_MAX_VERTICAL_SHIFT,upper=desired.y+STUDIO_CARD_MAX_VERTICAL_SHIFT,progress=1;
 for(let i=0;i<constraints.length;){
  const enter=constraints[i]!.enter;let nextLower=lower,nextUpper=upper;
  // Simultaneous contacts are one constraint, independent of collider order.
  do{const constraint=constraints[i++]!;nextLower=Math.max(nextLower,constraint.lower);nextUpper=Math.min(nextUpper,constraint.upper);}while(i<constraints.length&&constraints[i]!.enter<=enter+EPSILON);
  if(nextLower>nextUpper){
   if(enter<=EPSILON)return hidden();
   progress=Math.max(0,enter-RETREAT/Math.max(RETREAT,movement.length()));break;
  }
  lower=nextLower;upper=nextUpper;
 }
 const position=start.addScaledVector(movement,progress);position.y=Math.max(lower,Math.min(upper,desired.y));
 return {position,visible:true};
}
