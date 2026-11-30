import {expect,spyOn,test} from 'bun:test';
import * as THREE from 'three';
import {installGaussianRenderHook,renderSceneWithGaussians} from '../../src/web/studio/gaussian-layers.ts';
import {MeshSpeechPass} from '../../src/web/studio/mesh-speech-pass.ts';
import {retainMeshSpeechPass} from '../../src/web/studio/mesh-speech-runtime.ts';
import {SPEECH_GLOW_LAYER} from '../../src/web/studio/speech-layers.ts';

test('single and split pipelines share one speech owner and release it after the last view',()=>{
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),events:string[]=[];
 camera.layers.set(1);
 const renderer={render:()=>events.push('native')} as unknown as THREE.WebGLRenderer;
 const prepare=spyOn(MeshSpeechPass.prototype,'prepare').mockImplementation(()=>{events.push('prepare');});
 const hide=spyOn(MeshSpeechPass.prototype,'hide').mockImplementation(()=>{events.push('hide');});
 const dispose=spyOn(MeshSpeechPass.prototype,'dispose').mockImplementation(()=>{events.push('dispose');});
 const first=retainMeshSpeechPass(renderer,scene),second=retainMeshSpeechPass(renderer,scene);
 const gaussian=installGaussianRenderHook(scene,()=>events.push('gaussian'));
 try{
  renderSceneWithGaussians(renderer,scene,camera);
  expect(events).toEqual(['prepare','gaussian','hide']);events.length=0;
  first();first();expect(events).toEqual([]);
  renderSceneWithGaussians(renderer,scene,camera);
  expect(events).toEqual(['prepare','gaussian','hide']);events.length=0;
  second();expect(events).toEqual(['dispose']);events.length=0;
  renderSceneWithGaussians(renderer,scene,camera);expect(events).toEqual(['gaussian']);
 }finally{first();second();gaussian();prepare.mockRestore();hide.mockRestore();dispose.mockRestore();}
});

test('world and reflection-only draws do not prepare display speech targets',()=>{
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
 let native=0,gaussian=0;
 const renderer={render:()=>native++} as unknown as THREE.WebGLRenderer;
 const prepare=spyOn(MeshSpeechPass.prototype,'prepare').mockImplementation(()=>{});
 const release=retainMeshSpeechPass(renderer,scene),remove=installGaussianRenderHook(scene,()=>gaussian++);
 try{
  camera.layers.set(0);renderSceneWithGaussians(renderer,scene,camera);
  camera.layers.set(3);renderSceneWithGaussians(renderer,scene,camera);
  expect(native).toBe(1);expect(gaussian).toBe(1);expect(prepare).not.toHaveBeenCalled();
 }finally{release();remove();prepare.mockRestore();}
});

test('post input draws bodies alone and the final pass draws only speech light',()=>{
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();camera.layers.set(1);
 const original=camera.layers.mask,draws:Array<{body:boolean;glow:boolean}>=[];
 const renderer={render:()=>{draws.push({body:camera.layers.isEnabled(1),glow:camera.layers.isEnabled(SPEECH_GLOW_LAYER)});}} as unknown as THREE.WebGLRenderer;
 const prepare=spyOn(MeshSpeechPass.prototype,'prepare').mockImplementation(()=>{});
 const hide=spyOn(MeshSpeechPass.prototype,'hide').mockImplementation(()=>{});
 const release=retainMeshSpeechPass(renderer,scene);
 try{
  renderSceneWithGaussians(renderer,scene,camera,'body');
  expect(prepare).not.toHaveBeenCalled();expect(camera.layers.mask).toBe(original);
  renderSceneWithGaussians(renderer,scene,camera,'glow');
  expect(prepare).toHaveBeenCalledTimes(1);expect(camera.layers.mask).toBe(original);
  renderSceneWithGaussians(renderer,scene,camera);
  expect(prepare).toHaveBeenCalledTimes(2);expect(hide).toHaveBeenCalledTimes(2);
  expect(draws).toEqual([{body:true,glow:false},{body:false,glow:true},{body:true,glow:true}]);
  expect(camera.layers.mask).toBe(original);
 }finally{release();prepare.mockRestore();hide.mockRestore();}
});

test('a failed speech pass preserves body rendering and respects the retry delay',()=>{
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();camera.layers.set(1);
 let bodies=0,attempts=0,disposed=0;
 const renderer={render:()=>bodies++} as unknown as THREE.WebGLRenderer;
 const prepare=spyOn(MeshSpeechPass.prototype,'prepare').mockImplementation(()=>{attempts++;throw new Error('MASK_FAILED');});
 const dispose=spyOn(MeshSpeechPass.prototype,'dispose').mockImplementation(()=>{disposed++;});
 const warning=spyOn(console,'warn').mockImplementation(()=>{});
 const release=retainMeshSpeechPass(renderer,scene);
 try{
  renderSceneWithGaussians(renderer,scene,camera);
  renderSceneWithGaussians(renderer,scene,camera);
  expect(attempts).toBe(1);expect(disposed).toBe(1);expect(bodies).toBe(2);
  expect(warning).toHaveBeenCalledTimes(1);
 }finally{release();prepare.mockRestore();dispose.mockRestore();warning.mockRestore();}
});

test('the speech composite is hidden when the wrapped body draw throws',()=>{
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();camera.layers.set(1);
 let hidden=0;
 const renderer={render:()=>{throw new Error('BODY_FAILED');}} as unknown as THREE.WebGLRenderer;
 const prepare=spyOn(MeshSpeechPass.prototype,'prepare').mockImplementation(()=>{});
 const hide=spyOn(MeshSpeechPass.prototype,'hide').mockImplementation(()=>{hidden++;});
 const release=retainMeshSpeechPass(renderer,scene);
 const mask=camera.layers.mask;
 try{expect(()=>renderSceneWithGaussians(renderer,scene,camera,'glow')).toThrow('BODY_FAILED');expect(hidden).toBe(1);expect(camera.layers.mask).toBe(mask);}
 finally{release();prepare.mockRestore();hide.mockRestore();}
});
