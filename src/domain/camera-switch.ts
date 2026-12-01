import type {CameraPlan,CameraSwitchStyle} from '../contracts/domain.ts';

export const CAMERA_SWITCH_DURATION_MS=500;
export const CAMERA_SWITCH_MIN_SCALE=.5;
export const CAMERA_SWITCH_MAX_SCALE=1.5;
export const CAMERA_SWITCH_MIN_DURATION_MS=CAMERA_SWITCH_DURATION_MS/CAMERA_SWITCH_MAX_SCALE;
export const CAMERA_SWITCH_MAX_DURATION_MS=CAMERA_SWITCH_DURATION_MS/CAMERA_SWITCH_MIN_SCALE;
export const CAMERA_SWITCH_STYLES:readonly CameraSwitchStyle[]=['CUT','LEFT_IN','RIGHT_IN','ZOOM_IN'];

/** Stateless selection keeps repeated snapshots, feasibility checks and replay
 * independent of draw order. The epoch varies the sequence between live runs. */
function cameraSwitchHash(seed:string,planId:number):number {
 const key=seed+':'+planId;
 let hash=0x811c9dc5;
 for(let i=0;i<key.length;i++)hash=Math.imul(hash^key.charCodeAt(i),0x01000193);
 // Avalanche the full hash before taking two bits; consecutive plan ids must
 // not become a fixed four-shot rotation.
 hash=Math.imul(hash^(hash>>>16),0x85ebca6b);
 hash=Math.imul(hash^(hash>>>13),0xc2b2ae35);
 hash^=hash>>>16;
 return hash>>>0;
}

export function chooseCameraSwitchStyle(seed:string,planId:number):CameraSwitchStyle {
 return CAMERA_SWITCH_STYLES[cameraSwitchHash(seed,planId)>>>30]!;
}

/** A parameter-specific, stateless draw shared by authoritative camera plans. */
export function cameraPlanRandom(seed:string,planId:number,parameter:string):number {
 return cameraSwitchHash(seed+':'+parameter,planId)/0x100000000;
}

/** Separate keys keep strength and playback speed independent of the style. */
function switchScale(seed:string,planId:number,parameter:'amplitude'|'speed'):number {
 const fraction=cameraPlanRandom(seed,planId,parameter);
 return CAMERA_SWITCH_MIN_SCALE+(CAMERA_SWITCH_MAX_SCALE-CAMERA_SWITCH_MIN_SCALE)*fraction;
}

/** Add an entrance to an ordinary cut after static framing passes protection.
 * Existing continuous camera moves retain their original path and duration. */
export function withCameraSwitch(plan:CameraPlan,seed:string):CameraPlan {
 if(plan.transition!=='CUT'||plan.reason==='AUTO_WIDE_MOTION'||plan.safetyReason||plan.studioHidden||
  plan.visibilityReason==='NO_CLEAR_COMPOSITION'||plan.visibilityReason==='TARGET_UNAVAILABLE')return plan;
 const switchStyle=chooseCameraSwitchStyle(seed,plan.id),moving=switchStyle!=='CUT';
 return {...plan,switchStyle,switchAmplitude:moving?switchScale(seed,plan.id,'amplitude'):undefined,
  from:plan.to,via:undefined,transition:moving?'MOVE':'CUT',
  durationMs:moving?CAMERA_SWITCH_DURATION_MS/switchScale(seed,plan.id,'speed'):0};
}
