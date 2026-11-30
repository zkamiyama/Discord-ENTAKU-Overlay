import {MathUtils} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Shot} from '../contracts/domain.ts';
import {DEFAULT_DIRECTION,type DirectionSettings} from '../studio/direction.ts';
import {chooseComposition,subjectsVisible,type Composition} from './camera-composition.ts';
import {cleanShotPose,moderatorRearLimit,pairPose,planCompositionTransition,wideFaces,widePose,type AvatarExtent} from './camera-planner.ts';

function wider(pose:CameraPose,scale:number):CameraPose {
 return {...pose,fov:MathUtils.radToDeg(2*Math.atan(Math.tan(MathUtils.degToRad(pose.fov)/2)*scale))};
}

/** Listener close-ups deliberately omit a foreground shoulder. The wider option
 * keeps both the real speaker and listener in view and uses the normal movement
 * policy. The engine owns timing, studio protection and entrance selection. */
export function planReactionCamera(previous:CameraPlan,speakerUserId:string,listenerUserId:string,kind:'CLOSE'|'WIDE',seats:ReadonlyMap<string,SeatTransform>,straightLength:number,now:number,extents:ReadonlyMap<string,AvatarExtent>=new Map(),offsetZ=0,settings:DirectionSettings=DEFAULT_DIRECTION):CameraPlan|null {
 if(speakerUserId===listenerUserId||!seats.has(speakerUserId)||!seats.has(listenerUserId))return null;
 const rear=moderatorRearLimit(straightLength,offsetZ),reason=kind==='CLOSE'?'REACTION_CLOSE':'REACTION_WIDE';
 if(kind==='CLOSE'){
  const shot:Shot={kind:'SINGLE',userIds:[listenerUserId]};
  const clean=cleanShotPose(shot,seats,straightLength,extents,offsetZ,settings);
  const selected=chooseComposition(shot,seats,extents,clean,settings.portraitFov,rear,settings.nearClip,16/9,
   {allowForeground:false,closeupScale:settings.closeupScale});
  if(selected.visibilityReason==='NO_CLEAR_COMPOSITION'||selected.visibilityReason==='TARGET_UNAVAILABLE')return null;
  return planCompositionTransition(previous,shot,reason,selected,seats,straightLength,now,extents,offsetZ,settings);
 }
 const shot:Shot={kind:'TWO_SHOT',userIds:[speakerUserId,listenerUserId]};
 const pair=pairPose(seats.get(speakerUserId)!,seats.get(listenerUserId)!,shot.userIds.map(id=>extents.get(id)??{halfWidth:.28,topY:1.53,bottomY:.97}),settings.portraitFov);
 if(pair){
  const selected=chooseComposition(shot,seats,extents,pair,settings.portraitFov,rear,settings.nearClip);
  const pose=wider(selected.pose,settings.reactionWideScale);
  if(selected.visibilityReason!=='NO_CLEAR_COMPOSITION'&&subjectsVisible(pose,shot.userIds,seats,extents,settings.nearClip)){
   return planCompositionTransition(previous,shot,reason,{...selected,pose},seats,straightLength,now,extents,offsetZ,settings);
  }
 }
 // A host and an opposite guest can be too far apart for a two-person angle.
 // Keep the front-wide convention and raise only enough to clear other people.
 const base=widePose(straightLength,extents.values(),offsetZ,settings.wideHeightRatio,wideFaces(seats,extents),settings.nearClip);
 for(const lift of [0,.35,.75,1.25,2,3.5]){
  const pose=wider({...base,position:[base.position[0],base.position[1]+lift,base.position[2]]},settings.reactionWideScale);
  if(pose.position[2]<rear||!subjectsVisible(pose,shot.userIds,seats,extents,settings.nearClip))continue;
  const selected:Composition={pose,composition:'WIDE',...(lift?{visibilityReason:'ELEVATED_TO_AVOID_OCCLUSION'}:{})};
  return planCompositionTransition(previous,{kind:'WIDE',userIds:[]},reason,selected,seats,straightLength,now,extents,offsetZ,settings);
 }
 return null;
}
