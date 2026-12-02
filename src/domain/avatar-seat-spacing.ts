import {avatarBounds,avatarOccupancyBounds,isImageProfile,requiredAvatarPitch,type AvatarProfile} from '../assets/avatar-profile.ts';
import type {AvatarSeatSpacing,SeatSession,SeatTransform} from '../contracts/domain.ts';
import {makeLayout} from '../geometry/capsule.ts';
import type {SeatingSettings} from '../studio/seating.ts';
import {TABLE} from './defaults.ts';

interface Footprint {
 left:number;right:number;faceLeft:number;faceRight:number;width:number;radius:number;
 image:boolean;customImage:boolean;
}
interface Interval {lo:number;hi:number;faceLo:number;faceHi:number;body:Footprint;slot:number}
function footprint(profile?:AvatarProfile):Footprint {
 if(!profile)return {left:-.28,right:.28,faceLeft:-.28,faceRight:.28,width:.56,radius:.28,image:true,customImage:false};
 const image=isImageProfile(profile),bounds=avatarOccupancyBounds(profile),offset=profile.offsetX;
 // 3D avatars retain their existing bounded global seat pitch. Their authored
 // offsets can intentionally place them far from the rail; do not stretch it to those offsets.
 if(!image){const radius=(requiredAvatarPitch(profile)-.12)/2;return {left:-radius,right:radius,faceLeft:-.14,faceRight:.14,width:2*radius,radius,image:false,customImage:false};}
 const left=bounds.left+offset,right=bounds.right+offset;
 const front=avatarBounds(profile),faceWidth=(front.right-front.left)*profile.faceRect[2];
 const backWidth=profile.back?(.28*profile.scale*profile.back.faceRect[2]*profile.back.image.width/(profile.back.faceRect[3]*profile.back.image.height)):0;
 const halfFace=Math.max(faceWidth,backWidth)/2;
 return {left,right,faceLeft:offset-halfFace,faceRight:offset+halfFace,width:Math.max(0,right-left),radius:Math.max(Math.abs(left),Math.abs(right)),image:true,customImage:true};
}
function interval(body:Footprint,seat:SeatTransform):Interval {
 // Local +X projects onto -Z on the left rail and +Z on the right rail.
 const sign=seat.zone==='left'?-1:1;
 return {lo:sign>0?body.left:-body.right,hi:sign>0?body.right:-body.left,
  faceLo:sign>0?body.faceLeft:-body.faceRight,faceHi:sign>0?body.faceRight:-body.faceLeft,body,slot:seat.slotIndex};
}
function requiredGap(a:Interval,b:Interval,pitch:number,ratio:number):number {
 const images=a.body.image&&b.body.image;
 const allowed=images?ratio*Math.min(a.body.width,b.body.width):0;
 // The ratio describes actual BB overlap, so it is not cancelled by another
 // image margin. The face rectangles and the standard seat pitch remain separate lower bounds.
 return Math.max(pitch,a.hi-b.lo-allowed+(images?0:.12),a.faceHi-b.faceLo+.06);
}

/** Local silhouette constraints preserve opposing rows without letting one image
 * set every row's gap. Check earlier rows too: an asymmetric wide image may reach
 * past a narrow immediate neighbour. */
export function avatarSeatSpacing(session:SeatSession,profiles:ReadonlyMap<string,AvatarProfile>,settings:SeatingSettings):{
 spacing:AvatarSeatSpacing;pairDistance:(a:SeatTransform,b:SeatTransform)=>number;
} {
 const pitch=session.seatPitch??TABLE.seatPitch;
 const seats=makeLayout(session.capacity,pitch,session.moderatorSlots).seats;
 const assigned=new Map(session.reservations.map(r=>[r.slotIndex,profiles.get(r.userId)]));
 const bodies=seats.map(seat=>footprint(assigned.get(seat.slotIndex)));
 const group=(zone:SeatTransform['zone'])=>seats.filter(s=>s.zone===zone).sort((a,b)=>(a.row??a.position[0])-(b.row??b.position[0])).map(seat=>interval(bodies[seat.slotIndex]!,seat));
 const left=group('left'),right=group('right'),hosts=group('moderator'),positions=[0],rowGaps:number[]=[];
 for(let row=1;row<left.length;row++){
  let gap=pitch;
  for(let previous=0;previous<row;previous++)for(const side of [left,right]){
   gap=Math.max(gap,requiredGap(side[previous]!,side[row]!,pitch,settings.imageOverlapRatio)-(positions[row-1]!-positions[previous]!));
  }
  rowGaps.push(gap);positions.push(positions[row-1]!+gap);
 }
 const moderatorGap=hosts.length===2?requiredGap(hosts[0]!,hosts[1]!,pitch,settings.imageOverlapRatio):pitch;
 const backoffs=seats.map(()=>0);
 const stagger=(line:Interval[],locations:number[])=>{
  for(let i=0;i<line.length;i++)for(let j=i+1;j<line.length;j++){
   const a=line[i]!,b=line[j]!;
   if(!a.body.image||!b.body.image)continue;
   const overlap=Math.min(locations[i]!+a.hi,locations[j]!+b.hi)-Math.max(locations[i]!+a.lo,locations[j]!+b.lo);
   if(overlap<=1e-7||Math.abs(a.body.width-b.body.width)<1e-7)continue;
   const wide=a.body.width>b.body.width?a:b,narrow=wide===a?b:a;
   if(!wide.body.customImage)continue;
   const ratio=Math.min(1,wide.body.width/Math.max(narrow.body.width,1e-7)-1);
   backoffs[wide.slot]=Math.max(backoffs[wide.slot]!,settings.maxImageBackoff*ratio);
  }
 };
 stagger(left,positions);stagger(right,positions);stagger(hosts,[0,moderatorGap]);
 return {spacing:{rowGaps,moderatorGap,backoffs},pairDistance:(a,b)=>a.zone===b.zone?pitch:Math.max(pitch,bodies[a.slotIndex]!.radius+bodies[b.slotIndex]!.radius+.12)};
}
