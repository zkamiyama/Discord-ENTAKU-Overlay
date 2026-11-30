import * as THREE from 'three';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';
import {CustomAvatarVisual} from '../../src/web/overlay/custom-avatar.ts';
import type {ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import {renderSpeechBodyCoverage} from '../../src/web/studio/speech-body-coverage.ts';
import {SPEECH_GLOW_LAYER} from '../../src/web/studio/speech-layers.ts';

const canvas=document.querySelector('canvas')!;
const renderer=new THREE.WebGLRenderer({canvas,antialias:false,alpha:true,preserveDrawingBuffer:true});
renderer.setSize(400,400,false);renderer.setClearColor(0,0);renderer.outputColorSpace=THREE.SRGBColorSpace;
// A transparent clear premultiplies its RGB to zero. Write a real data mask
// instead, so preserving the existing speech strength/radius is observable.
const maskSeed=new FullScreenQuad(new THREE.ShaderMaterial({
 depthTest:false,depthWrite:false,toneMapped:false,blending:THREE.NoBlending,
 vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
 fragmentShader:'void main(){gl_FragColor=vec4(.19,.37,.61,0.);}'
}));
const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-.9,.9,.9,-.9,.1,20);
camera.layers.enable(1);camera.layers.enable(SPEECH_GLOW_LAYER);
async function bitmap(back:boolean):Promise<ImageBitmap>{
 const c=document.createElement('canvas');c.width=96;c.height=160;
 const context=c.getContext('2d')!;
 // Opaque content, an internal hole, and visible but translucent edge pixels.
 // The translucent strip deliberately extends beyond the SDF's 50% threshold.
 context.fillStyle=back?'rgb(180,80,35)':'rgb(220,55,35)';context.fillRect(18,14,56,132);
 context.fillStyle='rgba(220,55,35,.35)';context.fillRect(8,14,10,132);
 context.fillStyle='rgba(220,55,35,.65)';context.fillRect(74,14,10,132);
 context.clearRect(back?42:32,70,20,24);
 return createImageBitmap(c);
}
const image={width:96,height:160,mime:'image/png' as const};
const profile:ImageAvatarProfile={userId:'100',assetId:'a'.repeat(64),image,faceRect:[.25,.05,.5,.25],scale:1,offsetX:0,offsetY:0,
 back:{assetId:'b'.repeat(64),image,faceRect:[.25,.05,.5,.25]}};
const front=await bitmap(false),back=await bitmap(true);
const visual=await CustomAvatarVisual.create(front,profile,back);front.close();back.close();
visual.root.position.y=.364;scene.add(visual.root);
const glows:THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>[]=[];
visual.root.traverse(object=>{
 if(object instanceof THREE.Mesh&&object.material instanceof THREE.ShaderMaterial&&object.material.uniforms.field){
  glows.push(object);
  // A cutout must remain correct when a later pass cannot share body depth.
  object.material.depthTest=false;
 }
});
function draw(opacity:number,strength:number){
 visual.update(opacity,strength,-10,4);scene.updateMatrixWorld(true);renderer.render(scene,camera);
 const bytes=new Uint8Array(400*400*4),gl=renderer.getContext();
 gl.readPixels(0,0,400,400,gl.RGBA,gl.UNSIGNED_BYTE,bytes);return bytes;
}
function exercise(side:'front'|'back',opacity:number,order:number){
 camera.position.set(0,0,side==='front'?4:-4);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
 for(const glow of glows)glow.renderOrder=order;
 const off=draw(opacity,0),on=draw(opacity,1);
 let interiorPixels=0,translucentPixels=0,interiorChanged=0,maxInteriorDelta=0,outsideGlow=0;
 for(let index=0;index<off.length;index+=4){
  const difference=Math.max(...[0,1,2,3].map(channel=>Math.abs(off[index+channel]!-on[index+channel]!)));
  if(off[index+3]!>0){
   interiorPixels++;if(off[index+3]!<250)translucentPixels++;
   if(difference>2)interiorChanged++;maxInteriorDelta=Math.max(maxInteriorDelta,difference);
  }else if(on[index+3]!>2&&difference>2)outsideGlow++;
 }
 return {side,opacity,order,interiorPixels,translucentPixels,interiorChanged,maxInteriorDelta,outsideGlow,error:renderer.getContext().getError()};
}
function maskCoverage(side:'front'|'back',opacity:number,floor:number){
 camera.position.set(0,0,side==='front'?4:-4);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
 visual.update(opacity,0,floor,4);scene.updateMatrixWorld(true);renderer.render(scene,camera);
 const body=new Uint8Array(400*400*4),gl=renderer.getContext();gl.readPixels(0,0,400,400,gl.RGBA,gl.UNSIGNED_BYTE,body);
 const target=new THREE.WebGLRenderTarget(400,400,{depthBuffer:false,generateMipmaps:false});
 try{
  renderer.setRenderTarget(target);renderer.clear();maskSeed.render(renderer);
  const before=new Uint8Array(body.length),after=new Uint8Array(body.length);
  renderer.readRenderTargetPixels(target,0,0,400,400,before);
  renderSpeechBodyCoverage(renderer,scene,camera);
  renderer.readRenderTargetPixels(target,0,0,400,400,after);
  let rgbChanged=0,covered=0,missing=0,extra=0;
  for(let index=0;index<body.length;index+=4){
   if([0,1,2].some(channel=>before[index+channel]!==after[index+channel]))rgbChanged++;
   if(after[index+3]!>0)covered++;
   if(body[index+3]!>0&&after[index+3]===0)missing++;
   if(body[index+3]===0&&after[index+3]!>0)extra++;
  }
  return {side,opacity,floor,seed:Array.from(before.subarray(0,4)),rgbChanged,covered,missing,extra,error:gl.getError()};
 }finally{target.dispose();renderer.setRenderTarget(null);renderer.setClearColor(0,0);}
}
(window as any).avatarSpeechCutoutProbe={exercise,maskCoverage};
