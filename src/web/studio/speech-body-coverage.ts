import * as THREE from 'three';
import {saveRenderState} from './render-state.ts';

/** Reserved for the temporary pass, never stored on a body between draws. */
export const SPEECH_BODY_COVERAGE_LAYER=7;
const bodies=new WeakSet<THREE.Mesh>();

/** Keep actual avatar bodies separate from their glow, labels and other art. */
export function registerSpeechBody(mesh:THREE.Mesh):()=>void {
 bodies.add(mesh);
 return ()=>{bodies.delete(mesh);};
}

type MaterialState=Pick<THREE.Material,'transparent'|'blending'|'blendSrc'|'blendDst'|'blendEquation'|'blendSrcAlpha'|'blendDstAlpha'|'blendEquationAlpha'|'depthTest'|'depthWrite'|'colorWrite'>;

/** Add image coverage to the active speech mask's alpha, preserving its RGB.
 * The original shaders keep the source-alpha cutoff, mirrored/back images and
 * floor clipping. Depth and transparent sorting cannot put a halo on a body.
 * This uses native separate RGB/alpha blending; it owns no GPU resources.
 */
export function renderSpeechBodyCoverage(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera):void {
 const visible:THREE.Mesh[]=[];
 scene.traverseVisible(object=>{if(object instanceof THREE.Mesh&&bodies.has(object))visible.push(object);});
 if(!visible.length)return;
 const restore=saveRenderState(renderer,scene,camera),override=scene.overrideMaterial,shadowNeedsUpdate=renderer.shadowMap.needsUpdate;
 const layers=new Map<THREE.Mesh,number>(),materials=new Map<THREE.Material,MaterialState>();
 try{
  renderer.autoClear=false;renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=false;
  scene.background=null;scene.overrideMaterial=null;camera.layers.set(SPEECH_BODY_COVERAGE_LAYER);
  for(const mesh of visible){
   layers.set(mesh,mesh.layers.mask);mesh.layers.set(SPEECH_BODY_COVERAGE_LAYER);
   for(const material of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
    if(materials.has(material))continue;
    materials.set(material,{transparent:material.transparent,blending:material.blending,blendSrc:material.blendSrc,blendDst:material.blendDst,blendEquation:material.blendEquation,
     blendSrcAlpha:material.blendSrcAlpha,blendDstAlpha:material.blendDstAlpha,blendEquationAlpha:material.blendEquationAlpha,depthTest:material.depthTest,depthWrite:material.depthWrite,colorWrite:material.colorWrite});
    material.transparent=true;material.blending=THREE.CustomBlending;
    material.blendSrc=THREE.ZeroFactor;material.blendDst=THREE.OneFactor;material.blendEquation=THREE.AddEquation;
    material.blendSrcAlpha=THREE.OneFactor;material.blendDstAlpha=THREE.OneMinusSrcAlphaFactor;material.blendEquationAlpha=THREE.AddEquation;
    material.depthTest=false;material.depthWrite=false;material.colorWrite=true;
   }
  }
  renderer.render(scene,camera);
 }finally{
  for(const [material,state] of materials)Object.assign(material,state);
  for(const [mesh,mask] of layers)mesh.layers.mask=mask;
  scene.overrideMaterial=override;renderer.shadowMap.needsUpdate=shadowNeedsUpdate;restore();
 }
}
