import * as THREE from 'three';
import type {MeshAvatarProfile,MeshBounds} from '../../assets/mesh-profile.ts';
import type {StudioClient} from '../shared/client.ts';
import {MeshAvatarVisual,measureMeshBounds,meshLoadErrorCode,type MeshLoadStatus} from '../mesh/avatar-visual.ts';
import {MeshAvatarEnvironment} from '../mesh/environment.ts';
import {loadStudioBundle} from '../studio/loader.ts';
import {StudioModelRegistry,type StudioModelInstance} from '../studio/model-registry.ts';
import {PreviewStage} from '../studio/preview.ts';

export interface MeshPreviewDependencies {
  stage:(canvas:HTMLCanvasElement)=>PreviewStage;
  environment:(renderer:THREE.WebGLRenderer)=>Pick<MeshAvatarEnvironment,'texture'|'dispose'>;
  load:typeof loadStudioBundle;
}
interface Inspection {assetId:string;instance:StudioModelInstance;bounds:MeshBounds}

/** The open editor owns one renderer/environment and a reference-counted
 * model registry. Inspection keeps a lease until the visual accepts that asset. */
export class MeshPreview {
  private readonly stage:PreviewStage;
  private readonly registry:StudioModelRegistry;
  private readonly environment:Pick<MeshAvatarEnvironment,'texture'|'dispose'>;
  private readonly visual:MeshAvatarVisual;
  private inspection?:Inspection;
  private inspecting?:AbortController;
  private statusVersion=0;
  private visualStatusVersion=0;
  private closed=false;
  constructor(canvas:HTMLCanvasElement,client:StudioClient,private readonly changed:(status:MeshLoadStatus)=>void,dependencies:Partial<MeshPreviewDependencies>={}){
    let stage:PreviewStage|undefined,registry:StudioModelRegistry|undefined,environment:Pick<MeshAvatarEnvironment,'texture'|'dispose'>|undefined,visual:MeshAvatarVisual|undefined;
    try{
      this.stage=stage=(dependencies.stage??(value=>new PreviewStage(value)))(canvas);
      this.stage.qualitySettings={...this.stage.qualitySettings,shadows:'off',ao:'off',reflections:false,gi:'off',fxaa:false,msaa:0};
      this.stage.postSettings={...this.stage.postSettings,enabled:false};
      this.environment=environment=(dependencies.environment??(renderer=>new MeshAvatarEnvironment(renderer)))(this.stage.renderer);
      const load=dependencies.load??loadStudioBundle;
      this.registry=registry=new StudioModelRegistry((id,signal)=>load(client,this.stage.renderer,id,signal));
      this.visual=visual=new MeshAvatarVisual(this.registry,status=>{
        if(!this.inspecting&&this.visualStatusVersion===this.statusVersion)this.publish(status);
      },this.environment.texture);
      this.stage.scene.add(this.visual.root);
      this.stage.controls.target.set(0,1.25,3.4);
      this.stage.camera.position.set(0,1.65,1.4);this.stage.controls.update();
      this.stage.onFrame=()=>this.visual.update(1,.85+.15*Math.sin(performance.now()*.006));
    }catch(error){visual?.dispose();registry?.dispose();environment?.dispose();stage?.dispose();throw error;}
  }
  private publish(status:MeshLoadStatus):void{
    if(this.closed)return;
    try{this.changed(status);}catch{console.warn('MESH_STATUS_OBSERVER_FAILED');}
  }
  async inspect(assetId:string,signal?:AbortSignal):Promise<MeshBounds>{
    if(this.closed)throw new Error('MESH_PREVIEW_DISPOSED');
    signal?.throwIfAborted();
    this.inspecting?.abort();
    this.statusVersion++;
    const controller=new AbortController();this.inspecting=controller;
    const abort=()=>controller.abort(signal?.reason);
    signal?.addEventListener('abort',abort,{once:true});
    let instance:StudioModelInstance|undefined,retained=false;
    this.publish({phase:'loading'});
    try{
      instance=await this.registry.instantiate(assetId,controller.signal);
      controller.signal.throwIfAborted();
      if(this.closed||this.inspecting!==controller)throw new Error('MESH_INSPECTION_RETIRED');
      const bounds=measureMeshBounds(instance.root),previous=this.inspection;
      this.inspection={assetId,instance,bounds};retained=true;this.inspecting=undefined;
      previous?.instance.dispose();this.publish({phase:'ready'});
      return bounds;
    }catch(error){
      if(!this.closed&&this.inspecting===controller){
        this.inspecting=undefined;
        if(!controller.signal.aborted)this.publish({phase:'error',code:meshLoadErrorCode(error)});
      }
      throw error;
    }finally{
      signal?.removeEventListener('abort',abort);
      if(!retained)instance?.dispose();
    }
  }
  update(profile:MeshAvatarProfile):void{
    if(this.closed)return;
    this.inspecting?.abort();this.inspecting=undefined;
    const version=++this.statusVersion;this.visualStatusVersion=version;
    this.visual.root.position.set(-profile.offsetX,1.25+profile.offsetY,3.4-profile.offsetZ);
    this.visual.root.rotation.y=Math.PI;
    const inspected=this.inspection;
    void this.visual.setProfile(profile).then(()=>{
      if(version===this.statusVersion)this.publish(this.visual.status);
    }).catch(()=>{/* The visual publishes a stable error code. */}).finally(()=>{
      if(inspected&&this.inspection===inspected){
        this.inspection=undefined;inspected.instance.dispose();
      }
    });
  }
  dispose():void{
    if(this.closed)return;this.closed=true;
    this.inspecting?.abort();this.inspecting=undefined;
    this.visual.dispose();this.inspection?.instance.dispose();this.inspection=undefined;
    this.registry.dispose();this.environment.dispose();this.stage.dispose();
  }
}
