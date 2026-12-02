import {test,expect} from 'bun:test';
import {PerspectiveCamera} from 'three';
import {sampleStage,sampleSeat,setLocalCamera,cameraPose} from '../../src/web/overlay/stage-frame.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {makeLayout} from '../../src/geometry/capsule.ts';
import {platePosition} from '../../src/geometry/desk-props.ts';
import {desiredAvatarAnchor} from '../../src/studio/avatar-collision.ts';
import type {SeatTransform} from '../../src/contracts/domain.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {avatarFramePoints,fitsCameraFrame} from '../../src/domain/camera-planner.ts';
test('desk and seat animation share exact endpoints without mutating snapshots',()=>{
 const state=new AppEngine({source:'demo',serverEpoch:'test'}).snapshot(),old=makeLayout(4),next=makeLayout(8);
 state.straightLength=4;state.deskOffsetZ=2;
 state.layoutMotion={fromSeats:old.seats,fromStraightLength:0,fromDeskOffsetZ:0,startMs:1000,durationMs:1200};
 expect(sampleStage(state,0)).toEqual({length:0,offsetZ:0,progress:0});expect(sampleStage(state,2200)).toEqual({length:4,offsetZ:2,progress:1});
 const middle=sampleStage(state,1600);expect(middle).toEqual({length:2,offsetZ:1,progress:.5});
 const before=structuredClone(next.seats[1]!);const seat=sampleSeat(next.seats[1]!,old.seats[1]!,.5);expect(next.seats[1]).toEqual(before);expect(seat).not.toBe(next.seats[1]!);
 expect(sampleSeat(next.seats[1]!,old.seats[1]!,1)).toBe(next.seats[1]!);
});
test('camera presenter applies both projection parameters before avatar facing',()=>{
 const camera=new PerspectiveCamera(45,16/9,.1,100),pose={position:[1,2,3] as const,target:[0,1,0] as const,fov:22};
 setLocalCamera(camera,pose,.15);expect(camera.position.toArray()).toEqual([1,2,3]);expect(camera.fov).toBe(22);expect(camera.near).toBe(.15);
 const matrix=camera.projectionMatrix.clone();setLocalCamera(camera,pose,.15);expect(camera.projectionMatrix.equals(matrix)).toBe(true);
});
test('avatar retreat animates independently from the fixed seat and tabletop props',()=>{
 const old=makeLayout(5).seats[1]!;
 const target:SeatTransform={...old,faceAnchor:[old.faceAnchor[0]-.25,old.faceAnchor[1],old.faceAnchor[2]]};
 const saved=structuredClone({old,target});
 for(const progress of [0,.25,.5,.75,1]){
  const seat=sampleSeat(target,old,progress);
  expect(seat.position).toEqual(old.position);
  for(let axis=0;axis<3;axis++)expect(platePosition(seat)[axis]).toBeCloseTo(platePosition(old)[axis]!,12);
  expect(seat.faceAnchor[0]).toBeCloseTo(old.faceAnchor[0]-.25*progress,12);
  expect(desiredAvatarAnchor(seat)).toEqual(seat.faceAnchor);
 }
 expect({old,target}).toEqual(saved);
});
test('seat changes preserve every face-anchor component at both motion endpoints',()=>{
 const old:SeatTransform={...makeLayout(5).seats[1]!,faceAnchor:[-2.15,1.3,-.55]};
 const target:SeatTransform={...makeLayout(7).seats[3]!,faceAnchor:[-2.05,1.4,1.1]};
 expect(sampleSeat(target,old,0).faceAnchor).toEqual(old.faceAnchor);
 const middle=sampleSeat(target,old,.5);
 for(let axis=0;axis<3;axis++)expect(middle.faceAnchor[axis]).toBeCloseTo((old.faceAnchor[axis]!+target.faceAnchor[axis]!)/2,12);
 expect(sampleSeat(target,old,1)).toBe(target);
 // A newly allocated seat has no former position to interpolate from.
 expect(sampleSeat(target,undefined,.5)).toBe(target);
});
test('fallback wide follows retreating and stale avatars throughout a layout transition',()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'fallback'});
 for(const event of demoEvents())engine.apply(event);
 const state=engine.snapshot();
 state.seats=makeLayout(state.session.capacity).seats;
 state.straightLength=makeLayout(state.session.capacity).straightLength;state.deskOffsetZ=0;
 state.layoutMotion=undefined;
 state.participants=state.participants.map(p=>({...p,presence:'stale'}));
 const old=structuredClone(state.seats),front=state.seats.find(seat=>seat.zone==='front')!;
 const initial=cameraPose(state,0,false);
 state.seats=state.seats.map(seat=>seat===front?{...seat,faceAnchor:[seat.faceAnchor[0],seat.faceAnchor[1],seat.faceAnchor[2]+.6]}:seat);
 state.layoutMotion={fromSeats:old,fromStraightLength:state.straightLength,fromDeskOffsetZ:0,startMs:1000,durationMs:1200};
 const saved=structuredClone(state);
 expect(cameraPose(state,1000,false)).toEqual(initial);
 expect(cameraPose(state,2200,false)).not.toEqual(initial);
 for(const now of [1000,1300,1600,1900,2200]){
  const pose=cameraPose(state,now,false),progress=sampleStage(state,now).progress;
  const points=state.seats.flatMap(seat=>avatarFramePoints(sampleSeat(seat,old[seat.slotIndex],progress),{halfWidth:.28,topY:1.53,bottomY:.97}));
  expect(fitsCameraFrame(pose,points,.91)).toBe(true);
 }
 expect(state).toEqual(saved);
});
