import type {AppSnapshot} from '../../contracts/domain.ts';
import type {MotionBlurFrame} from '../studio/motion-blur.ts';

type MotionState=Pick<AppSnapshot,'serverEpoch'|'channel'|'connection'|'camera'>;
interface PresentedScene {generation:number;connected:boolean;readyForCamera:boolean;visible:boolean}

/** Camera IDs also advance for continuous moves. Only a new cut/entrance or a
 * different presented scene invalidates the preceding view's motion. */
export class MotionBlurFrameTracker {
 private context='';private planId?:number;private startMs?:number;private revision=0;
 sample(state:MotionState|null,timeMs:number,scene:PresentedScene):MotionBlurFrame {
  const plan=state?.camera;
  const context=JSON.stringify([state?.serverEpoch,state?.channel?.channelId,state?.connection,
   scene.generation,scene.connected,scene.readyForCamera,scene.visible,plan?.studioHidden??false,plan?.safetyReason??'']);
  const newPlan=plan&&(plan.id!==this.planId||plan.startMs!==this.startMs);
  // Entrances jump to the new composition before their local pan/zoom starts,
  // even though their public transition is MOVE. Physical MOVE paths do not.
  if(context!==this.context||(newPlan&&(plan.transition==='CUT'||plan.switchStyle!==undefined)))this.revision++;
  this.context=context;this.planId=plan?.id;this.startMs=plan?.startMs;
  return {timeMs,resetKey:String(this.revision)};
 }
}
