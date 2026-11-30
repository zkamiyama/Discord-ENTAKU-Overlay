import * as THREE from 'three';
import {GaussianSpeechHaloPool} from '../gaussian/speech-halo.ts';
import {MESH_SPEECH_MASK_LAYER,meshSpeechGlowForObject,type MeshSpeechGlow,type MeshSpeechMaskLease} from './mesh-speech.ts';
import {SPEECH_GLOW_LAYER} from './speech-layers.ts';

/** A screen silhouette, shared across every visible mesh in this view. Each
 * native surface contributes coverage, while only speakers seed the halo. */
export class MeshSpeechPass {
 private halos?:GaussianSpeechHaloPool;
 private scene?:THREE.Scene;
 private readonly size=new THREE.Vector2();
 private readonly tint=new THREE.Color(.04,1,.22);
 private stopped=false;
 prepare(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera):void {
  if(this.stopped)return;
  if(this.scene&&this.scene!==scene){this.halos?.dispose();this.halos=undefined;}
  this.scene=scene;this.hide();
  const owners:MeshSpeechGlow[]=[];
  scene.traverseVisible(object=>{
   const owner=meshSpeechGlowForObject(object);
   if(owner?.visibleMeshCount)owners.push(owner);
  });
  if(!owners.some(owner=>owner.active))return;
  if(scene.matrixWorldAutoUpdate)scene.updateMatrixWorld();
  if(camera.parent===null&&camera.matrixWorldAutoUpdate)camera.updateMatrixWorld();
  const target=renderer.getRenderTarget();
  if(target)this.size.set(target.width,target.height);else renderer.getDrawingBufferSize(this.size);
  this.halos??=new GaussianSpeechHaloPool(scene);
  const halo=this.halos.acquire(this.size.x,this.size.y);
  halo.composite.name='Mesh speech screen silhouette';halo.composite.layers.set(SPEECH_GLOW_LAYER);
  halo.prepare(renderer,scene,camera,()=>{
   const leases:MeshSpeechMaskLease[]=[],layers=camera.layers.mask,override=scene.overrideMaterial;
   try{
    camera.layers.set(MESH_SPEECH_MASK_LAYER);scene.overrideMaterial=null;
    for(const owner of owners)leases.push(owner.prepareMask(camera,this.size.y));
    renderer.render(scene,camera);
    return Math.max(0,...leases.map(lease=>lease.radius));
   }finally{
    for(const lease of leases)lease.restore();
    camera.layers.mask=layers;scene.overrideMaterial=override;
   }
  },this.tint);
 }
 hide():void {this.halos?.hide();}
 dispose():void {
  if(this.stopped)return;this.stopped=true;this.halos?.dispose();this.halos=undefined;this.scene=undefined;
 }
}
