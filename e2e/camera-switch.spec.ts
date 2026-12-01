import {Group,MathUtils,PerspectiveCamera,Quaternion,Vector3} from 'three';
import {expect,test,type Locator,type Page} from './fixtures.ts';
import type {AppSnapshot,CameraPlan,CameraPose,CameraSwitchStyle,SplitPanel} from '../src/contracts/domain.ts';
import {StatePublisher} from '../src/contracts/state-stream.ts';
import {DEFAULT_QUALITY} from '../src/studio/quality.ts';
import {DEFAULT_POST} from '../src/studio/post-effects.ts';

const pose:CameraPose={position:[2.4,2.1,6],target:[0,.95,0],fov:40};
const anchor={position:[3,.4,-2] as const,yawDeg:35};
const styles=['CUT','LEFT_IN','RIGHT_IN','ZOOM_IN'] as const;

interface View {
 quaternion:number[];zoom:number;projectionScale:number;
}
interface Frame extends View {
 style:string;progress:number;position:number[];localPosition:number[];localTarget:number[];split:View[];
}

async function frame(scene:Locator):Promise<Frame> {
 return scene.evaluate(element=>{
  const d=(element as HTMLCanvasElement).dataset;
  const csv=(value:string|undefined)=>(value??'').split(',').map(Number);
  const quaternions=JSON.parse(d.splitCameraQuaternions??'[]') as number[][];
  const zooms=JSON.parse(d.splitCameraZooms??'[]') as number[];
  const projections=JSON.parse(d.splitCameraProjectionScales??'[]') as number[];
  return {style:d.cameraSwitch??'',progress:Number(d.cameraSwitchProgress),
   quaternion:csv(d.cameraQuaternion),zoom:Number(d.cameraZoom),projectionScale:Number(d.cameraProjectionScale),
   position:csv(d.cameraPosition),localPosition:csv(d.cameraLocalPosition),localTarget:csv(d.cameraLocalTarget),
   split:quaternions.map((quaternion,index)=>({quaternion,zoom:zooms[index]!,projectionScale:projections[index]!}))};
 });
}

/** The expected rest camera uses Three.js itself, independently of the entrance
 * sampler. A transformed stage catches rotations erased by a later lookAt(). */
function restingCamera(value:CameraPose,aspect=16/9):PerspectiveCamera {
 const stage=new Group();stage.position.fromArray(anchor.position);stage.rotation.y=MathUtils.degToRad(anchor.yawDeg);stage.updateMatrixWorld(true);
 const camera=new PerspectiveCamera(value.fov,aspect,.15,1000);
 camera.position.fromArray(value.position).applyMatrix4(stage.matrixWorld);
 camera.lookAt(new Vector3().fromArray(value.target).applyMatrix4(stage.matrixWorld));camera.updateProjectionMatrix();
 return camera;
}
function expectQuaternion(actual:readonly number[],expected:readonly number[]):void {
 expect(actual).toHaveLength(4);expect(actual.every(Number.isFinite)).toBe(true);
 // q and -q describe the same orientation.
 const error=Math.min(Math.max(...actual.map((n,i)=>Math.abs(n-expected[i]!))),Math.max(...actual.map((n,i)=>Math.abs(n+expected[i]!))));
 expect(error).toBeLessThan(1e-11);
}
function localYaw(view:View,rest:PerspectiveCamera):number {
 return rest.quaternion.clone().invert().multiply(new Quaternion().fromArray(view.quaternion)).y;
}
function expectRest(view:View,rest:PerspectiveCamera):void {
 expectQuaternion(view.quaternion,rest.quaternion.toArray());expect(view.zoom).toBe(1);
 expect(view.projectionScale).toBeCloseTo(rest.projectionMatrix.elements[5]!,11);
}

/** Use the normal WebSocket receiver, scene and rendering pipelines. Replay's
 * existing paused clock provides exact timestamps without relying on wall time,
 * synthetic product controls, or a test copy of the animation implementation. */
async function controlledOverlay(page:Page){
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(message.text().includes('OVERLAY_FRAME_FAILED')||message.text().includes('QUALITY_EFFECTS_FAILED'))errors.push(message.text());});
 const publisher=new StatePublisher();
 let state:AppSnapshot|undefined,send:(value:string)=>void=()=>{throw new Error('SNAPSHOT_NOT_READY');};
 const emit=()=>{
  if(!state)throw new Error('SNAPSHOT_NOT_READY');
  state={...state,seq:state.seq+1};const packet=publisher.publish(state);send(packet.delta??packet.full());
 };
 await page.routeWebSocket(/\/ws(?:\?|$)/,socket=>{
  const server=socket.connectToServer();send=message=>socket.send(message);
  server.onMessage(message=>{
   const packet=JSON.parse(message.toString());
   if(packet.type==='snapshot'||packet.type==='snapshot-delta'){
    if(!state&&packet.type==='snapshot'){
     const initial=packet.state as AppSnapshot;
     const shot={kind:'WIDE',userIds:[]} as const;
     state={...initial,serverEpoch:'camera-switch-browser-fixture',seq:0,source:'replay',clockRate:0,serverNowMs:10000,
      studio:{...initial.studio,tableAnchor:anchor,quality:{...DEFAULT_QUALITY,ao:'off',shadows:'off',reflections:false,fxaa:false,msaa:0},
       post:{...DEFAULT_POST,bloom:false,dof:false},broadcast:{enabled:false,title:'',subtitle:''}},
      camera:{id:0,shot:{kind:shot.kind,userIds:[]},reason:'Browser fixture',transition:'CUT',switchStyle:'CUT',from:pose,to:pose,startMs:10000,durationMs:0}};
     delete state.layoutMotion;emit();
    }
   }else socket.send(message);
  });
 });
 await page.goto('/overlay');const scene=page.locator('#scene');
 await expect(scene).toHaveAttribute('data-studio-status','READY');
 await expect(scene).toHaveAttribute('data-camera-switch','CUT');
 const wait=async(style:CameraSwitchStyle,target:CameraPose)=>{
  const camera=state!.camera,at=state!.serverNowMs;
  const progress=style==='CUT'||at>=camera.startMs+camera.durationMs?1:(at-camera.startMs)/camera.durationMs;
  await expect(scene).toHaveAttribute('data-camera-switch',style);
  await expect(scene).toHaveAttribute('data-camera-switch-progress',String(progress));
  await expect(scene).toHaveAttribute('data-camera-local-position',target.position.join(','));
  return frame(scene);
 };
 return {scene,errors,
  async start(style:CameraSwitchStyle,target=pose,split=false,variation?:{amplitude:number;speed:number}){
   const current=state!;const ids=current.participants.slice(0,2).map(person=>person.userId);
   const panels:[SplitPanel,SplitPanel]=[
    {userId:ids[0]!,pose:{position:[-2.2,1.9,4.7],target:[-.65,1.1,0],fov:37}},
    {userId:ids[1]!,pose:{position:[2.9,2.3,4.2],target:[.7,1,0],fov:43}},
   ];
   const shot:CameraPlan['shot']=split?{kind:'SPLIT',userIds:[ids[0]!,ids[1]!]}:{kind:'SINGLE',userIds:[ids[0]!]};
   const startMs=current.serverNowMs+1000;
   state={...current,serverNowMs:startMs,decision:{...current.decision,shot},camera:{id:current.camera.id+1,shot,reason:'Browser fixture',
    transition:style==='CUT'?'CUT':'MOVE',switchStyle:style,switchAmplitude:variation?.amplitude,
    from:target,to:target,startMs,durationMs:style==='CUT'?0:500/(variation?.speed??1),
    ...(split?{panels,composition:'SPLIT' as const}:{composition:'SINGLE_CLEAN' as const})}};
   emit();const rendered=await wait(style,target);
   await expect(scene).toHaveAttribute('data-split-count',split?'2':'1');
   return {rendered,panels};
  },
  async sample(elapsed:number){
   state={...state!,serverNowMs:state!.camera.startMs+elapsed};emit();
   return wait(state.camera.switchStyle??'CUT',state.camera.to);
  },
  async physicalMove(elapsed:number){
   const current=state!;
   if(elapsed===0){
    const from={...pose,position:[-2,2.1,6] as const},to={...pose,position:[2,2.1,6] as const};
    state={...current,serverNowMs:current.serverNowMs+1000,camera:{id:current.camera.id+1,shot:{kind:'SINGLE',userIds:[current.participants[0]!.userId]},
     reason:'Existing physical MOVE',transition:'MOVE',from,to,startMs:current.serverNowMs+1000,durationMs:2400}};
   }else state={...current,serverNowMs:current.camera.startMs+elapsed};
   emit();
   await expect.poll(async()=>{const rendered=await frame(scene);return rendered.localPosition[0];}).toBeCloseTo(elapsed===0?-2:elapsed===2400?2:0,10);
   return frame(scene);
  },
 };
}

test('all four entrances render at a fixed camera position and settle exactly at 500ms',async({page})=>{
 const control=await controlledOverlay(page),rest=restingCamera(pose);
 for(const style of styles){
  const {rendered:start}=await control.start(style);
  expect(start.position).toEqual(rest.position.toArray());
  if(style==='LEFT_IN'||style==='RIGHT_IN'){
   expect(localYaw(start,rest)*(style==='LEFT_IN'?1:-1)).toBeGreaterThan(.01);expect(start.zoom).toBe(1);
  }else if(style==='ZOOM_IN'){
   expectQuaternion(start.quaternion,rest.quaternion.toArray());expect(start.zoom).toBeCloseTo(1/1.12,12);
   expect(start.projectionScale).toBeCloseTo(rest.projectionMatrix.elements[5]!/1.12,11);
  }else expectRest(start,rest);
  const samples:Frame[]=[];
  for(const elapsed of [100,200,300,400,499]){
   const sampled=await control.sample(elapsed);samples.push(sampled);expect(sampled.position).toEqual(start.position);
   expect(sampled.projectionScale).toBeCloseTo(rest.projectionMatrix.elements[5]!*sampled.zoom,11);
  }
  if(style==='LEFT_IN'||style==='RIGHT_IN'){
   // Passing the target briefly distinguishes damped recoil from a plain pan.
   expect(samples.some(value=>localYaw(value,rest)*(style==='LEFT_IN'?1:-1)<-1e-4)).toBe(true);
  }
  if(style!=='CUT')expect(samples.at(-1)!.progress).toBe(.998);
  const settled=await control.sample(500);expectRest(settled,rest);
  const later=await control.sample(1000);expectRest(later,rest);expect(later.quaternion).toEqual(settled.quaternion);
 }
 expect(control.errors).toEqual([]);
});

test('variable strength and speed reach the real program and split cameras and settle on their selected clock',async({page})=>{
 const control=await controlledOverlay(page);
 for(const split of [false,true])for(const style of ['LEFT_IN','RIGHT_IN','ZOOM_IN'] as const){
  const strengths:number[]=[];
  for(const variation of [{amplitude:.5,speed:1.5},{amplitude:1.5,speed:.5}]){
   const duration=500/variation.speed,{rendered:start,panels}=await control.start(style,pose,split,variation);
   const rests=split?panels.map(panel=>restingCamera(panel.pose,8/9)):[restingCamera(pose)];
   const views=split?start.split:[start];expect(views).toHaveLength(rests.length);
   for(const view of views){
    expect(view.zoom).toBeCloseTo(style==='ZOOM_IN'?1/(1+.12*variation.amplitude):1,12);
   }
   const first=views[0]!;
   strengths.push(style==='ZOOM_IN'?1/first.zoom-1:Math.abs(2*Math.asin(localYaw(first,rests[0]!))));
   const middle=await control.sample(duration/2);expect(middle.progress).toBeCloseTo(.5,10);
   const nearEnd=await control.sample(duration-1);expect(nearEnd.progress).toBeLessThan(1);
   const settled=await control.sample(duration);expect(settled.progress).toBe(1);
   (split?settled.split:[settled]).forEach((view,index)=>expectRest(view,rests[index]!));
   if(split)expect(middle.split[0]!.zoom).toBe(middle.split[1]!.zoom);
  }
  expect(strengths[1]!/strengths[0]!).toBeCloseTo(3,10);
 }
 expect(control.errors).toEqual([]);
});

test('split uses the same entrance clock for both camera projections and clears it on replacement',async({page})=>{
 const control=await controlledOverlay(page);
 for(const style of styles){
  const {panels}=await control.start(style,pose,true),start=await frame(control.scene);
  const rests=panels.map(panel=>restingCamera(panel.pose,8/9));expect(start.split).toHaveLength(2);
  for(let i=0;i<2;i++){
   const view=start.split[i]!,rest=rests[i]!;
   if(style==='LEFT_IN'||style==='RIGHT_IN')expect(localYaw(view,rest)*(style==='LEFT_IN'?1:-1)).toBeGreaterThan(.01);
   else expectQuaternion(view.quaternion,rest.quaternion.toArray());
   expect(view.zoom).toBeCloseTo(style==='ZOOM_IN'?1/1.12:1,12);
   expect(view.projectionScale).toBeCloseTo(rest.projectionMatrix.elements[5]!*view.zoom,11);
  }
  const middle=await control.sample(250);
  expect(middle.split[0]!.zoom).toBe(middle.split[1]!.zoom);
  const settled=await control.sample(500);
  settled.split.forEach((view,index)=>expectRest(view,rests[index]!));
 }
 // Replace an unfinished angular move with zoom: no old roll/yaw may survive.
 await control.start('LEFT_IN',pose,true);await control.sample(150);
 const {panels}=await control.start('ZOOM_IN',pose,true),zoom=await frame(control.scene);
 zoom.split.forEach((view,index)=>expectQuaternion(view.quaternion,restingCamera(panels[index]!.pose,8/9).quaternion.toArray()));
 await control.sample(100);await control.start('RIGHT_IN',pose,true);
 const right=await frame(control.scene);expect(right.split.map(view=>view.zoom)).toEqual([1,1]);
 await control.sample(100);await control.start('CUT',pose,true);
 const cut=await frame(control.scene);cut.split.forEach((view,index)=>expectRest(view,restingCamera(panels[index]!.pose,8/9)));
 // Return to the single program camera while a different entrance is active.
 await control.start('ZOOM_IN',pose,true);await control.sample(100);
 const replacement:CameraPose={position:[-3,2,5],target:[-.4,1,0],fov:46};
 const {rendered:single}=await control.start('CUT',replacement);
 expectRest(single,restingCamera(replacement));expect((await frame(control.scene)).split).toEqual([]);
 expect(control.errors).toEqual([]);
});

test('an existing physical MOVE without entrance metadata continues after half a second',async({page})=>{
 const control=await controlledOverlay(page);
 await control.start('ZOOM_IN');await control.sample(100);
 const start=await control.physicalMove(0);expect(start.zoom).toBe(1);
 const middle=await control.physicalMove(1200);
 expect(middle.style).toBe('CUT');expect(middle.zoom).toBe(1);expect(middle.localPosition).toEqual([0,2.1,6]);
 expectQuaternion(middle.quaternion,restingCamera({...pose,position:[0,2.1,6]}).quaternion.toArray());
 const end=await control.physicalMove(2400);expect(end.localPosition).toEqual([2,2.1,6]);expect(end.zoom).toBe(1);
 expect(control.errors).toEqual([]);
});
