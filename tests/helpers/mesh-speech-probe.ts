import * as THREE from 'three';
import {MeshSpeechGlow} from '../../src/web/studio/mesh-speech.ts';
import {QualityRenderer} from '../../src/web/studio/quality-renderer.ts';
import {SplitRenderer} from '../../src/web/studio/split-renderer.ts';
import {DEFAULT_QUALITY} from '../../src/studio/quality.ts';
import {DEFAULT_POST,type PostSettings} from '../../src/studio/post-effects.ts';
import {registerSpeechBody} from '../../src/web/studio/speech-body-coverage.ts';

const canvas=document.querySelector('canvas')!;
const renderer=new THREE.WebGLRenderer({canvas,antialias:false,alpha:true,preserveDrawingBuffer:true});
renderer.setSize(600,600,false);renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.setClearColor(0x121c2c,1);
const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(37,1,.05,50);
camera.position.set(.65,1.55,4.5);camera.lookAt(0,1.05,0);camera.layers.enable(1);camera.updateMatrixWorld(true);
const model=new THREE.Group();
function piece(geom:THREE.BufferGeometry,color:number,x:number,y:number,z:number){
 const mesh=new THREE.Mesh(geom,new THREE.MeshStandardMaterial({color,roughness:.85}));mesh.position.set(x,y,z);model.add(mesh);return mesh;
}
// Exercise the same skin/morph shader path used by character GLBs.
const headGeometry=new THREE.SphereGeometry(.26,20,15);
const vertexCount=headGeometry.getAttribute('position')!.count;
const indices=new Uint16Array(vertexCount*4),weights=new Float32Array(vertexCount*4);
for(let i=0;i<vertexCount;i++)weights[i*4]=1;
headGeometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(indices,4));
headGeometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
const morph=new Float32Array(vertexCount*3);
for(let i=0;i<vertexCount;i++)morph[i*3]=headGeometry.getAttribute('position').getX(i)*.18;
headGeometry.morphTargetsRelative=true;headGeometry.morphAttributes.position=[new THREE.Float32BufferAttribute(morph,3)];
const headBone=new THREE.Bone();const head=new THREE.SkinnedMesh(headGeometry,new THREE.MeshStandardMaterial({color:0xefc9b0,roughness:.85}));
head.position.set(0,1.54,0);head.add(headBone);head.bind(new THREE.Skeleton([headBone]));model.add(head);
head.morphTargetInfluences![0]=.4;headBone.rotation.z=.08;
piece(new THREE.BoxGeometry(.64,.74,.30),0x5772a4,0,.92,0);
piece(new THREE.CapsuleGeometry(.085,.64,4,10),0x5978a7,-.42,.93,.02).rotation.z=-.22;
piece(new THREE.CapsuleGeometry(.085,.64,4,10),0x5978a7,.42,.93,.02).rotation.z=.22;
piece(new THREE.CapsuleGeometry(.09,.62,4,10),0x2b3d5c,-.19,.25,0);
piece(new THREE.CapsuleGeometry(.09,.62,4,10),0x2b3d5c,.19,.25,0);
// Facial details and overlapping ears expose the old per-mesh inflated shells:
// none of these internal mesh boundaries may paint green over another part.
piece(new THREE.SphereGeometry(.07,10,8),0x674b3c,0,1.53,.24);
for(const x of [-.34,.34])piece(new THREE.TorusGeometry(.18,.055,6,18),0x79624d,x,1.63,.02);
const buttons=new THREE.InstancedMesh(new THREE.SphereGeometry(.035,8,6),new THREE.MeshStandardMaterial({color:0xb7865a}),2);
for(let index=0;index<2;index++)buttons.setMatrixAt(index,new THREE.Matrix4().makeTranslation(.05,.84+index*.18,.17));
model.add(buttons);
// An independent alpha-tested panel and material groups must preserve their
// real coverage instead of using the first material's alpha for every group.
const alpha=new Uint8Array(8*8*4);
for(let y=0;y<8;y++)for(let x=0;x<8;x++){const i=(y*8+x)*4;alpha.set([225,110,45,(x===3||x===4)&&(y===3||y===4)?0:255],i);}
const alphaTexture=new THREE.DataTexture(alpha,8,8,THREE.RGBAFormat);alphaTexture.needsUpdate=true;alphaTexture.colorSpace=THREE.SRGBColorSpace;
const panel=new THREE.Mesh(new THREE.PlaneGeometry(.34,.45),new THREE.MeshStandardMaterial({map:alphaTexture,alphaTest:.4,side:THREE.DoubleSide,transparent:true,opacity:.55}));
panel.position.set(-.75,1,.03);model.add(panel);
const grouped=new THREE.Mesh(new THREE.BoxGeometry(.22,.2,.25),Array.from({length:6},(_,index)=>new THREE.MeshStandardMaterial({color:index%2?0xa87543:0xcab296,transparent:index%2===0,opacity:index%2?.85:.5})));
grouped.position.set(.55,.25,.04);model.add(grouped);
scene.add(model);
const effect=new MeshSpeechGlow(model,'100');
const table=piece(new THREE.BoxGeometry(2.8,.11,.6),0x776551,0,.49,.62);
model.remove(table);scene.add(table);
const blocker=piece(new THREE.BoxGeometry(.3,2,.3),0x808e9e,0,1,.89);
model.remove(blocker);scene.add(blocker);blocker.visible=false;
const imageData=new Uint8Array(16*16*4);
for(let y=0;y<16;y++)for(let x=0;x<16;x++)imageData.set([220,60,35,x<2||y<2?100:255],(y*16+x)*4);
const imageTexture=new THREE.DataTexture(imageData,16,16,THREE.RGBAFormat);imageTexture.needsUpdate=true;imageTexture.colorSpace=THREE.SRGBColorSpace;
const imageBody=new THREE.Mesh(new THREE.PlaneGeometry(.65,.8),new THREE.MeshBasicMaterial({map:imageTexture,transparent:true,opacity:.4,depthTest:false,depthWrite:false,toneMapped:false,side:THREE.DoubleSide}));
imageBody.position.set(-.65,1.1,.7);imageBody.layers.set(1);imageBody.renderOrder=500;imageBody.visible=false;scene.add(imageBody);
const unregisterImageBody=registerSpeechBody(imageBody);
scene.add(new THREE.HemisphereLight(0xffffff,0x4b4b69,2));
const key=new THREE.DirectionalLight(0xffffff,2);key.position.set(-3,4,4);scene.add(key);
const quality=new QualityRenderer(renderer),split=new SplitRenderer(renderer);
let width=600,height=600,serial=0,options:Options={};
type Options={width?:number;height?:number;distance?:number;strength?:number;scale?:number;opacity?:number;blocker?:boolean;image?:boolean;split?:boolean;post?:boolean;postOverrides?:Partial<PostSettings>};
function draw(){
 const q={...DEFAULT_QUALITY,shadows:'off' as const,ao:'off' as const,reflections:false,gi:'off' as const,msaa:0 as const,fxaa:false};
 const p={...DEFAULT_POST,enabled:!!options.post,excludeAvatars:true,saturation:1.05,contrast:1.03,...options.postOverrides};
 const focus=p.focusMode==='manual'?{distance:p.focusDistance,range:p.focusRange}:{distance:4,range:.5};
 if(options.split)split.render(scene,[
  {userId:'100',pose:{position:[.65,1.55,options.distance??4.5] as [number,number,number],target:[0,1.05,0] as [number,number,number],fov:37}},
  {userId:'101',pose:{position:[-.65,1.55,-(options.distance??4.5)] as [number,number,number],target:[0,1.05,0] as [number,number,number],fov:37}}
 ],q,p,String(serial),(panel,panelCamera)=>{
  panelCamera.position.fromArray(panel.pose.position);panelCamera.lookAt(...panel.pose.target);
  panelCamera.fov=panel.pose.fov;panelCamera.layers.enable(1);panelCamera.updateMatrixWorld(true);
  return focus;
 });
 else quality.render(scene,camera,q,String(serial),p,focus);
}
async function settle(next:Options){
 options=next;serial++;width=next.width??600;height=next.height??600;
 renderer.setSize(width,height,false);camera.aspect=width/height;camera.position.set(.65,1.55,next.distance??4.5);camera.lookAt(0,1.05,0);camera.updateProjectionMatrix();camera.updateMatrixWorld(true);
 effect.setPresence(next.opacity??1);effect.setSpeech(next.strength??1,next.scale??4);blocker.visible=!!next.blocker;
 imageBody.visible=!!next.image;
 for(let i=0;i<2;i++){await new Promise(requestAnimationFrame);draw();}
 return status();
}
function pixels(){
 const data=new Uint8Array(width*height*4),gl=renderer.getContext();
 gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;
}
const saved=new Map<string,Uint8Array>();
const coverage=new Map<string,Uint8Array>();
function save(label:string){saved.set(label,pixels());}
function saveCoverage(label:string,kind:'body'|'occluders'|'image'='body',native=false){
 const clear=renderer.getClearColor(new THREE.Color()),clearAlpha=renderer.getClearAlpha();
 const modelVisible=model.visible,tableVisible=table.visible,blockerVisible=blocker.visible,imageVisible=imageBody.visible;
 const previousOptions=options;
 try{
  if(native)options={...options,post:false,postOverrides:undefined};
  effect.setSpeech(0);renderer.setClearColor(0,0);
  model.visible=kind==='body';table.visible=kind==='occluders'&&tableVisible;blocker.visible=kind==='occluders'&&blockerVisible;
  imageBody.visible=kind!=='occluders'&&imageVisible;
  draw();coverage.set(label,pixels());
 }finally{
  options=previousOptions;
  model.visible=modelVisible;table.visible=tableVisible;blocker.visible=blockerVisible;imageBody.visible=imageVisible;
  renderer.setClearColor(clear,clearAlpha);effect.setSpeech(options.strength??1,options.scale??4);draw();
 }
}
function compareCoverage(a:string,b:string,label:string){
 const x=saved.get(a)!,y=saved.get(b)!,mask=coverage.get(label)!;
 if(x.length!==y.length||x.length!==mask.length)throw Error('PROBE_SIZE_CHANGED');
 let covered=0,interiorChanged=0,solidInteriorChanged=0,maxInteriorDelta=0,exteriorChanged=0;
 for(let index=0;index<x.length;index+=4){
  const difference=Math.max(...[0,1,2,3].map(channel=>Math.abs(x[index+channel]!-y[index+channel]!)));
  if(mask[index+3]!>0){covered++;maxInteriorDelta=Math.max(maxInteriorDelta,difference);if(difference>2){interiorChanged++;if(mask[index+3]!>=254)solidInteriorChanged++;}}
  else if(difference>4)exteriorChanged++;
 }
 return {covered,interiorChanged,solidInteriorChanged,maxInteriorDelta,exteriorChanged};
}
function compare(a:string,b:string){
 const x=saved.get(a)!,y=saved.get(b)!;let changed=0,green=0,max=0,visibleRim=0;
 for(let i=0;i<x.length;i+=4){
  const diff=Math.max(...[0,1,2].map(k=>Math.abs(x[i+k]!-y[i+k]!)));
  if(diff>4)changed++;green+=y[i+1]!-x[i+1]!;max=Math.max(max,diff);
  if(x[i]!==undefined&&x[i+1]!<x[i]!+3&&y[i+1]!>y[i]!+5)visibleRim++;
 }
 return {changed,green,max,visibleRim};
}
function status(){
 const target=renderer.getRenderTarget(),size=target?new THREE.Vector2(target.width,target.height):renderer.getDrawingBufferSize(new THREE.Vector2());
 return {width,height,size:size.toArray(),active:effect.active,error:renderer.getContext().getError()};
}
function dispose(){effect.dispose();quality.dispose();split.dispose();unregisterImageBody();for(const root of [scene,model])root.traverse(object=>{if(object instanceof THREE.Mesh){object.geometry.dispose();for(const material of Array.isArray(object.material)?object.material:[object.material])material.dispose();}});alphaTexture.dispose();imageTexture.dispose();renderer.dispose();}
(window as any).meshSpeechProbe={settle,save,saveCoverage,compare,compareCoverage,status,dispose};
