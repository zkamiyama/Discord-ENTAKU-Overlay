import {MathUtils,Vector3} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Vec3} from '../contracts/domain.ts';
import {perimeter,pointAtDistance} from '../geometry/capsule.ts';
import {DEFAULT_DIRECTION,type DirectionSettings} from '../studio/direction.ts';
import {fitsCameraFrame,moderatorRearLimit,samplePlan,wideFaces,widePose,type AvatarExtent} from './camera-planner.ts';
import {TABLE} from './defaults.ts';

export const AUTO_WIDE_DWELL_MS=30_000;
export const AUTO_WIDE_ENTRY_MS=8_000;
export const AUTO_WIDE_SWEEP_MS=30_000;
const SWEEP_ANGLE=MathUtils.degToRad(10);
const MIN_INCLINATION=MathUtils.degToRad(20);
const FRAME_MARGIN=.92;

/** Ordinary MOVE plans keep sampling, replay and studio path protection shared
 * with all other shots. The caller must protect both plans before starting.
 * Reverse the sweep's endpoints, preserving its via, to repeat the same arc.
 */
export function planWideMotion(previous:CameraPlan,byUser:ReadonlyMap<string,SeatTransform>,straightLength:number,now:number,extents:ReadonlyMap<string,AvatarExtent>=new Map(),offsetZ=0,settings:DirectionSettings=DEFAULT_DIRECTION):{entry:CameraPlan;sweep:CameraPlan}|null {
 if(previous.shot.kind!=='WIDE'||![straightLength,now,offsetZ,settings.nearClip,settings.wideHeightRatio].every(Number.isFinite)||straightLength<0||settings.nearClip<=0)return null;
 const faces=wideFaces(byUser,extents),points:Vec3[]=faces.flatMap(face=>face.points?[...face.points]:[]);
 // Include both edges of the complete outer rim, even when seats are empty.
 const rimRadius=TABLE.innerRadius+TABLE.ringWidth+.04,rim=perimeter(rimRadius,straightLength);
 for(let i=0;i<72;i++){
  const p=pointAtDistance(rimRadius,straightLength,rim*i/72);
  for(const y of [TABLE.topY-TABLE.thickness-.005,TABLE.topY])points.push([p.x,y,p.z+offsetZ]);
 }
 if(!points.every(point=>point.every(Number.isFinite)))return null;
 const from=samplePlan(previous,now),base=widePose(straightLength,extents.values(),offsetZ,settings.wideHeightRatio,faces,settings.nearClip);
 const finite=(pose:CameraPose)=>[...pose.position,...pose.target,pose.fov].every(Number.isFinite)&&pose.fov>0&&pose.fov<180;
 if(!finite(from)||!finite(base)||!fitsCameraFrame(from,points,FRAME_MARGIN,settings.nearClip))return null;
 const target=new Vector3().fromArray(base.target),relative=new Vector3().fromArray(base.position).sub(target);
 const horizontal=Math.hypot(relative.x,relative.z);
 // A user's already elevated wide shot is never lowered.
 const inclination=Math.max(MIN_INCLINATION,Math.atan2(relative.y,horizontal));
 const rear=moderatorRearLimit(straightLength,offsetZ),cos=Math.cos(SWEEP_ANGLE);
 const nearestZ=Math.max(...points.map(point=>point[2]));
 let distance=Math.max(horizontal,(nearestZ-target.z+settings.nearClip+.1)/cos,1)*1.04;
 const pathFits=(plan:CameraPlan):boolean=>{
  for(let i=0;i<=32;i++){
   const pose=samplePlan(plan,plan.startMs+plan.durationMs*i/32);
   if(!finite(pose)||pose.position[1]<TABLE.topY+.12||pose.position[2]<rear||pose.position[2]<=target.z||!fitsCameraFrame(pose,points,FRAME_MARGIN,settings.nearClip))return false;
  }
  return true;
 };
 // Bounded search runs only when entering the idle motion, never per frame.
 for(let attempt=0;attempt<24&&distance<500;attempt++,distance*=1.12){
  const height=Math.max(base.position[1],from.position[1],target.y+distance*Math.tan(inclination));
  const pose=(angle:number):CameraPose=>({position:new Vector3().setFromCylindricalCoords(distance,angle,height-target.y).add(target).toArray() as Vec3,target:base.target,fov:base.fov});
  const left=pose(-SWEEP_ANGLE),right=pose(SWEEP_ANGLE);
  // The intersection of the endpoint tangents describes a shallow outward arc.
  const via:Vec3=[target.x,height,target.z+distance/cos];
  const common={reason:'AUTO_WIDE_MOTION',transition:'MOVE' as const,composition:'WIDE' as const};
  const entry:CameraPlan={...common,id:previous.id+1,shot:{kind:'WIDE',userIds:[]},from,to:left,via,startMs:now,durationMs:AUTO_WIDE_ENTRY_MS};
  const sweep:CameraPlan={...common,id:previous.id+2,shot:{kind:'WIDE',userIds:[]},from:left,to:right,via,startMs:now+AUTO_WIDE_ENTRY_MS,durationMs:AUTO_WIDE_SWEEP_MS};
  if(pathFits(entry)&&pathFits(sweep))return {entry,sweep};
 }
 return null;
}
