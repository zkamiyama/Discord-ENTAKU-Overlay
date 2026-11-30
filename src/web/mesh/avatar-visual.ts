import * as THREE from 'three';
import type {MeshAvatarProfile,MeshBounds} from '../../assets/mesh-profile.ts';
import {MeshSpeechGlow} from '../studio/mesh-speech.ts';
import {StudioModelRegistry,type StudioModelInstance} from '../studio/model-registry.ts';
import {RetryBudget} from '../shared/retry-budget.ts';

export interface MeshLoadStatus {phase:'empty'|'loading'|'ready'|'error';code?:string}

/** The profile's anchor is in the complete glTF scene's source coordinates.
 * Put normalization on a wrapper so authored node, skin and mesh transforms
 * remain exactly as GLTFLoader produced them. Seat offsets belong to the caller. */
export function meshLocalTransform(profile:MeshAvatarProfile):THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(profile.yawRad)
    .multiply(new THREE.Matrix4().makeScale(profile.scale,profile.scale,profile.scale))
    .multiply(new THREE.Matrix4().makeTranslation(-profile.faceAnchor[0],-profile.faceAnchor[1],-profile.faceAnchor[2]));
}

/** Use Three's precise vertex/skin/morph bounds, without replacing its glTF
 * parser or trusting optional accessor bounds as the avatar's actual extent. */
export function measureMeshBounds(root:THREE.Object3D):MeshBounds {
  let meshes=0;
  root.traverse(object=>{if(object instanceof THREE.Mesh&&!object.userData.entakuMeshSpeechOutline&&object.geometry.getAttribute('position')?.count)meshes++;});
  if(!meshes)throw new Error('MESH_GEOMETRY_MISSING');
  root.updateWorldMatrix(true,false);
  // The native updateMatrixWorld traversal refreshes SkinnedMesh's attached
  // bind inverse after SkeletonUtils.clone; updateWorldMatrix skips that hook.
  root.updateMatrixWorld(true);
  const box=new THREE.Box3().setFromObject(root,true);
  if(box.isEmpty()||box.max.y<=box.min.y||![...box.min.toArray(),...box.max.toArray()].every(value=>Number.isFinite(Math.fround(value))))throw new Error('MESH_BOUNDS_INVALID');
  return {min:box.min.toArray(),max:box.max.toArray()};
}

/** Diagnostics contain stable codes, never imported paths or resource URLs. */
export function meshLoadErrorCode(error:unknown):string {
  const code=error instanceof Error?error.message:'';
  return /^(?:MESH|STUDIO)_[A-Z_]+$/.test(code)?code:'MESH_LOAD_FAILED';
}

interface Pending {key:string;controller:AbortController;completion:Promise<void>}
export class MeshAvatarVisual {
  readonly root=new THREE.Group();
  readonly model=new THREE.Group();
  status:MeshLoadStatus={phase:'empty'};
  private instance?:StudioModelInstance;
  private speech?:MeshSpeechGlow;
  private activeKey='';
  private requested?:MeshAvatarProfile;
  private pending?:Pending;
  private closed=false;
  private opacity=1;
  private speaking=0;
  private glowScale=4;
  private readonly recovery:RetryBudget;
  get geometryRoot():THREE.Group|undefined{return this.status.phase==='ready'?this.instance?.root:undefined;}

  constructor(private readonly registry:StudioModelRegistry,private readonly changed:(status:MeshLoadStatus)=>void=()=>{},private readonly environment?:THREE.Texture,clock:()=>number=()=>performance.now()){
    this.recovery=new RetryBudget(clock);
    this.root.name='Mesh avatar';this.model.name='Mesh avatar calibration';
    this.model.matrixAutoUpdate=false;this.model.visible=false;this.root.add(this.model);
  }
  private publish(status:MeshLoadStatus):void {
    this.status=status;this.applyPresence();
    try{this.changed(status);}catch{console.warn('MESH_STATUS_OBSERVER_FAILED');}
  }
  setProfile(profile:MeshAvatarProfile):Promise<void>{
    if(this.closed)return Promise.reject(new Error('MESH_VISUAL_DISPOSED'));
    const key=profile.assetId+':'+profile.userId;
    this.requested=profile;
    if(this.instance&&key===this.activeKey){
      this.cancelPending();this.recovery.succeeded();this.applyTransform(profile);
      if(this.status.phase!=='ready')this.publish({phase:'ready'});
      return Promise.resolve();
    }
    if(this.pending?.key===key)return this.pending.completion;
    // Explicit selection or calibration starts a new attempt. Render-loop
    // retries use startLoad directly so polling cannot replenish the budget.
    this.recovery.reset();this.recovery.canAttempt(key);
    return this.startLoad(profile);
  }
  private startLoad(profile:MeshAvatarProfile):Promise<void>{
    this.cancelPending();
    const pending:Pending={key:profile.assetId+':'+profile.userId,controller:new AbortController(),completion:Promise.resolve()};
    this.pending=pending;this.publish({phase:'loading'});
    pending.completion=this.loadCandidate(pending,profile.assetId);
    return pending.completion;
  }
  /** Connected owners poll; permanent failures stop after two delayed retries. */
  retry():void{
    const profile=this.requested;
    if(this.closed||this.status.phase!=='error'||this.pending||!profile)return;
    if(this.recovery.canAttempt(profile.assetId+':'+profile.userId))void this.startLoad(profile).catch(()=>{});
  }
  /** An operator may repair a bundle and save the exact same profile. Keep an
   * in-flight request shared, but allow failures after that action to recover. */
  resetRetryBudget():void{
    if(this.closed||this.status.phase==='ready'||!this.requested)return;
    this.recovery.reset();this.recovery.canAttempt(this.requested.assetId+':'+this.requested.userId);
  }
  private cancelPending():void {
    const previous=this.pending;this.pending=undefined;previous?.controller.abort();
  }
  private async loadCandidate(pending:Pending,assetId:string):Promise<void>{
    let instance:StudioModelInstance|undefined,speech:MeshSpeechGlow|undefined,committed=false;
    try{
      instance=await this.registry.instantiate(assetId,pending.controller.signal);
      if(this.closed||this.pending!==pending)return;
      measureMeshBounds(instance.root);
      instance.root.traverse(object=>{
        // An avatar's authored lights must not relight everybody in the studio.
        // Keep children and their transforms: glTF can parent a mesh to a light.
        if(object instanceof THREE.Light){object.intensity=0;object.castShadow=false;object.layers.disableAll();}
        if(object instanceof THREE.Mesh){
          object.userData.entakuMeshAvatar=true;
          for(const material of Array.isArray(object.material)?object.material:[object.material]){
            if(this.environment&&material instanceof THREE.MeshStandardMaterial&&!material.envMap){
              material.envMap=this.environment;material.needsUpdate=true;
            }
          }
        }
      });
      const profile=this.requested!;
      speech=new MeshSpeechGlow(instance.root,profile.userId);
      const previous=this.instance,previousSpeech=this.speech;
      this.instance=instance;this.speech=speech;this.activeKey=pending.key;
      this.model.add(instance.root);this.applyTransform(profile);
      committed=true;this.pending=undefined;
      previousSpeech?.dispose();previous?.dispose();
      this.recovery.succeeded();
      this.publish({phase:'ready'});
    }catch(error){
      if(this.closed||this.pending!==pending||pending.controller.signal.aborted)return;
      this.pending=undefined;this.recovery.failed();this.publish({phase:'error',code:meshLoadErrorCode(error)});
      throw error;
    }finally{
      if(!committed){speech?.dispose();instance?.dispose();}
    }
  }
  private applyTransform(profile:MeshAvatarProfile):void{
    this.model.matrix.copy(meshLocalTransform(profile));this.model.matrixWorldNeedsUpdate=true;
  }
  private applyPresence():void{
    // A newly saved profile already changes seat/camera bounds. Keep the old
    // lease for a possible revert, but show the caller's icon while replacing
    // it rather than drawing old geometry under the new profile's calibration.
    const visible=this.status.phase==='ready'&&this.opacity>.005;
    this.model.visible=visible;
    if(this.instance)this.instance.root.visible=visible;
    this.speech?.setPresence(this.opacity);
    this.speech?.setSpeech(visible?this.speaking:0,this.glowScale);
  }
  update(opacity:number,speaking:number,glowScale=4):void{
    if(this.closed)return;
    this.opacity=Number.isFinite(opacity)?THREE.MathUtils.clamp(opacity,0,1):0;
    this.speaking=speaking;this.glowScale=glowScale;this.applyPresence();
  }
  dispose():void{
    if(this.closed)return;this.closed=true;this.cancelPending();this.recovery.reset();
    this.speech?.dispose();this.speech=undefined;this.instance?.dispose();this.instance=undefined;
    this.requested=undefined;this.activeKey='';this.status={phase:'empty'};
    this.root.removeFromParent();this.model.clear();this.root.clear();
  }
}
