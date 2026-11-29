import {expect,test} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {newSession,SeatAllocator,validateSession} from '../../src/domain/seat-allocator.ts';
import {parseSeatMemberPage,MAX_KNOWN_SEAT_MEMBERS} from '../../src/contracts/seat-members.ts';
import type {KnownSeatMember,ProviderEvent,SeatSession} from '../../src/contracts/domain.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {capturePreset} from '../../src/presets/schema.ts';

const UTC='2026-11-29T00:00:00.000Z';
const member=(id:string):KnownSeatMember=>({userId:id,username:`member${id}`,displayName:`出演者 ${id}`});
const participant=(id:string,channelId='200')=>({...demoParticipant(id),...member(id),channelId});
const snapshot=(ids:string[],channelId='200',at=0):Extract<ProviderEvent,{type:'snapshot'}>=>({type:'snapshot',channel:{channelId,name:'Studio',kind:'guild-voice',guildId:'900'},participants:ids.map(id=>participant(id,channelId)),sourceGeneration:1,receivedAtMs:at});
function create(known:KnownSeatMember[]=[],source:'ipc'|'demo'|'replay'='ipc'){
  const session={...newSession('200','session'),knownMembers:known};
  const engine=new AppEngine({source,serverEpoch:'epoch',utcNow:()=>UTC,sessionId:()=>crypto.randomUUID(),sessions:[session]});
  engine.apply(snapshot([]));engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
  return engine;
}
const reserve=(engine:AppEngine,ids:string[],now=100)=>{
  const session=engine.snapshot().session;
  engine.reserveMembers(session.channelId,session.sessionId,ids,engine.currentRevision,now);
};

test('IPC observations survive departure and permit advance reservation without inventing presence',()=>{
  const engine=create();
  engine.apply({type:'participant-upsert',participant:participant('1'),sourceGeneration:1,receivedAtMs:1});
  engine.apply({type:'participant-left',userId:'1',sourceGeneration:1,receivedAtMs:2});engine.tick(600);
  expect(engine.snapshot().participants).toEqual([]);
  expect(engine.seatMembers('出演').members).toEqual([member('1')]);
  expect(engine.seatMembers('').source).toBe('history');
  reserve(engine,['1'],700);
  const reserved=engine.snapshot();
  expect(reserved.session.reservations[0]).toMatchObject({userId:'1',slotIndex:0,member:{username:'member1',displayName:'出演者 1'}});
  expect(reserved.participants).toEqual([]);expect(reserved.speech).toEqual([]);
  expect(reserved.session.knownMembers).toBeUndefined();
  expect(engine.sessions()[0]?.knownMembers).toEqual([member('1')]);
  engine.apply({type:'participant-upsert',participant:participant('1'),sourceGeneration:1,receivedAtMs:800});engine.tick(1400);
  expect(engine.snapshot().session.reservations).toEqual(reserved.session.reservations);
  expect(engine.snapshot().participants[0]?.presence).toBe('present');
});

test('reserved names and history persist across restart and never fabricate absent participants',()=>{
  const engine=create([member('1')]);reserve(engine,['1']);
  const restored=new AppEngine({source:'ipc',serverEpoch:'restart',sessions:engine.sessions(),utcNow:()=>UTC});
  restored.apply(snapshot([]));restored.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
  expect(restored.snapshot().participants).toEqual([]);
  expect(restored.snapshot().session.reservations[0]?.member?.displayName).toBe('出演者 1');
  expect(restored.seatMembers('').members).toEqual([member('1')]);
});

test('history is bounded, keeps reserved identities, and does not churn on unchanged refreshes',()=>{
  const seats=new SeatAllocator(newSession('200','bounded'));
  seats.remember([member('1')]);seats.reserve(['1'],UTC);
  seats.remember(Array.from({length:600},(_,i)=>member(String(i+2))));
  const saved=seats.snapshot();
  expect(saved.knownMembers).toHaveLength(MAX_KNOWN_SEAT_MEMBERS);
  expect(saved.knownMembers?.some(person=>person.userId==='1')).toBe(true);
  expect(saved.knownMembers?.some(person=>person.userId==='2')).toBe(false);
  expect(saved.knownMembers?.at(-1)?.userId).toBe('601');
  seats.remember([member('1'),member('601')]);
  expect(seats.snapshot()).toEqual(saved);
  seats.remember([{...member('1'),displayName:'新しい名前'}]);
  expect(seats.snapshot().reservations[0]?.member?.displayName).toBe('新しい名前');
  expect(seats.snapshot().revision).toBe(saved.revision+1);
});

test('a burst larger than history retains identities of every newly seated member after departure and restart',()=>{
  const engine=create();
  for(let i=1;i<=514;i++)engine.apply({type:'participant-upsert',participant:participant(String(i)),sourceGeneration:1,receivedAtMs:0});
  expect(engine.snapshot().session.reservations).toEqual([]);
  engine.tick(500);
  const seated=engine.snapshot().session.reservations;
  expect(seated).toHaveLength(32);
  expect(seated.every(reservation=>reservation.member?.username===`member${reservation.userId}`)).toBe(true);
  const history=new Set(engine.sessions()[0]?.knownMembers?.map(member=>member.userId));
  expect(history.size).toBe(512);
  expect(seated.every(reservation=>history.has(reservation.userId))).toBe(true);
  // No further provider metadata arrives before the process exits.
  for(let i=1;i<=514;i++)engine.apply({type:'participant-left',userId:String(i),sourceGeneration:1,receivedAtMs:501});
  engine.tick(1001);
  const restored=new AppEngine({source:'ipc',serverEpoch:'restart-burst',sessions:engine.sessions()});
  restored.apply(snapshot([]));restored.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
  expect(restored.snapshot().participants).toEqual([]);
  expect(restored.snapshot().session.reservations).toEqual(seated);
  expect(restored.seatMembers('').members.slice(0,32).map(member=>member.userId)).toEqual(seated.map(reservation=>reservation.userId));
});

test('identity refresh is bounded and cannot fail live processing on long or missing names',()=>{
  const engine=create();
  const person={...participant('1'),username:'x'.repeat(512),displayName:''};
  engine.apply({...snapshot([]),participants:[person]});
  const first=engine.sessions()[0]!;
  expect(first.knownMembers?.[0]?.username).toHaveLength(128);
  expect(first.knownMembers?.[0]?.displayName).toHaveLength(128);
  for(let i=1;i<5;i++)engine.apply({...snapshot([], '200',i),participants:[person]});
  expect(engine.sessions()[0]).toEqual(first);
  engine.apply({...snapshot([], '200',6),participants:[{...person,username:'\uD800',displayName:'\uD800'}]});
  expect(engine.seatMembers('').members[0]?.username).toBe('user-1');
});

test('history validation rejects duplicates and oversized or malformed identities, preserving legacy sessions',()=>{
  const legacy=newSession('200','legacy');expect(validateSession(legacy)).toEqual(legacy);
  for(const knownMembers of [[member('1'),member('1')],[{...member('1'),username:''}],[{...member('1'),userId:'x'}],Array.from({length:513},(_,i)=>member(String(i)))]){
    expect(()=>validateSession({...legacy,knownMembers})).toThrow();
  }
  const allocator=new SeatAllocator(legacy);allocator.updatePresent(['1'],UTC);
  const malformed=allocator.snapshot();malformed.reservations[0]!.member={username:'x',displayName:'x'.repeat(129)};
  expect(()=>validateSession(malformed)).toThrow('INVALID_RESERVATION_MEMBER');
  const worst:SeatSession={...legacy,knownMembers:Array.from({length:512},(_,i)=>({userId:String(i),username:'\u0000'.repeat(128),displayName:'\u0000'.repeat(128)}))};
  expect(Buffer.byteLength(JSON.stringify(validateSession(worst)))).toBeLessThan(1024*1024);
});

test('member search is a partial normalized match and pages deterministic IDs without duplication',()=>{
  const known=Array.from({length:230},(_,i)=>member(String(i+1)));
  known[10]={userId:'11',username:'teamAlice',displayName:'ＡＬＩＣＥ 司会'};
  const engine=create(known);
  expect(engine.seatMembers('ali').members.map(person=>person.userId)).toEqual(['11']);
  expect(engine.seatMembers('ａｌｉ').members.map(person=>person.userId)).toEqual(['11']);
  const first=engine.seatMembers(''),second=engine.seatMembers('',first.nextAfter!),third=engine.seatMembers('',second.nextAfter!);
  expect([first.members.length,second.members.length,third.members.length]).toEqual([100,100,30]);
  expect(new Set([...first.members,...second.members,...third.members].map(person=>person.userId)).size).toBe(230);
  expect(third.nextAfter).toBeNull();expect(first.limited).toBe(false);
  expect(()=>engine.seatMembers('', 'bad')).toThrow('INVALID_MEMBER_QUERY');
  expect(()=>engine.seatMembers('x'.repeat(101))).toThrow('INVALID_MEMBER_QUERY');
  expect(create([], 'demo').seatMembers('').source).toBe('demo');
});

test('batch reservations reject empty, duplicate, unknown, already reserved and over-capacity selections atomically',()=>{
  const engine=create(Array.from({length:35},(_,i)=>member(String(i+1))));
  reserve(engine,Array.from({length:31},(_,i)=>String(i+1)));
  const before=engine.snapshot(),sessions=engine.sessions();
  const invalid:Array<[string[],string]>=[
    [[], 'INVALID_RESERVATION_SELECTION'],[['32','32'],'INVALID_RESERVATION_SELECTION'],[['x'],'INVALID_RESERVATION_SELECTION'],
    [['99'],'RESERVATION_MEMBER_UNKNOWN'],[['1','32'],'RESERVATION_EXISTS'],[['32','33'],'SEAT_CAPACITY_REACHED'],
  ];
  for(const [ids,error] of invalid){
    expect(()=>reserve(engine,ids,101)).toThrow(error);
    expect(engine.snapshot()).toEqual(before);expect(engine.sessions()).toEqual(sessions);
  }
});

test('pending real arrivals claim their seat before an advance reservation',()=>{
  const engine=create(Array.from({length:33},(_,i)=>member(String(i+1))));
  reserve(engine,Array.from({length:30},(_,i)=>String(i+1)));
  engine.apply({type:'participant-upsert',participant:participant('31'),sourceGeneration:1,receivedAtMs:200});
  expect(engine.snapshot().session.reservations).toHaveLength(30);
  reserve(engine,['32'],201);
  expect(engine.snapshot().session.reservations.find(person=>person.userId==='31')?.slotIndex).toBe(30);
  expect(engine.snapshot().session.reservations.find(person=>person.userId==='32')?.slotIndex).toBe(31);
  expect(engine.snapshot().participants.map(person=>person.userId)).toEqual(['31']);
  expect(()=>reserve(engine,['33'],202)).toThrow('SEAT_CAPACITY_REACHED');
});

test('fresh channel, session, ready membership and revision are mandatory for reservation',()=>{
  const engine=create([member('1')]),before=engine.snapshot();
  expect(()=>engine.reserveMembers('201','session',['1'],0,1)).toThrow('SEAT_CONTEXT_CHANGED');
  expect(()=>engine.reserveMembers('200','old-session',['1'],0,1)).toThrow('SEAT_CONTEXT_CHANGED');
  expect(()=>engine.reserveMembers('200','session',['1'],1,1)).toThrow('REVISION_CONFLICT');
  expect(engine.snapshot()).toEqual(before);
  engine.apply({type:'connection',status:'disconnected',sourceGeneration:1,receivedAtMs:1});
  expect(()=>engine.reserveMembers('200','session',['1'],0,2)).toThrow('MEMBERSHIP_UNCONFIRMED');
  expect(()=>engine.seatMembers('')).toThrow('MEMBERSHIP_UNCONFIRMED');
  const replay=create([member('1')],'replay');
  expect(()=>reserve(replay,['1'])).toThrow('REPLAY_READ_ONLY');
  expect(()=>replay.seatMembers('')).toThrow('REPLAY_READ_ONLY');
});

test('new-session and preset replacement preserve history while channels remain isolated',()=>{
  const engine=create([member('1')]);reserve(engine,['1']);
  engine.control({type:'new-session'},engine.currentRevision,200);
  expect(engine.snapshot().session.reservations).toEqual([]);
  expect(engine.seatMembers('').members).toEqual([member('1')]);
  const preset=capturePreset(engine.snapshot(),'dark');
  engine.applyPreset(preset,engine.currentRevision,300);
  expect(engine.seatMembers('').members).toEqual([member('1')]);
  engine.apply(snapshot(['2'],'201',400));
  expect(engine.seatMembers('').members).toEqual([member('2')]);
  expect(engine.apply({type:'participant-upsert',participant:participant('3'),sourceGeneration:1,receivedAtMs:410})).toBe(false);
  engine.apply(snapshot([],'200',500));
  expect(engine.seatMembers('').members).toEqual([member('1')]);
});

test('a failed durable commit restores reservations, camera, membership and history together',()=>{
  const engine=create([member('1'),member('2')]),before=engine.snapshot(),sessions=engine.sessions();
  let called=false;
  expect(()=>engine.reserveMembers('200','session',['1','2'],0,100,()=>{
    called=true;expect(engine.sessions()[0]?.reservations).toHaveLength(2);
    expect(engine.sessions()[0]?.knownMembers).toEqual([member('1'),member('2')]);
    throw new Error('SETTINGS_WRITE_FAILED');
  })).toThrow('SETTINGS_WRITE_FAILED');
  expect(called).toBe(true);expect(engine.snapshot()).toEqual(before);expect(engine.sessions()).toEqual(sessions);
});

test('member page validation rejects malformed identities, duplicate IDs and forged cursors',()=>{
  const page=create(Array.from({length:101},(_,i)=>member(String(i+1)))).seatMembers('');
  expect(parseSeatMemberPage(page)).toEqual(page);
  for(const invalid of [null,{...page,channelId:'bad'},{...page,source:'all-members'},{...page,sessionId:''},
    {...page,members:[member('1'),member('1')]},{...page,members:[{...member('1'),displayName:''}]},
    {...page,nextAfter:'99'},{...page,members:page.members.slice(1)}])expect(()=>parseSeatMemberPage(invalid)).toThrow('INVALID_SEAT_MEMBER_PAGE');
});
