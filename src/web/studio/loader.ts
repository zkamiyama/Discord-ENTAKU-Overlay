import {inspectGltfEntry} from '../../studio/gltf.ts';
import {prepareStudioMaterials} from './studio-materials.ts';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { StudioBundle } from '../../studio/store.ts';
import type { StudioClient } from '../shared/client.ts';
import {runWithDeadline} from '../shared/request.ts';
import { disposeObject } from './dispose.ts';
export { disposeObject } from './dispose.ts';
/** GLTFLoader requests preload before compressed buffers arrive. Three's eager
 * preload starts a promise with no returned error channel. Let native decoding
 * initialize its codec on demand, when the decode promise owns cancellation. */
class DeferredDracoLoader extends DRACOLoader {
  override preload():this{return this;}
}
/** KTX transcode errors use load's error callback, without manager.itemError.
 * GLTFLoader tolerates missing textures, so retain that failure for validation. */
class CheckedKTX2Loader extends KTX2Loader {
  constructor(manager:THREE.LoadingManager,private readonly reportFailure:()=>void){super(manager);}
  override load(url:string,onLoad:(texture:THREE.CompressedTexture)=>void,onProgress?:(event:ProgressEvent)=>void,onError?:(error:unknown)=>void):void{
    try{super.load(url,onLoad,onProgress,error=>{this.reportFailure();onError?.(error);});}
    catch(error){this.reportFailure();throw error;}
  }
}
export async function loadStudioBundle(client:StudioClient,renderer:THREE.WebGLRenderer|undefined,id:string,signal?:AbortSignal,decodeTimeoutMs=120000):Promise<THREE.Group>{
  signal?.throwIfAborted();
  const bundle=await client.localJson<StudioBundle>('/api/studio/bundles/'+id,{signal});
  signal?.throwIfAborted();
  const manager=new THREE.LoadingManager(),urls=new Map<string,string>();
  const root=new URL(`/__studio/${id}/`,location.origin).href;
  let failed=false;
  manager.onError=()=>{failed=true;};
  // Fixed codec libraries are not model references and must not pass through
  // the model's content-addressed URL mapping/restriction below.
  const decoderManager=new THREE.LoadingManager();
  decoderManager.onError=()=>{failed=true;};
  const draco=new DeferredDracoLoader(decoderManager).setDecoderPath('/static/decoders/draco/').setWorkerLimit(2);
  const ktx=renderer?new CheckedKTX2Loader(decoderManager,()=>{failed=true;}).setTranscoderPath('/static/decoders/basis/').setWorkerLimit(2).detectSupport(renderer):undefined;
  let decodeSignal:AbortSignal|undefined;
  const abortDecode=()=>{manager.abort();decoderManager.abort();};
  let needsGpu=false;
  let model:THREE.Group|undefined;
  try {
    // Bounded parallel fetch. No remote URLs are fetched on behalf of imported documents.
    let index=0;
    const transfers=await Promise.allSettled(Array.from({length:Math.min(4,bundle.files.length)},async()=>{
      while(index<bundle.files.length){
        signal?.throwIfAborted();
        const file=bundle.files[index++]!;
        const blob=await client.localBlob(`/api/studio/bundles/${id}/file?path=${encodeURIComponent(file.path)}`,{signal});
        if(!renderer&&file.path===bundle.entry){
          const document=inspectGltfEntry(new Uint8Array(await blob.arrayBuffer()),bundle.entry).json;
          needsGpu=[...(Array.isArray(document.extensionsUsed)?document.extensionsUsed:[]),...(Array.isArray(document.extensionsRequired)?document.extensionsRequired:[])].includes('KHR_texture_basisu');
        }
        urls.set(file.path,URL.createObjectURL(blob));
      }
    }));
    const failure=transfers.find(result=>result.status==='rejected');if(failure?.status==='rejected')throw failure.reason;
    signal?.throwIfAborted();
    if(needsGpu)throw new Error('STUDIO_GPU_VALIDATION_REQUIRED');
    manager.setURLModifier(url=>{
      decodeSignal?.throwIfAborted();
      if(url.startsWith('data:')||url.startsWith('blob:'))return url; // GLTFLoader creates blobs for GLB-embedded images.
      try{
        const normalized=new URL(url,root);
        if(!normalized.href.startsWith(root)||normalized.search||normalized.hash)throw new Error('STUDIO_RESOURCE_REJECTED');
        const path=decodeURIComponent(normalized.pathname.slice(new URL(root).pathname.length));
        const mapped=urls.get(path);if(!mapped)throw new Error('STUDIO_DEPENDENCY_MISSING');return mapped;
      }catch(error){failed=true;throw error;}
    });
    const codecs=new Set([
      '/static/decoders/draco/draco_decoder.js','/static/decoders/draco/draco_wasm_wrapper.js','/static/decoders/draco/draco_decoder.wasm',
      '/static/decoders/basis/basis_transcoder.js','/static/decoders/basis/basis_transcoder.wasm',
    ].map(path=>new URL(path,location.origin).href));
    decoderManager.setURLModifier(url=>{
      decodeSignal?.throwIfAborted();
      const normalized=new URL(url,root).href;
      // KTX2Loader uses this manager for model textures AND fixed codec files.
      // Keep external .ktx2 sources inside the same model reference policy.
      return codecs.has(normalized)?normalized:manager.resolveURL(url);
    });
    const loader=new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
    if(ktx)loader.setKTX2Loader(ktx);
    const path=bundle.entry.split('/').map(encodeURIComponent).join('/');
    // LoadingManager.abort stops supported fetches; decoder.dispose terminates
    // workers but does not settle their outstanding promises. Bound that wait
    // separately, and own any native scene that completes after cancellation.
    const gltf=await runWithDeadline(owned=>{
      decodeSignal=owned;owned.addEventListener('abort',abortDecode,{once:true});
      return loader.loadAsync(root+path);
    },decodeTimeoutMs,signal,late=>{
      const retired=new THREE.Group();retired.add(...new Set([late.scene,...late.scenes]));disposeObject(retired);
    });model=gltf.scene;
    signal?.throwIfAborted();
    if(failed)throw new Error('STUDIO_TEXTURE_LOAD_FAILED');
    let meshes=0,triangles=0;
    model.traverse(o=>{if(o instanceof THREE.Mesh){meshes++;triangles+=(o.geometry.index?.count??o.geometry.getAttribute('position')?.count??0)/3*(o instanceof THREE.InstancedMesh?o.count:1);}});
    if(meshes>5000||triangles>5_000_000)throw new Error('STUDIO_GEOMETRY_LIMIT');
    prepareStudioMaterials(model);
    model.updateMatrixWorld(true);
    const box=new THREE.Box3().setFromObject(model);
    if(!box.isEmpty()&&![...box.min.toArray(),...box.max.toArray()].every(Number.isFinite))throw new Error('STUDIO_GEOMETRY_INVALID');
    return model;
  }catch(e){if(model)disposeObject(model);throw e;}
  finally {decodeSignal?.removeEventListener('abort',abortDecode);for(const url of urls.values())URL.revokeObjectURL(url);draco.dispose();ktx?.dispose();}
}
