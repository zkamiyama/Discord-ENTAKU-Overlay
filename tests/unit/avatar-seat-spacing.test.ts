import {test,expect} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {validateSession} from '../../src/domain/seat-allocator.ts';
import {validateProfile,type AvatarProfile,type ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import {validateGaussianProfile} from '../../src/assets/gaussian-profile.ts';
import {makeLayout,makeSessionLayout} from '../../src/geometry/capsule.ts';
import {desiredAvatarAnchor} from '../../src/studio/avatar-collision.ts';
import {DEFAULT_STUDIO_SCENE} from '../../src/studio/manifest.ts';
import {DEFAULT_SEATING,type SeatingSettings} from '../../src/studio/seating.ts';
import {capturePreset,validatePreset} from '../../src/presets/schema.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {gaussianFixture} from '../helpers/gaussian.ts';
import type {AppSnapshot,ProviderEvent,SeatSession} from '../../src/contracts/domain.ts';

const UTC='2026-12-02T00:00:00Z';
const ids=(n:number)=>Array.from({length:n},(_,i)=>String(i+1));
const present=(n:number,now=0):ProviderEvent=>({type:'snapshot',channel:{channelId:'200',name:'test',kind:'guild-voice'},participants:ids(n).map(id=>demoParticipant(id)),sourceGeneration:1,receivedAtMs:now});
/** Face height .1 normalised => 2.8m full canvas width at scale one. */
function imageProfile(userId:string,width:number,left=-width/2,offsetX=0):ImageAvatarProfile {
 return validateProfile({userId,assetId:'a'.repeat(64),image:{width:1000,height:1000,mime:'image/png',alphaBounds:[.5+left/2.8,.05,width/2.8,.5]},faceRect:[.45,.1,.1,.1],scale:1,offsetX,offsetY:0});
}
function create(n:number,profiles:AvatarProfile[]=[],seating:SeatingSettings=DEFAULT_SEATING,sessions?:SeatSession[]){
 const engine=new AppEngine({source:'demo',serverEpoch:'spacing',avatarProfiles:profiles,studio:{...DEFAULT_STUDIO_SCENE,seating},sessions,utcNow:()=>UTC});
 engine.apply(present(n));engine.tick(2000);return engine;
}
const rear=(s:AppSnapshot)=>(s.deskOffsetZ??0)-s.straightLength/2;
const seat=(s:AppSnapshot,id:string)=>s.seats[s.session.reservations.find(r=>r.userId===id)!.slotIndex]!;
function expectSameGeometry(a:AppSnapshot,b:AppSnapshot){
 expect(a.seats).toEqual(b.seats);expect(a.straightLength).toBe(b.straightLength);expect(a.deskOffsetZ).toBe(b.deskOffsetZ);
}

test('one 2.4m silhouette affects its two adjacent row gaps instead of every seat',()=>{
 const s=create(11,[imageProfile('6',2.4)]).snapshot();
 expect(s.session.seatPitch).toBe(1.1);
 // (2.4 + .56) / 2 - .15 * .56 = 1.396m next to a standard icon.
 const expected=[1.1,1.396,1.396,1.1];
 expect(s.session.avatarSpacing!.rowGaps).toHaveLength(expected.length);
 expected.forEach((gap,i)=>expect(s.session.avatarSpacing!.rowGaps[i]).toBeCloseTo(gap,12));
 expect(s.straightLength).toBeCloseTo(6.892,10);
 const broad=seat(s,'6');expect(Math.hypot(broad.faceAnchor[0]-broad.position[0],broad.faceAnchor[2]-broad.position[2])).toBeCloseTo(.25,12);
 for(const id of ids(11).filter(id=>id!=='6')){
  const other=seat(s,id);expect(other.faceAnchor[0]).toBe(other.position[0]);expect(other.faceAnchor[2]).toBe(other.position[2]);
 }
});

for(const [ratio,distance] of [[0,2.4],[.15,2.04],[.5,1.2]] as const)test(`equal silhouettes respect ${ratio*100}% overlap without broadening the base pitch`,()=>{
 const s=create(9,ids(9).map(id=>imageProfile(id,2.4)),{imageOverlapRatio:ratio,maxImageBackoff:.6}).snapshot();
 expect(s.session.seatPitch).toBe(1.1);
 for(const side of ['left','right']){
  const rows=s.seats.filter(seat=>seat.zone===side).sort((a,b)=>a.row!-b.row!);
  for(let i=1;i<rows.length;i++){
   const gap=rows[i]!.position[2]-rows[i-1]!.position[2];
   expect(gap).toBeCloseTo(distance,10);expect(Math.max(0,2.4-gap)/2.4).toBeLessThanOrEqual(ratio+1e-9);
  }
 }
 expect(s.session.avatarSpacing!.backoffs.every(value=>value===0)).toBe(true);
});

test('asymmetric silhouettes and authored offsets use the facing edges of each neighbour',()=>{
 const settings={imageOverlapRatio:0,maxImageBackoff:0};
 // Both right-rail avatars extend toward each other: 1.2+.1 - (-1-.1).
 const facing=create(5,[imageProfile('3',1.4,-.2,.1),imageProfile('5',1.4,-1,-.1)],settings).snapshot();
 expect(seat(facing,'5').position[2]-seat(facing,'3').position[2]).toBeCloseTo(2.4,10);
 // Reversing the overhangs needs only the standard seat pitch.
 const away=create(5,[imageProfile('3',1.4,-1,-.1),imageProfile('5',1.4,-.2,.1)],settings).snapshot();
 expect(seat(away,'5').position[2]-seat(away,'3').position[2]).toBeCloseTo(1.1,10);
});

test('face rectangles remain separate even when body overlap is set to fifty percent',()=>{
 const profiles=[imageProfile('3',1.6,-.8,.1),imageProfile('5',1.6,-.8,-.1)].map(p=>validateProfile({...p,faceRect:[.25,.1,.5,.1]}));
 const s=create(5,profiles,{imageOverlapRatio:.5,maxImageBackoff:.25}).snapshot();
 const a=desiredAvatarAnchor(seat(s,'3'),profiles[0]),b=desiredAvatarAnchor(seat(s,'5'),profiles[1]);
 // Each selected face is 1.4m wide; their adjacent edges must not cross.
 expect(b[2]-.7).toBeGreaterThanOrEqual(a[2]+.7-1e-9);
});

test('transparent canvas padding leaves physical spacing and retreat unchanged',()=>{
 const profile=imageProfile('6',2.4),padded=validateProfile({...profile,image:{...profile.image,width:2000,alphaBounds:[.5-1.2/5.6,.05,2.4/5.6,.5]},faceRect:[.475,.1,.05,.1]});
 const a=create(11,[profile]).snapshot(),b=create(11,[padded]).snapshot();
 expect(a.straightLength).toBeCloseTo(b.straightLength,10);
 for(let i=0;i<a.seats.length;i++)for(let axis=0;axis<3;axis++){
  expect(a.seats[i]!.position[axis]).toBeCloseTo(b.seats[i]!.position[axis]!,10);
  expect(a.seats[i]!.faceAnchor[axis]).toBeCloseTo(b.seats[i]!.faceAnchor[axis]!,10);
 }
});

test('backoff can be disabled independently from the overlap ratio',()=>{
 const s=create(11,[imageProfile('6',2.4)],{imageOverlapRatio:.15,maxImageBackoff:0}).snapshot();
 expect(s.session.avatarSpacing!.rowGaps[1]).toBeCloseTo(1.396,12);
 for(const seat of s.seats){expect(seat.faceAnchor[0]).toBe(seat.position[0]);expect(seat.faceAnchor[2]).toBe(seat.position[2]);}
});

test('departures keep reserved geometry and added rows retain the moderator and existing rows',()=>{
 const engine=create(11,[imageProfile('6',2.4)]),initial=engine.snapshot();
 engine.apply({type:'participant-left',userId:'6',sourceGeneration:1,receivedAtMs:3000});engine.tick(3600);
 expectSameGeometry(engine.snapshot(),initial);expect(engine.snapshot().session.reservations).toEqual(initial.session.reservations);
 engine.apply(present(13,5000));const grown=engine.snapshot();
 expect(rear(grown)).toBeCloseTo(rear(initial),12);
 for(const id of ids(11))for(let axis=0;axis<3;axis++){
  expect(seat(grown,id).position[axis]).toBeCloseTo(seat(initial,id).position[axis]!,10);
  expect(seat(grown,id).faceAnchor[axis]).toBeCloseTo(seat(initial,id).faceAnchor[axis]!,10);
 }
});

test('profile and overlap-setting edits shrink local spacing without losing reservations or the rear anchor',()=>{
 const engine=create(11,[imageProfile('6',2.4)],{imageOverlapRatio:0,maxImageBackoff:.25}),initial=engine.snapshot();
 engine.setStudioScene({...initial.studio,seating:{imageOverlapRatio:.5,maxImageBackoff:.25}},engine.currentRevision,3000);
 const overlap=engine.snapshot();expect(overlap.straightLength).toBeLessThan(initial.straightLength);expect(rear(overlap)).toBeCloseTo(rear(initial),12);
 engine.setAvatarProfiles([imageProfile('6',.8)],engine.currentRevision,5000);
 const narrow=engine.snapshot();expect(narrow.straightLength).toBeLessThan(overlap.straightLength);expect(rear(narrow)).toBeCloseTo(rear(initial),12);
 expect(narrow.session.reservations).toEqual(initial.session.reservations);expect(narrow.session.avatarSpacing!.rowGaps.every(gap=>gap===1.1)).toBe(true);
 expect(seat(narrow,'1').position).toEqual(seat(initial,'1').position);
});

test('legacy global image pitch is recalculated once while retaining its moderator end',()=>{
 const legacy=structuredClone(create(11).snapshot().session);delete legacy.avatarSpacing;
 legacy.seatPitch=2.8;legacy.straightLengthFloor=makeLayout(11,2.8).straightLength;legacy.growthAnchorLength=legacy.straightLengthFloor;
 const before=makeSessionLayout(legacy),after=create(11,[imageProfile('6',2.4)],DEFAULT_SEATING,[legacy]).snapshot();
 expect(after.session.seatPitch).toBe(1.1);expect(after.straightLength).toBeLessThan(before.straightLength);
 expect(after.session.reservations).toEqual(legacy.reservations);
 for(let axis=0;axis<3;axis++)expect(after.seats[0]!.position[axis]).toBeCloseTo(before.seats[0]!.position[axis]!,10);
 expect(validateSession(after.session)).toEqual(after.session);
});

test('sessions and JSON presets restore the exact local spacing and avatar depth',()=>{
 const engine=create(11,[imageProfile('6',2.4)]),initial=engine.snapshot();
 const restored=create(11,initial.avatarProfiles,initial.studio.seating!,JSON.parse(JSON.stringify(engine.sessions())));
 expectSameGeometry(restored.snapshot(),initial);
 const preset=validatePreset(JSON.parse(JSON.stringify(capturePreset(initial,'system'))));
 engine.setAvatarProfiles([],engine.currentRevision,3000);engine.applyPreset(preset,engine.currentRevision,5000);
 expectSameGeometry(engine.snapshot(),initial);expect(engine.snapshot().session.avatarSpacing).toEqual(initial.session.avatarSpacing);
});

test('co-hosts, front seats and corners stay finite through the maximum capacity',()=>{
 for(const count of [4,5,8,9,16,31,32])for(const moderators of [['1'],['1','2']]){
  const engine=create(count,ids(count).map((id,i)=>imageProfile(id,i%3===0?2.4:1.2)),{imageOverlapRatio:.15,maxImageBackoff:.6});
  engine.control({type:'moderators',userIds:moderators},engine.currentRevision,3000);
  const s=engine.snapshot();expect(s.seats).toHaveLength(count);expect(Number.isFinite(s.straightLength)).toBe(true);expect(s.straightLength).toBeLessThan(100);
  for(const seat of s.seats){
   expect([...seat.position,...seat.faceAnchor,...seat.inward,seat.baseYawRad].every(Number.isFinite)).toBe(true);
   expect(Math.hypot(seat.faceAnchor[0]-seat.position[0],seat.faceAnchor[2]-seat.position[2])).toBeLessThanOrEqual(.6+1e-9);
  }
  expect(validateSession(s.session)).toEqual(s.session);
 }
});

test('a Gaussian body retains the existing global safety pitch regardless of image overlap',()=>{
 const gaussian=validateGaussianProfile({kind:'gaussian',userId:'6',assetId:'b'.repeat(64),manifest:gaussianFixture().manifest,scale:2,offsetX:0,offsetY:0,offsetZ:0,yawRad:0});
 const strict=create(11,[gaussian],{imageOverlapRatio:0,maxImageBackoff:.25}).snapshot();
 const relaxed=create(11,[gaussian],{imageOverlapRatio:.5,maxImageBackoff:.6}).snapshot();
 // Fixture body is .76m wide at scale one, plus the established .12m margin.
 expect(strict.session.seatPitch).toBeCloseTo(1.64,10);expect(relaxed.session.seatPitch).toBe(strict.session.seatPitch);
 expectSameGeometry(strict,relaxed);expect(strict.session.avatarSpacing!.backoffs.every(value=>value===0)).toBe(true);
});
