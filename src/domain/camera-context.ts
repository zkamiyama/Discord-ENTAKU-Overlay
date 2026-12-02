import {resolveAvatarAnchor,studioAvatarColliders} from '../studio/avatar-collision.ts';
import type {StudioScene} from '../studio/manifest.ts';
import type {AvatarProfile} from '../assets/avatar-profile.ts';
import {avatarOccupancyBounds,avatarFramingBounds,isGaussianProfile,isMeshProfile} from '../assets/avatar-profile.ts';
import {gaussianBounds,gaussianFaceSize} from '../assets/gaussian-profile.ts';
import {meshBounds} from '../assets/mesh-profile.ts';
import type {Participant,SeatSession,SeatTransform} from '../contracts/domain.ts';
import type {DeskLayout} from '../geometry/capsule.ts';
import type {AvatarExtent} from './camera-planner.ts';

/** Cached geometry excludes speech and clocks. Rebuild only on membership,
 * seating or profile changes. Cached maps stay private to the engine. */
export class CameraContext {
  private cached?:{seats:Map<string,SeatTransform>;extents:Map<string,AvatarExtent>;presentIds:readonly string[]};
  readonly pairs=new Map<string,boolean>();
  readonly splits=new Map<string,boolean>();
  invalidate():void {this.cached=undefined;this.pairs.clear();this.splits.clear();}
  geometry(session:()=>SeatSession,layout:DeskLayout,participants:ReadonlyMap<string,Participant>,profiles:ReadonlyMap<string,AvatarProfile>,studio?:StudioScene){
    if(this.cached)return this.cached;
    const seats=new Map<string,SeatTransform>(),saved=session(),reservations=saved.reservations,hidden=new Set(saved.hiddenUserIds??[]);
    const colliders=studio?studioAvatarColliders(studio,layout.straightLength):[];
    for(const r of reservations){
      if(participants.get(r.userId)?.presence!=='present')continue;
      const seat=layout.seats[r.slotIndex]!,p=profiles.get(r.userId);
      seats.set(r.userId,p||colliders.length?{...seat,faceAnchor:resolveAvatarAnchor(seat,p,colliders)}:seat);
    }
    const extents=new Map<string,AvatarExtent>();
    for(const [id,p] of profiles){
      if(hidden.has(id))continue;
      const b=avatarFramingBounds(p),body=avatarOccupancyBounds(p);
      // Mesh assets retain their source units: estimate face size from their
      // scaled body height, never from the raw unit-conversion scale alone.
      const meshFace=(body.top-body.bottom)*.0875;
      const face=isGaussianProfile(p)?gaussianFaceSize(p):isMeshProfile(p)?{halfHeight:meshFace,halfWidth:meshFace}:{halfHeight:.14*p.scale,halfWidth:.14*p.scale*(p.faceRect[2]*p.image.width)/(p.faceRect[3]*p.image.height)};
      const anchorY=seats.get(id)?.faceAnchor[1]??1.25+p.offsetY;
      extents.set(id,{bodyHalfWidth:Math.max(-body.left,body.right),bodyTopY:anchorY+body.top,bodyBottomY:Math.max(0,anchorY+body.bottom),faceHalfHeight:face.halfHeight,faceHalfWidth:face.halfWidth,halfWidth:Math.max(-b.left,b.right)+Math.abs(p.offsetX),topY:anchorY+b.top,bottomY:Math.max(0,anchorY+b.bottom)});
      if(isGaussianProfile(p)){
        // GS volumes retain their actual depth after user scale/yaw. Images
        // keep the existing camera-facing depth approximation in the planners.
        const framing=gaussianBounds(p,p.manifest.framingBounds),body=gaussianBounds(p),face=gaussianBounds(p,p.manifest.faceBounds);
        Object.assign(extents.get(id)!,{back:framing.back,front:framing.front,bodyBack:body.back,bodyFront:body.front,faceBack:face.back,faceFront:face.front});
      }else if(isMeshProfile(p)){
        const volume=meshBounds(p);
        Object.assign(extents.get(id)!,{back:volume.back,front:volume.front,bodyBack:volume.back,bodyFront:volume.front,faceBack:volume.back,faceFront:volume.front});
      }
    }
    // Even the standard Discord icon may be displaced by a studio collider.
    if(colliders.length)for(const [id,seat] of seats)if(!profiles.has(id))extents.set(id,{halfWidth:.28,topY:seat.faceAnchor[1]+.28,bottomY:Math.max(0,seat.faceAnchor[1]-.28)});
    // Physical seat order breaks speech ties and fixes split sides. It changes
    // with this geometry, not on each clock or START/STOP event.
    const presentIds=reservations.filter(r=>seats.has(r.userId)).sort((a,b)=>a.slotIndex-b.slotIndex).map(r=>r.userId);
    return this.cached={seats,extents,presentIds};
  }
  pair(a:string,b:string,compute:()=>boolean):boolean {
    const key=[a,b].sort().join(',');if(!this.pairs.has(key))this.pairs.set(key,compute());return this.pairs.get(key)!;
  }
}
