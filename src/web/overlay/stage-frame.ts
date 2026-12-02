import {MathUtils,PerspectiveCamera} from 'three';
import type {AppSnapshot,SeatTransform,CameraPose,Participant} from '../../contracts/domain.ts';
import {samplePlan,widePose,wideFaces} from '../../domain/camera-planner.ts';
import {CameraContext} from '../../domain/camera-context.ts';
import {DEFAULT_DIRECTION} from '../../studio/direction.ts';
/** Pure frame sampling keeps network state immutable. Desk and seats use the
 * same easing/progress, including the fixed moderator end during growth. */
export function sampleStage(state:AppSnapshot|null,now:number){
 let length=state?.straightLength??0,offsetZ=state?.deskOffsetZ??0,progress=1;
 const motion=state?.layoutMotion;
 if(motion){
  progress=MathUtils.smootherstep(MathUtils.clamp((now-motion.startMs)/motion.durationMs,0,1),0,1);
  length=MathUtils.lerp(motion.fromStraightLength,length,progress);
  offsetZ=MathUtils.lerp(motion.fromDeskOffsetZ??0,offsetZ,progress);
 }
 return {length,offsetZ,progress};
}
export function sampleSeat(target:SeatTransform,old:SeatTransform|undefined,progress:number):SeatTransform {
 if(!old||progress>=1)return target;
 const position=target.position.map((x,i)=>MathUtils.lerp(old.position[i]!,x,progress)) as [number,number,number];
 const faceAnchor=target.faceAnchor.map((x,i)=>MathUtils.lerp(old.faceAnchor[i]!,x,progress)) as [number,number,number];
 const yaw=old.baseYawRad+Math.atan2(Math.sin(target.baseYawRad-old.baseYawRad),Math.cos(target.baseYawRad-old.baseYawRad))*progress;
 return {...target,position,faceAnchor,baseYawRad:yaw,inward:[Math.sin(yaw),0,Math.cos(yaw)]};
}
export function cameraPose(state:AppSnapshot|null,now:number,ready:boolean):CameraPose {
 if(state&&ready)return samplePlan(state.camera,now);
 if(!state)return widePose(0);
 const {length,offsetZ,progress}=sampleStage(state,now),direction=state.studio.direction??DEFAULT_DIRECTION;
 const layout={straightLength:length,offsetZ,seats:state.seats.map(seat=>sampleSeat(seat,state.layoutMotion?.fromSeats[seat.slotIndex],progress))};
 // A disconnected overlay may still show stale participants. Frame their
 // sampled body anchors with the same geometry as the authoritative camera.
 const participants=new Map(state.participants.filter(p=>p.presence!=='absent').map((p):[string,Participant]=>[p.userId,p.presence==='present'?p:{...p,presence:'present'}]));
 const geometry=new CameraContext().geometry(()=>state.session,layout,participants,new Map(state.avatarProfiles.map(p=>[p.userId,p])),state.studio);
 return widePose(length,geometry.extents.values(),offsetZ,direction.wideHeightRatio,wideFaces(geometry.seats,geometry.extents),direction.nearClip);
}
export function setLocalCamera(camera:PerspectiveCamera,pose:CameraPose,near:number):void {
 const changed=camera.near!==near||camera.fov!==pose.fov;
 camera.near=near;camera.fov=pose.fov;camera.position.fromArray(pose.position);camera.lookAt(...pose.target);
 if(changed)camera.updateProjectionMatrix();
}
