import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {saveRenderState} from '../studio/render-state.ts';

/** One neutral PBR environment per viewer. Only avatar instance materials
 * borrow this texture; the studio scene and cached model sources never own it. */
export class MeshAvatarEnvironment {
  readonly texture:THREE.Texture;
  private readonly target:THREE.WebGLCubeRenderTarget;
  private closed=false;
  constructor(renderer:THREE.WebGLRenderer){
    const room=new RoomEnvironment(),generator=new THREE.PMREMGenerator(renderer);
    const restore=saveRenderState(renderer,room);
    const autoClearColor=renderer.autoClearColor,autoClearDepth=renderer.autoClearDepth,autoClearStencil=renderer.autoClearStencil;
    try{
      this.target=generator.fromScene(room);
      this.texture=this.target.texture;
      this.texture.name='ENTAKU mesh avatar environment';
    }finally{
      room.dispose();generator.dispose();
      renderer.autoClearColor=autoClearColor;renderer.autoClearDepth=autoClearDepth;renderer.autoClearStencil=autoClearStencil;
      restore();
    }
  }
  dispose():void{if(this.closed)return;this.closed=true;this.target.dispose();}
}
