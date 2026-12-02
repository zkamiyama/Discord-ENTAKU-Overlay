import {isGaussianProfile,isMeshProfile,type AvatarProfile} from '../assets/avatar-profile.ts';
import type {SeatTransform,Vec3} from '../contracts/domain.ts';

/** Place the face at its assigned seat plus the authored seat-local offset.
 * Studio geometry affects cards, never an avatar's position or camera target. */
export function desiredAvatarAnchor(seat:SeatTransform,profile?:AvatarProfile):Vec3{
 if(!profile)return [...seat.faceAnchor];
 const yaw=seat.baseYawRad,z=isGaussianProfile(profile)||isMeshProfile(profile)?profile.offsetZ:0;
 return [seat.faceAnchor[0]+Math.cos(yaw)*profile.offsetX+Math.sin(yaw)*z,seat.faceAnchor[1]+profile.offsetY,seat.faceAnchor[2]-Math.sin(yaw)*profile.offsetX+Math.cos(yaw)*z];
}
