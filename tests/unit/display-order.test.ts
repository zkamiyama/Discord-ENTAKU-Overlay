import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {renderStudioAndDisplay} from '../../src/web/studio/display-order.ts';
import {GAUSSIAN_COLOR_LAYER,installDisplayRenderHook,installGaussianRenderHook,type SpeechRenderMode} from '../../src/web/studio/gaussian-layers.ts';
import {SPEECH_GLOW_LAYER} from '../../src/web/studio/speech-layers.ts';
import {STUDIO_UNLIT_LAYER} from '../../src/web/studio/studio-materials.ts';

const DISPLAY=1,OTHER_WORLD=11,CUSTOM_DISPLAY=12;
const mask=(...layers:number[])=>layers.reduce((value,layer)=>value|(1<<layer),0);
interface Draw {mask:number;names:string[];background:THREE.Scene['background'];autoClear:boolean}
function fixture(layers=[0,DISPLAY,STUDIO_UNLIT_LAYER,GAUSSIAN_COLOR_LAYER,SPEECH_GLOW_LAYER,OTHER_WORLD],autoClear=true){
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),background=new THREE.Color('#123456');
 scene.background=background;camera.layers.mask=mask(...layers);
 const geometry=new THREE.PlaneGeometry(),materials:THREE.Material[]=[],objects:THREE.Mesh[]=[];
 const add=(name:string,layer:number,renderOrder=0,transparent=true)=>{
  const material=new THREE.MeshBasicMaterial({transparent,opacity:transparent ? .65 : 1,depthTest:true,depthWrite:!transparent});
  const object=new THREE.Mesh(geometry,material);object.name=name;object.layers.set(layer);object.renderOrder=renderOrder;
  scene.add(object);materials.push(material);objects.push(object);return object;
 };
 add('world',0,0,false);const art=add('studio blend',STUDIO_UNLIT_LAYER);
 const old=add('old card',DISPLAY,-2),recent=add('new card',DISPLAY,-1);add('image avatar',DISPLAY);
 add('Gaussian batch',GAUSSIAN_COLOR_LAYER);add('speech glow',SPEECH_GLOW_LAYER);add('other world',OTHER_WORLD,0,false);add('custom display',CUSTOM_DISPLAY);
 const draws:Draw[]=[],calls={clear:0,gaussian:0,display:0};let failDraw=0,failHook:''|'gaussian'|'display'='';
 const renderer={autoClear,clear:()=>{calls.clear++;},render:(rendered:THREE.Scene,view:THREE.Camera)=>{
  const names:string[]=[];
  rendered.traverseVisible(object=>{if(object instanceof THREE.Mesh&&object.layers.test(view.layers))names.push(object.name);});
  draws.push({mask:view.layers.mask,names,background:rendered.background,autoClear:renderer.autoClear});
  if(draws.length===failDraw)throw new Error('DRAW_FAILED');
 }} as unknown as THREE.WebGLRenderer;
 const releaseGaussian=installGaussianRenderHook(scene,view=>{
  calls.gaussian++;if(failHook==='gaussian')throw new Error('GAUSSIAN_FAILED');renderer.render(scene,view);
 });
 const releaseDisplay=installDisplayRenderHook(scene,renderer,(_view,draw)=>{
  calls.display++;if(failHook==='display')throw new Error('DISPLAY_FAILED');draw();
 });
 return {scene,camera,background,renderer,draws,calls,art,old,recent,objects,
  failAt:(draw:number)=>{failDraw=draw;},failIn:(hook:'gaussian'|'display')=>{failHook=hook;},
  dispose:()=>{releaseDisplay();releaseGaussian();geometry.dispose();for(const material of materials)material.dispose();},
 };
}
function restored(f:ReturnType<typeof fixture>,originalMask:number,autoClear:boolean):void {
 expect(f.camera.layers.mask).toBe(originalMask);expect(f.scene.background).toBe(f.background);expect(f.renderer.autoClear).toBe(autoClear);
 expect(f.calls.clear).toBe(0);expect(f.objects.every(object=>object.visible)).toBe(true);
}

test('world and studio draw before cards while display and Spark hooks execute only once',()=>{
 const f=fixture(),originalMask=f.camera.layers.mask;
 try{
  renderStudioAndDisplay(f.renderer,f.scene,f.camera,DISPLAY,true);
  expect(f.draws).toHaveLength(2);
  expect(f.draws[0]).toEqual({mask:mask(0,STUDIO_UNLIT_LAYER,OTHER_WORLD),names:['world','studio blend','other world'],background:f.background,autoClear:true});
  expect(f.draws[1]).toEqual({mask:mask(DISPLAY,GAUSSIAN_COLOR_LAYER,SPEECH_GLOW_LAYER),names:['old card','new card','image avatar','Gaussian batch','speech glow'],background:null,autoClear:false});
  expect(f.calls.gaussian).toBe(1);expect(f.calls.display).toBe(1);
  expect(f.draws.flatMap(draw=>draw.names).filter(name=>name==='studio blend')).toHaveLength(1);
  // Preserve the established layer contract and smooth BLEND material. This
  // helper does not claim general physical interleaving of transparent layers.
  expect(f.art.material).toMatchObject({transparent:true,opacity:.65,depthWrite:false,alphaTest:0});
  expect(f.old.renderOrder).toBe(-2);expect(f.recent.renderOrder).toBe(-1);
  restored(f,originalMask,true);
 }finally{f.dispose();}
});

test('an existing render target accumulation and body-only selection retain depth and omit exterior glow',()=>{
 const f=fixture(undefined,false),originalMask=f.camera.layers.mask;
 try{
  renderStudioAndDisplay(f.renderer,f.scene,f.camera,DISPLAY,true,'body');
  expect(f.draws).toHaveLength(2);expect(f.draws.every(draw=>draw.autoClear===false)).toBe(true);
  expect(f.draws[0]!.background).toBe(f.background);expect(f.draws[1]!.background).toBeNull();
  expect(f.draws[1]!.names).toEqual(['old card','new card','image avatar','Gaussian batch']);
  expect(f.calls.gaussian).toBe(1);expect(f.calls.display).toBe(0);
  restored(f,originalMask,false);
 }finally{f.dispose();}
});

test('single-draw fast paths never duplicate translucent artwork or introduce unselected layers',()=>{
 const cases:Array<{layers:number[];unlit:boolean;speech:SpeechRenderMode;names:string[];gaussian:number;display:number}>=[
  {layers:[0,DISPLAY,STUDIO_UNLIT_LAYER],unlit:false,speech:'body',names:['world','studio blend','old card','new card','image avatar'],gaussian:1,display:0},
  {layers:[0,DISPLAY,STUDIO_UNLIT_LAYER,SPEECH_GLOW_LAYER],unlit:true,speech:'glow',names:['speech glow'],gaussian:1,display:1},
  {layers:[0,STUDIO_UNLIT_LAYER,OTHER_WORLD],unlit:true,speech:'all',names:['world','studio blend','other world'],gaussian:0,display:0},
  {layers:[0,DISPLAY,GAUSSIAN_COLOR_LAYER],unlit:true,speech:'body',names:['world','old card','new card','image avatar','Gaussian batch'],gaussian:1,display:0},
 ];
 for(const item of cases){
  const f=fixture(item.layers,false),originalMask=f.camera.layers.mask;
  try{
   renderStudioAndDisplay(f.renderer,f.scene,f.camera,DISPLAY,item.unlit,item.speech);
   expect(f.draws).toHaveLength(1);expect(f.draws[0]!.names).toEqual(item.names);
   expect(f.calls.gaussian).toBe(item.gaussian);expect(f.calls.display).toBe(item.display);
   restored(f,originalMask,false);
  }finally{f.dispose();}
 }
});

test('Gaussian-only or glow-only selections do not accidentally draw the whole display layer',()=>{
 for(const layer of [GAUSSIAN_COLOR_LAYER,SPEECH_GLOW_LAYER]){
  const f=fixture([STUDIO_UNLIT_LAYER,layer]),originalMask=f.camera.layers.mask;
  try{
   renderStudioAndDisplay(f.renderer,f.scene,f.camera,DISPLAY,true);
   expect(f.draws).toHaveLength(2);expect(f.draws[0]!.names).toEqual(['studio blend']);
   expect(f.draws[1]!.names).toEqual([layer===GAUSSIAN_COLOR_LAYER?'Gaussian batch':'speech glow']);
   expect(f.calls.gaussian).toBe(1);expect(f.calls.display).toBe(layer===SPEECH_GLOW_LAYER?1:0);
   restored(f,originalMask,true);
  }finally{f.dispose();}
 }
});

test('the supplied display layer is staged without moving unrelated selected world layers',()=>{
 const f=fixture([0,STUDIO_UNLIT_LAYER,OTHER_WORLD,CUSTOM_DISPLAY]),originalMask=f.camera.layers.mask;
 try{
  renderStudioAndDisplay(f.renderer,f.scene,f.camera,CUSTOM_DISPLAY,true,'body');
  expect(f.draws).toHaveLength(2);expect(f.draws[0]!.names).toEqual(['world','studio blend','other world']);
  expect(f.draws[1]!.mask).toBe(mask(CUSTOM_DISPLAY));expect(f.draws[1]!.names).toEqual(['custom display']);
  expect(f.calls.gaussian).toBe(0);expect(f.calls.display).toBe(0);
  restored(f,originalMask,true);
 }finally{f.dispose();}
});

test('either draw can fail without leaking layer selection, background or autoClear',()=>{
 for(const autoClear of [true,false])for(const phase of [1,2]){
  const f=fixture(undefined,autoClear),originalMask=f.camera.layers.mask;f.failAt(phase);
  try{
   expect(()=>renderStudioAndDisplay(f.renderer,f.scene,f.camera,DISPLAY,true)).toThrow('DRAW_FAILED');
   expect(f.draws).toHaveLength(phase);expect(f.calls.gaussian).toBe(phase===2?1:0);expect(f.calls.display).toBe(phase===2?1:0);
   restored(f,originalMask,autoClear);
  }finally{f.dispose();}
 }
});

test('a failing Gaussian or display hook restores the caller after the studio phase',()=>{
 for(const hook of ['gaussian','display'] as const){
  const f=fixture(),originalMask=f.camera.layers.mask;f.failIn(hook);
  try{
   expect(()=>renderStudioAndDisplay(f.renderer,f.scene,f.camera,DISPLAY,true)).toThrow(hook==='gaussian'?'GAUSSIAN_FAILED':'DISPLAY_FAILED');
   expect(f.draws).toHaveLength(1);expect(f.draws[0]!.names).toEqual(['world','studio blend','other world']);
   expect(f.calls.display).toBe(1);expect(f.calls.gaussian).toBe(hook==='gaussian'?1:0);
   restored(f,originalMask,true);
  }finally{f.dispose();}
 }
});
