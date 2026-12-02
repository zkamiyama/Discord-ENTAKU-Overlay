import {Box3,Matrix4,Quaternion,Vector3} from 'three';
import {avatarOccupancyBounds,isGaussianProfile,isMeshProfile,type AvatarProfile} from '../assets/avatar-profile.ts';
import {gaussianBounds} from '../assets/gaussian-profile.ts';
import {meshBounds} from '../assets/mesh-profile.ts';
import type {SeatTransform,Vec3} from '../contracts/domain.ts';
import type {StudioScene} from './manifest.ts';

const UP=new Vector3(0,1,0),CLEARANCE=.015;
type CollisionSet=readonly Box3[];
/** Work in table-local coordinates, the same coordinate frame as seat poses.
 * Model proxies are local to their StudioObject, not to an imported room's
 * overall bounding box. Camera-only blocker boxes are deliberately unrelated. */
export function studioAvatarColliders(scene:StudioScene,straightLength:number):Box3[]{
 if(scene.avatarCollisionEnabled===false||
    straightLength>scene.tableEnvelope.maxStraightLength&&scene.tableEnvelope.overflow==='hide-studio')return [];
 const inverse=new Matrix4().makeRotationY(scene.tableAnchor.yawDeg*Math.PI/180).setPosition(...scene.tableAnchor.position).invert();
 const result:Box3[]=[];
 for(const object of scene.objects){
  if(object.kind==='point-light'||object.kind==='model'&&object.speakerUserId)continue;
  const transform=object.transform;
  const matrix=new Matrix4().compose(new Vector3(...transform.position),new Quaternion().setFromAxisAngle(UP,transform.yawDeg*Math.PI/180),new Vector3(...transform.scale)).premultiply(inverse);
  if(object.kind==='model'){
   for(const box of object.collisionBoxes??[])result.push(new Box3(new Vector3(...box.min),new Vector3(...box.max)).applyMatrix4(matrix));
  }else{
   const half=object.kind==='box'?new Vector3(...object.size).multiplyScalar(.5):new Vector3(object.size[0]/2,.005,object.size[1]/2);
   result.push(new Box3(half.clone().negate(),half).applyMatrix4(matrix));
  }
 }
 return result;
}
export function desiredAvatarAnchor(seat:SeatTransform,profile?:AvatarProfile):Vec3{
 if(!profile)return [...seat.faceAnchor];
 const yaw=seat.baseYawRad,z=isGaussianProfile(profile)||isMeshProfile(profile)?profile.offsetZ:0;
 return [seat.faceAnchor[0]+Math.cos(yaw)*profile.offsetX+Math.sin(yaw)*z,seat.faceAnchor[1]+profile.offsetY,seat.faceAnchor[2]-Math.sin(yaw)*profile.offsetX+Math.cos(yaw)*z];
}
/** A conservative avatar envelope in table axes, relative to its face anchor.
 * For billboards use a rotation-independent horizontal radius. */
export function avatarCollisionBounds(seat:SeatTransform,profile?:AvatarProfile):Box3{
 if(!profile)return new Box3(new Vector3(-.28,-.28,-.28),new Vector3(.28,.28,.28));
 const bounds=avatarOccupancyBounds(profile);
 if(isGaussianProfile(profile)||isMeshProfile(profile)){
  const body=isGaussianProfile(profile)?gaussianBounds(profile):meshBounds(profile);
  return new Box3(new Vector3(body.left,body.bottom,body.back),new Vector3(body.right,body.top,body.front)).applyMatrix4(new Matrix4().makeRotationY(seat.baseYawRad));
 }
 const radius=Math.max(-bounds.left,bounds.right);
 return new Box3(new Vector3(-radius,bounds.bottom,-radius),new Vector3(radius,bounds.top,radius));
}
const contains=(box:Box3,point:Vector3)=>point.x>box.min.x&&point.x<box.max.x&&point.y>box.min.y&&point.y<box.max.y&&point.z>box.min.z&&point.z<box.max.z;
/** Exact separation from the conservative AABB proxies, not a physics
 * simulation. Expand each obstacle into the forbidden region for the face
 * anchor, then find the shortest unobstructed cardinal escape. Scan merged
 * intervals so stacked/overlapping blockers cannot cause iterative jitter.
 * Never push down into a floor. Preserve the authored offset on disk. */
export function resolveAvatarAnchor(seat:SeatTransform,profile:AvatarProfile|undefined,colliders:CollisionSet):Vec3{
 const desired=desiredAvatarAnchor(seat,profile);
 if(!colliders.length)return desired;
 const anchor=new Vector3(...desired),body=avatarCollisionBounds(seat,profile);
 const envelope=body.clone().translate(anchor).expandByScalar(CLEARANCE);
 if(!colliders.some(box=>box.intersectsBox(envelope)))return desired;
 const forbidden=colliders.map(box=>new Box3(box.min.clone().sub(body.max),box.max.clone().sub(body.min)).expandByScalar(CLEARANCE));
 if(!forbidden.some(box=>contains(box,anchor)))return desired;
 let best:Vector3|undefined,bestDistance=Infinity;
 // Horizontal directions first on exact ties; upward is the safe floor escape.
 for(const [axis,sign] of [[0,1],[0,-1],[2,1],[2,-1],[1,1]] as const){
  const intervals:Array<[number,number]>=[];
  const a=anchor.getComponent(axis);
  for(const box of forbidden){
   let onRay=true;
   for(let other=0;other<3;other++)if(other!==axis){
    const value=anchor.getComponent(other);if(value<=box.min.getComponent(other)||value>=box.max.getComponent(other)){onRay=false;break;}
   }
   if(onRay){
    const min=box.min.getComponent(axis),max=box.max.getComponent(axis);
    intervals.push(sign===1?[min-a,max-a]:[a-max,a-min]);
   }
  }
  intervals.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  let distance=0;
  for(const [start,end] of intervals){if(end<=distance)continue;if(start>distance+1e-7)break;distance=end;}
  const point=anchor.clone().setComponent(axis,a+sign*(distance+1e-7));
  if(distance<bestDistance&&!forbidden.some(box=>contains(box,point))){best=point;bestDistance=distance;}
 }
 return best?.toArray()??desired;
}
