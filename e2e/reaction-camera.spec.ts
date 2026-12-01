import {Group,MathUtils,PerspectiveCamera,Quaternion,Vector3} from 'three';
import {expect,test,type Locator,type Page} from './fixtures.ts';
import type {AppSnapshot,CameraPlan,CameraPose} from '../src/contracts/domain.ts';
import {StatePublisher} from '../src/contracts/state-stream.ts';
import {DEFAULT_DIRECTION} from '../src/studio/direction.ts';
import {DEFAULT_QUALITY} from '../src/studio/quality.ts';
import {DEFAULT_POST} from '../src/studio/post-effects.ts';

const pose:CameraPose={position:[2.4,2.1,6],target:[0,.95,0],fov:40};
const anchor={position:[3,.4,-2] as const,yawDeg:35};
function restCamera():PerspectiveCamera {
 const stage=new Group();stage.position.fromArray(anchor.position);stage.rotation.y=MathUtils.degToRad(anchor.yawDeg);stage.updateMatrixWorld(true);
 const camera=new PerspectiveCamera(pose.fov,16/9,.15,1000);
 camera.position.fromArray(pose.position).applyMatrix4(stage.matrixWorld);
 camera.lookAt(new Vector3().fromArray(pose.target).applyMatrix4(stage.matrixWorld));camera.updateProjectionMatrix();
 return camera;
}
async function view(scene:Locator){
 return scene.evaluate(element=>{
  const d=(element as HTMLCanvasElement).dataset,csv=(s:string|undefined)=>(s??'').split(',').map(Number);
  return {quaternion:csv(d.cameraQuaternion),position:csv(d.cameraPosition),zoom:Number(d.cameraZoom),projection:Number(d.cameraProjectionScale)};
 });
}
/** Frozen replay clock travels through the real socket validator, prepared
 * scene, transformed-stage lookAt and final renderer. */
async function reactionOverlay(page:Page){
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 page.on('console',message=>{if(/OVERLAY_FRAME_FAILED|QUALITY_EFFECTS_FAILED/.test(message.text()))errors.push(message.text());});
 const publisher=new StatePublisher();let state:AppSnapshot|undefined,send:(message:string)=>void=()=>{};
 const emit=()=>{state={...state!,seq:state!.seq+1};const packet=publisher.publish(state);send(packet.delta??packet.full());};
 await page.routeWebSocket(/\/ws(?:\?|$)/,socket=>{
  const server=socket.connectToServer();send=message=>socket.send(message);
  server.onMessage(message=>{
   const packet=JSON.parse(message.toString());
   if(packet.type==='snapshot'||packet.type==='snapshot-delta'){
    if(!state&&packet.type==='snapshot'){
     const initial=packet.state as AppSnapshot,ids=initial.participants.slice(0,2).map(p=>p.userId);
     const camera:CameraPlan={id:31,shot:{kind:'TWO_SHOT',userIds:[ids[0]!,ids[1]!]},composition:'TWO_SHOT',reason:'REACTION_WIDE',
      transition:'CUT',switchStyle:'CUT',from:pose,to:pose,startMs:10000,durationMs:0,
      reaction:{speakerUserId:ids[0]!,kind:'WIDE',endMs:15000}};
     state={...initial,serverEpoch:'reaction-browser-fixture',seq:0,source:'replay',clockRate:0,serverNowMs:10000,mode:'AUTO',camera,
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
 return {scene,errors,
  async at(time:number,change?:(current:AppSnapshot)=>AppSnapshot){
   state={...(change?change(state!):state!),serverNowMs:time};emit();
   await expect(scene).toHaveAttribute('data-camera-state-time-ms',String(time));return view(scene);
  },
 };
}

test('reaction-wide drift survives world lookAt, freezes on HOLD and clears on return',async({page})=>{
 const control=await reactionOverlay(page),rest=restCamera(),orientations:number[][]=[];
 for(const time of [10000,10500,11000,12500,14000]){
  const rendered=await control.at(time),quaternion=new Quaternion().fromArray(rendered.quaternion);
  expect(rendered.position).toEqual(rest.position.toArray());expect(rendered.zoom).toBe(1);
  expect(rendered.projection).toBeCloseTo(rest.projectionMatrix.elements[5]!,11);
  expect(quaternion.angleTo(rest.quaternion)).toBeLessThan(.009);
  if(time>10000){expect(quaternion.angleTo(rest.quaternion)).toBeGreaterThan(1e-5);orientations.push(rendered.quaternion);}
 }
 expect(new Set(orientations.map(q=>q.join(','))).size).toBe(orientations.length);
 const held=await control.at(14100,s=>({...s,mode:'HOLD',camera:{...s.camera,id:s.camera.id+1,reaction:{...s.camera.reaction!,frozenAtMs:14000}}}));
 expect(held.quaternion).toEqual(orientations.at(-1));
 const later=await control.at(25000);expect(later.quaternion).toEqual(held.quaternion);
 const returned=await control.at(26000,s=>({...s,mode:'AUTO',camera:{...s.camera,id:s.camera.id+1,shot:{kind:'SINGLE',userIds:[s.camera.reaction!.speakerUserId]},composition:'SINGLE_CLEAN',
  reaction:undefined,reason:'REACTION_RETURN',startMs:26000}}));
 await expect(control.scene).toHaveAttribute('data-camera-handheld','null');
 expect(returned.quaternion).toEqual(rest.quaternion.toArray());expect(returned.zoom).toBe(1);expect(control.errors).toEqual([]);
});

test('live strength changes and cut expiry leave no residual reaction movement',async({page})=>{
 const control=await reactionOverlay(page),rest=restCamera();
 const moving=await control.at(12000);expect(new Quaternion().fromArray(moving.quaternion).angleTo(rest.quaternion)).toBeGreaterThan(1e-5);
 const disabled=await control.at(12100,s=>({...s,revision:s.revision+1,studio:{...s.studio,revision:s.studio.revision+1,
  direction:{...s.studio.direction!,reactionHandheldDegrees:0}}}));
 expect(disabled.quaternion).toEqual(rest.quaternion.toArray());await expect(control.scene).toHaveAttribute('data-camera-handheld','null');
 const resumed=await control.at(13000,s=>({...s,revision:s.revision+1,studio:{...s.studio,revision:s.studio.revision+1,
  direction:{...s.studio.direction!,reactionHandheldDegrees:.3}}}));
 expect(new Quaternion().fromArray(resumed.quaternion).angleTo(rest.quaternion)).toBeGreaterThan(1e-5);
 const expired=await control.at(15000);expect(expired.quaternion).toEqual(rest.quaternion.toArray());
 await expect(control.scene).toHaveAttribute('data-camera-handheld','null');expect(control.errors).toEqual([]);
});
