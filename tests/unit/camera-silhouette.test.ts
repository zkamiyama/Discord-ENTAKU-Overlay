import {test,expect} from 'bun:test';
import {Ray,Vector3} from 'three';
import {CameraContext} from '../../src/domain/camera-context.ts';
import {avatarOccluder} from '../../src/domain/camera-composition.ts';
import {validateProfile} from '../../src/assets/avatar-profile.ts';
import {newSession} from '../../src/domain/seat-allocator.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import type {SeatTransform} from '../../src/contracts/domain.ts';

test('transparent padding does not occlude a subject even with an explicit wide camera crop',()=>{
 const profile=validateProfile({userId:'100',assetId:'a'.repeat(64),image:{width:100,height:100,mime:'image/png',alphaBounds:[.3,.1,.4,.8]},faceRect:[.4,.2,.2,.2],scale:1,offsetX:0,offsetY:0,framingRect:[0,0,1,1]});
 const seat:SeatTransform={slotIndex:0,position:[0,0,0],faceAnchor:[0,1.25,0],baseYawRad:0,inward:[0,0,1]};
 const session=newSession('200','silhouette',1);session.reservations=[{userId:'100',seatId:'seat-0',slotIndex:0,reservedAtUtc:'2026-12-02T00:00:00Z'}];
 const {extents}=new CameraContext().geometry(()=>session,{straightLength:0,seats:[seat]},new Map([['100',demoParticipant('100')]]),new Map([['100',profile]]));
 const extent=extents.get('100')!;
 expect(extent.halfWidth).toBeCloseTo(.7,12);
 expect(extent.bodyHalfWidth).toBeCloseTo(.28,12);
 const ray=new Ray(new Vector3(.5,1.25,5),new Vector3(0,0,-1));
 expect(ray.intersectsBox(avatarOccluder(seat,extent))).toBe(false);
 expect(ray.intersectsBox(avatarOccluder(seat,{...extent,bodyHalfWidth:extent.halfWidth}))).toBe(true);
});
