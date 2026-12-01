import {MathUtils, type PerspectiveCamera} from 'three';
import type {CameraPlan, CameraSwitchStyle} from '../../contracts/domain.ts';

export interface CameraSwitchFrame {
 readonly style:CameraSwitchStyle;
 readonly progress:number;
 /** Normalized camera-local angular offsets, scaled for each viewport below. */
 readonly pan:number;
 readonly tilt:number;
 readonly roll:number;
 readonly zoom:number;
}

/** Sample the authoritative clock, never a frame counter or a second random
 * choice. A delayed frame or replacement plan cannot leave an old spring alive. */
function sampleEntrance(plan:CameraPlan|undefined,now:number):CameraSwitchFrame {
 const style=plan?.switchStyle??'CUT';
 const rest={style,progress:1,pan:0,tilt:0,roll:0,zoom:1};
 if(!plan||style==='CUT'||plan.safetyReason||plan.studioHidden||plan.durationMs<=0||now>=plan.startMs+plan.durationMs)return rest;
 const progress=MathUtils.clamp((now-plan.startMs)/plan.durationMs,0,1),amplitude=plan.switchAmplitude??1;
 if(progress>=1)return rest;
 if(style==='ZOOM_IN')return {...rest,progress,zoom:1/(1+.12*amplitude*(1-MathUtils.smootherstep(progress,0,1)))};
 // A finite envelope gives a small overshoot and counter-recoil, with zero
 // displacement, velocity and acceleration at the selected endpoint.
 const envelope=amplitude*(1-progress)**3,phase=2*Math.PI*progress,direction=style==='LEFT_IN'?1:-1;
 return {style,progress,pan:direction*envelope*Math.cos(phase),
  tilt:envelope*Math.sin(phase*1.5),roll:direction*envelope*Math.sin(phase),zoom:1};
}

/** Entrance only. Sustained reaction travel is part of the shared CameraPlan;
 * the renderer's normal lookAt keeps the speaker fixed without angular drift. */
export function sampleCameraSwitch(plan:CameraPlan|undefined,now:number):CameraSwitchFrame {
 return sampleEntrance(plan,plan?.reaction?.frozenAtMs??now);
}

export function hasCameraRotation(frame:CameraSwitchFrame):boolean {
 return frame.pan!==0||frame.tilt!==0||frame.roll!==0;
}

/** Apply after the final world-space lookAt on every frame. Three.js owns the
 * local quaternion rotations and optical projection; camera positions stay put.
 * Always restore zoom, including CUT, stale state and completed animations. */
export function applyCameraSwitch(camera:PerspectiveCamera,frame:CameraSwitchFrame):void {
 if(camera.zoom!==frame.zoom){camera.zoom=frame.zoom;camera.updateProjectionMatrix();}
 if(!hasCameraRotation(frame))return;
 const vertical=MathUtils.degToRad(camera.fov);
 const horizontal=2*Math.atan(Math.tan(vertical/2)*camera.aspect);
 // Keep the same apparent pan in the full screen and narrower split panels.
 const panAmplitude=Math.min(MathUtils.degToRad(6),horizontal*.09);
 const tiltAmplitude=Math.min(MathUtils.degToRad(.45),vertical*.02);
 const rollAmplitude=MathUtils.degToRad(.55);
 camera.rotateY(frame.pan*panAmplitude);
 camera.rotateX(frame.tilt*tiltAmplitude);
 camera.rotateZ(frame.roll*rollAmplitude);
}
