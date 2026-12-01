import {expect,test} from 'bun:test';
import {PerspectiveCamera,Vector3} from 'three';
import type {CameraPlan,CameraSwitchStyle} from '../../src/contracts/domain.ts';
import {CAMERA_SWITCH_DURATION_MS,CAMERA_SWITCH_STYLES} from '../../src/domain/camera-switch.ts';
import {applyCameraSwitch,hasCameraRotation,sampleCameraSwitch} from '../../src/web/overlay/camera-switch.ts';
import {samplePlan} from '../../src/domain/camera-planner.ts';
import {setLocalCamera} from '../../src/web/overlay/stage-frame.ts';

function plan(style:CameraSwitchStyle):CameraPlan {
 const pose={position:[0,1,4] as const,target:[0,1,0] as const,fov:30};
 return {id:1,shot:{kind:'SINGLE',userIds:['100']},reason:'MANUAL',transition:style==='CUT'?'CUT':'MOVE',
  switchStyle:style,from:pose,to:pose,startMs:1000,durationMs:style==='CUT'?0:CAMERA_SWITCH_DURATION_MS};
}
function render(camera:PerspectiveCamera,p:CameraPlan,elapsed:number):void {
 setLocalCamera(camera,samplePlan(p,p.startMs+elapsed),.15);
 applyCameraSwitch(camera,sampleCameraSwitch(p,p.startMs+elapsed));
 camera.updateMatrixWorld(true);
}

test('all switch styles preserve camera position and settle exactly at 500ms',()=>{
 for(const style of CAMERA_SWITCH_STYLES){
  const p=plan(style),before=structuredClone(p),camera=new PerspectiveCamera(30,16/9,.15,1000);
  render(camera,plan('CUT'),0);
  const orientation=camera.quaternion.toArray(),projection=camera.projectionMatrix.toArray();
  for(const elapsed of [0,50,125,200,350,499,500,750,10000]){
   render(camera,p,elapsed);
   expect(camera.position.toArray()).toEqual([...p.to.position]);
   expect([...camera.quaternion.toArray(),...camera.projectionMatrix.elements].every(Number.isFinite)).toBe(true);
   if(elapsed>=500||style==='CUT'){
    expect(camera.quaternion.toArray()).toEqual(orientation);
    expect(camera.projectionMatrix.toArray()).toEqual(projection);
    expect(camera.zoom).toBe(1);
    expect(sampleCameraSwitch(p,p.startMs+elapsed).progress).toBe(1);
   }
  }
  expect(p).toEqual(before);
 }
});

test('selected strength and speed scale the entrance and restore the exact rest camera at their endpoint',()=>{
 for(const style of ['LEFT_IN','RIGHT_IN','ZOOM_IN'] as const){
  for(const amplitude of [.5,1,1.5])for(const speed of [.5,1,1.5,1.17]){
   const p={...plan(style),switchAmplitude:amplitude,durationMs:500/speed};
   const camera=new PerspectiveCamera(30,16/9,.15,1000);
   render(camera,plan('CUT'),0);const rest=camera.quaternion.toArray(),projection=camera.projectionMatrix.toArray();
   for(const progress of [0,.2,.4,.85,.999]){
    const frame=sampleCameraSwitch(p,p.startMs+p.durationMs*progress);
    const baseline=sampleCameraSwitch(plan(style),p.startMs+500*progress);
    expect(frame.progress).toBeCloseTo(progress,12);
    for(const axis of ['pan','tilt','roll'] as const)expect(frame[axis]).toBeCloseTo(baseline[axis]*amplitude,12);
    expect(1/frame.zoom-1).toBeCloseTo((1/baseline.zoom-1)*amplitude,12);
    render(camera,p,p.durationMs*progress);
    expect(camera.position.toArray()).toEqual([...p.to.position]);
    expect(camera.projectionMatrix.elements[5]).toBeCloseTo(projection[5]!*frame.zoom,12);
   }
   for(const elapsed of [p.durationMs,p.durationMs+100,10000]){
    render(camera,p,elapsed);
    expect(sampleCameraSwitch(p,p.startMs+elapsed).progress).toBe(1);
    expect(camera.quaternion.toArray()).toEqual(rest);expect(camera.projectionMatrix.toArray()).toEqual(projection);
   }
  }
 }
});

test('left and right enter from opposite angles, cross the target and damp their recoil',()=>{
 const camera=new PerspectiveCamera(30,16/9,.15,1000),point=new Vector3(0,1,0);
 const projected=(style:CameraSwitchStyle,time:number)=>{render(camera,plan(style),time);return point.clone().project(camera).x;};
 const left=projected('LEFT_IN',0),right=projected('RIGHT_IN',0);
 expect(left).toBeGreaterThan(0);expect(right).toBeCloseTo(-left,12);
 for(const style of ['LEFT_IN','RIGHT_IN'] as const){
  const entrance=projected(style,0),recoil=projected(style,200),counter=projected(style,425);
  expect(entrance*recoil).toBeLessThan(0);
  expect(entrance*counter).toBeGreaterThan(0);
  expect(Math.abs(recoil)).toBeLessThan(Math.abs(entrance)*.25);
  expect(Math.abs(counter)).toBeLessThan(Math.abs(recoil)*.05);
  expect(projected(style,500)).toBe(0);
 }
});

test('optical zoom widens by 12 percent and smoothly restores the original projection',()=>{
 const camera=new PerspectiveCamera(30,16/9,.15,1000),p=plan('ZOOM_IN');
 render(camera,plan('CUT'),0);
 const normalProjection=camera.projectionMatrix.elements[5]!,orientation=camera.quaternion.toArray();
 let previous=0;
 for(const elapsed of [0,100,250,400,499,500]){
  render(camera,p,elapsed);
  expect(camera.zoom).toBeGreaterThan(previous);previous=camera.zoom;
  expect(camera.projectionMatrix.elements[5]).toBeCloseTo(normalProjection*camera.zoom,12);
  expect(camera.quaternion.toArray()).toEqual(orientation);
 }
 render(camera,p,0);expect(camera.zoom).toBeCloseTo(1/1.12,12);
 render(camera,p,500);expect(camera.zoom).toBe(1);
 expect(camera.projectionMatrix.elements[5]).toBe(normalProjection);
});

test('a new cut or unavailable camera immediately removes the previous angular and zoom effect',()=>{
 const camera=new PerspectiveCamera(30,16/9,.15,1000),cut=plan('CUT');
 render(camera,cut,0);const baseline=camera.quaternion.toArray(),projection=camera.projectionMatrix.toArray();
 for(const style of ['LEFT_IN','RIGHT_IN','ZOOM_IN'] as const){
  render(camera,plan(style),75);render(camera,cut,0);
  expect(camera.quaternion.toArray()).toEqual(baseline);expect(camera.projectionMatrix.toArray()).toEqual(projection);
  render(camera,plan(style),75);setLocalCamera(camera,cut.to,.15);applyCameraSwitch(camera,sampleCameraSwitch(undefined,1075));
  expect(camera.quaternion.toArray()).toEqual(baseline);expect(camera.zoom).toBe(1);
  for(const blocked of [{...plan(style),safetyReason:'STUDIO_SHOT_BLOCKED'},{...plan(style),studioHidden:true}]){
   expect(sampleCameraSwitch(blocked,1075)).toMatchObject({pan:0,tilt:0,roll:0,zoom:1,progress:1});
  }
 }
});

test('ordinary moves and the idle wide loop have no entrance effect',()=>{
 const p=plan('LEFT_IN');delete p.switchStyle;p.transition='MOVE';p.durationMs=30000;p.reason='AUTO_WIDE_MOTION';
 expect(sampleCameraSwitch(p,1250)).toEqual({style:'CUT',progress:1,pan:0,tilt:0,roll:0,zoom:1});
});

test('narrow split views use their own aspect without accumulating roll or changing framing',()=>{
 const target=new Vector3(0,1,0),positions:number[]=[];
 for(const aspect of [16/9,8/9]){
  const camera=new PerspectiveCamera(30,aspect,.15,1000),p=plan('LEFT_IN');
  render(camera,p,0);positions.push(target.clone().project(camera).x);
  const expected=camera.quaternion.toArray();
  for(let i=0;i<1000;i++)render(camera,p,0);
  expect(camera.quaternion.toArray()).toEqual(expected);expect(camera.aspect).toBe(aspect);
  render(camera,p,499);const almost=camera.quaternion.clone();render(camera,p,500);
  expect(almost.angleTo(camera.quaternion)).toBeLessThan(1e-6);
 }
 expect(Math.abs(positions[0]!-positions[1]!)).toBeLessThan(.015);
});

test('a wide reaction travels one way while the speaker stays centered with a level horizon',()=>{
 const p:CameraPlan={...plan('CUT'),shot:{kind:'TWO_SHOT',userIds:['100','200']},
  reaction:{speakerUserId:'100',kind:'WIDE',endMs:6000,slideTo:[.6,1,4]}};
 const before=structuredClone(p),camera=new PerspectiveCamera(30,16/9,.15,1000),target=new Vector3(...p.to.target);
 render(camera,p,0);const projection=camera.projectionMatrix.toArray();
 let previous=-Infinity;
 for(const elapsed of [0,100,500,1000,1500,2500,3500,4500,4999,5000,6000]){
  render(camera,p,elapsed);const sampled=sampleCameraSwitch(p,1000+elapsed),point=target.clone().project(camera);
  expect(camera.position.x).toBeGreaterThanOrEqual(previous);previous=camera.position.x;
  expect(camera.position.y).toBe(1);expect(camera.position.z).toBe(4);
  expect(camera.projectionMatrix.toArray()).toEqual(projection);
  expect(hasCameraRotation(sampled)).toBe(false);
  expect(point.x).toBeCloseTo(0,12);expect(point.y).toBeCloseTo(0,12);
  expect(new Vector3(1,0,0).applyQuaternion(camera.quaternion).y).toBeCloseTo(0,12);
  if(elapsed>=5000)expect(camera.position.toArray()).toEqual([.6,1,4]);
 }
 expect(samplePlan(p,3500).position).toEqual([.3,1,4]);
 render(camera,p,1500);const expected={position:camera.position.toArray(),quaternion:camera.quaternion.toArray()};
 for(let i=0;i<1000;i++)render(camera,p,1500);
 expect(camera.position.toArray()).toEqual(expected.position);expect(camera.quaternion.toArray()).toEqual(expected.quaternion);
 expect(p).toEqual(before);
});

test('the lateral reaction starts after either an entrance or a physical move and retains its endpoint',()=>{
 for(const style of ['CUT','LEFT_IN','ZOOM_IN',undefined] as const){
  const p:CameraPlan={...plan(style??'CUT'),switchStyle:style,durationMs:800,transition:'MOVE',
   shot:{kind:'TWO_SHOT',userIds:['100','200']},
   reaction:{speakerUserId:'100',kind:'WIDE',endMs:6800,slideTo:[-.6,1,4]}};
  if(style===undefined)p.from={...p.to,position:[0,2,5]};
  const entry=samplePlan(p,1400);
  expect(entry.position).toEqual(style===undefined?[0,1.5,4.5]:p.to.position);
  expect(samplePlan(p,1800)).toEqual(p.to);
  expect(samplePlan(p,4300).position).toEqual([-.3,1,4]);
  for(const now of [6800,100000])expect(samplePlan(p,now).position).toEqual([-.6,1,4]);
  expect(sampleCameraSwitch(p,4300)).toMatchObject({pan:0,tilt:0,roll:0,zoom:1,progress:1});
 }
});

test('HOLD freezes both entrance and slide; a replacement or unsafe camera clears movement',()=>{
 const p:CameraPlan={...plan('LEFT_IN'),switchAmplitude:1.4,durationMs:800,shot:{kind:'TWO_SHOT',userIds:['100','200']},
  reaction:{speakerUserId:'100',kind:'WIDE',endMs:6800,slideTo:[.6,1,4]}};
 for(const frozenAtMs of [1250,3800,6800]){
  const frozen={...p,id:p.id+1,reaction:{...p.reaction!,frozenAtMs}};
  const held=sampleCameraSwitch(p,frozenAtMs),pose=samplePlan(p,frozenAtMs);
  for(const now of [frozenAtMs,90000]){
   expect(sampleCameraSwitch(frozen,now)).toEqual(held);expect(samplePlan(frozen,now)).toEqual(pose);
  }
 }
 for(const blocked of [
  {...p,reaction:{...p.reaction!,kind:'CLOSE' as const}},
  {...p,studioHidden:true}, {...p,safetyReason:'STUDIO_SHOT_BLOCKED'}, {...p,reaction:undefined},
 ])expect(samplePlan(blocked,3800)).toEqual(p.to);
 const camera=new PerspectiveCamera(30,16/9,.15,1000);render(camera,p,2500);render(camera,plan('CUT'),0);
 const reference=new PerspectiveCamera(30,16/9,.15,1000);render(reference,plan('CUT'),0);
 expect(camera.position.toArray()).toEqual(reference.position.toArray());
 expect(camera.quaternion.toArray()).toEqual(reference.quaternion.toArray());expect(camera.zoom).toBe(1);
});
