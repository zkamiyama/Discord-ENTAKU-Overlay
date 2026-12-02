import {expect,test} from 'bun:test';
import type {AppSnapshot,ProviderEvent,SeatSession} from '../../src/contracts/domain.ts';
import type {ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {newSession,SeatAllocator,validateSession} from '../../src/domain/seat-allocator.ts';
import {TABLE} from '../../src/domain/defaults.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {cameraPose,sampleSeat,sampleStage} from '../../src/web/overlay/stage-frame.ts';

const UTC='2026-12-01T00:00:00.000Z';
const ids=(count:number)=>Array.from({length:count},(_,i)=>String(i+1));
const event=(users:string[],channelId='200',at=0):ProviderEvent=>({type:'snapshot',channel:{channelId,name:'Studio',kind:'guild-voice'},participants:users.map(userId=>({...demoParticipant(userId),channelId})),sourceGeneration:1,receivedAtMs:at});
function create(users:string[],sessions?:SeatSession[],source:AppSnapshot['source']='ipc'){
 const engine=new AppEngine({source,serverEpoch:'test',sessions,utcNow:()=>UTC});
 engine.apply(event(users));engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
 return engine;
}
function visible(engine:AppEngine,userId:string,show:boolean,now=4000,commit?:()=>void){
 const session=engine.snapshot().session;
 engine.setSeatVisibility(session.channelId,session.sessionId,userId,show,engine.currentRevision,now,commit);
}
const seated=(engine:AppEngine)=>engine.snapshot().session.reservations.map(r=>r.userId);

test('hiding an in-VC member compacts seats, shrinks the desk and preserves voice membership',()=>{
 const engine=create(ids(9));engine.tick(3000);const before=engine.snapshot();
 visible(engine,'3',false);
 const after=engine.snapshot();
 expect(after.participants).toEqual(before.participants);
 expect(after.session.hiddenUserIds).toEqual(['3']);
 expect(seated(engine)).toEqual(['1','2','4','5','6','7','8','9']);
 expect(after.session.reservations.map(r=>r.slotIndex)).toEqual([0,1,2,3,4,5,6,7]);
 expect(after.session.capacity).toBe(8);expect(after.straightLength).toBeLessThan(before.straightLength);
 expect(after.session.growthAnchorLength).toBe(before.session.growthAnchorLength);
 expect(after.seats[0]!.position).toEqual(before.seats[0]!.position);
 expect(validateSession(after.session)).toEqual(after.session);
});

test('only explicit hiding compacts: ordinary departure and return retain their reservation',()=>{
 const engine=create(ids(8));engine.tick(3000);const before=engine.snapshot();
 engine.apply({type:'participant-left',userId:'3',sourceGeneration:1,receivedAtMs:3100});engine.tick(3700);
 expect(engine.snapshot().session.reservations).toEqual(before.session.reservations);
 expect(engine.snapshot().straightLength).toBe(before.straightLength);
 engine.apply(event(ids(8),'200',3800));
 expect(engine.snapshot().session.reservations).toEqual(before.session.reservations);
});

test('hiding the widest avatar recalculates local gaps; showing retains its profile and grows again',()=>{
 const profile:ImageAvatarProfile={userId:'2',assetId:'a'.repeat(64),image:{width:1000,height:1000,mime:'image/png'},faceRect:[.4,.1,.2,.2],scale:1.5,offsetX:0,offsetY:0};
 const engine=create(ids(7));engine.setAvatarProfiles([profile],engine.currentRevision,2000);engine.tick(3500);
 const before=engine.snapshot();expect(before.session.seatPitch).toBe(TABLE.seatPitch);
 expect(before.session.avatarSpacing!.rowGaps.some(gap=>gap>TABLE.seatPitch)).toBe(true);
 visible(engine,'2',false,4000);
 const hidden=engine.snapshot();expect(hidden.session.seatPitch).toBe(TABLE.seatPitch);
 expect(hidden.session.avatarSpacing!.rowGaps.every(gap=>Math.abs(gap-TABLE.seatPitch)<1e-8)).toBe(true);
 expect(hidden.straightLength).toBeLessThan(before.straightLength);expect(hidden.avatarProfiles).toEqual(before.avatarProfiles);
 visible(engine,'2',true,6000);
 expect(engine.snapshot().session.seatPitch).toBe(before.session.seatPitch);
 expect(engine.snapshot().session.avatarSpacing!.rowGaps.some(gap=>gap>TABLE.seatPitch)).toBe(true);
 expect(engine.snapshot().avatarProfiles).toEqual(before.avatarProfiles);
 expect(seated(engine).at(-1)).toBe('2');
});

test('a hidden avatar profile cannot enlarge the normal or disconnected wide camera',()=>{
 const profile:ImageAvatarProfile={userId:'2',assetId:'a'.repeat(64),image:{width:1000,height:1000,mime:'image/png'},faceRect:[.4,.1,.2,.2],scale:1.8,offsetX:0,offsetY:0};
 const engine=create(ids(6));engine.setAvatarProfiles([profile],engine.currentRevision,2000);engine.tick(3500);
 visible(engine,'2',false,4000);const hidden=engine.snapshot();
 expect(cameraPose(hidden,5000,false)).toEqual(cameraPose({...hidden,avatarProfiles:[]},5000,false));
 engine.setAvatarProfiles([],engine.currentRevision,6000);
 expect(engine.snapshot().camera.to).toEqual(hidden.camera.to);
 expect(engine.snapshot().seats).toEqual(hidden.seats);expect(engine.snapshot().straightLength).toBe(hidden.straightLength);
});

test('compaction preserves surviving moderator identities and chooses a valid replacement',()=>{
 const engine=create(ids(8));engine.control({type:'moderators',userIds:['2','7']},engine.currentRevision,2000);
 visible(engine,'3',false);
 expect(engine.snapshot().session.moderatorIds).toEqual(['2','7']);
 expect(engine.snapshot().session.moderatorSlots).toEqual([1,5]);
 visible(engine,'2',false,6000);
 expect(engine.snapshot().session.moderatorIds).toEqual(['7']);
 expect(engine.snapshot().session.moderatorSlots).toEqual([4]);
 visible(engine,'7',false,8000);
 expect(engine.snapshot().session.moderatorIds).toEqual(['1']);
 expect(validateSession(engine.snapshot().session)).toEqual(engine.snapshot().session);
});

test('hidden members survive snapshots, rejoin, restart, channel switches and new-session',()=>{
 const engine=create(ids(6));visible(engine,'2',false);
 engine.apply(event(ids(6),'200',5000));expect(seated(engine)).not.toContain('2');
 engine.apply({type:'connection',status:'disconnected',sourceGeneration:1,receivedAtMs:5100});
 engine.apply(event(ids(6),'200',5200));engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:5201});
 expect(seated(engine)).not.toContain('2');
 engine.apply({type:'participant-left',userId:'2',sourceGeneration:1,receivedAtMs:5300});engine.tick(6000);
 expect(engine.participant('2')?.presence).toBe('absent');expect(engine.participant('2')?.displayName).toBe(demoParticipant('2').displayName);
 engine.apply(event(ids(6),'200',6100));expect(seated(engine)).not.toContain('2');
 engine.apply(event(['2'],'201',6200));expect(seated(engine)).toContain('2');
 engine.apply(event(ids(6),'200',6300));expect(seated(engine)).not.toContain('2');
 engine.control({type:'new-session'},engine.currentRevision,6400);
 expect(engine.snapshot().session.hiddenUserIds).toEqual(['2']);expect(seated(engine)).not.toContain('2');
 const restored=create(ids(6),engine.sessions());
 expect(restored.snapshot().session.hiddenUserIds).toEqual(['2']);expect(seated(restored)).not.toContain('2');
 visible(restored,'2',true);
 expect(restored.snapshot().session.hiddenUserIds??[]).toEqual([]);expect(seated(restored)).toContain('2');
});

test('showing a hidden absent member clears their exclusion without manufacturing a reservation',()=>{
 const engine=create(['1','2']);visible(engine,'2',false);
 engine.apply({type:'participant-left',userId:'2',sourceGeneration:1,receivedAtMs:4100});engine.tick(4700);
 visible(engine,'2',true,5000);
 expect(seated(engine)).not.toContain('2');expect(engine.participant('2')).toBeUndefined();
 engine.apply(event(['1','2'],'200',6000));expect(seated(engine)).toContain('2');
});

test('explicit hide immediately cancels a current camera, including at minimum table capacity',()=>{
 for(const hold of [false,true]){
  const engine=create(['1','2']);engine.tick(3000);
  if(hold)engine.control({type:'mode',mode:'HOLD'},engine.currentRevision,3000);
  engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['2']}},engine.currentRevision,3001);
  expect(engine.snapshot().camera.shot.kind).toBe('SINGLE');
  visible(engine,'2',false,3100);
  expect(engine.snapshot().session.capacity).toBe(4);expect(engine.snapshot().camera.shot.kind).toBe('WIDE');
  expect(engine.snapshot().mode).toBe(hold?'HOLD':'AUTO');expect(engine.snapshot().autoResumeAtMs).toBeNull();
  engine.apply({type:'speaking',userId:'2',state:'active',sourceGeneration:1,receivedAtMs:3200});engine.tick(20000);
  expect(engine.snapshot().camera.shot.userIds).not.toContain('2');
  expect(()=>engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['2']}},engine.currentRevision,20001)).toThrow('TARGET_NOT_PRESENT');
 }
});

test('hiding a queued manual target cannot restore it after layout motion ends',()=>{
 const engine=create(ids(9));engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['3']}},0,100);
 expect(engine.snapshot().mode).toBe('MANUAL');visible(engine,'3',false,200);engine.tick(10000);
 expect(engine.snapshot().mode).toBe('AUTO');expect(engine.snapshot().autoResumeAtMs).toBeNull();
 expect(engine.snapshot().camera.shot.userIds).not.toContain('3');
});

test('rapid hides animate every remaining user from their own interpolated position',()=>{
 const engine=create(ids(9));engine.tick(3000);visible(engine,'3',false,4000);
 const first=engine.snapshot(),at=4400,sampled=sampleStage(first,at);
 const positions=new Map(first.session.reservations.map(r=>[r.userId,sampleSeat(first.seats[r.slotIndex]!,first.layoutMotion?.fromSeats[r.slotIndex],sampled.progress)]));
 visible(engine,'5',false,at);
 const second=engine.snapshot(),motion=second.layoutMotion!;
 expect(motion.fromStraightLength).toBe(sampled.length);expect(motion.fromDeskOffsetZ).toBe(sampled.offsetZ);
 for(const reservation of second.session.reservations){
  expect(motion.fromSeats[reservation.slotIndex]?.position).toEqual(positions.get(reservation.userId)?.position);
  expect(motion.fromSeats[reservation.slotIndex]?.baseYawRad).toBe(positions.get(reservation.userId)?.baseYawRad);
 }
});

test('an arrival during shrink continues the current desk and user positions without snapping',()=>{
 const engine=create(ids(9));engine.tick(3000);visible(engine,'3',false,4000);
 const shrinking=engine.snapshot(),at=4510,sampled=sampleStage(shrinking,at);
 const positions=new Map(shrinking.session.reservations.map(r=>[r.userId,sampleSeat(shrinking.seats[r.slotIndex]!,shrinking.layoutMotion?.fromSeats[r.slotIndex],sampled.progress)]));
 engine.apply({type:'participant-upsert',participant:{...demoParticipant('10'),channelId:'200'},sourceGeneration:1,receivedAtMs:4010});engine.tick(at);
 const growing=engine.snapshot(),motion=growing.layoutMotion!;
 expect(growing.session.capacity).toBe(9);expect(growing.straightLength).toBeGreaterThan(shrinking.straightLength);
 expect(motion.startMs).toBe(at);expect(motion.fromStraightLength).toBe(sampled.length);expect(motion.fromDeskOffsetZ).toBe(sampled.offsetZ);
 for(const reservation of growing.session.reservations){
  const previous=positions.get(reservation.userId);if(!previous)continue;
  expect(motion.fromSeats[reservation.slotIndex]?.position).toEqual(previous.position);
  expect(motion.fromSeats[reservation.slotIndex]?.baseYawRad).toBe(previous.baseYawRad);
 }
});

test('a new session discards interpolation from the previous seat map before allocating',()=>{
 const engine=create(ids(9));engine.tick(3000);visible(engine,'3',false,4000);
 engine.control({type:'new-session'},engine.currentRevision,4400);
 const reset=engine.snapshot();expect(reset.session.hiddenUserIds).toEqual(['3']);
 expect(reset.layoutMotion?.fromStraightLength).toBeCloseTo(1.9,10);expect(reset.layoutMotion?.fromDeskOffsetZ).toBe(0);
 expect(reset.layoutMotion?.fromSeats).toHaveLength(TABLE.minSeats);
 expect(reset.layoutMotion?.fromSeats[0]?.position[2]).toBeCloseTo(-2.85,10);
});

test('hiding frees seats for existing waiting users and showing keeps their priority',()=>{
 const engine=create(ids(34));visible(engine,'1',false);
 expect(engine.snapshot().session.capacity).toBe(32);expect(seated(engine)).toContain('33');expect(engine.snapshot().session.waitingUserIds).toEqual(['34']);
 visible(engine,'1',true,6000);expect(engine.snapshot().session.waitingUserIds).toEqual(['34','1']);
 visible(engine,'2',false,8000);expect(seated(engine)).toContain('34');expect(engine.snapshot().session.waitingUserIds).toEqual(['1']);
 visible(engine,'1',false,10000);expect(engine.snapshot().session.waitingUserIds).toEqual([]);
 expect(engine.snapshot().session.hiddenUserIds).toEqual(['2','1']);
});

test('a member hidden inside the arrival debounce never claims a seat',()=>{
 const engine=create(ids(4));engine.tick(3000);
 engine.apply({type:'participant-upsert',participant:{...demoParticipant('5'),channelId:'200'},sourceGeneration:1,receivedAtMs:3100});
 visible(engine,'5',false,3200);engine.tick(4000);
 expect(engine.participant('5')?.presence).toBe('present');expect(seated(engine)).toEqual(ids(4));
 expect(engine.snapshot().session.capacity).toBe(4);
});

test('all hidden members leave a valid minimum desk and repeated commands are idempotent',()=>{
 const engine=create(['1','2']);visible(engine,'1',false);visible(engine,'2',false,5000);
 expect(seated(engine)).toEqual([]);expect(engine.snapshot().session.capacity).toBe(TABLE.minSeats);
 expect(validateSession(engine.snapshot().session)).toEqual(engine.snapshot().session);
 const before=engine.snapshot();let commits=0;
 visible(engine,'2',false,6000,()=>commits++);expect(engine.snapshot()).toEqual(before);expect(commits).toBe(0);
 visible(engine,'2',true,7000);const shown=engine.snapshot();
 visible(engine,'2',true,8000,()=>commits++);expect(engine.snapshot()).toEqual(shown);expect(commits).toBe(0);
});

test('visibility guards and failed durable writes cannot partially change the scene',()=>{
 const engine=create(ids(9)),session=engine.snapshot().session,before=engine.snapshot(),sessions=engine.sessions();
 expect(()=>engine.setSeatVisibility('201',session.sessionId,'1',false,0,100)).toThrow('SEAT_CONTEXT_CHANGED');
 expect(()=>engine.setSeatVisibility('200','wrong','1',false,0,100)).toThrow('SEAT_CONTEXT_CHANGED');
 expect(()=>engine.setSeatVisibility('200',session.sessionId,'1',false,1,100)).toThrow('REVISION_CONFLICT');
 expect(()=>visible(engine,'99',false,100)).toThrow('TARGET_NOT_PRESENT');
 expect(()=>visible(engine,'1',false,100,()=>{throw new Error('SETTINGS_WRITE_FAILED');})).toThrow('SETTINGS_WRITE_FAILED');
 expect(engine.snapshot()).toEqual(before);expect(engine.sessions()).toEqual(sessions);
 engine.apply({type:'connection',status:'disconnected',sourceGeneration:1,receivedAtMs:200});
 expect(()=>visible(engine,'1',false,300)).toThrow('MEMBERSHIP_UNCONFIRMED');
 expect(()=>visible(create(['1'],undefined,'replay'),'1',false)).toThrow('REPLAY_READ_ONLY');
});

test('hidden IDs validate as bounded, unique and disjoint from reservations and waiting users',()=>{
 const session=newSession('200','test');expect(validateSession(session)).toEqual(session);
 for(const hiddenUserIds of [null,['x'],['1','1'],[1],new Array(1),ids(513)])expect(()=>validateSession({...session,hiddenUserIds})).toThrow('INVALID_HIDDEN_USERS');
 const allocator=new SeatAllocator(session);allocator.updatePresent(ids(33),UTC);
 for(const userId of ['1','33'])expect(()=>validateSession({...allocator.snapshot(),hiddenUserIds:[userId]})).toThrow('INVALID_HIDDEN_USERS');
 allocator.setVisible('1',false);expect(validateSession(allocator.snapshot())).toEqual(allocator.snapshot());
 const restored=new SeatAllocator(allocator.snapshot());restored.updatePresent(ids(33),UTC);expect(restored.snapshot().reservations.some(r=>r.userId==='1')).toBe(false);
 const full=new SeatAllocator({...session,hiddenUserIds:ids(512)});
 expect(()=>full.setVisible('513',false)).toThrow('SEAT_VISIBILITY_LIMIT_REACHED');expect(full.snapshot().hiddenUserIds).toHaveLength(512);
});

test('hidden members cannot be silently reintroduced by either reservation API',()=>{
 const engine=create(['1','2']);visible(engine,'2',false);const session=engine.snapshot().session,before=engine.snapshot();
 expect(()=>engine.reserveMembers('200',session.sessionId,['2'],engine.currentRevision,5000)).toThrow('SEAT_MEMBER_HIDDEN');
 expect(()=>engine.reserveMemberId('200',session.sessionId,'2',undefined,engine.currentRevision,5000)).toThrow('SEAT_MEMBER_HIDDEN');
 expect(engine.snapshot()).toEqual(before);
});
