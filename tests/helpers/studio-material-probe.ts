import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {ExposureRenderer,createFallbackLights,protectDisplayObject} from '../../src/web/studio/exposure-renderer.ts';
import {prepareStudioMaterials} from '../../src/web/studio/studio-materials.ts';
import {loadStudioBundle,disposeObject} from '../../src/web/studio/loader.ts';
import {DEFAULT_EXPOSURE} from '../../src/studio/exposure.ts';
import {DEFAULT_QUALITY} from '../../src/studio/quality.ts';
import {DEFAULT_POST} from '../../src/studio/post-effects.ts';
import {SplitRenderer} from '../../src/web/studio/split-renderer.ts';
import {MisskeyCards} from '../../src/web/overlay/misskey-cards.ts';
import {emptyMisskeyState} from '../../src/contracts/misskey.ts';
import type {SplitPanel} from '../../src/contracts/domain.ts';
const canvas=document.querySelector('canvas')!;
const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:true});renderer.setSize(640,360,false);renderer.setClearColor(0,0);
const fallback=createFallbackLights(),pipeline=new ExposureRenderer(renderer,fallback),camera=new THREE.PerspectiveCamera(45,16/9,.05,200);
const splitPipeline=new SplitRenderer(renderer);
const referenceTarget=new THREE.WebGLRenderTarget(640,360,{type:THREE.HalfFloatType,colorSpace:THREE.LinearSRGBColorSpace,depthBuffer:true});
const referenceOutput=new OutputPass();referenceOutput.renderToScreen=true;
let scene=new THREE.Scene(),source=0,art:THREE.Mesh|undefined,model:THREE.Group|undefined;
let cards:MisskeyCards|undefined,card:THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>|undefined;
function reset(){cards?.dispose();cards=undefined;card=undefined;splitPipeline.dispose();disposeObject(scene);scene=new THREE.Scene();scene.add(fallback);source++;camera.position.set(0,0,6);camera.lookAt(0,0,0);}
function texture(){const c=document.createElement('canvas');c.width=c.height=64;const x=c.getContext('2d')!;x.clearRect(0,0,64,64);x.fillStyle='#e69123';x.beginPath();x.arc(32,32,24,0,Math.PI*2);x.fill();return c;}
type ArtMode='BLEND'|'MASK'|'OPAQUE';
async function fixture(mode:ArtMode='BLEND',opacity=1){
 reset();const positions=new Float32Array([-1,-1,0,1,-1,0,1,1,0,-1,-1,0,1,1,0,-1,1,0]),uv=new Float32Array([0,0,1,0,1,1,0,0,1,1,0,1]);const data=new Uint8Array(positions.byteLength+uv.byteLength);data.set(new Uint8Array(positions.buffer));data.set(new Uint8Array(uv.buffer),positions.byteLength);
 const gltf={asset:{version:'2.0'},extensionsUsed:['KHR_materials_unlit'],scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},material:0}]}],materials:[{extensions:{KHR_materials_unlit:{}},alphaMode:mode,doubleSided:true,pbrMetallicRoughness:{baseColorTexture:{index:0},baseColorFactor:[1,1,1,opacity]}}],textures:[{source:0}],images:[{uri:texture().toDataURL()}],buffers:[{byteLength:data.length,uri:'data:application/octet-stream;base64,'+btoa(String.fromCharCode(...data))}],bufferViews:[{buffer:0,byteOffset:0,byteLength:positions.byteLength},{buffer:0,byteOffset:positions.byteLength,byteLength:uv.byteLength}],accessors:[{bufferView:0,componentType:5126,count:6,type:'VEC3',min:[-1,-1,0],max:[1,1,0]},{bufferView:1,componentType:5126,count:6,type:'VEC2'}]};
 model=(await new GLTFLoader().parseAsync(JSON.stringify(gltf),location.origin+'/')).scene;prepareStudioMaterials(model);scene.add(model);model.traverse(o=>{if(o instanceof THREE.Mesh)art=o;});
 const wall=new THREE.Mesh(new THREE.PlaneGeometry(10,5),new THREE.MeshStandardMaterial({color:0x808080}));wall.position.z=-1;scene.add(wall);
 const light=new THREE.DirectionalLight(0xffffff,400);light.position.set(3,3,6);scene.add(light);
 const avatar=new THREE.Mesh(new THREE.PlaneGeometry(.6,.6),new THREE.MeshBasicMaterial({color:0x22aaff}));avatar.position.set(-1.7,0,.2);protectDisplayObject(avatar);scene.add(avatar);
 return {type:art!.material instanceof THREE.MeshBasicMaterial,alphaTest:(art!.material as THREE.Material).alphaTest};
}
/** A production card keeps its billboard callback, transparent material and
 * negative recency order. Translate its whole stage, preserving near-side rules. */
async function displayOrderFixture(mode:ArtMode='BLEND',opacity=1){
 await fixture(mode,opacity);cards=new MisskeyCards();
 cards.setState({...emptyMisskeyState(),status:'live',cards:[{id:'order-card',userId:'order-user',username:'order',authorName:'Display card',text:'Card',url:'https://otomad.site/notes/order-card',createdAt:new Date(1000).toISOString(),shownAt:1000,expiresAt:null,slot:0,truncated:false}]});
 await document.fonts.ready;cards.prepare(0,0,true,2000,0);card=cards.root.children[0] as typeof card;
 if(!card)throw new Error('DISPLAY_CARD_MISSING');
 cards.root.position.copy(card.position).negate();cards.root.position.z+=.4;scene.add(cards.root);source++;
 const material=art!.material as THREE.Material;
 return {art:{type:material.type,transparent:material.transparent,depthWrite:material.depthWrite,alphaTest:material.alphaTest,opacity:material.opacity},card:{renderOrder:card.renderOrder,depthWrite:card.material.depthWrite,transparent:card.material.transparent},allocated:cards.stats.allocated};
}
/** Neutral grading plus a Bloom threshold above every display color keeps the
 * real post path active without introducing color or blur differences. */
const orderPost={...DEFAULT_POST,enabled:true,saturation:1,contrast:1,bloom:true,bloomThreshold:1.5,bloomStrength:.1,bloomRadius:0,dof:false,motionBlur:false};
const orderQuality={...DEFAULT_QUALITY,msaa:0 as const,ao:'off' as const,gi:'off' as const,reflections:false,fxaa:false,shadows:'off' as const};
const orderPoints={cover:[.35,0,.4],hole:[.85,0,.4]} as const;
function orderPixels(view:THREE.PerspectiveCamera,left=0,width=640){
 view.updateMatrixWorld(true);
 const read=(point:readonly [number,number,number])=>{const v=new THREE.Vector3().fromArray(point).project(view),b=new Uint8Array(4),gl=renderer.getContext();gl.readPixels(left+Math.round((v.x+1)*width/2),Math.round((v.y+1)*180),1,1,gl.RGBA,gl.UNSIGNED_BYTE,b);return [...b];};
 return {cover:read(orderPoints.cover),hole:read(orderPoints.hole)};
}
function orderCamera(panel?:SplitPanel){
 const view=camera.clone();view.aspect=panel?8/9:16/9;
 if(panel){view.position.fromArray(panel.pose.position);view.lookAt(...panel.pose.target);view.fov=panel.pose.fov;}
 view.layers.enable(1);view.layers.enable(2);view.updateProjectionMatrix();view.updateMatrixWorld(true);return view;
}
function displayOrderFrame(position:'behind'|'front',excludeAvatars:boolean,split=false,postEnabled=true){
 if(!card||!art)throw new Error('DISPLAY_ORDER_FIXTURE_MISSING');
 art.position.z=position==='front'?.8:0;source++;
 const panel=(x:number,userId:string):SplitPanel=>({userId,pose:{position:[x,0,6],target:[0,0,0],fov:45}});
 const panels:[SplitPanel,SplitPanel]=[panel(-.15,'0'),panel(.15,'1')];
 const views=split?panels.map(panel=>orderCamera(panel)):[orderCamera()];
 // Three.js's standard back-to-front transparent sorting is an independent
 // physical-depth reference for this one-card scene. Restore the real negative
 // recency order before exercising either production rendering path.
 const reference=views.map(view=>{
  const previous=card!.renderOrder;card!.renderOrder=art!.renderOrder;
  try{
   renderer.setRenderTarget(referenceTarget);renderer.setScissorTest(false);renderer.setViewport(0,0,640,360);renderer.autoClear=true;renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.NoToneMapping;
   renderer.render(scene,view);referenceOutput.render(renderer,referenceTarget,referenceTarget,0,false);return orderPixels(view);
  }
  finally{card!.renderOrder=previous;}
 });
 let report;
 if(split){
  pipeline.prepare(scene,camera,{...DEFAULT_EXPOSURE,mode:'manual',manualExposure:.00255,lighting:'studio'},String(source),1,performance.now());
  report=splitPipeline.render(scene,panels,orderQuality,{...orderPost,enabled:postEnabled,excludeAvatars},String(source),(panel,view)=>{
   view.position.fromArray(panel.pose.position);view.lookAt(...panel.pose.target);view.fov=panel.pose.fov;view.near=.05;view.far=200;return {distance:6,range:.5};
  });
 }else report=render(.00255,orderQuality,{...orderPost,enabled:postEnabled,excludeAvatars});
 return {position,excludeAvatars,postEnabled,reference,actual:views.map((view,index)=>orderPixels(view,split?index*320:0,split?320:640)),report,cardOrder:card.renderOrder};
}
function render(exposure=.00255,q:Record<string,unknown>={},p:Record<string,unknown>={}){return pipeline.render(scene,camera,{...DEFAULT_EXPOSURE,mode:'manual',manualExposure:exposure,lighting:'studio'},String(source),1,performance.now(),{...DEFAULT_QUALITY,ao:'off',reflections:false,fxaa:false,shadows:'off',...q},{...DEFAULT_POST,saturation:1,contrast:1,...p});}
function pixel(point:number[]){camera.updateMatrixWorld();const v=new THREE.Vector3(...point as [number,number,number]).project(camera),b=new Uint8Array(4),gl=renderer.getContext();gl.readPixels(Math.round((v.x+1)*320),Math.round((v.y+1)*180),1,1,gl.RGBA,gl.UNSIGNED_BYTE,b);return [...b];}
function shadow(mode:'BLEND'|'MASK'){
 reset();const map=new THREE.CanvasTexture(texture());map.colorSpace=THREE.SRGBColorSpace;
 const m=new THREE.MeshBasicMaterial({map,transparent:mode==='BLEND',alphaTest:mode==='MASK'?.5:0,side:THREE.DoubleSide,depthWrite:mode!=='BLEND'});art=new THREE.Mesh(new THREE.PlaneGeometry(1.6,1.6),m);art.position.set(1,0,1);const root=new THREE.Group();root.add(art);prepareStudioMaterials(root);scene.add(root);
 const wall=new THREE.Mesh(new THREE.PlaneGeometry(8,5),new THREE.MeshStandardMaterial({color:0xcccccc,roughness:1}));scene.add(wall);
 const light=new THREE.DirectionalLight(0xffffff,4);light.position.set(6,0,4);scene.add(light);return {alphaTest:m.alphaTest,transparent:m.transparent};
}
async function loadReal(id:string){reset();model=await loadStudioBundle({localJson:(u:string)=>fetch(u).then(r=>r.json()),localBlob:(u:string)=>fetch(u).then(r=>r.blob())} as any,renderer,id);scene.add(model);const box=new THREE.Box3().setFromObject(model),center=box.getCenter(new THREE.Vector3());camera.position.set(0,3.0,13);camera.lookAt(0,2.8,-3);const logos:any[]=[];model.traverse(o=>{if(o instanceof THREE.Mesh&&o.userData.entakuStudioUnlit){const b=new THREE.Box3().setFromObject(o);logos.push({name:o.name,center:b.getCenter(new THREE.Vector3()).toArray(),size:b.getSize(new THREE.Vector3()).toArray(),material:(o.material as THREE.Material).type});}});return {box:box.getSize(new THREE.Vector3()).toArray(),center:center.toArray(),logos};}
(window as any).studioMaterialProbe={fixture,displayOrderFixture,displayOrderFrame,shadow,render,pixel,loadReal,view(position:number[],target:number[]){camera.position.fromArray(position);camera.lookAt(new THREE.Vector3().fromArray(target));},occluder(){const o=new THREE.Mesh(new THREE.PlaneGeometry(.5,.5),new THREE.MeshBasicMaterial({color:0x00ff00}));o.position.set(0,0,.3);scene.add(o);source++;},artState:()=>({alphaTest:(art!.material as THREE.Material).alphaTest,depthWrite:(art!.material as THREE.Material).depthWrite}),renderer};
