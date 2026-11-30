import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {MeshSpeechGlow,MESH_SPEECH_MASK_LAYER,meshSpeechGlowForObject,meshSpeechRevision} from '../../src/web/studio/mesh-speech.ts';
import {MeshSpeechPass} from '../../src/web/studio/mesh-speech-pass.ts';

function model(){
 const group=new THREE.Group(),geometry=new THREE.BoxGeometry(.7,1.7,.3);
 const material=new THREE.MeshStandardMaterial({color:0x5566aa,roughness:.7});
 const body:THREE.Mesh=new THREE.Mesh(geometry,material);group.add(body);
 return {group,geometry,material,body};
}
function camera(){
 const camera=new THREE.PerspectiveCamera(40,1,.1,100);
 camera.position.set(0,0,5);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);return camera;
}
test('mesh speech owns no extra geometry and restores source fade after disposal',()=>{
 const {group,geometry,material,body}=model(),before=meshSpeechRevision();
 const glow=new MeshSpeechGlow(group,'12345');
 expect(meshSpeechGlowForObject(group)).toBe(glow);expect(meshSpeechRevision()).toBe(before+1);
 expect(glow.meshCount).toBe(1);expect(body.children).toHaveLength(0);
 glow.setSpeech(.8,4);glow.setPresence(.45);
 expect(glow.active).toBe(true);expect(material.opacity).toBeCloseTo(.45);expect(material.transparent).toBe(true);expect(material.depthWrite).toBe(false);
 const lease=glow.prepareMask(camera(),720),mask=body.material as THREE.MeshBasicMaterial;
 expect(lease.radius).toBeGreaterThan(0);expect(mask).toBeInstanceOf(THREE.MeshBasicMaterial);
 expect(body.geometry).toBe(geometry);expect(body.children).toHaveLength(0);expect(body.layers.mask).toBe(1<<MESH_SPEECH_MASK_LAYER);
 expect(mask.depthWrite).toBe(true);expect(mask.opacity).toBeCloseTo(.45);expect(mask.toneMapped).toBe(false);
 lease.restore();lease.restore();expect(body.material).toBe(material);expect(body.layers.mask).toBe(1);
 let geometryDisposed=0,maskDisposed=0;geometry.addEventListener('dispose',()=>geometryDisposed++);mask.addEventListener('dispose',()=>maskDisposed++);
 glow.dispose();glow.dispose();
 expect(maskDisposed).toBe(1);expect(geometryDisposed).toBe(0);expect(body.children).toHaveLength(0);
 expect(material.opacity).toBe(1);expect(material.transparent).toBe(false);expect(material.depthWrite).toBe(true);
 expect(meshSpeechGlowForObject(group)).toBeUndefined();expect(meshSpeechRevision()).toBe(before+2);
 geometry.dispose();material.dispose();
});
test('screen radius follows distance, FOV, resolution and glow setting',()=>{
 const {group,geometry,material}=model(),glow=new MeshSpeechGlow(group,'100'),view=camera();
 group.updateMatrixWorld(true);glow.setSpeech(1,4);
 const near=glow.screenRadius(view,720);expect(near).toBeGreaterThan(10);
 view.position.z=10;view.updateMatrixWorld(true);
 const far=glow.screenRadius(view,720);expect(far).toBeLessThan(near*.7);
 view.position.z=5;view.updateMatrixWorld(true);view.fov=70;view.updateProjectionMatrix();expect(glow.screenRadius(view,720)).toBeLessThan(near*.8);
 const wide=glow.screenRadius(view,720);glow.setSpeech(1,2);expect(glow.screenRadius(view,720)).toBeCloseTo(wide*.5);
 expect(glow.screenRadius(view,360)).toBeLessThan(wide*.35);
 glow.dispose();geometry.dispose();material.dispose();
});
test('native skin, morph and instance objects keep their geometry and animation arrays during masks',()=>{
 const group=new THREE.Group(),geometry=new THREE.BoxGeometry(.4,.8,.2),material=new THREE.MeshBasicMaterial();
 const skinIndex=new Uint16Array(geometry.getAttribute('position')!.count*4),skinWeight=new Float32Array(skinIndex.length);
 for(let i=0;i<skinWeight.length;i+=4)skinWeight[i]=1;
 geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(skinIndex,4));geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(skinWeight,4));
 const bone=new THREE.Bone(),skin=new THREE.SkinnedMesh(geometry,material);skin.add(bone);skin.bind(new THREE.Skeleton([bone]));group.add(skin);
 const influences=[.4];skin.morphTargetInfluences=influences;
 const instance=new THREE.InstancedMesh(geometry,material,2);instance.position.x=1;group.add(instance);
 const matrices=instance.instanceMatrix,skeleton=skin.skeleton,glow=new MeshSpeechGlow(group,'100');
 glow.setSpeech(1);const lease=glow.prepareMask(camera(),720);
 expect(glow.meshCount).toBe(2);expect(group.children).toEqual([skin,instance]);expect(skin.children).toEqual([bone]);expect(instance.children).toHaveLength(0);
 expect(skin.skeleton).toBe(skeleton);expect(skin.morphTargetInfluences).toBe(influences);expect(instance.instanceMatrix).toBe(matrices);expect(instance.count).toBe(2);
 expect(skin.geometry).toBe(geometry);expect(instance.geometry).toBe(geometry);
 lease.restore();expect(skin.material).toBe(material);expect(instance.material).toBe(material);
 glow.dispose();skin.skeleton.dispose();geometry.dispose();material.dispose();
});
test('group material alpha maps, sides and clipping remain independent; silent meshes still provide coverage',()=>{
 const {group,geometry,material,body}=model(),map=new THREE.Texture(),alpha=new THREE.Texture();
 const second=new THREE.MeshStandardMaterial({map,alphaMap:alpha,alphaTest:.35,transparent:true,opacity:.4,side:THREE.DoubleSide,vertexColors:true});
 second.clippingPlanes=[new THREE.Plane(new THREE.Vector3(0,1,0),0)];
 const sources=[material,second];body.material=sources;
 const glow=new MeshSpeechGlow(group,'100'),view=camera();
 const lease=glow.prepareMask(view,720),masks=body.material as THREE.MeshBasicMaterial[];
 expect(lease.radius).toBe(0);expect(masks).toHaveLength(2);expect(masks[0]).not.toBe(masks[1]);
 expect(masks[0]!.map).toBeNull();expect(masks[1]!.map).toBe(map);expect(masks[1]!.alphaMap).toBe(alpha);expect(masks[1]!.alphaTest).toBe(.35);
 expect(masks[1]!.opacity).toBe(.4);expect(masks[1]!.side).toBe(THREE.DoubleSide);expect(masks[1]!.vertexColors).toBe(true);expect(masks[1]!.clippingPlanes).toBe(second.clippingPlanes);
 lease.restore();expect(body.material).toBe(sources);
 glow.setSpeech(1);const next=glow.prepareMask(view,720);expect((body.material as THREE.MeshBasicMaterial[])[1]).toBe(masks[1]);expect(next.radius).toBeGreaterThan(0);next.restore();
 glow.dispose();geometry.dispose();material.dispose();second.dispose();map.dispose();alpha.dispose();
});
test('hidden children and normal-less source geometry stay untouched',()=>{
 const {group,geometry,material,body}=model();geometry.deleteAttribute('normal');
 const glow=new MeshSpeechGlow(group,'100'),view=camera();glow.setSpeech(1);
 const lease=glow.prepareMask(view,720);expect(body.geometry).toBe(geometry);expect(geometry.getAttribute('normal')).toBeUndefined();lease.restore();
 body.visible=false;expect(glow.visibleMeshCount).toBe(0);const hidden=glow.prepareMask(view,720);expect(hidden.radius).toBe(0);expect(body.material).toBe(material);hidden.restore();
 glow.dispose();expect(geometry.getAttribute('normal')).toBeUndefined();geometry.dispose();material.dispose();
});
test('invalid model assignment or duplicate owner is rejected without touching native objects',()=>{
 const {group,geometry,material}=model();
 expect(()=>new MeshSpeechGlow(group,'not-a-user')).toThrow('MESH_SPEAKER_ID_INVALID');
 expect(()=>new MeshSpeechGlow(new THREE.Group(),'100')).toThrow('MESH_SPEECH_BOUNDS_INVALID');
 const glow=new MeshSpeechGlow(group,'100');expect(()=>new MeshSpeechGlow(group,'101')).toThrow('MESH_SPEECH_ALREADY_OWNED');
 glow.dispose();geometry.dispose();material.dispose();
});
test('failed screen-mask rendering restores native material, object layers and renderer state',()=>{
 const {group,body,geometry,material}=model(),scene=new THREE.Scene(),view=camera(),pass=new MeshSpeechPass();scene.add(group);
 const glow=new MeshSpeechGlow(group,'100');glow.setSpeech(1);view.layers.enable(1);
 scene.background=new THREE.Color(0x123456);const background=scene.background,originalLayers=view.layers.mask;
 let target:THREE.WebGLRenderTarget|null=null,alpha=.4,scissorTest=true;
 const viewport=new THREE.Vector4(1,2,300,200),scissor=new THREE.Vector4(5,6,100,90),color=new THREE.Color(.1,.2,.3);
 const renderer={autoClear:true,outputColorSpace:THREE.SRGBColorSpace,shadowMap:{autoUpdate:true},
  getRenderTarget:()=>target,getActiveCubeFace:()=>0,getActiveMipmapLevel:()=>0,getDrawingBufferSize:(v:THREE.Vector2)=>v.set(400,300),
  getViewport:(v:THREE.Vector4)=>v.copy(viewport),getScissor:(v:THREE.Vector4)=>v.copy(scissor),getScissorTest:()=>scissorTest,
  getClearColor:(v:THREE.Color)=>v.copy(color),getClearAlpha:()=>alpha,setRenderTarget:(next:THREE.WebGLRenderTarget|null)=>{target=next;},
  setClearColor:(next:THREE.Color|number,a:number)=>{color.set(next);alpha=a;},setViewport:(v:THREE.Vector4)=>viewport.copy(v),setScissor:(v:THREE.Vector4)=>scissor.copy(v),setScissorTest:(v:boolean)=>{scissorTest=v;},clear:()=>{},
  render:()=>{if(view.layers.isEnabled(MESH_SPEECH_MASK_LAYER)){expect(body.material).not.toBe(material);throw new Error('MASK_FAILURE');}},
 };
 try{
  expect(()=>pass.prepare(renderer as unknown as THREE.WebGLRenderer,scene,view)).toThrow('MASK_FAILURE');
  expect(body.material).toBe(material);expect(body.layers.mask).toBe(1);expect(material.colorWrite).toBe(true);expect(view.layers.mask).toBe(originalLayers);expect(scene.background).toBe(background);
  expect(target).toBeNull();expect(alpha).toBe(.4);expect(scissorTest).toBe(true);expect(renderer.autoClear).toBe(true);expect(renderer.shadowMap.autoUpdate).toBe(true);
  expect(viewport.toArray()).toEqual([1,2,300,200]);expect(scissor.toArray()).toEqual([5,6,100,90]);
  expect(scene.children.filter(value=>value!==group).every(value=>!value.visible)).toBe(true);
 }finally{pass.dispose();glow.dispose();geometry.dispose();material.dispose();}
 expect(scene.children).toEqual([group]);
});
