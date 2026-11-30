import {expect,test} from 'bun:test';
import * as THREE from 'three';
import {registerSpeechBody,renderSpeechBodyCoverage,SPEECH_BODY_COVERAGE_LAYER} from '../../src/web/studio/speech-body-coverage.ts';

function fixture(){
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(),target=new THREE.WebGLRenderTarget(80,60);
 scene.background=new THREE.Color(0x123456);scene.overrideMaterial=new THREE.MeshNormalMaterial();camera.layers.set(1);camera.layers.enable(2);
 let active:THREE.WebGLRenderTarget|null=target,face=2,mip=1,alpha=.4,scissorTest=true;
 const viewport=new THREE.Vector4(1,2,80,60),scissor=new THREE.Vector4(3,4,30,20),color=new THREE.Color(.2,.3,.4);
 const renderer={autoClear:true,outputColorSpace:THREE.SRGBColorSpace as string,shadowMap:{autoUpdate:true,needsUpdate:true},
  getRenderTarget:()=>active,getActiveCubeFace:()=>face,getActiveMipmapLevel:()=>mip,
  getViewport:(out:THREE.Vector4)=>out.copy(viewport),getScissor:(out:THREE.Vector4)=>out.copy(scissor),getScissorTest:()=>scissorTest,
  getClearColor:(out:THREE.Color)=>out.copy(color),getClearAlpha:()=>alpha,
  setRenderTarget:(value:THREE.WebGLRenderTarget|null,nextFace=0,nextMip=0)=>{active=value;face=nextFace;mip=nextMip;},
  setClearColor:(value:THREE.Color,nextAlpha:number)=>{color.copy(value);alpha=nextAlpha;},
  setViewport:(value:THREE.Vector4)=>viewport.copy(value),setScissor:(value:THREE.Vector4)=>scissor.copy(value),setScissorTest:(value:boolean)=>{scissorTest=value;},
  render:(_scene:THREE.Scene,_camera:THREE.Camera)=>{},
 };
 const geometry=new THREE.PlaneGeometry(),a=new THREE.ShaderMaterial({uniforms:{opacity:{value:.35},mirror:{value:1},floorY:{value:.2}},transparent:false,depthTest:true,depthWrite:true,colorWrite:false,alphaTest:.27});
 a.blending=THREE.SubtractiveBlending;a.blendEquation=THREE.SubtractEquation;a.blendSrc=THREE.SrcAlphaFactor;a.blendDst=THREE.DstAlphaFactor;
 a.blendSrcAlpha=THREE.OneMinusSrcAlphaFactor;a.blendDstAlpha=THREE.ZeroFactor;a.blendEquationAlpha=THREE.ReverseSubtractEquation;
 const b=new THREE.ShaderMaterial({transparent:true,depthWrite:false}),hiddenMaterial=new THREE.ShaderMaterial({colorWrite:false});
 const first=new THREE.Mesh(geometry,[a,b]),shared=new THREE.Mesh(geometry,a),glow=new THREE.Mesh(geometry,b),hidden=new THREE.Mesh(geometry,hiddenMaterial),parent=new THREE.Group();
 first.name='first';shared.name='shared';glow.name='glow';hidden.name='hidden';
 first.layers.set(1);first.layers.enable(3);shared.layers.set(1);glow.layers.set(1);hidden.layers.set(4);
 parent.visible=false;parent.add(hidden);scene.add(first,shared,glow,parent);
 const release=[registerSpeechBody(first),registerSpeechBody(shared),registerSpeechBody(hidden)];
 return {scene,camera,renderer,typed:renderer as unknown as THREE.WebGLRenderer,target,first,shared,glow,hidden,a,b,hiddenMaterial,release,
  state:()=>({active,face,mip,alpha,viewport:viewport.toArray(),scissor:scissor.toArray(),scissorTest,color:color.toArray(),
   autoClear:renderer.autoClear,outputColorSpace:renderer.outputColorSpace,shadowAutoUpdate:renderer.shadowMap.autoUpdate,shadowNeedsUpdate:renderer.shadowMap.needsUpdate,
   background:scene.background,override:scene.overrideMaterial,cameraMask:camera.layers.mask}),
  dispose(){for(const stop of release)stop();geometry.dispose();a.dispose();b.dispose();hiddenMaterial.dispose();scene.overrideMaterial?.dispose();target.dispose();},
 };
}

for(const fail of [false,true])test(`body coverage preserves mask RGB and restores native materials and render state${fail?' after a draw failure':''}`,()=>{
 const f=fixture(),before=f.state(),materials=[f.a,f.b,f.hiddenMaterial],snapshots=materials.map(material=>material.toJSON()),versions=materials.map(material=>material.version);
 const masks=[f.first,f.shared,f.glow,f.hidden].map(mesh=>mesh.layers.mask),uniforms=f.a.uniforms;
 let calls=0;
 f.renderer.render=(scene,camera)=>{
  calls++;expect(scene).toBe(f.scene);expect(camera).toBe(f.camera);expect(scene.overrideMaterial).toBeNull();expect(scene.background).toBeNull();
  expect(camera.layers.mask).toBe(1<<SPEECH_BODY_COVERAGE_LAYER);
  expect(f.renderer.autoClear).toBe(false);expect(f.renderer.shadowMap.autoUpdate).toBe(false);expect(f.renderer.shadowMap.needsUpdate).toBe(false);
  const drawn:string[]=[];scene.traverseVisible(object=>{if(object instanceof THREE.Mesh&&object.layers.test(camera.layers))drawn.push(object.name);});
  expect(drawn).toEqual(['first','shared']);
  expect(f.first.material).toEqual([f.a,f.b]);expect(f.shared.material).toBe(f.a);expect(f.a.uniforms).toBe(uniforms);
  expect(f.a.uniforms.opacity!.value).toBe(.35);expect(f.a.alphaTest).toBe(.27);
  for(const material of [f.a,f.b]){
   expect(material.transparent).toBe(true);expect(material.depthTest).toBe(false);expect(material.depthWrite).toBe(false);expect(material.colorWrite).toBe(true);
   expect(material.blending).toBe(THREE.CustomBlending);expect(material.blendSrc).toBe(THREE.ZeroFactor);expect(material.blendDst).toBe(THREE.OneFactor);expect(material.blendEquation).toBe(THREE.AddEquation);
   expect(material.blendSrcAlpha).toBe(THREE.OneFactor);expect(material.blendDstAlpha).toBe(THREE.OneMinusSrcAlphaFactor);expect(material.blendEquationAlpha).toBe(THREE.AddEquation);
  }
  // The private pass does not recompile or replace source-alpha/floor shaders.
  expect(materials.map(material=>material.version)).toEqual(versions);expect(f.hiddenMaterial.toJSON()).toEqual(snapshots[2]!);
  f.renderer.setRenderTarget(null);f.renderer.setViewport(new THREE.Vector4(0,0,10,10));f.renderer.setScissorTest(false);
  f.renderer.setClearColor(new THREE.Color(0xffffff),.9);f.renderer.outputColorSpace=THREE.LinearSRGBColorSpace;
  if(fail)throw new Error('INJECTED_COVERAGE_DRAW');
 };
 try{
  if(fail)expect(()=>renderSpeechBodyCoverage(f.typed,f.scene,f.camera)).toThrow('INJECTED_COVERAGE_DRAW');
  else renderSpeechBodyCoverage(f.typed,f.scene,f.camera);
  expect(calls).toBe(1);expect(f.state()).toEqual(before);
  expect(materials.map(material=>material.toJSON())).toEqual(snapshots);expect(materials.map(material=>material.version)).toEqual(versions);
  expect([f.first,f.shared,f.glow,f.hidden].map(mesh=>mesh.layers.mask)).toEqual(masks);
 }finally{f.dispose();}
});

test('hidden or unregistered image bodies do not start a coverage render',()=>{
 const f=fixture();let renders=0;f.renderer.render=()=>{renders++;};
 try{
  for(const release of f.release){release();release();}
  const before=f.state();renderSpeechBodyCoverage(f.typed,f.scene,f.camera);
  expect(renders).toBe(0);expect(f.state()).toEqual(before);
  registerSpeechBody(f.hidden);renderSpeechBodyCoverage(f.typed,f.scene,f.camera);expect(renders).toBe(0);expect(f.hidden.layers.mask).toBe(1<<4);
 }finally{f.dispose();}
});
