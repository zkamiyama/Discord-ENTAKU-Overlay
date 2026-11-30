import * as THREE from 'three';
import {MAX_GAUSSIAN_HALO_RADIUS,projectedObjectHeightPixels,speechScreenGlowRadius} from '../gaussian/speech-screen.ts';

/** Only the temporary screen-mask draw uses this layer. No extra scene geometry
 * is created, and native mesh deformation remains Three.js's responsibility. */
export const MESH_SPEECH_MASK_LAYER=6;
const owners=new WeakMap<THREE.Object3D,MeshSpeechGlow>();
let revision=0;
export const meshSpeechRevision=():number=>revision;
export const meshSpeechGlowForObject=(object:THREE.Object3D):MeshSpeechGlow|undefined=>owners.get(object);
type Textured=THREE.Material&{map?:THREE.Texture|null;alphaMap?:THREE.Texture|null;vertexColors?:boolean};
interface MaskMaterial {
 material:THREE.MeshBasicMaterial;
 strength:THREE.IUniform<number>;
 radius:THREE.IUniform<number>;
 opaque:THREE.IUniform<number>;
}
export interface MeshSpeechMaskLease {radius:number;restore():void}

/** Speech owns the source material fade and an alpha-aware screen-mask adapter.
 * OutlinePass's shared override shader cannot retain each GLTF material's alpha
 * maps/tests. MeshBasicMaterial instead keeps Three's native UV, alpha, morph,
 * skin, and instance support; only the mask's final data output is replaced.
 */
export class MeshSpeechGlow {
 private readonly meshes:THREE.Mesh[]=[];
 private readonly masks=new Map<THREE.Material,MaskMaterial>();
 private readonly originals=new Map<THREE.Material,{opacity:number;transparent:boolean;depthWrite:boolean}>();
 private readonly bounds:THREE.Box3;
 private level=0;
 private scale=4;
 private disposed=false;
 constructor(readonly object:THREE.Object3D,readonly speakerUserId:string){
  if(!/^\d{1,20}$/.test(speakerUserId))throw new Error('MESH_SPEAKER_ID_INVALID');
  if(owners.has(object))throw new Error('MESH_SPEECH_ALREADY_OWNED');
  object.updateWorldMatrix(true,true);
  this.bounds=new THREE.Box3().setFromObject(object,true).applyMatrix4(object.matrixWorld.clone().invert());
  if(this.bounds.isEmpty()||![...this.bounds.min.toArray(),...this.bounds.max.toArray()].every(Number.isFinite))throw new Error('MESH_SPEECH_BOUNDS_INVALID');
  object.traverse(value=>{
   if(!(value instanceof THREE.Mesh))return;
   this.meshes.push(value);
   for(const material of Array.isArray(value.material)?value.material:[value.material]){
    if(!this.originals.has(material))this.originals.set(material,{opacity:material.opacity,transparent:material.transparent,depthWrite:material.depthWrite});
   }
  });
  if(!this.meshes.length)throw new Error('MESH_SPEECH_GEOMETRY_MISSING');
  owners.set(object,this);revision++;
 }
 private visible(mesh:THREE.Mesh):boolean {
  for(let value:THREE.Object3D|null=mesh;value;value=value.parent){
   if(!value.visible)return false;
   if(value===this.object)return true;
  }
  return false;
 }
 get active():boolean{return !this.disposed&&this.level>.001;}
 get meshCount():number{return this.disposed?0:this.meshes.length;}
 get visibleMeshCount():number{return this.disposed?0:this.meshes.filter(mesh=>this.visible(mesh)).length;}
 screenRadius(camera:THREE.Camera,height:number):number {
  return speechScreenGlowRadius(projectedObjectHeightPixels(this.object,this.bounds,camera,height),height,this.scale);
 }
 private mask(source:Textured,radius:number):THREE.MeshBasicMaterial {
  let entry=this.masks.get(source);
  if(!entry){
   const material=new THREE.MeshBasicMaterial({color:0xffffff,depthTest:true,depthWrite:true,blending:THREE.NoBlending,toneMapped:false,fog:false});
   const strength={value:0},pixels={value:0},opaque={value:0};
   material.onBeforeCompile=shader=>{
    const marker='#include <opaque_fragment>';
    if(shader.fragmentShader.split(marker).length!==2)throw new Error('MESH_SPEECH_MASK_HOOK_CHANGED');
    shader.uniforms.entakuSpeechStrength=strength;shader.uniforms.entakuSpeechRadius=pixels;shader.uniforms.entakuSpeechOpaque=opaque;
    shader.fragmentShader='uniform float entakuSpeechStrength,entakuSpeechRadius,entakuSpeechOpaque;\n'+shader.fragmentShader;
    shader.fragmentShader=shader.fragmentShader.replace(marker,`
float coverage=entakuSpeechOpaque>.5?1.0:diffuseColor.a;
if(coverage<=0.0)discard;
float speech=coverage*entakuSpeechStrength;
gl_FragColor=vec4(speech,speech*entakuSpeechRadius,0.0,coverage);
`);
    // This target carries data, not display RGB. Never encode its channels.
    for(const chunk of ['tonemapping_fragment','colorspace_fragment','fog_fragment','premultiplied_alpha_fragment','dithering_fragment'])shader.fragmentShader=shader.fragmentShader.replace('#include <'+chunk+'>','');
   };
   material.customProgramCacheKey=()=> 'entaku-mesh-speech-mask-v2';
   entry={material,strength,radius:pixels,opaque};this.masks.set(source,entry);
  }
  const material=entry.material,map=source.map??null,alphaMap=source.alphaMap??null;
  const programChanged=material.map!==map||material.alphaMap!==alphaMap||material.side!==source.side||
   material.alphaTest!==source.alphaTest||material.alphaHash!==source.alphaHash||material.alphaToCoverage!==source.alphaToCoverage||material.vertexColors!==!!source.vertexColors;
  material.map=map;material.alphaMap=alphaMap;material.side=source.side;material.opacity=source.opacity;
  material.alphaTest=source.alphaTest;material.alphaHash=source.alphaHash;material.alphaToCoverage=source.alphaToCoverage;material.vertexColors=!!source.vertexColors;
  material.clippingPlanes=source.clippingPlanes;material.clipIntersection=source.clipIntersection;material.clipShadows=source.clipShadows;
  material.polygonOffset=source.polygonOffset;material.polygonOffsetFactor=source.polygonOffsetFactor;material.polygonOffsetUnits=source.polygonOffsetUnits;
  material.visible=source.visible&&source.colorWrite;
  if(programChanged)material.needsUpdate=true;
  entry.strength.value=this.level;entry.radius.value=Math.min(MAX_GAUSSIAN_HALO_RADIUS,radius)/MAX_GAUSSIAN_HALO_RADIUS;
  // Match Three's OPAQUE flag for the beauty material after its alpha test.
  entry.opaque.value=Number(!source.transparent&&source.blending===THREE.NormalBlending&&!source.alphaToCoverage);
  return material;
 }
 /** Caller must restore in finally, including when native rendering throws. */
 prepareMask(camera:THREE.Camera,height:number):MeshSpeechMaskLease {
  if(this.disposed)return {radius:0,restore(){}};
  const radius=this.screenRadius(camera,height),saved:Array<{mesh:THREE.Mesh;material:THREE.Material|THREE.Material[];layers:number}>=[];
  let restored=false;
  const restore=()=>{
   if(restored)return;restored=true;
   for(const entry of saved){entry.mesh.material=entry.material;entry.mesh.layers.mask=entry.layers;}
  };
  try{
   for(const mesh of this.meshes){
    if(!this.visible(mesh))continue;
    const material=mesh.material;
    saved.push({mesh,material,layers:mesh.layers.mask});
    mesh.material=Array.isArray(material)?material.map(source=>this.mask(source,radius)):this.mask(material,radius);
    mesh.layers.set(MESH_SPEECH_MASK_LAYER);
   }
   return {radius:this.active&&saved.length?radius:0,restore};
  }catch(error){restore();throw error;}
 }
 /** Fade the original GLTF materials; disposal restores their original state. */
 setPresence(value:number):void {
  if(this.disposed)return;
  const opacity=Number.isFinite(value)?THREE.MathUtils.clamp(value,0,1):0;
  for(const [material,original] of this.originals){
   material.opacity=original.opacity*opacity;
   const transparent=original.transparent||opacity<.999;
   if(material.transparent!==transparent){material.transparent=transparent;material.needsUpdate=true;}
   material.depthWrite=original.depthWrite&&opacity>=.999;
  }
 }
 setSpeech(intensity:number,glowScale=4):void {
  if(this.disposed)return;
  this.level=Number.isFinite(intensity)?THREE.MathUtils.clamp(intensity,0,1):0;
  this.scale=Number.isFinite(glowScale)?THREE.MathUtils.clamp(glowScale,1,8):4;
 }
 dispose():void {
  if(this.disposed)return;this.disposed=true;owners.delete(this.object);revision++;
  for(const entry of this.masks.values())entry.material.dispose();this.masks.clear();
  for(const [material,original] of this.originals){
   material.opacity=original.opacity;material.transparent=original.transparent;material.depthWrite=original.depthWrite;material.needsUpdate=true;
  }
  this.originals.clear();
 }
}
