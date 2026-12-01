import * as THREE from 'three';
import {QualityRenderer} from '../../src/web/studio/quality-renderer.ts';
import {SplitRenderer} from '../../src/web/studio/split-renderer.ts';
import {protectDisplayObject} from '../../src/web/studio/exposure-renderer.ts';
import {DEFAULT_POST} from '../../src/studio/post-effects.ts';
import {DEFAULT_QUALITY} from '../../src/studio/quality.ts';
import type {SplitPanel} from '../../src/contracts/domain.ts';

const canvas=document.querySelector('canvas')!;
const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false,preserveDrawingBuffer:true});
renderer.setSize(384,216,false);renderer.setClearColor(0,0);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.NoToneMapping;
const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(45,384/216,.1,100);
const effects=new QualityRenderer(renderer),split=new SplitRenderer(renderer);
const stripes=document.createElement('canvas');stripes.width=stripes.height=256;
const context=stripes.getContext('2d')!;
for(let x=0;x<256;x+=4){context.fillStyle=(x/4)%2?'#eeeeee':'#222222';context.fillRect(x,0,4,256);}
const texture=new THREE.CanvasTexture(stripes);texture.colorSpace=THREE.SRGBColorSpace;texture.magFilter=texture.minFilter=THREE.NearestFilter;
const wall=new THREE.Mesh(new THREE.PlaneGeometry(8,2.4),new THREE.MeshBasicMaterial({map:texture}));scene.add(wall);
const avatar=new THREE.Mesh(new THREE.PlaneGeometry(1.2,.5),new THREE.MeshBasicMaterial({map:texture,color:0xff4488}));
avatar.position.set(-1.1,-.5,1);protectDisplayObject(avatar);scene.add(avatar);
const uniform=new THREE.Mesh(new THREE.PlaneGeometry(3,1.5),new THREE.MeshBasicMaterial({color:0x80c0ff,opacity:.5,transparent:true}));scene.add(uniform);uniform.visible=false;
const q={...DEFAULT_QUALITY,shadows:'off' as const,ao:'off' as const,gi:'off' as const,reflections:false,fxaa:false,msaa:0 as const};
type Options={x?:number;zoom?:number;time?:number;key?:string;enabled?:boolean;strength?:number;maxPixels?:number;include?:boolean;uniform?:boolean;width?:number;height?:number;split?:boolean;swap?:boolean;rightX?:number};
function render(o:Options={}){
 const width=o.width??384,height=o.height??216;renderer.setSize(width,height,false);
 wall.visible=!o.uniform;avatar.visible=!o.uniform;uniform.visible=!!o.uniform;
 const p={...DEFAULT_POST,saturation:1,contrast:1.001,motionBlur:o.enabled??true,motionBlurStrength:o.strength??1,motionBlurMaxPixels:o.maxPixels??32,excludeAvatars:!(o.include??false)};
 const frame={timeMs:o.time??0,resetKey:o.key??'view'};
 renderer.setRenderTarget(null);renderer.autoClear=true;renderer.clear();
 if(o.split){
  const panel=(x:number,userId:string):SplitPanel=>({userId,pose:{position:[x,0,5],target:[x,0,0],fov:45}});
  return split.render(scene,[panel(o.x??0,o.swap?'right':'left'),panel(o.rightX??0,o.swap?'left':'right')],q,p,'fixture',({pose},c)=>{
   c.position.fromArray(pose.position);c.rotation.set(0,0,0);c.fov=pose.fov;c.near=.1;c.far=100;c.zoom=1;return {distance:5,range:.5};
  },'fixture',frame).qualityStatus;
 }
 camera.aspect=width/height;camera.position.set(o.x??0,0,5);camera.rotation.set(0,0,0);camera.zoom=o.zoom??1;camera.updateProjectionMatrix();camera.layers.enable(1);
 effects.render(scene,camera,q,'fixture',p,{distance:5,range:.5},false,'fixture',frame);
 return effects.status;
}
function capture(){const gl=renderer.getContext(),data=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;}
function contrast(x0=130,x1=260,y=140){const data=capture();let sum=0;for(let x=x0;x<x1;x++)sum+=Math.abs(data[(y*canvas.width+x)*4]!-data[(y*canvas.width+x+1)*4]!);return sum;}
(window as any).motionProbe={render,capture,contrast,memory:()=>renderer.info.memory.textures,dispose(){effects.dispose();split.dispose();},size:()=>[canvas.width,canvas.height]};
render();
