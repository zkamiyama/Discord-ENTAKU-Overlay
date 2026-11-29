import {expect,test} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Database} from 'bun:sqlite';
import {AppEngine} from '../../src/domain/engine.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {SessionWriter} from '../../src/storage/session-writer.ts';
import {startServer} from '../../src/server/app.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {dockPeople} from '../../src/web/dock/people.ts';

function prepared(source:'ipc'|'demo'='ipc'){
 const engine=new AppEngine({source,serverEpoch:'reservation-tests'});
 engine.apply({type:'snapshot',channel:{channelId:'200',guildId:'300',name:'配信VC',kind:'guild-voice'},participants:['101','102','103'].map(id=>demoParticipant(id)),sourceGeneration:1,receivedAtMs:0});
 engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});
 for(const userId of ['102','103'])engine.apply({type:'participant-left',userId,sourceGeneration:1,receivedAtMs:10});
 engine.tick(1000);
 for(const userId of ['102','103'])engine.control({type:'release',userId},engine.currentRevision,1001);
 return engine;
}
async function setup(directory:string|null=null,source:'ipc'|'demo'='ipc'){
 const engine=prepared(source),store=new SettingsStore(directory);await store.initialize();
 engine.tick(2000);
 for(const session of engine.sessions())store.saveSession(source,session,store.generation);
 const app=startServer({engine,settingsStore:store,assets:{},port:0,now:()=>2000,misskeyStream:null});
 const origin=`http://127.0.0.1:${app.server.port}`;
 let request=0;
 const reserve=(ids:string[],extra:Record<string,unknown>={})=>fetch(origin+'/api/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({type:'seat-reserve',channelId:'200',sessionId:engine.snapshot().session.sessionId,userIds:ids,requestId:`reserve-${++request}`,expectedRevision:engine.currentRevision,...extra})});
 const reserveId=(userId:string,label?:string,extra:Record<string,unknown>={})=>fetch(origin+'/api/commands',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({type:'seat-reserve-id',channelId:'200',sessionId:engine.snapshot().session.sessionId,userId,label,requestId:`reserve-id-${++request}`,expectedRevision:engine.currentRevision,...extra})});
 return {engine,store,app,origin,reserve,reserveId};
}
test('a selected known member is durably reserved without becoming a voice participant',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-reservation-'));
 const {engine,app,origin,reserve}=await setup(directory);
 try{
  const page=await (await fetch(origin+'/api/seat-members?query=102')).json();
  expect(page.source).toBe('history');expect(page.members.map((m:{userId:string})=>m.userId)).toEqual(['102']);
  const prior=engine.snapshot(),response=await reserve(['102']);expect(response.status).toBe(200);
  expect(engine.snapshot().participants.map(p=>p.userId)).toEqual(['101']);
  expect(engine.snapshot().session.peakPresentCount).toBe(prior.session.peakPresentCount);
  const reservation=engine.snapshot().session.reservations.find(r=>r.userId==='102')!;
  expect(reservation.member?.displayName).toBe('ゲスト 102');
  expect(dockPeople(engine.snapshot()).find(p=>p.userId==='102')).toMatchObject({name:'ゲスト 102',presence:'absent'});
  const restoredStore=new SettingsStore(directory);await restoredStore.initialize();
  const restored=new AppEngine({source:'ipc',serverEpoch:'restart',sessions:restoredStore.loadSessions('ipc')});
  restored.apply({type:'snapshot',channel:prior.channel,participants:[demoParticipant('101')],sourceGeneration:1,receivedAtMs:0});
  restored.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});
  expect(restored.seatMembers('103').members.map(p=>p.userId)).toEqual(['103']);
  expect(dockPeople(restored.snapshot()).find(p=>p.userId==='102')?.name).toBe('ゲスト 102');
  restored.apply({type:'participant-upsert',participant:demoParticipant('102','新しい表示名'),sourceGeneration:1,receivedAtMs:10});restored.tick(1000);
  expect(restored.snapshot().session.reservations.find(r=>r.userId==='102')?.slotIndex).toBe(reservation.slotIndex);
  expect(dockPeople(restored.snapshot()).find(p=>p.userId==='102')?.name).toBe('新しい表示名');
 }finally{await app.stop();await rm(directory,{recursive:true,force:true,maxRetries:5});}
});
test('reservation batches reject unknown, duplicate, stale-session and disconnected selections atomically',async()=>{
 const {engine,app,reserve}=await setup();
 try{
  const before=engine.snapshot();
  const unknown=await reserve(['102','999']);expect(unknown.status).toBe(422);expect((await unknown.json()).error).toBe('RESERVATION_MEMBER_UNKNOWN');
  expect(engine.snapshot().session).toEqual(before.session);
  expect((await reserve(['102','102'])).status).toBe(422);
  expect((await reserve(['101'])).status).toBe(422);
  const context=await reserve(['102'],{sessionId:'retired-session'});expect(context.status).toBe(409);expect((await context.json()).error).toBe('SEAT_CONTEXT_CHANGED');
  expect((await reserve(['102'],{expectedRevision:engine.currentRevision-1})).status).toBe(409);
  engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:2001});
  const offline=await reserve(['102']);expect(offline.status).toBe(422);expect((await offline.json()).error).toBe('MEMBERSHIP_UNCONFIRMED');
  expect(engine.snapshot().session.reservations).toEqual(before.session.reservations);
 }finally{await app.stop();}
});
test('retrying the same request returns its original result and does not reserve twice',async()=>{
 const {engine,app,reserve}=await setup();
 try{
  const extra={requestId:'identical',expectedRevision:engine.currentRevision};
  const [first,second]=await Promise.all([reserve(['102','103'],extra),reserve(['102','103'],extra)]);
  expect(first.status).toBe(200);expect(second.status).toBe(200);expect(await first.json()).toEqual(await second.json());
  expect(engine.snapshot().session.reservations.map(r=>r.userId).sort()).toEqual(['101','102','103']);
  expect((await reserve(['102'],extra)).status).toBe(409);
 }finally{await app.stop();}
});
test('a failed SQLite commit rolls back the entire selected batch and an old queued write cannot replace success',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-reservation-write-'));
 const {engine,app,store,reserve}=await setup(directory);
 const other=new Database(join(directory,'settings.sqlite'),{create:false});
 try{
  const before=engine.snapshot(),generation=store.generation,oldSession=engine.sessions()[0]!;
  other.run('BEGIN IMMEDIATE');
  const failed=await reserve(['102','103']);
  expect(failed.status).toBe(500);expect((await failed.json()).error).toBe('SETTINGS_WRITE_FAILED');
  expect(engine.snapshot()).toEqual(before);expect(store.generation).toBe(generation);
  other.run('ROLLBACK');
  expect((await reserve(['102','103'])).status).toBe(200);expect(store.generation).toBeGreaterThan(generation);
  // Simulate the queued pre-command snapshot only reaching disk after success.
  const writer=new SessionWriter((session,fence)=>store.saveSession('ipc',session,fence));
  writer.offer([oldSession],generation);await writer.flush();
  const restored=new SettingsStore(directory);await restored.initialize();
  expect(restored.loadSessions('ipc')[0]?.reservations.map(r=>r.userId).sort()).toEqual(['101','102','103']);
 }finally{try{other.run('ROLLBACK');}catch{}other.close();await app.stop();await rm(directory,{recursive:true,force:true,maxRetries:5});}
});

test('a new ID and local label survive SQLite restart and the first real arrival uses its reservation',async()=>{
 const userId='9007199254740993',directory=await mkdtemp(join(tmpdir(),'entaku-reservation-id-'));
 const {engine,app,origin,reserveId}=await setup(directory);
 try{
  const params=new URLSearchParams({channelId:'200',sessionId:engine.snapshot().session.sessionId});
  const lookup=await fetch(`${origin}/api/seat-members/${userId}?${params}`);
  expect(lookup.status).toBe(200);expect(await lookup.json()).toMatchObject({userId,member:null,reserved:false});
  const before=engine.snapshot();expect((await reserveId(userId,'事前登録したゲスト')).status).toBe(200);
  const saved=engine.snapshot(),reservation=saved.session.reservations.find(r=>r.userId===userId)!;
  expect(reservation.label).toBe('事前登録したゲスト');expect(reservation.member).toBeUndefined();
  expect(saved.participants).toEqual(before.participants);expect(saved.session.peakPresentCount).toBe(before.session.peakPresentCount);
  expect(engine.seatMembers(userId).members).toEqual([]);
  const restoredStore=new SettingsStore(directory);await restoredStore.initialize();
  const restored=new AppEngine({source:'ipc',serverEpoch:'id-restart',sessions:restoredStore.loadSessions('ipc')});
  restored.apply({type:'snapshot',channel:before.channel,participants:[demoParticipant('101')],sourceGeneration:1,receivedAtMs:0});
  restored.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});
  expect(restored.snapshot().session.reservations.find(r=>r.userId===userId)).toEqual(reservation);
  expect(restored.seatMember(userId)).toMatchObject({member:null,reserved:true});
  restored.apply({type:'participant-upsert',participant:{...demoParticipant(userId,'Discordから受信した名前'),avatarUrl:`https://cdn.discordapp.com/avatars/${userId}/new.png?size=256`},sourceGeneration:1,receivedAtMs:10});restored.tick(1000);
  expect(restored.snapshot().session.reservations.find(r=>r.userId===userId)).toMatchObject({slotIndex:reservation.slotIndex,label:'事前登録したゲスト',member:{displayName:'Discordから受信した名前',avatarUrl:`https://cdn.discordapp.com/avatars/${userId}/new.png?size=256`}});
  expect(dockPeople(restored.snapshot()).find(p=>p.userId===userId)?.name).toBe('Discordから受信した名前');
 }finally{await app.stop();await rm(directory,{recursive:true,force:true,maxRetries:5});}
});

test('ID reservation reuses observed identity and rejects duplicate, stale and invalid requests',async()=>{
 const {engine,app,origin,reserveId}=await setup();
 try{
  const avatarUrl='https://cdn.discordapp.com/avatars/102/remembered.png?size=256';
  engine.apply({type:'participant-upsert',participant:{...demoParticipant('102','取得済みのゲスト'),avatarUrl},sourceGeneration:1,receivedAtMs:2001});
  engine.apply({type:'participant-left',userId:'102',sourceGeneration:1,receivedAtMs:2002});engine.tick(2600);
  const params=new URLSearchParams({channelId:'200',sessionId:engine.snapshot().session.sessionId});
  expect(await (await fetch(`${origin}/api/seat-members/102?${params}`)).json()).toMatchObject({userId:'102',reserved:false,member:{displayName:'取得済みのゲスト',avatarUrl}});
  expect((await reserveId('102')).status).toBe(200);
  expect(engine.snapshot().session.reservations.find(r=>r.userId==='102')?.member?.avatarUrl).toBe(avatarUrl);
  const before=engine.snapshot();
  const duplicate=await reserveId('102');expect(duplicate.status).toBe(422);expect((await duplicate.json()).error).toBe('RESERVATION_EXISTS');
  expect((await reserveId('999',undefined,{sessionId:'old-session'})).status).toBe(409);
  expect((await reserveId('999',undefined,{expectedRevision:engine.currentRevision-1})).status).toBe(409);
  for(const id of ['0','001','18446744073709551616','<@999>'])expect((await reserveId(id)).status).toBe(422);
  expect((await reserveId('999','x'.repeat(129))).status).toBe(422);
  expect(engine.snapshot()).toEqual(before);
  engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:2700});
  expect((await reserveId('999')).status).toBe(422);
 }finally{await app.stop();}
});

test('failed ID reservation SQLite commit rolls back its label and retry commits only once',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-reservation-id-write-'));
 const {engine,app,store,reserveId}=await setup(directory),other=new Database(join(directory,'settings.sqlite'),{create:false});
 try{
  const before=engine.snapshot(),generation=store.generation;
  other.run('BEGIN IMMEDIATE');
  const failed=await reserveId('9007199254740993','保存予定のゲスト');
  expect(failed.status).toBe(500);expect((await failed.json()).error).toBe('SETTINGS_WRITE_FAILED');
  expect(engine.snapshot()).toEqual(before);expect(store.generation).toBe(generation);
  other.run('ROLLBACK');
  const extra={requestId:'same-id-reservation',expectedRevision:engine.currentRevision};
  const [first,second]=await Promise.all([reserveId('9007199254740993','保存予定のゲスト',extra),reserveId('9007199254740993','保存予定のゲスト',extra)]);
  expect(first.status).toBe(200);expect(second.status).toBe(200);expect(await first.json()).toEqual(await second.json());
  expect(engine.snapshot().session.reservations.filter(r=>r.userId==='9007199254740993')).toHaveLength(1);
  const reopened=new SettingsStore(directory);await reopened.initialize();
  expect(reopened.loadSessions('ipc')[0]?.reservations.find(r=>r.userId==='9007199254740993')).toMatchObject({label:'保存予定のゲスト'});
 }finally{try{other.run('ROLLBACK');}catch{}other.close();await app.stop();await rm(directory,{recursive:true,force:true,maxRetries:5});}
});
