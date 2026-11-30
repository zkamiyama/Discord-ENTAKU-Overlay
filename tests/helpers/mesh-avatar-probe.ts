import * as THREE from 'three';
import {defaultMeshProfile} from '../../src/assets/mesh-profile.ts';
import {MeshAvatarVisual,measureMeshBounds} from '../../src/web/mesh/avatar-visual.ts';
import {MeshAvatarEnvironment} from '../../src/web/mesh/environment.ts';
import {StudioClient} from '../../src/web/shared/client.ts';
import {loadStudioBundle} from '../../src/web/studio/loader.ts';
import {StudioModelRegistry} from '../../src/web/studio/model-registry.ts';
import {meshSpeechGlowForObject} from '../../src/web/studio/mesh-speech.ts';
import {retainMeshSpeechPass} from '../../src/web/studio/mesh-speech-runtime.ts';
import {renderSceneWithGaussians} from '../../src/web/studio/gaussian-layers.ts';

const canvas=document.querySelector('canvas')!;
const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false,preserveDrawingBuffer:true});
renderer.setSize(640,400,false);renderer.setClearColor(0x080a0e,1);
renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.AgXToneMapping;renderer.toneMappingExposure=1;
const camera=new THREE.PerspectiveCamera(35,640/400,.05,30);
camera.position.set(0,.1,4);camera.lookAt(0,.1,0);camera.layers.enable(1);camera.updateMatrixWorld(true);

function meshes(root:THREE.Object3D):THREE.Mesh[]{
  const result:THREE.Mesh[]=[];
  root.traverse(object=>{if(object instanceof THREE.Mesh)result.push(object);});
  return result;
}
function material(mesh:THREE.Mesh):THREE.MeshStandardMaterial {
  const value=mesh.material;
  if(!(value instanceof THREE.MeshStandardMaterial))throw Error('PROBE_PBR_MATERIAL_MISSING');
  return value;
}
function geometrySnapshot(root:THREE.Object3D){
  const bounds=new THREE.Box3().setFromObject(root,true);
  const skin=meshes(root).find(mesh=>mesh instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh;
  return {bounds:{min:bounds.min.toArray(),max:bounds.max.toArray()},
    skinVertex:skin.getVertexPosition(0,new THREE.Vector3()).applyMatrix4(skin.matrixWorld).toArray(),
    bindInverse:new THREE.Vector3().setFromMatrixPosition(skin.bindMatrixInverse).toArray()};
}
function pixel(point:THREE.Vector3):number[]{
  const projected=point.clone().project(camera),gl=renderer.getContext(),values=new Uint8Array(4*3*3);
  gl.readPixels(Math.round((projected.x+1)*320)-1,Math.round((projected.y+1)*200)-1,3,3,gl.RGBA,gl.UNSIGNED_BYTE,values);
  return [0,1,2,3].map(channel=>{
    let sum=0;for(let index=channel;index<values.length;index+=4)sum+=values[index]!;
    return Math.round(sum/9);
  });
}

async function exercise(bundleId:string){
  const scene=new THREE.Scene(),environment=new MeshAvatarEnvironment(renderer),client=new StudioClient();
  const releaseSpeech=retainMeshSpeechPass(renderer,scene);
  let loads=0,source:THREE.Group|undefined;
  const geometries=new Set<THREE.BufferGeometry>(),materials=new Set<THREE.Material>(),textures=new Set<THREE.Texture>(),images=new Set<ImageBitmap>();
  const released={geometry:0,material:0,texture:0};
  const registry=new StudioModelRegistry(async(id,signal)=>{
    loads++;source=await loadStudioBundle(client,renderer,id,signal);
    for(const mesh of meshes(source)){
      geometries.add(mesh.geometry);
      for(const value of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
        materials.add(value);
        for(const property of Object.values(value))if(property instanceof THREE.Texture)textures.add(property);
      }
    }
    for(const geometry of geometries)geometry.addEventListener('dispose',()=>released.geometry++);
    for(const value of materials)value.addEventListener('dispose',()=>released.material++);
    for(const texture of textures){
      texture.addEventListener('dispose',()=>released.texture++);
      if(typeof ImageBitmap!=='undefined'&&texture.image instanceof ImageBitmap)images.add(texture.image);
    }
    return source;
  });
  const left=new MeshAvatarVisual(registry,undefined,environment.texture),right=new MeshAvatarVisual(registry,undefined,environment.texture);
  try{
    const inspected=await registry.instantiate(bundleId,new AbortController().signal);
    const sourceGeometry=geometrySnapshot(source!),cloneBeforeMeasurement=geometrySnapshot(inspected.root);
    const bounds=measureMeshBounds(inspected.root),profile=defaultMeshProfile('100',bundleId,bounds);
    const cloneAfterMeasurement=geometrySnapshot(inspected.root);
    try{await Promise.all([left.setProfile(profile),right.setProfile({...profile,userId:'101'})]);}
    finally{inspected.dispose();}
    left.root.position.set(-.65,.75,0);right.root.position.set(.65,.75,0);scene.add(left.root,right.root);
    const leftMeshes=meshes(left.geometryRoot!),rightMeshes=meshes(right.geometryRoot!);
    const torso=leftMeshes.find(mesh=>material(mesh).name==='Red metal')!,head=leftMeshes.find(mesh=>mesh instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh;
    const otherTorso=rightMeshes.find(mesh=>material(mesh).name==='Red metal')!,otherHead=rightMeshes.find(mesh=>mesh instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh;
    if(!torso||!head||!otherTorso||!otherHead)throw Error('PROBE_FIXTURE_COMPONENT_MISSING');
    const pbr=material(torso),skin=material(head),sourceTorso=meshes(source!).find(mesh=>material(mesh).name==='Red metal')!;
    const authored=left.geometryRoot!.children[0]!,sourceAuthored=source!.children[0]!;
    const initialMorph=torso.morphTargetInfluences?.[0];
    const morphed=torso.getVertexPosition(0,new THREE.Vector3());
    torso.morphTargetInfluences![0]=0;
    const base=torso.getVertexPosition(0,new THREE.Vector3());torso.morphTargetInfluences![0]=initialMorph!;
    const details={
      loads,meshes:leftMeshes.length,bounds,inspection:{source:sourceGeometry,before:cloneBeforeMeasurement,after:cloneAfterMeasurement},
      pbr:{standard:pbr instanceof THREE.MeshStandardMaterial,color:pbr.color.toArray(),metalness:pbr.metalness,roughness:pbr.roughness,
        baseColorSpace:pbr.map?.colorSpace,emissiveColorSpace:pbr.emissiveMap?.colorSpace,normalColorSpace:pbr.normalMap?.colorSpace,
        roughnessColorSpace:pbr.roughnessMap?.colorSpace,metalnessColorSpace:pbr.metalnessMap?.colorSpace,occlusionColorSpace:pbr.aoMap?.colorSpace,
        maps:[pbr.map,pbr.metalnessMap,pbr.roughnessMap,pbr.normalMap,pbr.aoMap,pbr.emissiveMap].every(Boolean),
        sharedOrm:pbr.metalnessMap===pbr.roughnessMap,aoIntensity:pbr.aoMapIntensity,side:pbr.side,envMap:pbr.envMap===environment.texture,sourceEnvironment:material(sourceTorso).envMap===null},
      skin:{type:head instanceof THREE.SkinnedMesh,bones:head.skeleton.bones.length,independentBones:head.skeleton.bones[0]!==otherHead.skeleton.bones[0],alphaTest:skin.alphaTest},
      morph:{weight:initialMorph,delta:morphed.sub(base).toArray()},
      authored:{translation:authored.position.toArray(),unchanged:authored.matrix.equals(sourceAuthored.matrix)},
      shared:{geometry:torso.geometry===otherTorso.geometry,texture:pbr.map===material(otherTorso).map,independentMaterial:pbr!==material(otherTorso),references:registry.diagnostics()[0]?.references},
    };
    const draw=()=>{scene.updateMatrixWorld(true);renderer.setRenderTarget(null);renderSceneWithGaussians(renderer,scene,camera);};
    left.update(1,0);right.update(1,0);draw();
    const center=new THREE.Box3().setFromObject(torso,true).getCenter(new THREE.Vector3()),otherCenter=new THREE.Box3().setFromObject(otherTorso,true).getCenter(new THREE.Vector3());
    const lit=pixel(center),otherLit=pixel(otherCenter);
    pbr.envMap=null;pbr.needsUpdate=true;draw();const unlitMetal=pixel(center);
    pbr.envMap=environment.texture;pbr.needsUpdate=true;draw();
    left.update(.35,0);draw();
    const faded={left:pbr.opacity,right:material(otherTorso).opacity,source:material(sourceTorso).opacity,pixel:pixel(center),otherPixel:pixel(otherCenter)};
    // Compile the native skin/morph mask and screen halo as part of this check.
    left.update(1,1);right.update(1,0);draw();
    const halo={left:meshSpeechGlowForObject(left.geometryRoot!)?.active??false,right:meshSpeechGlowForObject(right.geometryRoot!)?.active??false};
    left.dispose();draw();
    const afterLeft={released:{...released},references:registry.diagnostics()[0]?.references,otherPixel:pixel(otherCenter)};
    right.dispose();registry.dispose();draw();
    const afterRight={released:{...released},entries:registry.size,geometryExpected:geometries.size,textureExpected:textures.size,materialExpected:materials.size,
      imageCount:images.size,imagesClosed:[...images].every(image=>image.width===0&&image.height===0),textures:renderer.info.memory.textures};
    environment.dispose();draw();
    const afterEnvironment={textures:renderer.info.memory.textures,glError:renderer.getContext().getError()};
    return {details,lit,otherLit,unlitMetal,faded,halo,afterLeft,afterRight,afterEnvironment};
  }finally{
    left.dispose();right.dispose();registry.dispose();releaseSpeech();environment.dispose();client.disconnect();renderer.renderLists.dispose();
  }
}
(window as unknown as {meshAvatarProbe:{exercise:typeof exercise}}).meshAvatarProbe={exercise};
