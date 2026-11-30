import * as THREE from 'three';
import {saveRenderState} from './render-state.ts';
import {SPEECH_GLOW_LAYER} from './speech-layers.ts';

/** These are object layers, not inherited Group flags. The color node also uses
 * DISPLAY_LAYER; proxy geometry deliberately never belongs to that layer. */
export const GAUSSIAN_COLOR_LAYER=3;
export const GAUSSIAN_PROXY_LAYER=4;

type RenderHook=(camera:THREE.Camera)=>void;
const hooks=new WeakMap<THREE.Scene,RenderHook>();
type DisplayRenderHook=(camera:THREE.Camera,draw:()=>void)=>void;
const displayHooks=new WeakMap<THREE.Scene,Map<THREE.WebGLRenderer,DisplayRenderHook>>();

/** View-local display effects wrap the real color draw, including its Spark
 * adapter. World/depth/SSR-only passes never enter these display effects. */
export function installDisplayRenderHook(scene:THREE.Scene,renderer:THREE.WebGLRenderer,hook:DisplayRenderHook):()=>void {
 let entries=displayHooks.get(scene);
 if(!entries){entries=new Map();displayHooks.set(scene,entries);}
 if(entries.has(renderer))throw new Error('DISPLAY_RENDER_HOOK_ALREADY_INSTALLED');
 entries.set(renderer,hook);
 return ()=>{if(entries.get(renderer)===hook)entries.delete(renderer);if(!entries.size)displayHooks.delete(scene);};
}

/** Spark's public render override routes the sole scene node through the
 * current view's sorter. Registering it here keeps studio passes independent of
 * the asset/worker service, and never replaces WebGLRenderer.render globally. */
export function installGaussianRenderHook(scene:THREE.Scene,hook:RenderHook):()=>void {
 hooks.set(scene,hook);
 return ()=>{if(hooks.get(scene)===hook)hooks.delete(scene);};
}
export type SpeechRenderMode='all'|'body'|'glow';
/** Lens effects receive bodies without exterior speech light. A final glow-only
 * draw restores the halo after all filters, so blur cannot fill its cutout. */
export function renderSceneWithGaussians(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera,speech:SpeechRenderMode='all'):void {
 const mask=camera.layers.mask;
 try{
  if(speech==='glow')camera.layers.set(SPEECH_GLOW_LAYER);
  else if(speech==='body')camera.layers.disable(SPEECH_GLOW_LAYER);
  else if(camera.layers.isEnabled(1))camera.layers.enable(SPEECH_GLOW_LAYER);
  const hook=hooks.get(scene);
  const draw=()=>{if(hook&&(camera.layers.isEnabled(1)||camera.layers.isEnabled(GAUSSIAN_COLOR_LAYER)||camera.layers.isEnabled(SPEECH_GLOW_LAYER)))hook(camera);else renderer.render(scene,camera);};
  const display=camera.layers.isEnabled(SPEECH_GLOW_LAYER)?displayHooks.get(scene)?.get(renderer):undefined;
  if(display)display(camera,draw);else draw();
 }finally{camera.layers.mask=mask;}
}
export function hasGaussianColor(scene:THREE.Scene):boolean {
 let found=false;
 scene.traverseVisible(object=>{if(object.layers.isEnabled(GAUSSIAN_COLOR_LAYER)&&(object instanceof THREE.Mesh||object.userData.entakuGaussianRenderer||object.userData.entakuGaussianInstance))found=true;});
 return found;
}
export function hasGaussianProxy(scene:THREE.Scene):boolean {
 let found=false;
 scene.traverseVisible(object=>{if(object instanceof THREE.Mesh&&object.layers.isEnabled(GAUSSIAN_PROXY_LAYER))found=true;});
 return found;
}

/** Write geometry only after splat COLOR is complete. Using the same target
 * before splat color would make a character occlude itself. The main world
 * depth is never passed here: only SSR beauty or an avatar-inclusive DoF target. */
export class GaussianProxyDepthPass {
 private material=new THREE.MeshBasicMaterial({colorWrite:false,depthWrite:true,depthTest:true,side:THREE.DoubleSide,toneMapped:false});
 render(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera):void {
  if(!hasGaussianProxy(scene))return;
  const restore=saveRenderState(renderer,scene,camera),override=scene.overrideMaterial;
  try{
   camera.layers.set(GAUSSIAN_PROXY_LAYER);scene.background=null;scene.overrideMaterial=this.material;renderer.autoClear=false;
   renderer.render(scene,camera);
  }finally{scene.overrideMaterial=override;restore();}
 }
 dispose():void {this.material.dispose();}
}

/** Include only world-space caster state. Camera CUTs and view sorting cannot
 * invalidate a static shadow; moves, visibility, proxy replacement and lights can. */
export function gaussianShadowKey(scene:THREE.Scene):string {
 const rows:string[]=[];
 scene.updateMatrixWorld(true);
 scene.traverseVisible(object=>{
  if((object instanceof THREE.Mesh&&(object.layers.isEnabled(GAUSSIAN_PROXY_LAYER)||object.userData.entakuGaussianSurface))||object instanceof THREE.DirectionalLight||object instanceof THREE.SpotLight){
   const transform=object.matrixWorld.elements.map(n=>Math.round(n*1e6)/1e6).join(',');
   if(object instanceof THREE.Mesh)rows.push(object.uuid+':'+object.geometry.uuid+':'+transform);
   else if(object instanceof THREE.DirectionalLight||object instanceof THREE.SpotLight){
    object.target.updateWorldMatrix(true,false);
    rows.push(object.uuid+':'+transform+':'+object.intensity+':'+object.target.matrixWorld.elements.map(n=>Math.round(n*1e6)/1e6).join(','));
   }
  }
 });
 return rows.sort().join('|');
}
