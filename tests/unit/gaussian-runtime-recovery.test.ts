import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {SparkRenderer,SplatMesh} from '@sparkjsdev/spark';
import {GaussianRuntime} from '../../src/web/gaussian/runtime.ts';
import {setGaussianSpeechGlow} from '../../src/web/gaussian/speech-glow.ts';
import {GAUSSIAN_COLOR_LAYER} from '../../src/web/studio/gaussian-layers.ts';
import {SPEECH_GLOW_LAYER} from '../../src/web/studio/speech-layers.ts';

function fixture(nativeDraw=false){
 let now=0,draws=0,splatDraws=0;
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(45,1,.1,20);
 const renderer={getContext:()=>({getExtension:()=>null}),getRenderTarget:()=>null,
  getDrawingBufferSize:(value:THREE.Vector2)=>value.set(320,320),
  render:()=>{draws++;renderer.info.render.frame++;for(const object of scene.children)if(object instanceof SparkRenderer&&object.visible){
   splatDraws++;if(nativeDraw)object.onBeforeRender(renderer,scene,camera);
  }},
  info:{render:{frame:0},memory:{textures:0,geometries:0},programs:[]},initTexture:()=>{},
  xr:{isPresenting:false},getCurrentViewport:(value:THREE.Vector4)=>value.set(0,0,320,320),
 } as unknown as THREE.WebGLRenderer;
 const runtime=new GaussianRuntime(renderer,scene,()=>now),release=runtime.retainVisual();
 const source=new THREE.Object3D() as SplatMesh;Object.setPrototypeOf(source,SplatMesh.prototype);
 Object.defineProperty(source,'isInitialized',{value:true});
 const open=(activeCamera=camera)=>{
  // Opening with no source allocates the real packaged SparkRenderer without
  // starting its workers; only the asynchronous update boundary is injected.
  source.removeFromParent();runtime.render(activeCamera);scene.add(source);
  return (runtime as unknown as {views:Map<THREE.Camera,SparkRenderer>}).views.get(activeCamera)!;
 };
 const ready=(view:SparkRenderer,activeCamera=camera)=>{
  view.currentLod={pos:activeCamera.position.clone(),quat:activeCamera.quaternion.clone(),pixelScaleLimit:2/activeCamera.projectionMatrix.elements[5]!/320,maxSplats:view.lodSplatCount??500000,timestamp:1};
  view.activeSplats=0;view.sorting=false;view.sortDirty=false;
 };
 return {runtime,camera,scene,source,open,ready,release,advance:(ms:number)=>{now+=ms;},counts:()=>({draws,splatDraws}),dispose:()=>{release();runtime.dispose();}};
}

test('post-body draws defer the halo; the late mask reuses the view without an additional automatic update',()=>{
 for(const failMask of [false,true]){
  const p=fixture();
  try{
   const view=p.open();p.ready(view);p.source.layers.set(1);p.source.layers.enable(GAUSSIAN_COLOR_LAYER);setGaussianSpeechGlow(p.source,1);
   const draws:Array<{layers:number;mask:number;update:boolean;depth:boolean}>=[];
   let preparations=0,disposed=0;
   const halo={prepare(_renderer:THREE.WebGLRenderer,_scene:THREE.Scene,camera:THREE.Camera,renderMask:()=>number){
    preparations++;const layers=camera.layers.mask;
    try{camera.layers.set(GAUSSIAN_COLOR_LAYER);renderMask();}finally{camera.layers.mask=layers;}
   }};
   (p.runtime as unknown as {halos:unknown}).halos={acquire:()=>halo,hide:()=>{},dispose:()=>{disposed++;}};
   view.render=(_scene,camera)=>{
    const mask=view.material.uniforms.speechMaskPass!.value as number;
    draws.push({layers:camera.layers.mask,mask,update:view.autoUpdate,depth:view.material.depthWrite});
    if(mask&&failMask)throw new Error('LATE_MASK_FAILED');
   };
   p.camera.layers.set(1);p.runtime.render(p.camera);
   expect(preparations).toBe(0);expect(draws).toEqual([{layers:1<<1,mask:0,update:true,depth:false}]);
   p.camera.layers.set(SPEECH_GLOW_LAYER);p.runtime.render(p.camera);
   expect(preparations).toBe(1);expect(draws[1]).toEqual({layers:1<<GAUSSIAN_COLOR_LAYER,mask:1,update:false,depth:true});
   expect(p.camera.layers.mask).toBe(1<<SPEECH_GLOW_LAYER);expect(view.autoUpdate).toBe(true);expect(view.material.depthWrite).toBe(false);expect(view.material.uniforms.speechMaskPass!.value).toBe(0);
   if(failMask){expect(p.runtime.renderFailed).toBe(true);expect(view.parent).toBeNull();expect(disposed).toBe(1);}
   else{expect(draws[2]).toEqual({layers:1<<SPEECH_GLOW_LAYER,mask:0,update:false,depth:false});expect(p.runtime.renderFailed).toBe(false);}
  }finally{setGaussianSpeechGlow(p.source,0);p.dispose();}
 }
});

test('a cold halo-only view prepares native sources without leaving the source layer enabled',()=>{
 const p=fixture();
 try{
  p.camera.layers.set(SPEECH_GLOW_LAYER);const view=p.open();p.ready(view);p.source.layers.set(GAUSSIAN_COLOR_LAYER);
  p.runtime.render(p.camera);
  expect(p.runtime.diagnostics().views[0]!.ready).toBe(true);expect(p.camera.layers.mask).toBe(1<<SPEECH_GLOW_LAYER);expect(view.autoUpdate).toBe(true);
 }finally{p.dispose();}
});

test('failed Gaussian startup keeps rendering other scene content and retries only within its budget',async()=>{
 const p=fixture();
 try{
  for(const wait of [0,500,2000]){
   p.advance(wait);const view=p.open();expect(view).toBeDefined();
   view.update=async()=>{throw new Error('SORT_WORKER_FAILED');};
   p.runtime.render(p.camera);await Promise.resolve();
   const before=p.counts().draws;
   expect(()=>p.runtime.render(p.camera)).not.toThrow();
   expect(p.counts().draws).toBeGreaterThan(before);
   expect(p.runtime.renderFailed).toBe(true);
   expect(p.runtime.diagnostics().views).toHaveLength(0);
   expect(view.parent).toBeNull();
  }
  p.advance(60_000);
  for(let frame=0;frame<100;frame++)p.runtime.render(p.camera);
  expect(p.runtime.diagnostics().views).toHaveLength(0);
  expect(p.counts().splatDraws).toBe(0);
  // A deliberate membership change can start a new recovery budget.
  const added=p.runtime.retainVisual();
  const replacement=p.open();p.ready(replacement);
  expect(()=>p.runtime.render(p.camera)).not.toThrow();
  expect(p.runtime.renderFailed).toBe(false);expect(p.counts().splatDraws).toBe(1);
  added();
 }finally{p.dispose();}
});

test('a synchronous Gaussian draw failure retires its view and a delayed healthy replacement recovers',()=>{
 const p=fixture();
 try{
  const broken=p.open();p.ready(broken);broken.render=()=>{throw new Error('DRAW_FAILED');};
  expect(()=>p.runtime.render(p.camera)).not.toThrow();
  expect(p.runtime.renderFailed).toBe(true);expect(broken.parent).toBeNull();
  const before=p.counts().draws;p.advance(499);p.runtime.render(p.camera);
  expect(p.runtime.diagnostics().views).toHaveLength(0);expect(p.counts().draws).toBe(before+1);
  p.advance(1);const replacement=p.open();p.ready(replacement);
  p.runtime.render(p.camera);
  expect(p.runtime.renderFailed).toBe(false);expect(p.counts().splatDraws).toBe(1);
 }finally{p.dispose();}
});

test('native automatic update failures are owned by the active runtime instead of escaping as rejections',async()=>{
 const p=fixture(true),unhandled:unknown[]=[],collect=(error:unknown)=>{unhandled.push(error);};
 process.on('unhandledRejection',collect);
 try{
  for(const wait of [0,6000,6000]){
   p.advance(wait);const broken=p.open();p.ready(broken);
   // Fault only the asynchronous work: the real Spark onBeforeRender and its
   // detached rejection handler still run, as they do after a view is ready.
   (broken as unknown as {updateInternal:()=>Promise<void>}).updateInternal=async()=>{throw new Error('READY_WORKER_FAILED');};
   p.runtime.render(p.camera);await Bun.sleep(20);
   const before=p.counts().draws;p.runtime.render(p.camera);
   expect(unhandled).toEqual([]);expect(p.runtime.renderFailed).toBe(true);
   expect(p.runtime.diagnostics().views).toHaveLength(0);expect(p.counts().draws).toBeGreaterThan(before);
  }
  p.advance(60_000);p.runtime.render(p.camera);
  expect(p.runtime.diagnostics().views).toHaveLength(0);
  p.release();expect(p.runtime.renderFailed).toBe(false);
 }finally{process.off('unhandledRejection',collect);p.dispose();}
});

test('stalled preparation has a deadline and its late completion cannot affect a recovered view',async()=>{
 for(const completion of ['resolve','reject']){
  const p=fixture();
  try{
   const stalled=p.open();let resolve!:()=>void,reject!:(error:unknown)=>void;
   stalled.update=()=>new Promise<void>((done,fail)=>{resolve=done;reject=fail;});
   p.runtime.render(p.camera);p.advance(14999);p.runtime.render(p.camera);
   expect(p.runtime.renderFailed).toBe(false);
   p.advance(1);p.runtime.render(p.camera);
   expect(p.runtime.renderFailed).toBe(true);expect(p.runtime.diagnostics().views).toHaveLength(0);
   p.advance(500);const recovered=p.open();p.ready(recovered);p.runtime.render(p.camera);
   expect(p.runtime.renderFailed).toBe(false);
   if(completion==='resolve')resolve();else reject(new Error('RETIRED_WORKER_FAILED'));
   await Promise.resolve();p.runtime.render(p.camera);
   expect(p.runtime.renderFailed).toBe(false);expect(p.runtime.diagnostics().views).toHaveLength(1);
   expect(recovered.parent).toBe(p.scene);
  }finally{p.dispose();}
 }
});

test('an incompatible native error boundary fails into the ordinary-scene fallback and can recover',()=>{
 const p=fixture(),prototype=SparkRenderer.prototype,descriptor=Object.getOwnPropertyDescriptor(prototype,'dropErrorIfDisposed')!;
 try{
  Object.defineProperty(prototype,'dropErrorIfDisposed',{...descriptor,value:undefined});
  const before=p.counts().draws;p.runtime.render(p.camera);
  expect(p.runtime.renderFailed).toBe(true);expect(p.runtime.diagnostics().views).toHaveLength(0);
  expect(p.counts().draws).toBeGreaterThan(before);
  Object.defineProperty(prototype,'dropErrorIfDisposed',descriptor);
  p.advance(500);const recovered=p.open();p.ready(recovered);p.runtime.render(p.camera);
  expect(p.runtime.renderFailed).toBe(false);expect(p.counts().splatDraws).toBe(1);
 }finally{Object.defineProperty(prototype,'dropErrorIfDisposed',descriptor);p.dispose();}
});

test('healthy split frames restore the retry budget after both views have recovered',()=>{
 const p=fixture(),right=new THREE.PerspectiveCamera(45,1,.1,20);
 try{
  p.runtime.setBudget(500000,2);
  const broken=p.open();p.ready(broken);broken.render=()=>{throw new Error('FIRST_DRAW_FAILURE');};
  p.runtime.render(p.camera);expect(p.runtime.renderFailed).toBe(true);
  p.advance(500);
  const leftView=p.open(),rightView=p.open(right);p.ready(leftView);p.ready(rightView,right);
  for(let frame=0;frame<6;frame++){
   if(frame)p.advance(1000);
   // ProgramRenderer clears this frame's active cameras before either pass.
   p.runtime.setBudget(500000,2);p.runtime.render(p.camera);p.runtime.render(right);
   expect(p.runtime.renderFailed).toBe(false);
  }
  leftView.render=()=>{throw new Error('LATER_DRAW_FAILURE');};
  p.runtime.setBudget(500000,2);p.runtime.render(p.camera);
  expect(p.runtime.renderFailed).toBe(true);
  p.advance(500);
  // Five seconds of successful split rendering restored the first retry delay.
  expect(p.open()).toBeDefined();
 }finally{p.dispose();}
});
