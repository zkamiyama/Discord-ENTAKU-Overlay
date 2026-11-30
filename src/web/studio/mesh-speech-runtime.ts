import * as THREE from 'three';
import {RetryBudget} from '../shared/retry-budget.ts';
import {installDisplayRenderHook} from './gaussian-layers.ts';
import {MeshSpeechPass} from './mesh-speech-pass.ts';
import {meshSpeechRevision} from './mesh-speech.ts';

interface Entry {users:number;pass?:MeshSpeechPass;release:()=>void;recovery:RetryBudget}
const scenes=new WeakMap<THREE.Scene,Map<THREE.WebGLRenderer,Entry>>();

/** Single and split QualityRenderers share one bounded set of view-sized halo
 * targets. The last pipeline owner releases the hook and every GPU resource. */
export function retainMeshSpeechPass(renderer:THREE.WebGLRenderer,scene:THREE.Scene):()=>void {
 let renderers=scenes.get(scene);
 if(!renderers){renderers=new Map();scenes.set(scene,renderers);}
 let entry=renderers.get(renderer);
 if(!entry){
  entry={users:0,release:()=>{},recovery:new RetryBudget()};
  const owned=entry;
  owned.release=installDisplayRenderHook(scene,renderer,(camera,draw)=>{
   if(owned.recovery.canAttempt(scene.uuid+'|'+meshSpeechRevision())){
    try{
     owned.pass??=new MeshSpeechPass();
     owned.pass.prepare(renderer,scene,camera);owned.recovery.succeeded();
    }catch(error){
     owned.pass?.dispose();owned.pass=undefined;owned.recovery.failed();
     console.warn('MESH_SPEECH_RENDER_FAILED',error instanceof Error?error.name:'Unknown');
    }
   }
   try{draw();}finally{owned.pass?.hide();}
  });
  renderers.set(renderer,owned);
 }
 const owned=entry;owned.users++;
 let released=false;
 return ()=>{
  if(released)return;released=true;
  if(--owned.users)return;
  owned.release();owned.pass?.dispose();owned.pass=undefined;renderers.delete(renderer);
  if(!renderers.size)scenes.delete(scene);
 };
}
