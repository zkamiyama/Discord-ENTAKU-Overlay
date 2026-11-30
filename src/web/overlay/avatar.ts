import {desiredAvatarAnchor} from '../../studio/avatar-collision.ts';
import * as THREE from 'three';
import type {Participant,SeatTransform,AppSnapshot} from '../../contracts/domain.ts';
import type {AvatarProfile} from '../../assets/avatar-profile.ts';
import {isGaussianProfile,isMeshProfile} from '../../assets/avatar-profile.ts';
import type {StudioClient} from '../shared/client.ts';
import {CustomAvatarVisual} from './custom-avatar.ts';
import {loadImagePair} from '../shared/image-pair.ts';
import {NameplateVisual} from '../studio/nameplate.ts';
import {deskProps} from '../studio/broadcast-desk.ts';
import {platePosition} from '../../geometry/desk-props.ts';
import {avatarFacingYaw} from '../../geometry/avatar-facing.ts';
import {protectDisplayObject} from '../studio/exposure-renderer.ts';
import {DEFAULT_QUALITY} from '../../studio/quality.ts';
import {disposeObject} from '../studio/dispose.ts';
import {GaussianRuntime} from '../gaussian/runtime.ts';
import {GaussianAvatarVisual} from '../gaussian/avatar-visual.ts';
import {AvatarEnvelope} from './avatar-envelope.ts';
import {MeshAvatarVisual} from '../mesh/avatar-visual.ts';
import type {StudioModelRegistry} from '../studio/model-registry.ts';
import {registerSpeechBody} from '../studio/speech-body-coverage.ts';
import {SPEECH_GLOW_LAYER} from '../studio/speech-layers.ts';
export interface AvatarContext {client:StudioClient;stage:THREE.Group;camera:THREE.Camera;failures:Set<string>;state:()=>AppSnapshot|null;gaussian:GaussianRuntime;models:StudioModelRegistry;meshEnvironment:()=>THREE.Texture}
const vertexShader = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
function imageMaterial(texture:THREE.Texture):THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({uniforms:{map:{value:texture},opacity:{value:1}},vertexShader,fragmentShader:`
    uniform sampler2D map;uniform float opacity;varying vec2 vUv;
    void main(){vec4 c=texture2D(map,vUv);if(c.a<.1)discard;c.rgb*=gl_FrontFacing?1.:.35;gl_FragColor=vec4(c.rgb,c.a*opacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    }`,side:THREE.DoubleSide,transparent:true,depthWrite:true});
}
function placeholder(user:Participant):THREE.CanvasTexture {
  const c=document.createElement('canvas');c.width=c.height=256;const x=c.getContext('2d')!;
  const hue=[...user.userId].reduce((a,b)=>a+b.charCodeAt(0),0)*31%360;
  x.fillStyle=`hsl(${hue} 26% 30%)`;x.fillRect(0,0,256,256);x.fillStyle='#eff4fa';x.font='600 105px Meiryo, "Yu Gothic", "Noto Sans CJK JP", sans-serif';x.textAlign='center';x.textBaseline='middle';
  x.fillText([...user.displayName][0]??'?',128,132);
  const texture=new THREE.CanvasTexture(c);texture.colorSpace=THREE.SRGBColorSpace;return texture;
}
export class Avatar {
  root=new THREE.Group(); plate=new THREE.Group(); body:THREE.Mesh<THREE.CircleGeometry,THREE.ShaderMaterial>;
  outline:THREE.Mesh<THREE.RingGeometry,THREE.ShaderMaterial>; nameplate:NameplateVisual;
  private baseYaw=0;
  private externalMeshActive=false;
  private gaussianFallback=false;
  private customLoad?:AbortController;
  private iconLoad?:AbortController;
  readonly envelope=new AvatarEnvelope();
  get opacity():number{return this.envelope.opacity;}
  get glow():number{return this.envelope.glow;}
  get speechIntensity():number{return this.envelope.intensity;}
  user:Participant; disposed=false; textureVersion=0; avatarUrl?:string; iconAssetId?:string;
  custom:CustomAvatarVisual|null=null; gaussian:GaussianAvatarVisual|null=null; mesh:MeshAvatarVisual|null=null; profile?:AvatarProfile; customVersion=0;
  constructor(private context:AvatarContext,user:Participant,profile?:AvatarProfile){
    this.user=user; this.root.visible=this.plate.visible=false;
    this.body=new THREE.Mesh(new THREE.CircleGeometry(.28,64),imageMaterial(placeholder(user)));registerSpeechBody(this.body);this.root.add(this.body);
    this.outline=new THREE.Mesh(new THREE.RingGeometry(.281,.60,64),new THREE.ShaderMaterial({
      uniforms:{strength:{value:0},glowScale:{value:4}},vertexShader,fragmentShader:`uniform float strength;uniform float glowScale;varying vec2 vUv;void main(){float d=(length(vUv-.5)*1.20-.28)/glowScale;float a=max(1.-smoothstep(.003,.009,d),exp(-d*d/.0002)*.28)*strength;gl_FragColor=vec4(vec3(.26,.9,.43)*(gl_FrontFacing?1.:.55),a);}`,transparent:true,depthWrite:false,side:THREE.DoubleSide}));
    this.root.add(this.outline);
    this.nameplate=new NameplateVisual(user.displayName);this.plate.add(this.nameplate,deskProps());
    protectDisplayObject(this.root);
    this.outline.layers.set(SPEECH_GLOW_LAYER);
    this.context.stage.add(this.root,this.plate);this.update(user,profile);
  }
  update(user:Participant,profile?:AvatarProfile):void {
    if(profile!==this.profile){
      this.customLoad?.abort();this.customLoad=undefined;
      const generation=++this.customVersion;this.profile=profile;
      if(!profile){this.context.failures.delete(this.user.userId);this.custom?.dispose();this.custom=null;this.gaussian?.dispose();this.gaussian=null;this.mesh?.dispose();this.mesh=null;}
      else if(isGaussianProfile(profile)){
        this.custom?.dispose();this.custom=null;this.mesh?.dispose();this.mesh=null;
        if(!this.gaussian){
          const visual=new GaussianAvatarVisual(this.context.gaussian,status=>{
            if(this.disposed||this.gaussian!==visual)return;
            this.refreshBodyVisibility();
            if(status.phase==='error')this.context.failures.add(this.user.userId);
            else this.context.failures.delete(this.user.userId);
          });
          this.gaussian=visual;this.root.add(visual.root);
        }
        void this.gaussian.setProfile(profile).catch(()=>{});
      }
      else if(isMeshProfile(profile)){
        this.custom?.dispose();this.custom=null;this.gaussian?.dispose();this.gaussian=null;
        try{
          if(!this.mesh){
            const visual=new MeshAvatarVisual(this.context.models,status=>{
              if(this.disposed||this.mesh!==visual)return;
              this.refreshBodyVisibility();
              if(status.phase==='error')this.context.failures.add(this.user.userId);
              else this.context.failures.delete(this.user.userId);
            },this.context.meshEnvironment());
            this.mesh=visual;this.root.add(visual.root);
          }
          void this.mesh.setProfile(profile).catch(()=>{});
        }catch{
          this.mesh?.dispose();this.mesh=null;this.context.failures.add(this.user.userId);
        }
      }
      else {
        this.gaussian?.dispose();this.gaussian=null;this.mesh?.dispose();this.mesh=null;
        const controller=new AbortController();this.customLoad=controller;
        void loadImagePair(this.context.client.customImage(profile.assetId,controller.signal),profile.back?this.context.client.customImage(profile.back.assetId,controller.signal):undefined).then(async([bitmap,back])=>{
        try{
          if(this.disposed||generation!==this.customVersion)return;
          const next=await CustomAvatarVisual.create(bitmap,profile,back,controller.signal);
          if(this.disposed||generation!==this.customVersion){next.dispose();return;}
          this.context.failures.delete(this.user.userId);this.custom?.dispose();this.custom=next;this.root.add(next.root);this.refreshBodyVisibility();
        }finally{bitmap.close();back?.close();}
      }).catch(()=>{
        if(this.disposed||generation!==this.customVersion)return;
        this.custom?.dispose();this.custom=null;this.refreshBodyVisibility();
        // Rendering remains usable; diagnostic code contains no path, URL or capability.
        this.context.failures.add(this.user.userId);console.warn('CUSTOM_AVATAR_UNAVAILABLE');
        });
      }
      this.refreshBodyVisibility();
    }
    this.nameplate.setName(user.displayName,this.context.state()?.studio.quality?.nameplates??DEFAULT_QUALITY.nameplates);
    const oldName=this.user.displayName;this.user=user;
    // Keep the Discord icon ready while a custom body loads or is unavailable.
    if(user.avatarUrl!==this.avatarUrl||user.iconAssetId!==this.iconAssetId){this.avatarUrl=user.avatarUrl;this.iconAssetId=user.iconAssetId;const version=++this.textureVersion;
      this.iconLoad?.abort();this.iconLoad=undefined;
      if(user.avatarUrl||user.iconAssetId){const controller=new AbortController();this.iconLoad=controller;void this.context.client.avatar(user.userId,controller.signal,user.iconAssetId).then(bitmap=>{
        if(this.disposed||version!==this.textureVersion){bitmap.close();return;}
        const texture=new THREE.Texture(bitmap);texture.needsUpdate=true;texture.colorSpace=THREE.SRGBColorSpace;
        this.replaceIcon(texture);
      }).catch(()=>{});}
      else this.replaceIcon(placeholder(user));
    }else if(!user.avatarUrl&&!user.iconAssetId&&oldName!==user.displayName)this.replaceIcon(placeholder(user));
  }
  private replaceIcon(texture:THREE.Texture):void{
    const previous=this.body.material.uniforms.map!.value as THREE.Texture;
    this.body.material.uniforms.map!.value=texture;previous.dispose();
    if(typeof ImageBitmap!=='undefined'&&previous.image instanceof ImageBitmap)previous.image.close();
  }
  render(seat:SeatTransform,dt:number,time:number,connected:boolean,anchor?:SeatTransform['faceAnchor']):void {
    if(connected&&this.user.presence!=='absent')this.mesh?.retry();
    const fallback=!!this.gaussian&&this.context.gaussian.renderFailed;
    if(fallback!==this.gaussianFallback){this.gaussianFallback=fallback;this.refreshBodyVisibility();}
    this.envelope.update(this.user,dt,time,connected);
    this.root.visible=this.plate.visible=this.opacity>.005;
    this.root.position.fromArray(anchor??desiredAvatarAnchor(seat,this.profile));
    // Follow the current shot immediately. Camera MOVE may interpolate its pose,
    // but avatars must not keep swivelling after a CUT.
    this.baseYaw=seat.baseYawRad;this.faceCamera(this.context.camera.position);
    this.body.material.uniforms.opacity!.value=this.opacity;
    const intensity=this.speechIntensity;
    this.outline.visible=this.body.visible&&intensity>.001;
    this.outline.material.uniforms.strength!.value=intensity;const glowScale=this.context.state()?.studio.post?.speechGlowScale??4;this.outline.material.uniforms.glowScale!.value=glowScale;this.custom?.update(this.opacity,intensity,this.context.state()?.studio.tableAnchor.position[1]??0,glowScale);
    this.gaussian?.update(this.opacity,intensity,glowScale);
    this.mesh?.update(this.opacity,intensity,glowScale);
    this.plate.position.fromArray(platePosition(seat));this.plate.rotation.y=seat.baseYawRad;
  }
  /** A linked GLB studio model takes over this participant's visible body.
   * Keep the nameplate, speech fade and stale logic intact. */
  setMeshBodyActive(active:boolean):void{
    if(active===this.externalMeshActive)return;
    this.externalMeshActive=active;this.refreshBodyVisibility();
  }
  private refreshBodyVisibility():void{
    const show=!this.externalMeshActive;
    this.body.visible=show&&!this.custom&&(this.gaussian?.status.phase!=='ready'||this.gaussianFallback)&&this.mesh?.status.phase!=='ready';
    this.outline.visible=this.body.visible&&this.glow>.001;
    if(this.custom)this.custom.root.visible=show;
    if(this.gaussian)this.gaussian.root.visible=show;
    if(this.mesh)this.mesh.root.visible=show;
  }
  faceCamera(position:THREE.Vector3):void{
    const fixed=this.profile&&(isGaussianProfile(this.profile)||isMeshProfile(this.profile)&&this.mesh?.status.phase==='ready');
    this.root.rotation.y=fixed?this.baseYaw:avatarFacingYaw(this.baseYaw,position.x-this.root.position.x,position.z-this.root.position.z);
  }
  dispose():void {
    if(this.disposed)return;
    this.disposed=true;this.customVersion++;this.textureVersion++;this.context.failures.delete(this.user.userId);
    this.customLoad?.abort();this.customLoad=undefined;this.iconLoad?.abort();this.iconLoad=undefined;
    this.custom?.dispose();this.custom=null;this.gaussian?.dispose();this.gaussian=null;this.mesh?.dispose();this.mesh=null;
    disposeObject(this.root);disposeObject(this.plate);
  }
}
