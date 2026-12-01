import {MathUtils,Ray,Vector3} from 'three';
import type {CameraPlan,CameraPose,SeatTransform,Shot} from '../contracts/domain.ts';
import {DEFAULT_DIRECTION,type DirectionSettings} from '../studio/direction.ts';
import {avatarOccluder,chooseComposition,DEFAULT_EXTENT,subjectsVisible,type Composition} from './camera-composition.ts';
import {cleanShotPose,moderatorRearLimit,pairPose,planCompositionTransition,wideFaces,widePose,type AvatarExtent} from './camera-planner.ts';
import {cameraPlanRandom} from './camera-switch.ts';
import {TABLE} from './defaults.ts';

function wider(pose:CameraPose,scale:number):CameraPose {
 return {...pose,fov:MathUtils.radToDeg(2*Math.atan(Math.tan(MathUtils.degToRad(pose.fov)/2)*scale))};
}

/** Listener close-ups deliberately omit a foreground shoulder. The wider option
 * keeps both the real speaker and listener in view while aiming at the speaker.
 * The engine owns timing, studio protection and entrance selection. */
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
 const shot:Shot={kind:'TWO_SHOT',userIds:[speakerUserId,listenerUserId]},speaker=seats.get(speakerUserId)!;
 const pair=pairPose(speaker,seats.get(listenerUserId)!,shot.userIds.map(id=>extents.get(id)??DEFAULT_EXTENT),settings.portraitFov);
 // Aim before the framing search: retargeting an already fitted pair would
 // push the listener out of frame. The clean search can move back or rise while
 // preserving this speaker anchor and the selected lens.
 const centered=(pose:CameraPose):Composition=>{
  let clean:CameraPose={...wider(pose,settings.reactionWideScale),target:speaker.faceAnchor};
  const anchor=new Vector3().fromArray(speaker.faceAnchor),direction=new Vector3().fromArray(pose.position).sub(anchor);
  // Prefer a small pullback along an already clear angle to a large extra lift.
  for(const scale of [1,1.1,1.25,1.5,1.8]){
   const fitted:CameraPose={...clean,position:direction.clone().multiplyScalar(scale).add(anchor).toArray() as [number,number,number]};
   if(fitted.position[2]>=rear&&subjectsVisible(fitted,shot.userIds,seats,extents,settings.nearClip)){clean=fitted;break;}
  }
  return chooseComposition(shot,seats,extents,clean,settings.portraitFov,rear,settings.nearClip,16/9,{allowForeground:false});
 };
 if(pair){
  const baseline=chooseComposition(shot,seats,extents,pair,settings.portraitFov,rear,settings.nearClip,16/9,{allowForeground:false});
  const selected=centered(baseline.pose);
  if(selected.visibilityReason!=='NO_CLEAR_COMPOSITION'&&subjectsVisible(selected.pose,shot.userIds,seats,extents,settings.nearClip)){
   return planCompositionTransition(previous,shot,reason,selected,seats,straightLength,now,extents,offsetZ,settings);
  }
 }
 // A host and an opposite guest can be too far apart for a two-person angle.
 // Search from a front-wide base, still keeping the actual speaker centered.
 const base=widePose(straightLength,extents.values(),offsetZ,settings.wideHeightRatio,wideFaces(seats,extents),settings.nearClip);
 const wide=centered(base);
 if(wide.visibilityReason!=='NO_CLEAR_COMPOSITION'&&subjectsVisible(wide.pose,shot.userIds,seats,extents,settings.nearClip)){
  const selected:Composition={...wide,composition:'WIDE'};
  return planCompositionTransition(previous,{kind:'WIDE',userIds:[]},reason,selected,seats,straightLength,now,extents,offsetZ,settings);
 }
 return null;
}

/** One direction is selected once per cut. Alternate directions and shorter
 * travel are candidates for the engine's studio protection, never new draws.
 * Entrance duration remains separate from the subsequent reaction hold. */
export function reactionSlideCandidates(plan:CameraPlan,speakerUserId:string,listenerUserId:string,seats:ReadonlyMap<string,SeatTransform>,straightLength:number,extents:ReadonlyMap<string,AvatarExtent>=new Map(),offsetZ=0,settings:DirectionSettings=DEFAULT_DIRECTION,seed='reaction-slide'):CameraPlan[]{
 const speaker=seats.get(speakerUserId),listener=seats.get(listenerUserId),distance=settings.reactionSlideDistance;
 if(!speaker||!listener||speakerUserId===listenerUserId||distance<=0||plan.safetyReason||plan.studioHidden||
  (plan.shot.kind!=='WIDE'&&plan.shot.kind!=='TWO_SHOT'))return [];
 const from=plan.to,start=new Vector3().fromArray(from.position),target=new Vector3().fromArray(speaker.faceAnchor);
 // A slide must not introduce a new aim after the entrance has settled.
 if(new Vector3().fromArray(from.target).distanceToSquared(target)>1e-12)return [];
 const right=new Vector3().crossVectors(new Vector3(0,1,0),start.clone().sub(target));
 if(right.lengthSq()<1e-12)return [];
 right.normalize();
 const rear=moderatorRearLimit(straightLength,offsetZ),subjects=[speakerUserId,listenerUserId];
 const contact=[...seats].map(([id,seat])=>avatarOccluder(seat,extents.get(id)??DEFAULT_EXTENT).expandByScalar(.08));
 const first=cameraPlanRandom(seed,plan.id,'reaction-slide')<.5?-1:1,result:CameraPlan[]=[];
 for(const scale of [1,.5,.25])for(const sign of [first,-first]){
  const end=start.clone().addScaledVector(right,distance*scale*sign),length=start.distanceTo(end);
  if(start.y<=TABLE.topY+.12||end.y<=TABLE.topY+.12||start.z<rear||end.z<rear)continue;
  // Ray/Box3 intersection checks the complete camera segment, including thin
  // configured avatar bodies that could fall between visibility samples.
  const ray=new Ray(start,end.clone().sub(start).normalize()),hit=new Vector3();
  if(contact.some(box=>box.containsPoint(start)||box.containsPoint(end)||
   (ray.intersectBox(box,hit)!==null&&hit.distanceTo(start)<=length)))continue;
  const to:CameraPose={...from,position:end.toArray() as [number,number,number]};
  let clear=true;
  for(let i=0;i<=32;i++){
   const pose:CameraPose={...from,position:start.clone().lerp(end,i/32).toArray() as [number,number,number]};
   if(!subjectsVisible(pose,subjects,seats,extents,settings.nearClip)){clear=false;break;}
  }
  if(!clear)continue;
  result.push({id:plan.id,shot:plan.shot,reason:'REACTION_SLIDE',transition:'MOVE',from,to,
   startMs:plan.startMs+plan.durationMs,durationMs:settings.reactionDurationSeconds*1000,composition:plan.composition});
 }
 return result;
}
