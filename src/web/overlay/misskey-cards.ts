import {StaticMisskeyAvatar,loadMisskeyAvatar,type MisskeyAvatarLoader} from '../shared/misskey-avatar.ts';
import * as THREE from 'three';
import {MISSKEY_MAX_TEXT_UNITS,type MisskeyCard,type MisskeyState} from '../../contracts/misskey.ts';
import {MISSKEY_CARD_DEPTH_SPACING,MISSKEY_CARD_WIDTH,misskeyCardFacing,misskeyCardPosition,type MisskeyCardPosition} from '../../geometry/misskey-card-layout.ts';
import {protectDisplayObject} from '../studio/exposure-renderer.ts';
import type {StudioScene} from '../../studio/manifest.ts';
import {buildStudioCardColliders,fitStudioCard,type StudioCardCollider} from '../../studio/card-collision.ts';

export const MISSKEY_TEXTURE_WIDTH=512;
const bodyLineHeight=27,cardFixedHeight=121;
export const MISSKEY_TEXTURE_MIN_HEIGHT=cardFixedHeight+bodyLineHeight;
/** Raster memory bound, not a second limit on displayed note content. */
export const MISSKEY_TEXTURE_MAX_HEIGHT=2048;
export const MISSKEY_TEXTURE_MAX_BYTES=MISSKEY_TEXTURE_WIDTH*MISSKEY_TEXTURE_MAX_HEIGHT*4;
const font='"Yu Gothic",Meiryo,"Noto Sans CJK JP",sans-serif';
const graphemes=new Intl.Segmenter('ja',{granularity:'grapheme'});
const ease=(n:number)=>{const t=Math.max(0,Math.min(1,n));return t*t*(3-2*t);};
/** Keep card centers outside the seated capsule when studio space is tight. */
const CARD_INNER_INSET=1.3;

export interface MisskeyCardStats {
  /** Live cards before per-camera near-side suppression and frustum culling. */
  visible:number;allocated:number;textures:number;textureBytes:number;textureUpdates:number;
}
interface CardSlot {
  mesh:THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;texture:THREE.CanvasTexture;context:CanvasRenderingContext2D;
  card:MisskeyCard|null;signature:string;position:MisskeyCardPosition;outward:number;baseOpacity:number;avatar:StaticMisskeyAvatar;bodyHeight:number;
}

function fitText(text:string,maxWidth:number,measure:(text:string)=>number):string {
  if(measure(text)<=maxWidth)return text;
  let value='';
  for(const {segment} of graphemes.segment(text)){
    if(measure(value+segment+'…')>maxWidth)break;
    value+=segment;
  }
  return value+'…';
}

/** Wrap the complete server-limited body. A separate line cap would silently
 * shorten a note even when it fits the operator's character setting. */
export function misskeyCardLines(text:string,measure:(text:string)=>number,maxWidth:number):string[] {
  if(!Number.isFinite(maxWidth)||maxWidth<=0||text.length>MISSKEY_MAX_TEXT_UNITS)throw new RangeError('MISSKEY_TEXT_LAYOUT_INVALID');
  const lines:string[]=[];let line='';
  for(const {segment} of graphemes.segment(text.replace(/\r\n?/g,'\n').trim())){
    if(segment==='\n'){
      lines.push(line);line='';
      continue;
    }
    if(line&&measure(line+segment)>maxWidth){
      // Prefer complete Latin words and avoid common Japanese line-head
      // punctuation. Long tokens still fall back to intact graphemes.
      const previous=line;let carry='';
      const word=/[ \t]([\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}'’_-]*)$/u.exec(line);
      if(word&&/^[\p{Script=Latin}\p{N}'’_-]$/u.test(segment)){
        carry=word[1]!;line=line.slice(0,line.length-carry.length).trimEnd();
      }else{
        const parts=[...graphemes.segment(line)].map(value=>value.segment),last=parts.at(-1)!;
        if(parts.length>1&&(/^[、。，．！？!?,.:;）)］\]｝}」』】〉》〕…]/u.test(segment)||/^[（(［\[｛{「『【〈《〔]$/u.test(last))){
          carry=parts.pop()!;line=parts.join('');
        }
      }
      if(!line||measure(carry+segment)>maxWidth){line=previous;carry='';}
      lines.push(line.trimEnd());line=carry;
      if(!line&&/^[ \t]$/u.test(segment))continue;
    }
    line+=segment;
  }
  if(line)lines.push(line);
  return lines;
}

function bodyLayout(context:CanvasRenderingContext2D,card:MisskeyCard):string[] {
  context.font=`700 22px ${font}`;
  return misskeyCardLines(card.text,value=>context.measureText(value).width,472);
}
const bodyHeight=(lineCount:number)=>cardFixedHeight+bodyLineHeight*Math.max(1,lineCount);
function cardTexture(canvas:HTMLCanvasElement):THREE.CanvasTexture {
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  texture.generateMipmaps=false;texture.minFilter=THREE.LinearFilter;texture.magFilter=THREE.LinearFilter;
  return texture;
}

/** One canvas texture per live slot, sized to its wrapped body. Transforms and
 * opacity animate; pixels only change with display content or the font. */
export class MisskeyCards {
  readonly root=new THREE.Group();
  private readonly geometry=new THREE.PlaneGeometry(1,1);
  private readonly slots=new Map<number,CardSlot>();
  private state:MisskeyState|null=null;
  private disposed=false;
  private fontRevision=0;
  private updates=0;
  private active=0;
  private dirty=false;
  private lastFrameTime:number|null=null;
  private readonly cameraPosition=new THREE.Vector3();
  private readonly localCameraPosition=new THREE.Vector3();
  private readonly worldPosition=new THREE.Vector3();
  private readonly worldScale=new THREE.Vector3();
  private readonly rootScale=new THREE.Vector3(1,1,1);
  private readonly worldRotation=new THREE.Quaternion();
  private readonly inverseRoot=new THREE.Matrix4();
  private readonly rootMatrix=new THREE.Matrix4();
  private readonly cardMatrix=new THREE.Matrix4();
  private readonly innerPosition=new THREE.Vector3();
  private readonly cardHalfAxes=[new THREE.Vector3(),new THREE.Vector3(),new THREE.Vector3()] as const;
  private collisionScene:StudioScene|null|undefined;
  private collisionLength=NaN;
  private collisionOffset=NaN;
  private colliders:StudioCardCollider[]=[];
  private rootInvertible=true;
  constructor(private readonly canvasFactory:()=>HTMLCanvasElement=()=>document.createElement('canvas'),private readonly avatarLoader:MisskeyAvatarLoader=loadMisskeyAvatar){
    this.root.name='Misskey public hashtag cards';this.root.visible=false;
    protectDisplayObject(this.root);
    if(typeof document!=='undefined'&&document.fonts){
      void document.fonts.ready.then(()=>{if(!this.disposed){this.fontRevision++;this.dirty=true;}});
    }
  }
  get stats():MisskeyCardStats {
    let textureBytes=0;
    for(const slot of this.slots.values()){
      const canvas=slot.texture.image as HTMLCanvasElement;textureBytes+=canvas.width*canvas.height*4;
    }
    return {visible:this.active,allocated:this.slots.size,textures:this.slots.size,textureBytes,textureUpdates:this.updates};
  }
  get readyAvatars():number {let count=0;for(const slot of this.slots.values())if(slot.mesh.visible&&slot.avatar.image)count++;return count;}
  setState(state:MisskeyState|null):void {
    if(this.disposed)return;
    this.state=state;this.dirty=true;
    const keys=new Map(state&&!state.paused&&state.status!=='disabled'?state.cards.map(card=>[card.slot,card.avatarKey] as const):[]);
    for(const [index,slot] of this.slots){
      if(!keys.has(index))this.release(index,slot);
      else if(slot.avatar.key!==keys.get(index))slot.avatar.clear();
    }
    if(!state||state.status==='disabled'||state.paused){
      this.root.visible=false;this.active=0;
      for(const slot of this.slots.values()){slot.mesh.visible=false;slot.card=null;}
    }
  }
  prepare(straightLength:number,offsetZ:number,connected:boolean,wallNow=Date.now(),frameNow=performance.now(),studio?:StudioScene|null):void {
    if(this.disposed)return;
    // Custom models do not move during table growth. Reuse their spatial index
    // throughout the animation; only the procedural set follows the desk.
    const collisionLength=studio?.broadcast?.enabled?straightLength:Number(!!studio&&straightLength>studio.tableEnvelope.maxStraightLength);
    const collisionOffset=studio?.broadcast?.enabled?offsetZ:0;
    if(studio!==this.collisionScene||collisionLength!==this.collisionLength||collisionOffset!==this.collisionOffset){
      this.collisionScene=studio;this.collisionLength=collisionLength;this.collisionOffset=collisionOffset;
      this.colliders=studio?buildStudioCardColliders(studio,straightLength,offsetZ):[];
    }
    // Motion uses the monotonic frame clock, independently of note expiry.
    // A resumed/throttled tab takes a bounded step instead of teleporting.
    const dt=Number.isFinite(frameNow)&&this.lastFrameTime!==null?THREE.MathUtils.clamp((frameNow-this.lastFrameTime)/1000,0,.1):0;
    if(Number.isFinite(frameNow))this.lastFrameTime=Math.max(this.lastFrameTime??frameNow,frameNow);
    const state=this.state;
    this.active=0;this.root.visible=false;
    for(const slot of this.slots.values())slot.mesh.visible=false;
    if(!state||!connected||state.status==='disabled'||state.paused||!Number.isFinite(wallNow)){
      for(const slot of this.slots.values())if(slot.avatar.key!==undefined){slot.avatar.clear();slot.signature='';}return;
    }
    const live:MisskeyCard[]=[];
    for(const card of state.cards){
      if(!Number.isSafeInteger(card.slot)||card.slot<0)continue;
      if(card.shownAt>wallNow||(card.expiresAt!==null&&card.expiresAt<=wallNow)){
        const retired=this.slots.get(card.slot);
        if(retired){
          if(card.expiresAt!==null&&card.expiresAt<=wallNow)this.release(card.slot,retired);
          else if(retired.avatar.key!==undefined){retired.avatar.clear();retired.signature='';}
        }
        continue;
      }
      live.push(card);
    }
    for(let index=0;index<live.length;index++){
      const card=live[index]!,rank=live.length-index-1;
      const slot=this.slots.get(card.slot)??this.allocate(card.slot,card);
      slot.avatar.set(card.avatarKey);
      if(this.dirty||slot.card!==card||!slot.signature){
        const signature=JSON.stringify([card.id,card.authorName,card.username,card.text,card.truncated,state.hashtag,this.fontRevision,card.avatarKey,!!slot.avatar.image]);
        if(slot.signature!==signature){this.draw(slot,card,state.hashtag);slot.signature=signature;}
      }
      // Storage slots are reused, but a new note starts at its own target.
      // Retained notes keep their current offset through bursts and snapshots.
      const target=rank*MISSKEY_CARD_DEPTH_SPACING;
      slot.outward=slot.card?.id===card.id?THREE.MathUtils.damp(slot.outward,target,5,dt):target;
      slot.card=card;
      slot.position=misskeyCardPosition(card.slot,straightLength,offsetZ);
      // Oldest first, newest last, even while positions are in transition.
      // All cards remain behind people in the transparent display layer.
      slot.mesh.renderOrder=-1-rank;
      const age=wallNow-card.shownAt;
      const fadeOut=card.expiresAt===null?1:ease((card.expiresAt-wallNow)/850);
      slot.baseOpacity=ease(age/420)*fadeOut;
      slot.mesh.material.opacity=slot.baseOpacity;
      const phase=card.slot*2.399963229728653,time=wallNow/1000;
      slot.mesh.position.set(slot.position.x-slot.position.inwardX*slot.outward,slot.position.y+Math.sin(time*.45+phase)*.035+(1-ease(age/420))*.08,slot.position.z-slot.position.inwardZ*slot.outward);
      const scale=.965+.035*ease(age/420);
      slot.mesh.scale.set(MISSKEY_CARD_WIDTH*scale,MISSKEY_CARD_WIDTH*slot.bodyHeight/MISSKEY_TEXTURE_WIDTH*scale,1);
      // Transparent sorting happens before onBeforeRender. Keep the centered
      // plane's translation and recency order current before rendering any view.
      slot.mesh.matrix.setPosition(slot.mesh.position);slot.mesh.matrixWorldNeedsUpdate=true;
      slot.mesh.visible=slot.baseOpacity>.001;this.active+=Number(slot.mesh.visible);
    }
    this.dirty=false;
    this.root.visible=this.active>0;
  }
  private allocate(index:number,card:MisskeyCard):CardSlot {
    const canvas=this.canvasFactory();canvas.width=MISSKEY_TEXTURE_WIDTH;
    const context=canvas.getContext('2d');if(!context)throw new Error('MISSKEY_CANVAS_UNAVAILABLE');
    const height=bodyHeight(bodyLayout(context,card).length);
    canvas.height=Math.min(height,MISSKEY_TEXTURE_MAX_HEIGHT);
    const texture=cardTexture(canvas);
    const material=new THREE.MeshBasicMaterial({map:texture,toneMapped:false,depthTest:true,depthWrite:false,transparent:true,side:THREE.FrontSide,fog:false});
    const mesh=new THREE.Mesh(this.geometry,material);mesh.name=`Misskey card slot ${index}`;mesh.visible=false;
    // Spark batches all Gaussian avatars into one scene-origin draw node, so
    // its transparent sort depth cannot represent each transformed person.
    // Cards form the background: draw before people, retaining opaque depth.
    mesh.renderOrder=-1;mesh.matrixAutoUpdate=false;
    // A prior view's orientation must not cull this view before its callback.
    // Each visible slot contributes one two-triangle, FrontSide draw.
    mesh.frustumCulled=false;
    const slot:CardSlot={mesh,texture,context,card:null,signature:'',position:misskeyCardPosition(index,0),outward:0,baseOpacity:0,bodyHeight:height,avatar:new StaticMisskeyAvatar(()=>{if(!this.disposed)this.dirty=true;},this.avatarLoader)};
    mesh.onBeforeRender=(_renderer,_scene,camera)=>{
      const matrix=this.root.matrixWorld;
      if(!this.rootMatrix.equals(matrix)){
        this.rootMatrix.copy(matrix);const determinant=matrix.determinant();this.rootInvertible=Number.isFinite(determinant)&&determinant!==0;
        this.inverseRoot.copy(matrix).invert();this.rootScale.setFromMatrixScale(matrix);
      }
      if(!this.rootInvertible){material.opacity=0;return;}
      this.cameraPosition.setFromMatrixPosition(camera.matrixWorld);
      this.localCameraPosition.copy(this.cameraPosition).applyMatrix4(this.inverseRoot);
      // Test against the fixed inner tangent. Retreat must not reveal a
      // near-side card merely because its center moved past the camera.
      material.opacity=slot.baseOpacity*misskeyCardFacing(slot.position,this.localCameraPosition.x,this.localCameraPosition.z);
      this.worldPosition.copy(mesh.position).applyMatrix4(matrix);
      // Screen-parallel geometry keeps text and card edges level, even at the
      // edge of a perspective view. A per-card lookAt would reintroduce tilt.
      // Include the actual camera's world roll so the card stays level on screen.
      camera.getWorldQuaternion(this.worldRotation);
      this.worldScale.copy(this.rootScale).multiply(mesh.scale);
      // Recompute from this camera, never from the previous SPLIT view. Keep
      // the inverse-parent product as a matrix: decompose loses the shear that
      // cancels non-uniform parent scale. r187 computes modelViewMatrix next.
      mesh.matrixWorld.compose(this.worldPosition,this.worldRotation,this.worldScale);
      if(this.colliders.length&&material.opacity>.001){
        // Use this view's complete, screen-parallel rectangle in table space.
        // Work from the authored center on every callback, including SPLIT;
        // never feed the previous view's fitted position back into the layout.
        this.cardMatrix.multiplyMatrices(this.inverseRoot,mesh.matrixWorld);
        for(let axis=0;axis<3;axis++)this.cardHalfAxes[axis]!.setFromMatrixColumn(this.cardMatrix,axis).multiplyScalar(axis===2?.005:.5);
        this.innerPosition.set(slot.position.x+slot.position.inwardX*CARD_INNER_INSET,mesh.position.y,slot.position.z+slot.position.inwardZ*CARD_INNER_INSET);
        const fitted=fitStudioCard({desired:mesh.position,inner:this.innerPosition,halfAxes:this.cardHalfAxes,colliders:this.colliders});
        if(fitted.visible){this.worldPosition.copy(fitted.position).applyMatrix4(matrix);mesh.matrixWorld.setPosition(this.worldPosition);}
        else material.opacity=0;
      }
      mesh.matrix.multiplyMatrices(this.inverseRoot,mesh.matrixWorld);mesh.matrixWorldNeedsUpdate=false;
    };
    protectDisplayObject(mesh);this.root.add(mesh);this.slots.set(index,slot);return slot;
  }
  private draw(slot:CardSlot,card:MisskeyCard,hashtag:string):void {
    const x=slot.context,c=slot.texture.image as HTMLCanvasElement;
    const lines=bodyLayout(x,card),height=bodyHeight(lines.length),rasterHeight=Math.min(height,MISSKEY_TEXTURE_MAX_HEIGHT);
    if(c.height!==rasterHeight){
      // r187 Texture dimensions cannot change after the first GPU upload.
      // Keep the mesh/material/canvas, replacing only a differently sized map.
      slot.texture.dispose();c.height=rasterHeight;
      slot.texture=cardTexture(c);slot.mesh.material.map=slot.texture;
    }
    slot.bodyHeight=height;
    x.clearRect(0,0,c.width,c.height);x.save();x.scale(1,c.height/height);
    x.textAlign='left';x.textBaseline='alphabetic';
    x.fillStyle='#fbfcf7';x.beginPath();x.roundRect(2,2,508,height-4,18);x.fill();
    x.strokeStyle='#bed8d6';x.lineWidth=1.5;x.stroke();
    x.fillStyle='#24b7b2';x.beginPath();x.roundRect(20,18,4,38,2);x.fill();
    x.fillStyle='#e2f1e9';x.beginPath();x.arc(51,37,20,0,Math.PI*2);x.fill();
    x.fillStyle='#1b6260';x.font=`900 23px ${font}`;x.textAlign='center';x.textBaseline='middle';
    const initial=graphemes.segment(card.authorName||card.username)[Symbol.iterator]().next().value?.segment??'?';
    if(slot.avatar.image){x.save();x.beginPath();x.arc(51,37,20,0,Math.PI*2);x.clip();x.drawImage(slot.avatar.image,31,17,40,40);x.restore();}
    else x.fillText(initial,51,38,33);
    x.textAlign='left';x.textBaseline='alphabetic';
    x.fillStyle='#203936';x.font=`900 20px ${font}`;
    x.fillText(fitText(card.authorName||card.username,410,value=>x.measureText(value).width),82,32);
    x.fillStyle='#687c7a';x.font=`700 14px ${font}`;
    x.fillText(fitText('@'+card.username,410,value=>x.measureText(value).width),82,53);
    x.fillStyle='#e3ebe4';x.fillRect(20,66,472,1);
    x.font=`700 22px ${font}`;x.fillStyle='#172f2c';
    // A pathological over-wide grapheme stays intact; Canvas2D can condense
    // that one line to the body width instead of replacing the rest with ….
    lines.forEach((line,i)=>x.fillText(line,20,92+i*bodyLineHeight,472));
    x.font=`800 14px ${font}`;
    const tag=fitText('#'+hashtag,280,value=>x.measureText(value).width),width=x.measureText(tag).width+20;
    x.fillStyle='#e9f1d8';x.beginPath();x.roundRect(20,height-34,width,23,9);x.fill();
    x.fillStyle='#45602b';x.fillText(tag,30,height-17);
    x.fillStyle='#899893';x.font=`800 11px ${font}`;x.textAlign='right';x.fillText('MISSKEY',490,height-17);x.restore();
    slot.texture.needsUpdate=true;this.updates++;
  }
  private release(index:number,slot:CardSlot):void {
    slot.avatar.clear();slot.mesh.onBeforeRender=()=>{};slot.mesh.material.dispose();slot.texture.dispose();
    const canvas=slot.texture.image as HTMLCanvasElement;canvas.width=canvas.height=0;slot.card=null;
    slot.mesh.removeFromParent();this.slots.delete(index);
  }
  dispose():void {
    if(this.disposed)return;
    this.disposed=true;this.state=null;this.active=0;this.root.visible=false;
    this.colliders=[];this.collisionScene=undefined;
    for(const [index,slot] of this.slots)this.release(index,slot);
    this.geometry.dispose();this.slots.clear();this.root.removeFromParent();this.root.clear();
  }
}
