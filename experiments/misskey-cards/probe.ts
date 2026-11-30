import * as THREE from 'three';
import {MisskeyCards} from '../../src/web/overlay/misskey-cards.ts';
import {emptyMisskeyState,type MisskeyCard} from '../../src/contracts/misskey.ts';
import {misskeyCardPosition} from '../../src/geometry/misskey-card-layout.ts';

const canvas=document.querySelector('canvas')!;
const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:false,preserveDrawingBuffer:true});
renderer.setPixelRatio(1);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.info.autoReset=false;
const gl=renderer.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info');
const device={vendor:String(gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL??gl.VENDOR)),renderer:String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL??gl.RENDERER)),version:String(gl.getParameter(gl.VERSION))};
const now=Date.now();
const samples=[
  '音MADを見ながらみんなと集まれるの、楽しい！この立体スタジオの雰囲気も好き。',
  'Welcome to NicoMiss! A small message, a shared room, and a new perspective on the show.',
  '好きな作品について語り合える場所があるのはうれしいですね。'.repeat(9),
  '🎵 🎉 か\u3099 ぱぴぷぺぽ 👩‍👩‍👧‍👦 🇯🇵 この瞬間をみんなで楽しもう！ ✨',
];
const names=['音の旅人','Mika / Sound Lab','長いお名前の投稿者さん','にこにこ 🎵'];
function makeCard(slot:number,generation=0,sample=slot%4):MisskeyCard{
  return {id:`synthetic-${generation}-${slot}`,userId:`user-${slot}`,username:`nicomiss_${slot+1}`,authorName:names[sample]!,text:samples[sample]!,url:`https://otomad.site/notes/synthetic-${generation}-${slot}`,createdAt:new Date(now-1000).toISOString(),shownAt:now-2000,expiresAt:now+90000,slot,truncated:false};
}
function makeScene():{scene:THREE.Scene;dispose:()=>void}{
  const scene=new THREE.Scene();scene.background=new THREE.Color('#233c41');
  const material=new THREE.MeshBasicMaterial({color:'#597271'}),geometry=new THREE.CapsuleGeometry(.23,.72,4,12);
  for(let i=0;i<6;i++){
    const avatar=new THREE.Mesh(geometry,material),a=i*Math.PI/3;avatar.position.set(Math.sin(a)*1.9,1.15,Math.cos(a)*1.9);scene.add(avatar);
  }
  const tableGeometry=new THREE.CylinderGeometry(1.45,1.45,.12,48),tableMaterial=new THREE.MeshBasicMaterial({color:'#95a999'}),table=new THREE.Mesh(tableGeometry,tableMaterial);table.position.y=.7;scene.add(table);
  return {scene,dispose:()=>{geometry.dispose();material.dispose();tableGeometry.dispose();tableMaterial.dispose();scene.clear();}};
}
function camera(aspect:number,reverse=false):THREE.PerspectiveCamera{
  const camera=new THREE.PerspectiveCamera(48,aspect,.05,100);camera.position.set(reverse?-7:7,4.4,9);camera.lookAt(0,1.9,0);camera.layers.enable(1);camera.updateMatrixWorld(true);return camera;
}
function percentile(values:number[],p:number):number{const ordered=[...values].sort((a,b)=>a-b);return ordered[Math.min(ordered.length-1,Math.floor(ordered.length*p))]!;}
function memory(){return {...renderer.info.memory};}

(window as any).misskeyCardDevice=device;
(window as any).runMisskeyCardBenchmark=async(options:{count:number;split:boolean;frames:number;width:number})=>{
  const {count,split,frames,width}=options,height=Math.round(width*9/16),world=makeScene(),view=new MisskeyCards();world.scene.add(view.root);
  const cameras=[camera((split?width/2:width)/height),camera(width/2/height,true)],target=new THREE.WebGLRenderTarget(width,height,{depthBuffer:true,generateMipmaps:false});
  const pixel=new Uint8Array(4),cards=Array.from({length:count},(_,slot)=>makeCard(slot));
  view.setState({...emptyMisskeyState(),status:'live',cards});
  await document.fonts.ready;
  const render=(time:number,synchronize:boolean)=>{
    view.prepare(0,0,true,time);renderer.info.reset();renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.setViewport(0,0,width,height);renderer.clear();
    if(split){
      renderer.autoClear=false;renderer.setScissorTest(true);
      for(let i=0;i<2;i++){renderer.setViewport(i*width/2,0,width/2,height);renderer.setScissor(i*width/2,0,width/2,height);renderer.render(world.scene,cameras[i]!);}
      renderer.setScissorTest(false);renderer.autoClear=true;
    }else renderer.render(world.scene,cameras[0]!);
    if(synchronize)renderer.readRenderTargetPixels(target,0,0,1,1,pixel);
  };
  try{
    for(let i=0;i<20;i++)render(now+i*16,true);
    const staticUpdates=view.stats.textureUpdates,cpu:number[]=[],completed:number[]=[];
    for(let i=0;i<frames;i++){
      const start=performance.now();render(now+500+i*16,false);const submitted=performance.now();
      renderer.readRenderTargetPixels(target,0,0,1,1,pixel);const complete=performance.now();
      cpu.push(submitted-start);completed.push(complete-start);
    }
    const calls=renderer.info.render.calls,allocated=memory(),stats=view.stats;
    const result={...options,height,calls,memory:allocated,stats,staticTextureUpdateDelta:stats.textureUpdates-staticUpdates,cpuSubmissionMs:{median:percentile(cpu,.5),p95:percentile(cpu,.95)},synchronizedFrameMs:{median:percentile(completed,.5),p95:percentile(completed,.95)}};
    view.dispose();world.dispose();target.dispose();renderer.setRenderTarget(null);renderer.render(new THREE.Scene(),cameras[0]!);
    return {...result,memoryAfterDispose:memory()};
  }finally{view.dispose();world.dispose();target.dispose();}
};

(window as any).churnMisskeyCards=async()=>{
  const world=makeScene(),view=new MisskeyCards(),cam=camera(16/9);world.scene.add(view.root);renderer.setSize(960,540,false);renderer.setRenderTarget(null);
  const cards:MisskeyCard[]=[];await document.fonts.ready;
  for(let n=0;n<1000;n++){
    const slot=n%30;cards[slot]=makeCard(slot,n);
    view.setState({...emptyMisskeyState(),status:'live',cards:[...cards]});view.prepare(0,0,true,now+1000);
    renderer.render(world.scene,cam);
  }
  gl.finish();const retained={stats:view.stats,memory:memory()};
  view.dispose();world.dispose();renderer.render(new THREE.Scene(),cam);
  return {posts:1000,retained,memoryAfterDispose:memory()};
};

(window as any).captureMisskeyCards=async(sample:number|null,count=30,captureWidth?:number)=>{
  const previous=(window as any).disposeMisskeyCapture as (()=>void)|undefined;previous?.();
  const world=sample===null?makeScene():{scene:new THREE.Scene(),dispose:()=>{}};
  world.scene.background=new THREE.Color('#233c41');
  const view=new MisskeyCards();world.scene.add(view.root);
  const cards=sample===null?Array.from({length:count},(_,slot)=>makeCard(slot)):[makeCard(0,0,sample)];
  view.setState({...emptyMisskeyState(),status:'live',cards});await document.fonts.ready;view.prepare(0,0,true,now+1000);
  const width=captureWidth??(sample===null?1920:1024),mesh=view.root.children[0] as THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  const image=mesh?.material.map?.image as HTMLCanvasElement|undefined;
  const height=sample===null?Math.round(width*9/16):Math.round(width*image!.height/image!.width),cam=camera(width/height);
  if(sample!==null){
    const p=misskeyCardPosition(0,0);cam.fov=34;
    const distance=1.1*Math.max(mesh.scale.y/2,mesh.scale.x/(2*cam.aspect))/Math.tan(THREE.MathUtils.degToRad(cam.fov/2));
    cam.position.set(p.x+p.inwardX*distance,p.y,p.z+p.inwardZ*distance);cam.lookAt(p.x,p.y,p.z);cam.updateProjectionMatrix();
  }
  renderer.setSize(width,height,false);renderer.setRenderTarget(null);renderer.setViewport(0,0,width,height);renderer.setScissorTest(false);renderer.info.reset();renderer.render(world.scene,cam);
  const pixels=new Uint8Array(width*height*4);gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  let white=0;for(let offset=0;offset<pixels.length;offset+=4)if(pixels[offset]!>200&&pixels[offset+1]!>200&&pixels[offset+2]!>190&&pixels[offset+3]!>240)white++;
  const meshes=view.root.children as THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>[];
  (window as any).disposeMisskeyCapture=()=>{view.dispose();world.dispose();};
  return {width,height,stats:view.stats,white,drawCalls:renderer.info.render.calls,
    uniquePositions:new Set(meshes.map(mesh=>mesh.position.toArray().join(','))).size,
    uniqueTextures:new Set(meshes.map(mesh=>mesh.material.map)).size,
    finitePositions:meshes.every(mesh=>mesh.position.toArray().every(Number.isFinite))};
};

/** Real WebGL checks that cards remain screen-parallel at the center and edges,
 * through camera motion and sequential SPLIT views sharing one scene graph. */
(window as any).inspectMisskeyGeometryViews=async()=>{
  const width=640,height=360,scene=new THREE.Scene(),stage=new THREE.Group(),view=new MisskeyCards();
  scene.background=new THREE.Color('#233c41');scene.add(stage);stage.add(view.root);
  stage.position.set(9,3,-6);stage.rotation.set(.12,.7,-.08);stage.scale.set(1.6,.75,1.1);
  view.setState({...emptyMisskeyState(),status:'live',cards:[makeCard(0)]});
  await document.fonts.ready;
  const wallNow=now+1000;view.prepare(0,0,true,wallNow);scene.updateMatrixWorld(true);
  const mesh=view.root.children[0] as THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  const position=misskeyCardPosition(0,0),target=view.root.localToWorld(mesh.position.clone());
  const a=camera(width/height),b=camera(width/2/height),pixels=new Uint8Array(width*height*4);
  const pose=(cam:THREE.PerspectiveCamera,angle:number,roll:number,aspect:number,offsetX=0,offsetY=0)=>{
    const inward=3.4*Math.cos(angle),tangent=3.4*Math.sin(angle);
    cam.position.set(position.x+position.inwardX*inward-position.inwardZ*tangent,position.y+.25+.2*Math.sin(angle),position.z+position.inwardZ*inward+position.inwardX*tangent).applyMatrix4(view.root.matrixWorld);
    cam.up.set(Math.sin(roll),Math.cos(roll),0);cam.lookAt(target);
    // Move the card away from the optical axis by changing the actual camera
    // pose. A projection-only offset would not expose a leftover point lookAt.
    const halfHeight=Math.tan(THREE.MathUtils.degToRad(cam.fov/2));
    cam.rotateY(Math.atan(offsetX*aspect*halfHeight));cam.rotateX(-Math.atan(offsetY*halfHeight));
    cam.aspect=aspect;cam.updateProjectionMatrix();cam.updateMatrixWorld(true);
  };
  const observation=(cam:THREE.PerspectiveCamera)=>{
    const center=new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld),right=new THREE.Vector3().setFromMatrixColumn(mesh.matrixWorld,0),up=new THREE.Vector3().setFromMatrixColumn(mesh.matrixWorld,1);
    const normal=new THREE.Vector3().crossVectors(right,up).normalize(),modelView=new THREE.Matrix4().multiplyMatrices(cam.matrixWorldInverse,mesh.matrixWorld);
    const viewAlignmentError=Math.max(...[0,1,2].map(axis=>new THREE.Vector3().setFromMatrixColumn(modelView,axis).normalize().distanceTo(new THREE.Vector3().setComponent(axis,1))));
    const corners=[[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([x,y])=>new THREE.Vector3(x,y,0).applyMatrix4(modelView));
    const depths=corners.map(corner=>corner.z),projected=corners.map(corner=>corner.applyMatrix4(cam.projectionMatrix));
    const [bottomLeft,bottomRight,topRight,topLeft]=projected;
    return {
      normal:normal.toArray(),right:right.clone().normalize().toArray(),up:up.clone().normalize().toArray(),viewAlignmentError,
      centerError:center.distanceTo(target),orthogonality:Math.abs(right.normalize().dot(up.normalize())),depthRange:Math.max(...depths)-Math.min(...depths),
      projectedHorizontalError:Math.max(Math.abs(bottomRight!.y-bottomLeft!.y),Math.abs(topRight!.y-topLeft!.y)),
      projectedVerticalError:Math.max(Math.abs(topLeft!.x-bottomLeft!.x),Math.abs(topRight!.x-bottomRight!.x)),
      projectedWidth:bottomRight!.x-bottomLeft!.x,projectedHeight:topLeft!.y-bottomLeft!.y,
      projectedCenter:center.clone().project(cam).toArray(),projectedCorners:projected.map(corner=>corner.toArray()),matrix:mesh.matrixWorld.toArray(),
    };
  };
  const read=()=>{gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);};
  const region=(start:number,end:number)=>{
    let white=0,hash=2166136261;
    for(let y=0;y<height;y++)for(let x=start;x<end;x++){
      const offset=(y*width+x)*4;
      if(pixels[offset]!>200&&pixels[offset+1]!>200&&pixels[offset+2]!>190&&pixels[offset+3]!>240)white++;
      for(let channel=0;channel<4;channel++)hash=Math.imul(hash^pixels[offset+channel]!,16777619);
    }
    return {white,hash:hash>>>0};
  };
  renderer.setSize(width,height,false);renderer.setRenderTarget(null);renderer.setScissorTest(false);renderer.setViewport(0,0,width,height);
  try{
    const animation=[];
    for(let frame=0;frame<=12;frame++){
      const angle=(frame-6)*Math.PI/18;
      pose(a,angle,.2*Math.sin(angle),width/height);renderer.render(scene,a);read();
      animation.push({...observation(a),...region(0,width)});
    }
    // A zero-tilt spherical billboard only passes at the optical center. Both
    // off-center observations must retain horizontal and vertical edges too.
    const framing=[];
    for(const [offsetX,offsetY] of [[0,0],[-.55,-.35],[.55,.35]] as const){
      pose(a,0,0,width/height,offsetX,offsetY);renderer.render(scene,a);read();
      framing.push({...observation(a),...region(0,width)});
    }
    // Isolate roll from orbit: a world-up implementation must not pass just
    // because the eye position changed between observations.
    const rollOnly=[];
    for(const roll of [0,.6]){
      pose(a,0,roll,width/height);renderer.render(scene,a);read();
      rollOnly.push({...observation(a),...region(0,width)});
    }
    pose(a,-.7,-.15,width/2/height);pose(b,.7,.15,width/2/height);
    const cameras=[a,b];
    const split=(order:number[])=>{
      renderer.setScissorTest(false);renderer.setViewport(0,0,width,height);renderer.clear();renderer.autoClear=false;renderer.setScissorTest(true);
      const views:ReturnType<typeof observation>[]=[];
      for(const index of order){
        renderer.setViewport(index*width/2,0,width/2,height);renderer.setScissor(index*width/2,0,width/2,height);renderer.render(scene,cameras[index]!);views[index]=observation(cameras[index]!);
      }
      renderer.setScissorTest(false);renderer.autoClear=true;read();
      return {views,panels:[region(0,width/2),region(width/2,width)]};
    };
    const forward=split([0,1]),reverse=split([1,0]);
    // Return to a prior single-camera pose without rebuilding cards or textures.
    pose(a,-Math.PI/3,.2*Math.sin(-Math.PI/3),width/height);
    renderer.setViewport(0,0,width,height);renderer.render(scene,a);read();
    const restored={...observation(a),...region(0,width)};
    const result={mesh:mesh.isMesh===true,geometry:mesh.geometry?.type,animation,framing,rollOnly,forward,reverse,restored,stats:view.stats,memory:memory()};
    view.dispose();renderer.render(new THREE.Scene(),a);
    return {...result,memoryAfterDispose:memory()};
  }finally{renderer.autoClear=true;renderer.setScissorTest(false);view.dispose();scene.clear();}
};

/** Controlled frame timestamps exercise arrival motion without wall-clock
 * sleeps. Real draws then check recency sorting against adverse depth order. */
(window as any).inspectMisskeyRecencyViews=async()=>{
  const width=640,height=360,scene=new THREE.Scene(),view=new MisskeyCards();scene.add(view.root);
  scene.background=new THREE.Color('#233c41');await document.fonts.ready;
  // These nonsequential slots share an angular anchor. Their storage order
  // cannot stand in for their current recency order.
  let cards=[60,0,30].map(slot=>({...makeCard(slot,0,0),expiresAt:null}));
  const state=()=>({...emptyMisskeyState(),status:'live' as const,cards:[...cards]});
  const base=misskeyCardPosition(0,0),a=camera(width/height),b=camera(width/2/height);
  const centerY=cards.reduce((sum,card)=>sum+misskeyCardPosition(card.slot,0).y,0)/cards.length;
  a.position.set(base.x+base.inwardX*10,centerY,base.z+base.inwardZ*10);a.lookAt(base.x,centerY,base.z);a.updateMatrixWorld(true);
  type CardMesh=THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  const meshFor=(slot:number)=>view.root.children.find(mesh=>mesh.name===`Misskey card slot ${slot}`) as CardMesh;
  const observe=(cam:THREE.PerspectiveCamera)=>cards.map(card=>{
    const mesh=meshFor(card.slot),anchor=misskeyCardPosition(card.slot,0);
    const center=new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).applyMatrix4(cam.matrixWorldInverse);
    return {id:card.id,slot:card.slot,position:mesh.position.toArray(),matrix:mesh.matrixWorld.toArray(),depth:-center.z,
      outward:-(mesh.position.x-anchor.x)*anchor.inwardX-(mesh.position.z-anchor.z)*anchor.inwardZ,
      order:mesh.renderOrder,texture:mesh.material.map?.uuid,depthWrite:mesh.material.depthWrite};
  });
  let drawn:string[]=[];
  const recordDraws=()=>{drawn=[];for(const card of cards)meshFor(card.slot).onAfterRender=()=>{drawn.push(card.id);};};
  const sync=new Uint8Array(4);
  const frame=(frameNow:number)=>{
    view.prepare(0,0,true,now+1000,frameNow);recordDraws();renderer.render(scene,a);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,sync);
    return {cards:observe(a),drawn:[...drawn],stats:view.stats};
  };
  renderer.setSize(width,height,false);renderer.setRenderTarget(null);renderer.setScissorTest(false);renderer.setViewport(0,0,width,height);
  try{
    view.setState(state());const initial=frame(1000);
    cards=[cards[1]!,cards[2]!,{...makeCard(60,1,0),expiresAt:null}];view.setState(state());
    const firstStart=frame(1000),firstMotion=[1016,1048,1100].map(frame);
    cards=[cards[1]!,cards[2]!,{...makeCard(0,2,0),expiresAt:null}];view.setState(state());
    const secondStart=frame(1100),secondMotion=[1116,1150,1200,1300].map(frame);
    view.setState({...state(),received:99});const unchanged=frame(1300);

    // Deliberately put the newest card geometrically behind the others while
    // their projected interiors overlap. A depth-only transparent sort shows
    // red instead of blue; the production recency renderOrder must win.
    const colors=[0xff0000,0x00ff00,0x0000ff];
    for(const [index,card] of cards.entries()){
      const mesh=meshFor(card.slot),inward=(cards.length-index-1)*.3;
      mesh.position.set(base.x+base.inwardX*inward,base.y,base.z+base.inwardZ*inward);
      mesh.matrix.setPosition(mesh.position);mesh.matrixWorldNeedsUpdate=true;mesh.material.color.setHex(colors[index]!);
    }
    const overlapPositions=cards.map(card=>meshFor(card.slot).position.toArray());
    for(const [index,cam] of [a,b].entries()){
      const tangent=index===0?1.5:-1.5;
      cam.position.set(base.x+base.inwardX*5-base.inwardZ*tangent,base.y-.25,base.z+base.inwardZ*5+base.inwardX*tangent);
      cam.lookAt(base.x,base.y-.25,base.z);cam.aspect=width/2/height;cam.updateProjectionMatrix();cam.updateMatrixWorld(true);
    }
    const cameras=[a,b];
    const split=(order:number[])=>{
      renderer.setScissorTest(false);renderer.setViewport(0,0,width,height);renderer.clear();renderer.autoClear=false;renderer.setScissorTest(true);
      const panels:Array<{cards:ReturnType<typeof observe>;drawn:string[];pixel:number[]}>=[];
      for(const index of order){
        renderer.setViewport(index*width/2,0,width/2,height);renderer.setScissor(index*width/2,0,width/2,height);
        recordDraws();renderer.render(scene,cameras[index]!);
        gl.readPixels(index*width/2+width/4,height/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,sync);
        panels[index]={cards:observe(cameras[index]!),drawn:[...drawn],pixel:[...sync]};
      }
      renderer.setScissorTest(false);renderer.autoClear=true;return panels;
    };
    const forward=split([0,1]),reverse=split([1,0]);
    const result={initial,firstStart,firstMotion,secondStart,secondMotion,unchanged,forward,reverse,overlapPositions,
      positionsAfterSplit:cards.map(card=>meshFor(card.slot).position.toArray()),stats:view.stats};
    view.dispose();renderer.setViewport(0,0,width,height);renderer.render(new THREE.Scene(),a);
    return {...result,memoryAfterDispose:memory()};
  }finally{renderer.autoClear=true;renderer.setScissorTest(false);view.dispose();scene.clear();}
};

(window as any).disposeMisskeyBenchmark=()=>{(window as any).disposeMisskeyCapture?.();renderer.dispose();renderer.forceContextLoss();};
