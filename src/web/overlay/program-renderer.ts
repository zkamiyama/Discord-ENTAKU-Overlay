import * as THREE from 'three';
import type {GaussianRuntime} from '../gaussian/runtime.ts';
import {DEFAULT_GAUSSIAN_SETTINGS} from '../../assets/gaussian-profile.ts';
import type {AppSnapshot,CameraPose} from '../../contracts/domain.ts';
import {DEFAULT_POST,resolvePostFocus} from '../../studio/post-effects.ts';
import {DEFAULT_QUALITY} from '../../studio/quality.ts';
import {DEFAULT_EXPOSURE} from '../../studio/exposure.ts';
import {ExposureRenderer,createFallbackLights} from '../studio/exposure-renderer.ts';
import {SplitRenderer} from '../studio/split-renderer.ts';
import {SceneEffectsIndex,visibleCasterKey} from '../studio/scene-effects-index.ts';
import {disposeObject} from '../studio/dispose.ts';
import type {StudioVisual} from '../studio/visual.ts';
import type {Avatar} from './avatar.ts';
import {applyCameraSwitch,hasCameraRotation,type CameraSwitchFrame} from './camera-switch.ts';
import {MotionBlurFrameTracker} from './motion-blur-frame.ts';
/** Own single/split GPU pipelines and their lifetime. Exposure is shared across
 * panels; world shadow revisions never reset the metering history. */
export class ProgramRenderer {
 private exposureRenderer:ExposureRenderer;
 private splitRenderer:SplitRenderer;
 private fallbackLights=createFallbackLights();
 private readonly effectsIndex=new SceneEffectsIndex();
 private readonly worldToStageRotation=new THREE.Quaternion();
 private readonly focusDirection=new THREE.Vector3();
 private readonly motionFrames=new MotionBlurFrameTracker();
 private wasSplit=false;
 private disposed=false;
 constructor(private renderer:THREE.WebGLRenderer,private scene:THREE.Scene,private stage:THREE.Group,private camera:THREE.PerspectiveCamera,private avatars:ReadonlyMap<string,Avatar>,private gaussian:GaussianRuntime){
  scene.add(this.fallbackLights);this.exposureRenderer=new ExposureRenderer(renderer,this.fallbackLights,this.effectsIndex);this.splitRenderer=new SplitRenderer(renderer,this.effectsIndex);
 }
 get report(){return this.exposureRenderer.report;}
 render(state:AppSnapshot|null,pose:CameraPose,visual:StudioVisual,connected:boolean,time:number,length:number,offsetZ:number,near:number,cameraSwitch:CameraSwitchFrame):Record<string,string>{
  if(this.disposed)return {};
  const motionFrame=this.motionFrames.sample(state,time,{generation:visual.renderGeneration,connected,readyForCamera:visual.readyForCamera,visible:visual.root.visible});
  // Until the first authoritative snapshot arrives, no scene is ready and no
  // quality/exposure pipeline should be allocated using guessed settings.
  if(!state){this.renderer.clear();return {};}
  const {scene,stage,camera,avatars,exposureRenderer,splitRenderer}=this,debug:Record<string,string>={};
    const post=state?.studio.post??DEFAULT_POST;
    const selected=state?.camera.shot.userIds.length?state.camera.shot.userIds:state?.participants.filter(p=>p.presence==='present').map(p=>p.userId)??[];
    const subjects=selected.flatMap(id=>{const a=avatars.get(id);return a&&a.user.presence==='present'?[a.root.position.toArray() as [number,number,number]]:[];});
    const angularSwitch=hasCameraRotation(cameraSwitch);
    if(angularSwitch)stage.getWorldQuaternion(this.worldToStageRotation).invert();
    // Keep subject focus on the final optical axis, including the entrance's
    // pan/tilt and reaction drift. Pose and subjects are table-local; camera orientation is world-space.
    const focus=resolvePostFocus(post,pose,subjects,angularSwitch?camera.getWorldDirection(this.focusDirection).applyQuaternion(this.worldToStageRotation).toArray():undefined);
    debug.focusDistance=String(focus.distance);debug.focusRange=String(focus.range);debug.excludeAvatars=String(post.excludeAvatars);
    const panels=state?.camera.shot.kind==='SPLIT'&&connected&&visual.readyForCamera?state.camera.panels:undefined;
    const split=!!panels&&splitRenderer.supported;
    this.gaussian.setBudget(state?.studio.gaussian?.lodSplatCount??DEFAULT_GAUSSIAN_SETTINGS.lodSplatCount,split?2:1);
    if(split!==this.wasSplit){if(split)exposureRenderer.releaseQuality();else splitRenderer.dispose();this.wasSplit=split;}
    const exposure=state?.studio.exposure??DEFAULT_EXPOSURE,quality=state?.studio.quality??DEFAULT_QUALITY;
    const meterSource=String(visual.renderGeneration);
    const meshes=[...avatars.values()].filter(a=>a.root.visible&&a.mesh?.root.visible&&a.mesh.geometryRoot);
    // A finished asynchronous mesh load and seat/placement changes also change
    // world shadows and reflection receivers, independently of the studio.
    const meshKey=meshes.map(a=>[a.mesh!.geometryRoot!.uuid,a.customVersion,a.root.position.toArray().join(','),a.root.rotation.y,Number(a.opacity>=.999)].join(':')).join(';');
    const source=[visual.renderGeneration,visual.meshVisibilityRevision,this.gaussian.membershipRevision,meshKey,length,offsetZ,visual.root.visible,state?.session.revision??0,state?.studio.tableAnchor.position.join(',')??'',state?.studio.tableAnchor.yawDeg??0,visibleCasterKey([...avatars.values()].map(a=>a.plate))].join('|'),lights=visual.root.visible?visual.authoredLights:0;
    // World-space selection and shadow invalidation are shared by all cameras.
    // Per-view targets remain independent. A moving desk must not reset the
    // retry budget for a persistent GPU/driver failure.
    const measured=exposureRenderer.prepare(scene,camera,exposure,meterSource,lights,time);
    const effectsSource=source+'|'+measured.fallbackLights;
    const recoverySource=[visual.renderGeneration,this.gaussian.membershipRevision,meshes.map(a=>a.mesh!.geometryRoot!.uuid).join(',')].join('|');
    this.effectsIndex.update(this.renderer,scene,quality,effectsSource,1);
    let report;
    const splitCameras:THREE.PerspectiveCamera[]=[];
    if(split&&panels){
      const splitReport=splitRenderer.render(scene,panels,quality,post,effectsSource,(panel,panelCamera)=>{
        const local=new THREE.Vector3().fromArray(panel.pose.position);
        for(const avatar of avatars.values())avatar.faceCamera(local);
        panelCamera.position.copy(stage.localToWorld(local.clone()));panelCamera.lookAt(stage.localToWorld(new THREE.Vector3().fromArray(panel.pose.target)));
        panelCamera.fov=panel.pose.fov;panelCamera.near=near;panelCamera.far=1000;
        applyCameraSwitch(panelCamera,cameraSwitch);
        splitCameras.push(panelCamera);
        const subject=avatars.get(panel.userId);return resolvePostFocus(post,panel.pose,subject?[subject.root.position.toArray() as [number,number,number]]:[],
          angularSwitch?panelCamera.getWorldDirection(this.focusDirection).applyQuaternion(this.worldToStageRotation).toArray():undefined);
      },recoverySource,motionFrame);
      report={...measured,...splitReport};exposureRenderer.report=report;
    }else report=exposureRenderer.renderPrepared(scene,camera,quality,post,focus,effectsSource,recoverySource,motionFrame);
    debug.splitCount=split?'2':'1';debug.splitStatus=panels&&!split?'UNAVAILABLE':split?'ACTIVE':'OFF';
    debug.splitUsers=split?panels!.map(panel=>panel.userId).join(','):'';
    debug.splitCameraQuaternions=JSON.stringify(splitCameras.map(c=>c.quaternion.toArray()));debug.splitCameraZooms=JSON.stringify(splitCameras.map(c=>c.zoom));
    debug.splitCameraProjectionScales=JSON.stringify(splitCameras.map(c=>c.projectionMatrix.elements[5]));
    debug.exposure=String(report.exposure);debug.msaaSamples=String(report.msaaSamples??0);debug.renderScale=String(this.renderer.getPixelRatio());debug.qualityStatus=report.qualityStatus??'DIRECT';debug.shadowLights=String(report.shadowLights);debug.exposureStatus=report.exposureStatus;
    debug.authoredLights=String(report.authoredLights);debug.fallbackLights=String(report.fallbackLights);
  return debug;
 }
 dispose():void {
  if(this.disposed)return;this.disposed=true;
  this.exposureRenderer.dispose();this.splitRenderer.dispose();this.effectsIndex.invalidate();disposeObject(this.fallbackLights);
 }
}
