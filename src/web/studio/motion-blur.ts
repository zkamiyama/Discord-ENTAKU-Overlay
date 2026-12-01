import * as THREE from 'three';
import {ShaderPass} from 'three/addons/postprocessing/ShaderPass.js';

export interface MotionBlurFrame {timeMs:number;resetKey:string}

/** Only camera transforms survive a frame. No previous color is accumulated. */
export class MotionBlurHistory {
 readonly reprojection=new THREE.Matrix4();
 private previous=new THREE.Matrix4();private current=new THREE.Matrix4();
 private initialized=false;private time=0;private key='';
 reset():void{this.initialized=false;}
 update(camera:THREE.PerspectiveCamera,width:number,height:number,frame:MotionBlurFrame,strength:number):number {
  camera.updateMatrixWorld();
  this.current.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  if(!Number.isFinite(frame.timeMs)||!this.current.elements.every(Number.isFinite)||Math.abs(this.current.determinant())<1e-12){this.reset();return 0;}
  const key=JSON.stringify([camera.uuid,width,height,camera.near,camera.far,frame.resetKey]);
  const elapsed=frame.timeMs-this.time;
  const continuous=this.initialized&&key===this.key&&elapsed>0&&elapsed<=250;
  const moved=continuous&&this.current.elements.some((n,i)=>Math.abs(n-this.previous.elements[i]!)>1e-7);
  if(moved)this.reprojection.copy(this.current).invert().premultiply(this.previous);
  this.previous.copy(this.current);this.time=frame.timeMs;this.key=key;this.initialized=true;
  // A fixed exposure interval gives the same smear at 30, 60 and 120 Hz.
  // Bound extrapolation at unusually high refresh rates or tiny clock deltas.
  return moved?Math.min(2,strength*(1000/60)/elapsed):0;
 }
}

/** Camera-depth reprojection for the existing WebGL pipeline. Official TSL
 * motionBlur requires a velocity MRT; see ADR 0042 for the r187 comparison. */
export class CameraMotionBlur {
 private history=new MotionBlurHistory();
 private target=new THREE.WebGLRenderTarget(1,1,{type:THREE.HalfFloatType,depthBuffer:false});
 private pass=new ShaderPass({
  name:'EntakuCameraMotionBlur',
  uniforms:{tDiffuse:{value:null},tDepth:{value:null},reprojection:{value:new THREE.Matrix4()},resolution:{value:new THREE.Vector2()},motionScale:{value:0},maxPixels:{value:16},nearClip:{value:.1},farClip:{value:1000}},
  vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:/* glsl */`
   #include <packing>
   uniform sampler2D tDiffuse,tDepth;
   uniform mat4 reprojection;
   uniform vec2 resolution;
   uniform float motionScale,maxPixels,nearClip,farClip;
   varying vec2 vUv;
   void main(){
    vec4 center=texture2D(tDiffuse,vUv);
    float depth=texture2D(tDepth,vUv).r;
    vec2 edge=.5/resolution;
    // Empty OBS pixels have far-plane depth, which would erase the outward
    // half of a translating silhouette's blur. Borrow nearby foreground depth
    // within the bounded shutter footprint, without keeping an old image.
    if(center.a<.00001){
     for(int i=0;i<9;i++){
      if(i==4)continue;
      vec2 offset=vec2(float(i-3*(i/3))-1.,float(i/3)-1.);
      vec2 neighbor=vUv+offset*(maxPixels*.5)/resolution;
      if(any(lessThan(neighbor,edge))||any(greaterThan(neighbor,vec2(1.)-edge)))continue;
      if(texture2D(tDiffuse,neighbor).a>.00001)depth=min(depth,texture2D(tDepth,neighbor).r);
     }
    }
    vec4 previous=reprojection*vec4(vUv*2.-1.,depth*2.-1.,1.);
    if(previous.w<=0.000001){gl_FragColor=center;return;}
    vec2 velocity=(previous.xy/previous.w*.5+.5-vUv)*motionScale;
    float pixels=length(velocity*resolution);
    if(pixels<.25){gl_FragColor=center;return;}
    velocity*=min(1.,maxPixels/max(pixels,.000001));
    float centerZ=-perspectiveDepthToViewZ(depth,nearClip,farClip);
    vec4 sum=center;float weight=1.;
    // A symmetric finite shutter, in the current image only. Sum premultiplied
    // RGB and alpha together; transparent samples cannot add a black fringe.
    for(int i=0;i<12;i++){
     float position=(float(i)+.5)/12.-.5;
     vec2 uv=vUv+velocity*position;
     if(any(lessThan(uv,edge))||any(greaterThan(uv,vec2(1.)-edge)))continue;
     vec4 sampleColor=texture2D(tDiffuse,uv);
     float sampleZ=-perspectiveDepthToViewZ(texture2D(tDepth,uv).r,nearClip,farClip);
     // Avoid pulling a foreground subject into an unrelated distant surface.
     // Empty pixels remain valid samples for a translucent silhouette edge.
     if(sampleColor.a>.00001&&center.a>.00001&&abs(sampleZ-centerZ)>max(.05,centerZ*.05))continue;
     sum+=sampleColor;weight+=1.;
    }
    gl_FragColor=sum/weight;
   }`
 });
 constructor(){this.pass.material.toneMapped=false;this.pass.material.depthTest=this.pass.material.depthWrite=false;this.pass.material.blending=THREE.NoBlending;}
 render(renderer:THREE.WebGLRenderer,camera:THREE.PerspectiveCamera,color:THREE.WebGLRenderTarget,depth:THREE.DepthTexture,frame:MotionBlurFrame,strength:number,maxPixels:number):THREE.WebGLRenderTarget {
  const scale=this.history.update(camera,color.width,color.height,frame,strength);
  if(scale===0)return color;
  if(this.target.width!==color.width||this.target.height!==color.height)this.target.setSize(color.width,color.height);
  const u=this.pass.uniforms;
  u.tDepth!.value=depth;u.reprojection!.value.copy(this.history.reprojection);u.resolution!.value.set(color.width,color.height);
  u.motionScale!.value=scale;u.maxPixels!.value=maxPixels*renderer.getPixelRatio();u.nearClip!.value=camera.near;u.farClip!.value=camera.far;
  this.pass.render(renderer,this.target,color,0,false);return this.target;
 }
 dispose():void{this.history.reset();this.target.dispose();this.pass.dispose();}
}
