import {DEFAULT_DIRECTION} from '../studio/direction.ts';
import {plateFramePoints} from '../geometry/desk-props.ts';
import {Box3,MathUtils,Matrix4,PerspectiveCamera,Ray,Vector3} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Shot,Vec3} from '../contracts/domain.ts';
import type {AvatarExtent} from './camera-planner.ts';
const v=(p:Vec3)=>new Vector3().fromArray(p);
const tuple=(p:Vector3)=>p.toArray() as [number,number,number];
export const DEFAULT_EXTENT:AvatarExtent={halfWidth:.28,topY:1.53,bottomY:.97};
const SHOULDER_MAGNIFICATION=1.5;
/** Conservative envelope includes the rendered front/back image and its +/-30deg
 * yaw, or the actual transformed Gaussian body volume when depth is supplied.
 * Three.js Ray/Box3 handle intersection; transparent pixels are not read in the domain.
 */
export function avatarOccluder(seat:SeatTransform,extent:AvatarExtent):Box3 {
 const width=extent.bodyHalfWidth??extent.halfWidth;
 const top=extent.bodyTopY??extent.topY,bottom=Math.max(.76,extent.bodyBottomY??extent.bottomY);
 const box=new Box3(new Vector3(-width,bottom-seat.faceAnchor[1],(extent.bodyBack??-width*.5)-.035),new Vector3(width,Math.max(bottom+.02,top)-seat.faceAnchor[1],(extent.bodyFront??width*.5)+.035));
 return box.applyMatrix4(new Matrix4().makeRotationY(seat.baseYawRad).setPosition(...seat.faceAnchor));
}
function targets(seat:SeatTransform,extent:AvatarExtent):Vector3[]{
 const right=new Vector3(Math.cos(seat.baseYawRad),0,-Math.sin(seat.baseYawRad));
 const points:Vector3[]=[];
 const fw=extent.faceHalfWidth??.17,fh=extent.faceHalfHeight??.17;
 const faceDepth=extent.faceBack===undefined&&extent.faceFront===undefined?[0]:[extent.faceBack??0,extent.faceFront??0];
 for(const x of [-fw,0,fw])for(const y of [-fh,0,fh])for(const depth of faceDepth)points.push(v(seat.faceAnchor).addScaledVector(right,x).add(new Vector3(0,y,0)).addScaledVector(v(seat.inward),depth));
 // Preserve the configured framing rectangle, not just the face center.
 for(const x of [-extent.halfWidth,extent.halfWidth])for(const y of [Math.max(.80,extent.bottomY),extent.topY])for(const depth of [extent.back??-extent.halfWidth*.5,extent.front??extent.halfWidth*.5]){
  const p=v(seat.faceAnchor).addScaledVector(right,x).addScaledVector(v(seat.inward),depth);p.y=y;points.push(p);
 }
 // The nameplate is as important as the face and sits nearer the camera.
 points.push(...plateFramePoints(seat).map(v));
 return points;
}
function pointCamera(camera:PerspectiveCamera,pose:CameraPose):void {
 if(camera.fov!==pose.fov){camera.fov=pose.fov;camera.updateProjectionMatrix();}
 camera.position.fromArray(pose.position);camera.lookAt(...pose.target);camera.updateMatrixWorld(true);
}
/** Geometry is fixed for one synchronous candidate search. Keep preparation
 * local: callers may mutate the same seat/extent maps before their next call. */
function prepareSubjectVisibility(ids:readonly string[],seats:ReadonlyMap<string,SeatTransform>,extents:ReadonlyMap<string,AvatarExtent>,near:number,aspect:number):(pose:CameraPose)=>boolean {
 const points:Vector3[]=[];
 for(const id of ids){
  const seat=seats.get(id);if(!seat)return ()=>false;
  points.push(...targets(seat,extents.get(id)??DEFAULT_EXTENT));
 }
 const blockers=[...seats].filter(([id])=>!ids.includes(id)).map(([id,s])=>avatarOccluder(s,extents.get(id)??DEFAULT_EXTENT));
 const padded=blockers.map(box=>box.clone().expandByScalar(.08));
 const camera=new PerspectiveCamera(22,aspect,near,1000),screen=new Vector3(),hit=new Vector3(),ray=new Ray();
 return pose=>{
  pointCamera(camera,pose);const origin=camera.position;
  if(padded.some(box=>box.containsPoint(origin)))return false;
  ray.origin.copy(origin);
  for(const point of points){
   screen.copy(point).project(camera);if(screen.z< -1||screen.z>1||Math.abs(screen.x)>.86||Math.abs(screen.y)>.86)return false;
   const distance=ray.direction.copy(point).sub(origin).length();ray.direction.normalize();
   for(const box of blockers){
    const intersection=ray.intersectBox(box,hit);
    if(intersection!==null&&intersection.distanceTo(origin)<distance-.025)return false;
   }
  }
  return true;
 };
}
export function subjectsVisible(pose:CameraPose,ids:readonly string[],seats:ReadonlyMap<string,SeatTransform>,extents:ReadonlyMap<string,AvatarExtent>,near=DEFAULT_DIRECTION.nearClip,aspect=16/9):boolean {
 return prepareSubjectVisibility(ids,seats,extents,near,aspect)(pose);
}
function prepareForegroundArea(seat:SeatTransform,extent:AvatarExtent,near:number,aspect:number,requireFace=true):(pose:CameraPose)=>number {
 const camera=new PerspectiveCamera(22,aspect,near,1000),box=avatarOccluder(seat,extent),corners:Vector3[]=[];
 for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z])corners.push(new Vector3(x,y,z));
 const points=corners.map(point=>point.clone()),projectedFace=new Vector3();
 const tangent=new Vector3(Math.cos(seat.baseYawRad),0,-Math.sin(seat.baseYawRad));
 const w=Math.min(.20,extent.faceHalfWidth??.20),h=Math.min(.20,extent.faceHalfHeight??.20);
 const face=[v(seat.faceAnchor),v(seat.faceAnchor).addScaledVector(tangent,w),v(seat.faceAnchor).addScaledVector(tangent,-w),v(seat.faceAnchor).add(new Vector3(0,h,0)),v(seat.faceAnchor).add(new Vector3(0,-h,0))];
 return pose=>{
  pointCamera(camera,pose);
  for(let i=0;i<points.length;i++)points[i]!.copy(corners[i]!).project(camera);
  if(points.some(p=>p.z< -1||p.z>1))return 0;
  const left=Math.max(-1,Math.min(...points.map(p=>p.x))),right=Math.min(1,Math.max(...points.map(p=>p.x)));
  const bottom=Math.max(-1,Math.min(...points.map(p=>p.y))),top=Math.min(1,Math.max(...points.map(p=>p.y)));
  if(requireFace&&!face.some(point=>{const p=projectedFace.copy(point).project(camera);return p.z> -1&&p.z<1&&Math.abs(p.x)<.99&&Math.abs(p.y)<.99;}))return 0;
  return Math.max(0,right-left)*Math.max(0,top-bottom)/4;
 };
}
export interface Composition {pose:CameraPose;composition:NonNullable<CameraPlan['composition']>;foregroundUserId?:string;visibilityReason?:string}
export interface CompositionOptions {allowForeground?:boolean;closeupScale?:number}

/** Optical magnification never moves the tripod. Recenter the complete visible
 * envelope with Three.js projection/unprojection so the face and nearer nameplate
 * retain their margin. Unusually wide/tall assets reduce magnification safely. */
function magnifyPortrait(base:CameraPose,id:string,seats:ReadonlyMap<string,SeatTransform>,extents:ReadonlyMap<string,AvatarExtent>,scale:number,near:number,aspect:number,accept:(pose:CameraPose)=>boolean=()=>true):CameraPose {
 if(scale<=1)return base;
 const seat=seats.get(id);if(!seat)return base;
 const points=targets(seat,extents.get(id)??DEFAULT_EXTENT),origin=v(base.position),distance=origin.distanceTo(v(base.target));
 // The base pose has already passed subjectsVisible. Its fixed tripod and
 // unchanged world-space targets keep every ray/occluder intersection identical
 // as the lens and aim change, so retries only need the same NDC frame bounds.
 const camera=new PerspectiveCamera(base.fov,aspect,near,1000);camera.position.copy(origin);
 const attempt=(factor:number):CameraPose|null=>{
  const fov=MathUtils.radToDeg(2*Math.atan(Math.tan(MathUtils.degToRad(base.fov)/2)/factor));
  camera.fov=fov;camera.updateProjectionMatrix();
  let pose:CameraPose={...base,fov};
  for(let i=0;i<4;i++){
   camera.lookAt(...pose.target);camera.updateMatrixWorld(true);
   const projected=points.map(point=>point.clone().project(camera));
   if(projected.some(point=>![point.x,point.y,point.z].every(Number.isFinite)||point.z< -1||point.z>1))return null;
   if(projected.every(point=>Math.abs(point.x)<=.86&&Math.abs(point.y)<=.86))return accept(pose)?pose:null;
   const center=new Box3().setFromPoints(projected).getCenter(new Vector3());center.z=0;
   const target=center.unproject(camera).sub(origin).normalize().multiplyScalar(distance).add(origin);
   pose={...pose,target:tuple(target)};
  }
  return null;
 };
 const full=attempt(scale);if(full)return full;
 let low=1,high=scale,best=base;
 for(let i=0;i<10;i++){
  const factor=(low+high)/2,candidate=attempt(factor);
  if(candidate){low=factor;best=candidate;}else high=factor;
 }
 return best;
}

export function chooseComposition(shot:Shot,seats:ReadonlyMap<string,SeatTransform>,extents:ReadonlyMap<string,AvatarExtent>,clean:CameraPose,portraitFov=22,rearLimit=-Infinity,near=DEFAULT_DIRECTION.nearClip,aspect=16/9,options:CompositionOptions={}):Composition {
 if(shot.kind==='WIDE')return {pose:clean,composition:'WIDE'};
 const primary=seats.get(shot.userIds[0]);if(!primary)return {pose:clean,composition:'SINGLE_CLEAN',visibilityReason:'TARGET_UNAVAILABLE'};
 const host=primary.zone==='moderator';
 const visible=prepareSubjectVisibility(shot.userIds,seats,extents,near,aspect);
 if(shot.kind==='SINGLE'&&!host&&options.allowForeground!==false){
  const magnifyShoulder=(selected:Composition):Composition=>{
   const foreground=seats.get(selected.foregroundUserId!)!;
   // Tight OTS framing may crop the foreground face; a visible shoulder/body
   // edge is sufficient. The speaking subject still keeps its full envelope.
   const area=prepareForegroundArea(foreground,extents.get(selected.foregroundUserId!)??DEFAULT_EXTENT,near,aspect,false);
   const pose=magnifyPortrait(selected.pose,shot.userIds[0],seats,extents,SHOULDER_MAGNIFICATION,near,aspect,
    candidate=>{const occupied=area(candidate);return occupied>=.01&&occupied<=.38;});
   return {...selected,pose};
  };
  const foreground=[...seats].filter(([id,s])=>id!==shot.userIds[0]&&v(s.inward).dot(v(primary.inward))<-.15)
   .sort(([,a],[,b])=>Number(b.slotIndex===primary.oppositeSlot)-Number(a.slotIndex===primary.oppositeSlot)||v(a.faceAnchor).distanceTo(v(primary.faceAnchor))-v(b.faceAnchor).distanceTo(v(primary.faceAnchor))).slice(0,3);
  let best:{score:number;value:Composition}|undefined;
  for(const [id,seat] of foreground){
   const extent=extents.get(id)??DEFAULT_EXTENT,width=extent.bodyHalfWidth??extent.halfWidth,top=extent.bodyTopY??extent.topY;
   const foregroundArea=prepareForegroundArea(seat,extent,near,aspect);
   const right=new Vector3(Math.cos(seat.baseYawRad),0,-Math.sin(seat.baseYawRad));
   for(const back of [2,3.5,5,7,10])for(const side of [-1,1])for(const lateral of [Math.max(.55,width*.9),width+.55,width+1.05,width+1.65])for(const rise of [0,.3,.65,1.0]){
    const position=v(seat.faceAnchor).addScaledVector(v(seat.inward),-back).addScaledVector(right,side*lateral);
    position.y=Math.max(1.6,top-.08)+rise;
    if(position.z<rearLimit)continue;
    const target=v(primary.faceAnchor).add(new Vector3(0,-.08,0));
    const faceView=position.clone().sub(v(primary.faceAnchor)).setY(0).normalize().dot(v(primary.inward));
    if(faceView<.25)continue;
    let pose:CameraPose|undefined;
    for(const fov of [portraitFov,Math.min(35,portraitFov+4)]){const candidate={position:tuple(position),target:tuple(target),fov};const area=foregroundArea(candidate);if(area>=.01&&area<=.38&&visible(candidate)){pose=candidate;break;}}
    if(!pose)continue;
    const score=rise*3+lateral*.7+(seat.slotIndex===primary.oppositeSlot?0:1.3)+(pose.fov-portraitFov)*.25+back*.06;
    if(!best||score<best.score)best={score,value:{pose,composition:'SINGLE_OTS',foregroundUserId:id,visibilityReason:rise>0?'ELEVATED_TO_AVOID_OCCLUSION':lateral>width?'SHIFTED_TO_AVOID_OCCLUSION':'OVER_SHOULDER'}};
    if(score<1.5)return magnifyShoulder(best.value);
   }
  }
  if(best)return magnifyShoulder(best.value);
 }
 // Clean fallback is also checked. A tall foreground cannot cover the face
 // merely because the OTS candidate search was exhausted.
 const composition=shot.kind==='TWO_SHOT'?(shot.userIds.every(id=>seats.get(id)?.zone==='moderator')?'MODERATOR_TWO':'TWO_SHOT'):host?'MODERATOR_SINGLE':'SINGLE_CLEAN';
 const direction=v(clean.position).sub(v(clean.target));
 const opposing=shot.kind==='TWO_SHOT'&&v(primary.inward).dot(v(seats.get(shot.userIds[1])!.inward))<-.65;
 const sign=primary.position[0]<=0?1:-1;
 for(const angle of (opposing?[0,.22*sign,-.22*sign,.45*sign,-.45*sign]:[0,-.3,.3,-.6,.6,-.9,.9]))for(const scale of [1,1.35,1.8])for(const rise of [0,.35,.75,1.25,2,3.5,5]){
  const position=direction.clone().applyAxisAngle(new Vector3(0,1,0),angle).multiplyScalar(scale).add(v(clean.target));position.y+=rise;
  if(position.z<rearLimit)continue;
  const pose={...clean,position:tuple(position)};
  if(visible(pose))return {
   pose:shot.kind==='SINGLE'?magnifyPortrait(pose,shot.userIds[0],seats,extents,options.closeupScale??DEFAULT_DIRECTION.closeupScale,near,aspect):pose,
   composition,visibilityReason:rise?'ELEVATED_TO_AVOID_OCCLUSION':shot.kind==='SINGLE'?'FALLBACK_TO_CLEAN_SINGLE':undefined};
 }
 return {pose:clean,composition,visibilityReason:'NO_CLEAR_COMPOSITION'};
}
