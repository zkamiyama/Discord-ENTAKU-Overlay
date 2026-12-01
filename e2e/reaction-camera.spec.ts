import {Group,MathUtils,PerspectiveCamera,Vector3} from 'three';
import {expect,test,type Locator,type Page} from './fixtures.ts';
import type {AppSnapshot,CameraPlan,CameraPose,Vec3} from '../src/contracts/domain.ts';
import {StatePublisher} from '../src/contracts/state-stream.ts';
import {DEFAULT_DIRECTION} from '../src/studio/direction.ts';
import {DEFAULT_QUALITY} from '../src/studio/quality.ts';
import {DEFAULT_POST} from '../src/studio/post-effects.ts';

const anchor={position:[3,.4,-2] as const,yawDeg:35};
const lateral=new Vector3(6,0,-2.4).normalize();
function stage():Group {
 const group=new Group();group.position.fromArray(anchor.position);group.rotation.y=MathUtils.degToRad(anchor.yawDeg);group.updateMatrixWorld(true);return group;
}
function expectVector(actual:readonly number[],expected:readonly number[]):void {
 expect(actual.length).toBe(expected.length);actual.forEach((value,index)=>expect(value).toBeCloseTo(expected[index]!,11));
}
async function view(scene:Locator){
 return scene.evaluate(element=>{
  const d=(element as HTMLCanvasElement).dataset,csv=(s:string|undefined)=>(s??'').split(',').map(Number);
  return {quaternion:csv(d.cameraQuaternion),position:csv(d.cameraPosition),localPosition:csv(d.cameraLocalPosition),localTarget:csv(d.cameraLocalTarget),
   zoom:Number(d.cameraZoom),projection:Number(d.cameraProjectionScale)};
 });
}
type View=Awaited<ReturnType<typeof view>>;
/** Project the real speaker anchor through the renderer's world-space camera.
 * Camera-right stays horizontal even while the yaw follows the speaker. */
function expectSpeakerCentered(rendered:View,pose:CameraPose):void {
 const world=stage(),camera=new PerspectiveCamera(pose.fov,16/9,.15,1000);
 camera.position.fromArray(rendered.position);camera.quaternion.fromArray(rendered.quaternion);camera.zoom=rendered.zoom;
 camera.updateProjectionMatrix();camera.updateMatrixWorld(true);
 const speaker=new Vector3().fromArray(pose.target).applyMatrix4(world.matrixWorld).project(camera);
 expect(speaker.x).toBeCloseTo(0,11);expect(speaker.y).toBeCloseTo(0,11);
 expect(new Vector3(1,0,0).applyQuaternion(camera.quaternion).y).toBeCloseTo(0,11);
 expectVector(rendered.localTarget,pose.target);
 expectVector(rendered.position,new Vector3().fromArray(rendered.localPosition).applyMatrix4(world.matrixWorld).toArray());
 expect(rendered.projection).toBeCloseTo(camera.projectionMatrix.elements[5]!,11);
}
/** Frozen replay clock travels through the real socket validator, prepared
 * scene, transformed-stage lookAt and final renderer. The server owns each path. */
async function reactionOverlay(page:Page){
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(/OVERLAY_FRAME_FAILED|QUALITY_EFFECTS_FAILED/.test(message.text()))errors.push(message.text());});
 const publisher=new StatePublisher();let state:AppSnapshot|undefined,send:(message:string)=>void=()=>{};
 let pose:CameraPose,ids:[string,string];
 const emit=()=>{state={...state!,seq:state!.seq+1};const packet=publisher.publish(state);send(packet.delta??packet.full());};
 function plan(id:number,startMs:number,direction=1,durationMs=0,distance=.6):CameraPlan {
  const slideTo=new Vector3().fromArray(pose.position).addScaledVector(lateral,distance*direction).toArray() as Vec3;
  return {id,shot:{kind:'TWO_SHOT',userIds:ids},composition:'TWO_SHOT',reason:'REACTION_WIDE',
   transition:durationMs?'MOVE':'CUT',switchStyle:durationMs?'ZOOM_IN':'CUT',switchAmplitude:durationMs?1.4:undefined,
   from:pose,to:pose,startMs,durationMs,reaction:{speakerUserId:ids[0],kind:'WIDE',endMs:startMs+durationMs+5000,...(distance?{slideTo}:{})}};
 }
 await page.routeWebSocket(/\/ws(?:\?|$)/,socket=>{
  const server=socket.connectToServer();send=message=>socket.send(message);
  server.onMessage(message=>{
   const packet=JSON.parse(message.toString());
   if(packet.type==='snapshot'||packet.type==='snapshot-delta'){
    if(!state&&packet.type==='snapshot'){
     const initial=packet.state as AppSnapshot;ids=initial.participants.slice(0,2).map(p=>p.userId) as [string,string];
     const reservation=initial.session.reservations.find(r=>r.userId===ids[0]),seat=initial.seats.find(s=>s.slotIndex===reservation?.slotIndex);
     if(!seat)throw new Error('SPEAKER_SEAT_MISSING');
     pose={position:[seat.faceAnchor[0]+2.4,seat.faceAnchor[1]+.85,seat.faceAnchor[2]+6],target:seat.faceAnchor,fov:40};
     state={...initial,serverEpoch:'reaction-browser-fixture',seq:0,source:'replay',clockRate:0,serverNowMs:10000,mode:'AUTO',camera:plan(31,10000),
      studio:{...initial.studio,tableAnchor:anchor,direction:{...DEFAULT_DIRECTION},
       quality:{...DEFAULT_QUALITY,ao:'off',shadows:'off',reflections:false,fxaa:false,msaa:0},
       post:{...DEFAULT_POST,bloom:false,dof:false},broadcast:{enabled:false,title:'',subtitle:''}}};
     delete state.layoutMotion;emit();
    }
   }else socket.send(message);
  });
 });
 await page.goto('/overlay');const scene=page.locator('#scene');
 await expect(scene).toHaveAttribute('data-studio-status','READY');await expect(scene).toHaveAttribute('data-camera-reaction','WIDE');
 async function at(time:number,change?:(current:AppSnapshot)=>AppSnapshot){
  state={...(change?change(state!):state!),serverNowMs:time};emit();
  await expect(scene).toHaveAttribute('data-camera-state-time-ms',String(time));return view(scene);
 }
 return {scene,errors,at,
  async start(direction=1,durationMs=0,distance=.6){
   const startMs=state!.serverNowMs+1000,camera=plan(state!.camera.id+1,startMs,direction,durationMs,distance);
   await at(startMs,s=>({...s,mode:'AUTO',revision:s.revision+1,camera,
    studio:{...s.studio,revision:s.studio.revision+1,direction:{...s.studio.direction!,reactionSlideDistance:distance}}}));
   await expect(scene).toHaveAttribute('data-studio-revision',String(state!.studio.revision));
   await expect(scene).toHaveAttribute('data-camera-reaction-slide',JSON.stringify(camera.reaction?.slideTo??null));
   return {pose,startMs,arrivalMs:startMs+durationMs,endMs:camera.reaction!.endMs,slideTo:camera.reaction?.slideTo};
  },
 };
}

test('reaction slide moves once in either lateral direction while keeping the speaker centred and horizon steady',async({page})=>{
 const control=await reactionOverlay(page);
 for(const direction of [1,-1]){
  const cut=await control.start(direction),axis=lateral.clone().multiplyScalar(direction),distances:number[]=[];
  let endpoint:View|undefined;
  for(const elapsed of [0,500,1000,2500,4000,5000,7000]){
   const rendered=await control.at(cut.startMs+elapsed),delta=new Vector3().fromArray(rendered.localPosition).sub(new Vector3().fromArray(cut.pose.position));
   const distance=delta.dot(axis);distances.push(distance);
   expect(distance).toBeGreaterThanOrEqual((distances.at(-2)??0)-1e-11);expect(distance).toBeLessThanOrEqual(.6+1e-11);
   expect(delta.addScaledVector(axis,-distance).length()).toBeLessThan(1e-10);
   expectSpeakerCentered(rendered,cut.pose);expect(rendered.zoom).toBe(1);
   if(elapsed===5000){endpoint=rendered;expectVector(rendered.localPosition,cut.slideTo!);}
   if(elapsed===7000){expect(rendered.position).toEqual(endpoint!.position);expect(rendered.quaternion).toEqual(endpoint!.quaternion);}
  }
  expect(distances[0]).toBeCloseTo(0,11);
  for(let i=1;i<5;i++){expect(distances[i]).toBeGreaterThan(distances[i-1]!);expect(distances[i]).toBeLessThan(.6);}
  expect(distances[5]).toBeCloseTo(.6,11);
 }
 expect(control.errors).toEqual([]);
});

test('HOLD freezes the translated reaction camera and a replacement discards the old slide',async({page})=>{
 const control=await reactionOverlay(page),cut=await control.start();
 const moving=await control.at(cut.startMs+3500);
 const held=await control.at(cut.startMs+3600,s=>({...s,mode:'HOLD',camera:{...s.camera,id:s.camera.id+1,reaction:{...s.camera.reaction!,frozenAtMs:cut.startMs+3500}}}));
 expect(held.position).toEqual(moving.position);expect(held.quaternion).toEqual(moving.quaternion);expectSpeakerCentered(held,cut.pose);
 const later=await control.at(cut.startMs+20000);expect(later.position).toEqual(held.position);expect(later.quaternion).toEqual(held.quaternion);
 const returnMs=cut.startMs+21000;
 const returned=await control.at(returnMs,s=>({...s,mode:'AUTO',camera:{...s.camera,id:s.camera.id+1,
  shot:{kind:'SINGLE',userIds:[s.camera.reaction!.speakerUserId]},composition:'SINGLE_CLEAN',reaction:undefined,reason:'REACTION_RETURN',
  transition:'CUT',switchStyle:'CUT',from:cut.pose,to:cut.pose,startMs:returnMs,durationMs:0}}));
 await expect(control.scene).toHaveAttribute('data-camera-reaction-slide','null');
 expectVector(returned.localPosition,cut.pose.position);expectSpeakerCentered(returned,cut.pose);expect(returned.zoom).toBe(1);
 const still=await control.at(returnMs+10000);expect(still.position).toEqual(returned.position);expect(still.quaternion).toEqual(returned.quaternion);
 expect(control.errors).toEqual([]);
});

test('the slide waits for the selected entrance duration and accepts a new planned distance without residual movement',async({page})=>{
 const control=await reactionOverlay(page),cut=await control.start(1,800);let previousZoom=0;
 for(const elapsed of [0,400,799,800]){
  const rendered=await control.at(cut.startMs+elapsed);expectVector(rendered.localPosition,cut.pose.position);expectSpeakerCentered(rendered,cut.pose);
  expect(rendered.zoom).toBeGreaterThan(previousZoom);if(elapsed<800)expect(rendered.zoom).toBeLessThan(1);else expect(rendered.zoom).toBe(1);
  previousZoom=rendered.zoom;
 }
 const halfway=await control.at(cut.arrivalMs+2500);
 expect(new Vector3().fromArray(halfway.localPosition).distanceTo(new Vector3().fromArray(cut.pose.position))).toBeCloseTo(.3,11);expectSpeakerCentered(halfway,cut.pose);
 const endpoint=await control.at(cut.endMs);expectVector(endpoint.localPosition,cut.slideTo!);expectSpeakerCentered(endpoint,cut.pose);
 const disabled=await control.start(1,0,0),stationary=await control.at(disabled.startMs+2500);
 await expect(control.scene).toHaveAttribute('data-camera-reaction-slide','null');expectVector(stationary.localPosition,disabled.pose.position);expectSpeakerCentered(stationary,disabled.pose);
 const resumed=await control.start(-1,0,.3),moved=await control.at(resumed.endMs);
 expectVector(moved.localPosition,resumed.slideTo!);expectSpeakerCentered(moved,resumed.pose);expect(control.errors).toEqual([]);
});
