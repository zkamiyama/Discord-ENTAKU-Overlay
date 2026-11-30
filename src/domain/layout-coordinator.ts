import {requiredAvatarPitch,type AvatarProfile} from '../assets/avatar-profile.ts';
import {makeSessionLayout,type DeskLayout} from '../geometry/capsule.ts';
import {TABLE} from './defaults.ts';
import type {SeatAllocator} from './seat-allocator.ts';
import type {AppSnapshot,SeatTransform} from '../contracts/domain.ts';
import {MathUtils} from 'three';

/** Sample the in-flight layout before a new visibility edit changes slot IDs. */
export function sampleSeatLayout(layout:DeskLayout,motion:AppSnapshot['layoutMotion'],now:number):DeskLayout {
 if(!motion||motion.durationMs<=0)return layout;
 const progress=MathUtils.smootherstep(MathUtils.clamp((now-motion.startMs)/motion.durationMs,0,1),0,1);
 if(progress>=1)return layout;
 const seats=layout.seats.map(target=>{
  const old=motion.fromSeats[target.slotIndex];if(!old)return target;
  const position=target.position.map((value,i)=>MathUtils.lerp(old.position[i]!,value,progress)) as [number,number,number];
  const yaw=old.baseYawRad+Math.atan2(Math.sin(target.baseYawRad-old.baseYawRad),Math.cos(target.baseYawRad-old.baseYawRad))*progress;
  return {...target,position,faceAnchor:[position[0],1.25,position[2]],baseYawRad:yaw,inward:[Math.sin(yaw),0,Math.cos(yaw)]} satisfies SeatTransform;
 });
 return {seats,straightLength:MathUtils.lerp(motion.fromStraightLength,layout.straightLength,progress),offsetZ:MathUtils.lerp(motion.fromDeskOffsetZ??0,layout.offsetZ??0,progress)};
}

/** Automatic growth is monotonic and locks the original moderator end. Kept independent of
 * transport clocks and camera safety so every change can use the same rules. */
export function updateSeatLayout(allocator:SeatAllocator,present:readonly string[],profiles:ReadonlyMap<string,AvatarProfile>,utc:string):DeskLayout {
 const saved=allocator.snapshot(false);
 if(saved.reservations.length)allocator.lockGrowthAnchor(makeSessionLayout(saved).straightLength);
 allocator.updatePresent(present,utc);
 const pitch=Math.max(TABLE.seatPitch,...allocator.snapshot(false).reservations.map(r=>{const p=profiles.get(r.userId);return p?requiredAvatarPitch(p):TABLE.seatPitch;}));
 allocator.expandPitch(pitch);
 const next=makeSessionLayout(allocator.snapshot(false));
 if(allocator.snapshot(false).reservations.length)allocator.lockGrowthAnchor(next.straightLength);
 allocator.retainLength(next.straightLength);
 return next;
}
