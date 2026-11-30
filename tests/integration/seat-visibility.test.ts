import {expect,test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AppEngine} from '../../src/domain/engine.ts';
import {inspectEnvironmentPackage} from '../../src/environment/package.ts';
import {createEnvironmentPreview} from '../../src/environment/preview.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {startServer} from '../../src/server/app.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {SessionWriter} from '../../src/storage/session-writer.ts';
import {presetPreferences} from '../../src/storage/settings-schema.ts';

const ids=['101','102','103','104','105','106'];
const channel={channelId:'200',guildId:'300',name:'配信VC',kind:'guild-voice' as const};
async function setup(directory:string|null=null,source:'ipc'|'replay'='ipc'){
 const engine=new AppEngine({source,serverEpoch:'visibility-tests'}),store=new SettingsStore(directory);
 await store.initialize();
 engine.apply({type:'snapshot',channel,participants:ids.map(id=>demoParticipant(id)),sourceGeneration:1,receivedAtMs:0});
 engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});engine.tick(3000);
 if(source==='ipc')for(const session of engine.sessions())store.saveSession(source,session,store.generation);
 const app=startServer({engine,settingsStore:store,misskeyStream:null,assets:{},port:0,now:()=>3000});
 const origin=`http://127.0.0.1:${app.server.port}`;
 let request=0;
 const command=(body:Record<string,unknown>)=>fetch(origin+'/api/commands',{method:'POST',
  headers:{Origin:origin,'Content-Type':'application/json'},
  body:JSON.stringify({requestId:`visibility-${++request}`,expectedRevision:engine.currentRevision,...body})});
 const visibility=(userId:string,visible:boolean,extra:Record<string,unknown>={})=>command({
  type:'seat-visibility',channelId:channel.channelId,sessionId:engine.snapshot().session.sessionId,userId,visible,...extra});
 return {engine,store,app,origin,command,visibility};
}

test('hide and show commit seats durably while keeping actual VC membership',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-seat-visibility-')),f=await setup(directory);
 try{
  const before=f.engine.snapshot();
  expect((await f.visibility('103',false)).status).toBe(200);
  expect((await f.visibility('104',false)).status).toBe(200);
  const hidden=f.engine.snapshot();
  expect(hidden.participants).toEqual(before.participants);
  expect(hidden.session.hiddenUserIds).toEqual(['103','104']);
  expect(hidden.session.reservations.map(reservation=>reservation.userId)).toEqual(['101','102','105','106']);
  expect(hidden.session.capacity).toBe(4);expect(hidden.straightLength).toBeLessThan(before.straightLength);
  const reopened=new SettingsStore(directory);await reopened.initialize();
  const sessions=reopened.loadSessions('ipc');
  expect(sessions[0]?.hiddenUserIds).toEqual(['103','104']);
  const restored=new AppEngine({source:'ipc',serverEpoch:'restarted',sessions});
  restored.apply({type:'snapshot',channel,participants:ids.map(id=>demoParticipant(id)),sourceGeneration:8,receivedAtMs:0});
  restored.apply({type:'connection',status:'ready',sourceGeneration:8,receivedAtMs:1});restored.tick(3000);
  expect(restored.snapshot().participants).toHaveLength(6);
  expect(restored.snapshot().session.reservations.map(reservation=>reservation.userId)).not.toContain('103');
  expect(restored.snapshot().straightLength).toBe(hidden.straightLength);
  expect((await f.visibility('103',true)).status).toBe(200);
  expect(f.engine.snapshot().session.reservations.some(reservation=>reservation.userId==='103')).toBe(true);
  expect(f.engine.snapshot().straightLength).toBeGreaterThan(hidden.straightLength);
  const afterShow=new SettingsStore(directory);await afterShow.initialize();
  expect(afterShow.loadSessions('ipc')[0]?.hiddenUserIds).toEqual(['104']);
 }finally{await f.app.stop();await rm(directory,{recursive:true,force:true,maxRetries:5});}
});

test('invalid, stale and unconfirmed visibility commands leave seats unchanged',async()=>{
 const f=await setup();
 try{
  const before=f.engine.snapshot();
  for(const extra of [{visible:'false'},{visible:null},{userId:'invalid'}]){
   const response=await f.visibility('103',false,extra);expect(response.status).toBe(422);
   expect((await response.json()).error).toBe('INVALID_COMMAND');
  }
  const oldSession=await f.visibility('103',false,{sessionId:'replaced-session'});
  expect(oldSession.status).toBe(409);expect((await oldSession.json()).error).toBe('SEAT_CONTEXT_CHANGED');
  expect((await f.visibility('103',false,{channelId:'201'})).status).toBe(409);
  const stale=await f.visibility('103',false,{expectedRevision:f.engine.currentRevision-1});
  expect(stale.status).toBe(409);expect((await stale.json()).error).toBe('REVISION_CONFLICT');
  expect((await f.visibility('999',false)).status).toBe(422);
  expect(f.engine.snapshot()).toEqual(before);
  f.engine.apply({type:'connection',status:'degraded',sourceGeneration:1,receivedAtMs:3001});
  const disconnected=f.engine.snapshot(),response=await f.visibility('103',false);
  expect(response.status).toBe(422);expect((await response.json()).error).toBe('MEMBERSHIP_UNCONFIRMED');
  expect(f.engine.snapshot()).toEqual(disconnected);
 }finally{await f.app.stop();}
});

test('visibility rejects replay writes and cannot be bypassed by seat reservation',async()=>{
 const replay=await setup(null,'replay');
 try{
  const before=replay.engine.snapshot(),response=await replay.visibility('103',false);
  expect(response.status).toBe(422);expect((await response.json()).error).toBe('REPLAY_READ_ONLY');
  expect(replay.engine.snapshot()).toEqual(before);
 }finally{await replay.app.stop();}
 const f=await setup();
 try{
  expect((await f.visibility('103',false)).status).toBe(200);
  const before=f.engine.snapshot();
  for(const type of ['seat-reserve','seat-reserve-id']){
   const response=await f.command({type,channelId:channel.channelId,sessionId:before.session.sessionId,
    ...(type==='seat-reserve'?{userIds:['103']}:{userId:'103'})});
   expect(response.status).toBe(422);expect((await response.json()).error).toBe('SEAT_MEMBER_HIDDEN');
   expect(f.engine.snapshot()).toEqual(before);
  }
 }finally{await f.app.stop();}
});

test('visibility requests share one result and reject conflicting reuse of request IDs',async()=>{
 const f=await setup();
 try{
  const extra={requestId:'same-visibility',expectedRevision:f.engine.currentRevision},generation=f.store.generation;
  const [first,second]=await Promise.all([f.visibility('103',false,extra),f.visibility('103',false,extra)]);
  expect(first.status).toBe(200);expect(second.status).toBe(200);expect(await first.json()).toEqual(await second.json());
  expect(f.engine.snapshot().session.hiddenUserIds).toEqual(['103']);
  expect(f.store.generation).toBe(generation+1);
  const conflict=await f.visibility('103',true,extra);
  expect(conflict.status).toBe(409);expect((await conflict.json()).error).toBe('REQUEST_ID_CONFLICT');
 }finally{await f.app.stop();}
});

test('environment archives retain hidden seats in saved settings and independent preview',async()=>{
 const f=await setup();
 try{
  expect((await f.visibility('103',false)).status).toBe(200);
  const response=await fetch(f.origin+'/api/environment/export',{method:'POST',
   headers:{Origin:f.origin,'Content-Type':'application/json'},
   body:JSON.stringify({expectedRevision:f.engine.currentRevision,expectedGeneration:f.store.generation,theme:'dark'})});
  expect(response.status).toBe(200);
  const {content}=await inspectEnvironmentPackage(new Uint8Array(await response.arrayBuffer()));
  expect(content.manifest.preset.seating.hiddenUserIds).toEqual(['103']);
  expect(content.manifest.preset.seating.assignments.map(assignment=>assignment.userId)).not.toContain('103');
  const preview=createEnvironmentPreview({...f.store.snapshot(),preferences:presetPreferences(content.manifest.preset),
   environment:content.manifest.people});
  expect(preview?.snapshot().session.hiddenUserIds).toEqual(['103']);
  expect(preview?.snapshot().session.reservations.map(reservation=>reservation.userId)).not.toContain('103');
  expect(preview?.snapshot().straightLength).toBe(f.engine.snapshot().straightLength);
 }finally{await f.app.stop();}
});

test('failed SQLite visibility writes restore layout and camera and reject older queued sessions after retry',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-seat-visibility-write-')),f=await setup(directory);
 const other=new Database(join(directory,'settings.sqlite'),{create:false});
 try{
  f.engine.control({type:'shot',shot:{kind:'SINGLE',userIds:['103']}},f.engine.currentRevision,3000);
  const before=f.engine.snapshot(),generation=f.store.generation,oldSession=f.engine.sessions()[0]!;
  other.run('BEGIN IMMEDIATE');
  const failed=await f.visibility('103',false);
  expect(failed.status).toBe(500);expect((await failed.json()).error).toBe('SETTINGS_WRITE_FAILED');
  expect(f.engine.snapshot()).toEqual(before);expect(f.store.generation).toBe(generation);
  other.run('ROLLBACK');
  expect((await f.visibility('103',false)).status).toBe(200);
  const writer=new SessionWriter((session,fence)=>f.store.saveSession('ipc',session,fence));
  writer.offer([oldSession],generation);await writer.flush();
  const reopened=new SettingsStore(directory);await reopened.initialize();
  expect(reopened.loadSessions('ipc')[0]?.hiddenUserIds).toEqual(['103']);
  const hidden=f.engine.snapshot(),hiddenGeneration=f.store.generation;
  other.run('BEGIN IMMEDIATE');
  expect((await f.visibility('103',true)).status).toBe(500);
  expect(f.engine.snapshot()).toEqual(hidden);expect(f.store.generation).toBe(hiddenGeneration);
 }finally{try{other.run('ROLLBACK');}catch{}other.close();await f.app.stop();await rm(directory,{recursive:true,force:true,maxRetries:5});}
});
