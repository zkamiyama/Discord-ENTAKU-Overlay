import * as THREE from 'three';
import {STUDIO_UNLIT_LAYER} from './studio-materials.ts';
import {GAUSSIAN_COLOR_LAYER,renderSceneWithGaussians,type SpeechRenderMode} from './gaussian-layers.ts';
import {SPEECH_GLOW_LAYER} from './speech-layers.ts';

/** Keep studio art before display content, including when both receive lens
 * effects. Cards use negative renderOrder for recency and Gaussian ordering;
 * putting studio BLEND art in that transparent list would paint it over cards.
 * Standard layer draws share depth, preserving native OPAQUE/MASK occlusion.
 * BLEND art retains its imported alpha/depth flags and the studio-before-display
 * contract; this does not implement arbitrary transparent depth interleaving. */
export function renderStudioAndDisplay(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera,displayLayer:number,unlitStudio:boolean,speech:SpeechRenderMode='all'):void {
 const mask=camera.layers.mask,displayMask=(1<<displayLayer)|(1<<GAUSSIAN_COLOR_LAYER)|(1<<SPEECH_GLOW_LAYER);
 if(!unlitStudio||speech==='glow'||!(mask&displayMask)||!camera.layers.isEnabled(STUDIO_UNLIT_LAYER)){
  renderSceneWithGaussians(renderer,scene,camera,speech);return;
 }
 const background=scene.background,autoClear=renderer.autoClear;
 try{
  // Keep opaque world geometry in this first draw so it cannot overwrite art
  // later. The second draw retains its depth and invokes display hooks once.
  camera.layers.mask=mask&~displayMask;
  renderer.render(scene,camera);
  camera.layers.mask=mask&displayMask;
  scene.background=null;renderer.autoClear=false;
  renderSceneWithGaussians(renderer,scene,camera,speech);
 }finally{
  camera.layers.mask=mask;scene.background=background;renderer.autoClear=autoClear;
 }
}
