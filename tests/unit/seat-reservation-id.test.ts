import {expect,test} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {newSession,SeatAllocator,validateSession} from '../../src/domain/seat-allocator.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import type {ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import type {KnownSeatMember} from '../../src/contracts/domain.ts';

const UTC='2026-11-30T00:00:00.000Z',USER='9007199254740993';
const avatar=(id=USER,hash='old')=>`https://cdn.discordapp.com/avatars/${id}/${hash}.png?size=256`;
const member=(id=USER):KnownSeatMember=>({userId:id,username:'guest',displayName:'Discordの名前',avatarUrl:avatar(id)});
function create(known:KnownSeatMember[]=[],source:'ipc'|'demo'|'replay'='ipc'){
 const engine=new AppEngine({source,serverEpoch:'id-tests',sessions:[{...newSession('200','session'),knownMembers:known}],utcNow:()=>UTC});
 engine.apply({type:'snapshot',channel:{channelId:'200',guildId:'300',name:'配信VC',kind:'guild-voice'},participants:[],sourceGeneration:1,receivedAtMs:0});
 engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
 return engine;
}
function reserve(engine:AppEngine,id=USER,label?:string,now=1){
 engine.reserveMemberId('200','session',id,label,engine.currentRevision,now);
}
function arrival(engine:AppEngine,id=USER,avatarUrl:string|null=avatar(id,'new'),at=10){
 engine.apply({type:'participant-upsert',participant:{...demoParticipant(id,'入室後の表示名'),username:'current-name',...(avatarUrl?{avatarUrl}:{})},sourceGeneration:1,receivedAtMs:at});
 engine.tick(at+500);
}

test('ID-only reservation has a local label, never claims Discord identity or voice presence',()=>{
 const engine=create();
 expect(engine.seatMember(USER)).toEqual({channelId:'200',sessionId:'session',source:'history',userId:USER,member:null,reserved:false});
 reserve(engine,USER,'  次のゲスト  ');
 const state=engine.snapshot(),reservation=state.session.reservations[0]!;
 expect(reservation).toMatchObject({userId:USER,slotIndex:0,label:'次のゲスト'});
 expect(reservation.member).toBeUndefined();expect(state.participants).toEqual([]);expect(state.speech).toEqual([]);
 expect(state.session.peakPresentCount).toBe(0);expect(engine.seatMembers('').members).toEqual([]);
 expect(engine.seatMember(USER)).toMatchObject({member:null,reserved:true});
});

test('first real arrival keeps reserved seat and custom avatar while updating observed identity',()=>{
 const engine=create();reserve(engine,USER,'仮の呼び名');
 const slot=engine.snapshot().session.reservations[0]!.slotIndex;
 const profile:ImageAvatarProfile={userId:USER,assetId:'a'.repeat(64),image:{mime:'image/png',width:64,height:64},faceRect:[0,0,1,1],scale:1,offsetX:0,offsetY:0};
 engine.setAvatarProfiles([profile],engine.currentRevision,2);
 arrival(engine);
 expect(engine.snapshot().session.reservations[0]).toMatchObject({userId:USER,slotIndex:slot,label:'仮の呼び名',member:{username:'current-name',displayName:'入室後の表示名',avatarUrl:avatar(USER,'new')}});
 expect(engine.seatMember(USER).member?.displayName).toBe('入室後の表示名');
 expect(engine.avatarProfiles()).toEqual([profile]);
 expect(engine.snapshot().participants[0]?.presence).toBe('present');
});

test('observed avatar survives reservation and restart; a removed or rejected avatar clears previous metadata',()=>{
 const engine=create([member()]);reserve(engine);
 const saved=engine.sessions();
 expect(saved[0]?.reservations[0]?.member?.avatarUrl).toBe(avatar());
 const restored=new AppEngine({source:'ipc',serverEpoch:'restored',sessions:saved});
 restored.apply({type:'snapshot',channel:engine.snapshot().channel,participants:[],sourceGeneration:1,receivedAtMs:0});
 restored.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
 expect(restored.seatMember(USER).member?.avatarUrl).toBe(avatar());
 arrival(restored,USER,null);
 expect(restored.seatMember(USER).member?.avatarUrl).toBeUndefined();
 expect(restored.snapshot().session.reservations[0]?.member?.avatarUrl).toBeUndefined();
 arrival(restored,USER,'https://example.invalid/avatar.png',600);
 expect(restored.seatMember(USER).member?.avatarUrl).toBeUndefined();
});

test('ID lookup is exact and cannot reuse a different VC identity',()=>{
 const engine=create([member(),member('19007199254740993')]);
 expect(engine.seatMember(USER).member?.userId).toBe(USER);
 expect(engine.seatMember('9007199254740994').member).toBeNull();
 engine.apply({type:'snapshot',channel:{channelId:'201',name:'別VC',kind:'guild-voice'},participants:[],sourceGeneration:1,receivedAtMs:1});
 expect(engine.seatMember(USER).member).toBeNull();
});

test('direct ID reservation validates canonical IDs and local labels before committing anything',()=>{
 const engine=create(),before=engine.snapshot();
 for(const id of ['0','001','18446744073709551616','1e18',' 123 ','<@123>','https://discord.com/users/123']){
  expect(()=>reserve(engine,id)).toThrow('INVALID_DISCORD_USER_ID');expect(engine.snapshot()).toEqual(before);
 }
 expect(()=>reserve(engine,USER,'x'.repeat(129))).toThrow('INVALID_SEAT_LABEL');expect(engine.snapshot()).toEqual(before);
 expect(()=>reserve(engine,USER,'bad\nlabel')).toThrow('INVALID_SEAT_LABEL');expect(engine.snapshot()).toEqual(before);
 reserve(engine,'18446744073709551615');
 expect(engine.snapshot().session.reservations[0]?.userId).toBe('18446744073709551615');
});

test('ID reservations protect duplicates, pending real arrivals and capacity',()=>{
 const engine=create();
 for(let i=1;i<=31;i++)reserve(engine,String(i),undefined,i);
 const before=engine.snapshot();
 expect(()=>reserve(engine,'1',undefined,40)).toThrow('RESERVATION_EXISTS');expect(engine.snapshot()).toEqual(before);
 engine.apply({type:'participant-upsert',participant:demoParticipant('32'),sourceGeneration:1,receivedAtMs:50});
 const pending=engine.snapshot();
 expect(()=>reserve(engine,'33',undefined,51)).toThrow('SEAT_CAPACITY_REACHED');expect(engine.snapshot()).toEqual(pending);
 engine.tick(550);
 expect(engine.snapshot().session.reservations.find(r=>r.userId==='32')?.slotIndex).toBe(31);
 expect(engine.snapshot().session.reservations.some(r=>r.userId==='33')).toBe(false);
});

test('stale contexts, replay and disconnected ID lookups or reservations are rejected',()=>{
 const engine=create(),before=engine.snapshot();
 expect(()=>engine.reserveMemberId('201','session',USER,undefined,0,1)).toThrow('SEAT_CONTEXT_CHANGED');
 expect(()=>engine.reserveMemberId('200','old',USER,undefined,0,1)).toThrow('SEAT_CONTEXT_CHANGED');
 expect(()=>engine.reserveMemberId('200','session',USER,undefined,1,1)).toThrow('REVISION_CONFLICT');
 expect(engine.snapshot()).toEqual(before);
 engine.apply({type:'connection',status:'disconnected',sourceGeneration:1,receivedAtMs:1});
 expect(()=>engine.seatMember(USER)).toThrow('MEMBERSHIP_UNCONFIRMED');
 expect(()=>reserve(engine)).toThrow('MEMBERSHIP_UNCONFIRMED');
 const replay=create([],'replay');
 expect(()=>replay.seatMember(USER)).toThrow('REPLAY_READ_ONLY');expect(()=>reserve(replay)).toThrow('REPLAY_READ_ONLY');
});

test('failed ID reservation commit restores all state and never leaves a fabricated history entry',()=>{
 const engine=create(),before=engine.snapshot(),sessions=engine.sessions();let commits=0;
 expect(()=>engine.reserveMemberId('200','session',USER,'メモ',0,1,()=>{commits++;throw new Error('SETTINGS_WRITE_FAILED');})).toThrow('SETTINGS_WRITE_FAILED');
 expect(commits).toBe(1);expect(engine.snapshot()).toEqual(before);expect(engine.sessions()).toEqual(sessions);
 expect(engine.seatMember(USER)).toMatchObject({reserved:false,member:null});
});

test('session validation rejects identity avatars for another ID and preserves a label without identity',()=>{
 const allocator=new SeatAllocator(newSession('200','session'));allocator.reserveId(USER,UTC,'未入室のゲスト');
 const saved=validateSession(JSON.parse(JSON.stringify(allocator.snapshot())));
 expect(saved.reservations[0]?.label).toBe('未入室のゲスト');expect(saved.knownMembers).toBeUndefined();expect(saved.reservations[0]?.member).toBeUndefined();
 expect(()=>validateSession({...saved,knownMembers:[{...member(),avatarUrl:avatar('123')}]})).toThrow('INVALID_KNOWN_MEMBER');
 expect(()=>validateSession({...saved,reservations:[{...saved.reservations[0]!,member:{...member(),avatarUrl:avatar('123')}}]})).toThrow('INVALID_RESERVATION_MEMBER');
});
