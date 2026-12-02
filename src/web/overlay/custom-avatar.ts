import * as THREE from 'three';
import { protectDisplayObject } from '../studio/exposure-renderer.ts';
import { avatarBounds,backProfile,type ImageAvatarProfile } from '../../assets/avatar-profile.ts';
import {IMAGE_ALPHA_CUTOFF as ALPHA_CUTOFF,IMAGE_ALPHA_THRESHOLD} from '../../assets/image.ts';
import { alphaField } from './alpha-field-client.ts';
import { registerSpeechBody } from '../studio/speech-body-coverage.ts';
import { SPEECH_GLOW_LAYER } from '../studio/speech-layers.ts';
const vertexShader=`varying vec2 vUv;varying float vWorldY;
void main(){vUv=uv;vWorldY=(modelMatrix*vec4(position,1.)).y;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
export class CustomAvatarVisual {
  readonly root=new THREE.Group();
  private cards:Array<{geometry:THREE.PlaneGeometry;image:THREE.CanvasTexture;distance:THREE.DataTexture;body:THREE.ShaderMaterial;glow:THREE.ShaderMaterial}>=[];
  private constructor(readonly profile:ImageAvatarProfile){protectDisplayObject(this.root);}
  static async create(bitmap:ImageBitmap,profile:ImageAvatarProfile,back?:ImageBitmap,signal?:AbortSignal):Promise<CustomAvatarVisual>{
    signal?.throwIfAborted();
    const visual=new CustomAvatarVisual(profile);
    try{
      await visual.card(bitmap,profile,profile.back?'front':'double',signal);
      const b=backProfile(profile);
      if(b){if(!back)throw new Error('BACK_IMAGE_REQUIRED');await visual.card(back,b,'back',signal);}
      return visual;
    }catch(e){visual.dispose();throw e;}
  }
  private async card(bitmap:ImageBitmap,profile:ImageAvatarProfile,side:'front'|'back'|'double',signal?:AbortSignal):Promise<void>{
    signal?.throwIfAborted();
    if(bitmap.width!==profile.image.width||bitmap.height!==profile.image.height)throw new Error('IMAGE_DIMENSIONS_MISMATCH');
    const ratio=Math.min(1,1024/Math.max(bitmap.width,bitmap.height));
    const width=Math.max(1,Math.round(bitmap.width*ratio)),height=Math.max(1,Math.round(bitmap.height*ratio)),pad=96;
    const canvas=document.createElement('canvas');canvas.width=width+2*pad;canvas.height=height+2*pad;
    const context=canvas.getContext('2d',{willReadFrequently:true})!;context.drawImage(bitmap,pad,pad,width,height);
    const rgba=context.getImageData(0,0,canvas.width,canvas.height).data,alpha=new Uint8Array(canvas.width*canvas.height);
    for(let i=0;i<alpha.length;i++)alpha[i]=rgba[i*4+3]!;
    if(!alpha.some(v=>v>=IMAGE_ALPHA_THRESHOLD)){
      canvas.width=canvas.height=0;
      if(side==='back')return;
      throw new Error('EMPTY_AVATAR_IMAGE');
    }
    const field=await alphaField(alpha,canvas.width,canvas.height,64,signal);
    signal?.throwIfAborted();
    const image=new THREE.CanvasTexture(canvas);image.colorSpace=THREE.SRGBColorSpace;
    const distance=new THREE.DataTexture(field.data,field.width,field.height,THREE.RedFormat);
    distance.flipY=true;distance.minFilter=distance.magFilter=THREE.LinearFilter;distance.generateMipmaps=false;distance.needsUpdate=true;
    const b=avatarBounds(profile),sx=(b.right-b.left)/width,sy=(b.top-b.bottom)/height;
    const geometry=new THREE.PlaneGeometry(canvas.width*sx,canvas.height*sy);
    geometry.translate((b.left+b.right)/2*(side==='back'?-1:1),(b.top+b.bottom)/2,0);
    const materialSide=side==='back'?THREE.BackSide:side==='front'?THREE.FrontSide:THREE.DoubleSide;
    const body=new THREE.ShaderMaterial({
      uniforms:{map:{value:image},opacity:{value:1},mirror:{value:side==='back'?1:0},floorY:{value:0}},vertexShader,
      fragmentShader:`uniform sampler2D map;uniform float opacity;uniform float mirror;uniform float floorY;varying vec2 vUv;varying float vWorldY;
      void main(){vec2 uv=vUv;if(mirror>.5)uv.x=1.-uv.x;vec4 c=texture2D(map,uv);if(c.a<${ALPHA_CUTOFF}||vWorldY<floorY)discard;
      c.rgb*=mirror>.5?.55:(gl_FrontFacing?1.:.35);gl_FragColor=vec4(c.rgb,c.a*opacity);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,transparent:true,depthWrite:true,depthTest:true,side:materialSide,
    });
    // The body owns every source-alpha pixel it can draw, even while fading.
    // Its exact mask, rather than transparent-object sorting or the approximate
    // distance field, keeps the glow out of the image in either draw order.
    const glow=new THREE.ShaderMaterial({
      uniforms:{map:{value:image},field:{value:distance},strength:{value:0},glowScale:{value:4},spread:{value:field.spread},resolution:{value:new THREE.Vector2(field.width,field.height)},mirror:{value:side==='back'?1:0},floorY:{value:0}},vertexShader,
      fragmentShader:`uniform sampler2D map;uniform sampler2D field;uniform float strength;uniform float glowScale;uniform float spread;uniform vec2 resolution;uniform float mirror;uniform float floorY;varying vec2 vUv;varying float vWorldY;
      void main(){vec2 uv=vUv;if(mirror>.5)uv.x=1.-uv.x;float coverage=texture2D(map,uv).a;if(coverage>=${ALPHA_CUTOFF}||vWorldY<floorY)discard;
      float exterior=1.-smoothstep(0.,${ALPHA_CUTOFF},coverage);
      float value=texture2D(field,uv).r;if(value>=.999)discard;float d=(value-.5)*2.*spread;
      float texelsPerPixel=max(length(dFdx(uv)*resolution),length(dFdy(uv)*resolution));float pixelDistance=d/max(texelsPerPixel,.02)/glowScale;
      if(pixelDistance < 0. || pixelDistance > 14.)discard;
      float core=1.-smoothstep(1.,2.5,abs(pixelDistance));float soft=exp(-pow(max(0.,pixelDistance-1.5),2.)/18.)*.32;
      gl_FragColor=vec4(vec3(.20,.95,.35),max(core,soft)*strength*exterior*(mirror>.5?.55:(gl_FrontFacing?1.:.55)));
      #include <colorspace_fragment>
      }`,transparent:true,depthWrite:false,depthTest:true,side:materialSide,toneMapped:false,
    });
    this.cards.push({geometry,image,distance,body,glow});const bodyMesh=new THREE.Mesh(geometry,body),glowMesh=new THREE.Mesh(geometry,glow);registerSpeechBody(bodyMesh);glowMesh.renderOrder=1;
    protectDisplayObject(bodyMesh);protectDisplayObject(glowMesh);glowMesh.layers.set(SPEECH_GLOW_LAYER);this.root.add(bodyMesh,glowMesh);
  }
  update(opacity:number,strength:number,floorY=0,glowScale=4):void{
    for(const c of this.cards){c.body.uniforms.opacity!.value=opacity;c.glow.uniforms.strength!.value=strength;c.glow.uniforms.glowScale!.value=glowScale;c.body.uniforms.floorY!.value=c.glow.uniforms.floorY!.value=floorY;}
  }
  dispose():void{this.root.removeFromParent();for(const c of this.cards){c.geometry.dispose();c.image.dispose();c.distance.dispose();c.body.dispose();c.glow.dispose();}this.cards=[];this.root.clear();}
}
