import {expect,test} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {validateProfile,type ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {DEFAULT_STUDIO_SCENE} from '../../src/studio/manifest.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {ProviderRecording} from '../../src/diagnostics/recording.ts';
import {parseReplay,ReplayPlayer} from '../../src/replay/player.ts';
import {makeSessionLayout} from '../../src/geometry/capsule.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {SessionWriter} from '../../src/storage/session-writer.ts';
import {validateSession} from '../../src/domain/seat-allocator.ts';
import type {AppSnapshot,ProviderEvent} from '../../src/contracts/domain.ts';

const UTC='2026-12-02T00:00:00Z';
const ids=Array.from({length:11},(_,i)=>String(i+1));
const broad=():ImageAvatarProfile=>validateProfile({userId:'6',assetId:'a'.repeat(64),image:{width:1000,height:1000,mime:'image/png',
 alphaBounds:[.5-1.2/2.8,.05,2.4/2.8,.5]},faceRect:[.45,.1,.1,.1],scale:1,offsetX:0,offsetY:0});
const present=(channelId:string,now:number):ProviderEvent=>({type:'snapshot',channel:{channelId,name:'test',kind:'guild-voice'},
 participants:ids.map(id=>({...demoParticipant(id),channelId})),sourceGeneration:1,receivedAtMs:now});
function create(profiles:ImageAvatarProfile[]=[broad()]){
 const engine=new AppEngine({source:'demo',serverEpoch:'lifecycle',avatarProfiles:profiles,utcNow:()=>UTC});
 engine.apply(present('200',0));engine.tick(2000);return engine;
}
const geometry=(state:AppSnapshot)=>({seats:state.seats,straightLength:state.straightLength,offsetZ:state.deskOffsetZ});
const rear=(state:AppSnapshot)=>(state.deskOffsetZ??0)-state.straightLength/2;

test('recording retains the initial local spacing and retreat without recording avatar assets',async()=>{
 const engine=create(),initial=engine.snapshot(),recording=new ProviderRecording();
 Object.assign(initial.session.avatarSpacing!,{futurePrivateField:'PRIVATE_SPACING_METADATA'});
 recording.start(initial);recording.stop(3000);
 const text=recording.export(3000),replay=parseReplay(text);
 expect(text).not.toContain('PRIVATE_SPACING_METADATA');expect(text).not.toContain('alphaBounds');expect(text).not.toContain('assetId');expect(text).not.toContain('inputKey');
 const {inputKey,...recordedSpacing}=engine.snapshot().session.avatarSpacing!;
 expect(inputKey).toMatch(/^[a-f0-9]{64}$/);expect(text).not.toContain(inputKey!);
 expect(replay.session?.avatarSpacing).toEqual(recordedSpacing);
 const restored=new AppEngine({source:'replay',serverEpoch:'replay',sessions:[replay.session!],utcNow:()=>UTC});
 const player=new ReplayPlayer(replay,restored);player.advanceTo(0);
 expect(geometry(restored.snapshot())).toEqual(geometry(initial));
 player.advanceTo(replay.durationMs);await player.seekTo(0);
 expect(geometry(restored.snapshot())).toEqual(geometry(initial));
});

test('older recordings retain their recorded global pitch and length on first playback and seek',async()=>{
 const initial=create().snapshot(),legacy=structuredClone(initial.session);delete legacy.avatarSpacing;
 legacy.seatPitch=2.8;legacy.straightLengthFloor=14.8;legacy.growthAnchorLength=14.8;
 const expected=makeSessionLayout(legacy),replay={durationMs:1000,session:legacy,events:[{atMs:0,event:present('200',0)}]};
 const restored=new AppEngine({source:'replay',serverEpoch:'old-replay',sessions:[legacy],utcNow:()=>UTC}),player=new ReplayPlayer(replay,restored);
 player.advanceTo(1000);
 expect(restored.snapshot().session.seatPitch).toBe(2.8);expect(restored.snapshot().seats).toEqual(expected.seats);expect(restored.snapshot().straightLength).toBe(expected.straightLength);
 await player.seekTo(0);expect(restored.snapshot().seats).toEqual(expected.seats);expect(restored.snapshot().straightLength).toBe(expected.straightLength);
});

test('preset changes retain inactive geometry until activation and preserve the captured active layout',()=>{
 const engine=create(),initial=engine.snapshot();engine.apply(present('201',3000));engine.tick(5000);
 const inactive=engine.session('200');
 const narrow=create([]);narrow.apply(present('201',3000));narrow.tick(5000);
 const preset=capturePreset(narrow.snapshot(),'system');engine.applyPreset(preset,engine.currentRevision,6000);
 expect(geometry(engine.snapshot())).toEqual(geometry(narrow.snapshot()));
 expect(engine.session('200')).toEqual(inactive);
 engine.apply(present('200',8000));engine.tick(10000);
 expect(engine.snapshot().straightLength).toBe(narrow.snapshot().straightLength);
 expect(rear(engine.snapshot())).toBeCloseTo(rear(initial),12);
 expect(engine.snapshot().session.reservations).toEqual(initial.session.reservations);
});

test('failed profile and seating-setting commits restore every channel allocator and the active geometry',()=>{
 const engine=create();engine.apply(present('201',3000));engine.tick(5000);
 const before={sessions:engine.sessions(),state:engine.snapshot(),profiles:engine.avatarProfiles()};
 const fail=()=>{throw new Error('SETTINGS_WRITE_FAILED');};
 expect(()=>engine.setAvatarProfiles([],engine.currentRevision,6000,fail)).toThrow('SETTINGS_WRITE_FAILED');
 expect(engine.sessions()).toEqual(before.sessions);expect(engine.avatarProfiles()).toEqual(before.profiles);expect(engine.snapshot()).toEqual(before.state);
 expect(()=>engine.setStudioScene({...before.state.studio,seating:{imageOverlapRatio:.5,maxImageBackoff:0}},engine.currentRevision,7000,fail)).toThrow('SETTINGS_WRITE_FAILED');
 expect(engine.sessions()).toEqual(before.sessions);expect(engine.snapshot()).toEqual(before.state);
});

test('a pending old session write cannot restore stale geometry after an atomic settings commit',async()=>{
 const engine=create();engine.apply(present('201',3000));engine.tick(5000);
 const store=new SettingsStore(null,{studio:DEFAULT_STUDIO_SCENE,avatarProfiles:engine.avatarProfiles(),preferences:null});
 for(const session of engine.sessions())store.saveSession('demo',session,store.generation);
 let release!:()=>void,entered!:()=>void,first=true;
 const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve),results:boolean[]=[];
 const writer=new SessionWriter(async(session,generation)=>{
  if(first){first=false;entered();await gate;}
  const result=store.saveSession('demo',session,generation);results.push(result);return result;
 },{sessions:[],generation:store.generation});
 writer.offer(engine.sessions(),store.generation);await started;
 engine.setAvatarProfiles([],engine.currentRevision,6000,()=>store.commit({...store.snapshot(),avatarProfiles:[]},{source:'demo',session:engine.currentSession()!}));
 writer.offerLazy(engine.sessionCheckpoints(),channelId=>engine.session(channelId),store.generation);
 release();await writer.flush();
 expect(results[0]).toBe(false);expect(store.loadSessions('demo')).toEqual(engine.sessions());
 const settings=store.snapshot(),restored=new AppEngine({source:'demo',serverEpoch:'restored',studio:settings.studio,avatarProfiles:settings.avatarProfiles,sessions:store.loadSessions('demo'),utcNow:()=>UTC});
 restored.apply(present('200',8000));restored.tick(10000);
 expect(restored.snapshot().straightLength).toBe(create([]).snapshot().straightLength);
});

for(const change of ['profile','seating'] as const)test(`a restart refreshes retained inactive geometry after a ${change} commit`,()=>{
 const engine=create(),initial=engine.snapshot();engine.apply(present('201',3000));engine.tick(5000);
 const store=new SettingsStore(null,{studio:engine.snapshot().studio,avatarProfiles:engine.avatarProfiles(),preferences:null});
 for(const session of engine.sessions())store.saveSession('demo',session,store.generation);
 const stale=store.loadSessions('demo').find(session=>session.channelId==='200')!;
 if(change==='profile')engine.setAvatarProfiles([],engine.currentRevision,6000,()=>store.commit({...store.snapshot(),avatarProfiles:[]},{source:'demo',session:engine.currentSession()!}));
 else{
  const studio={...engine.snapshot().studio,seating:{imageOverlapRatio:.5,maxImageBackoff:.25}};
  engine.setStudioScene(studio,engine.currentRevision,6000,()=>store.commit({...store.snapshot(),studio},{source:'demo',session:engine.currentSession()!}));
 }
 // No offer/flush is needed for inactive channels: memory and storage both
 // retain the previous inputs until activation, including after a crash.
 expect(store.loadSessions('demo').find(session=>session.channelId==='200')).toEqual(stale);
 expect(engine.session('200')).toEqual(stale);expect(store.loadSessions('demo')).toEqual(engine.sessions());
 const settings=store.snapshot(),restored=new AppEngine({source:'demo',serverEpoch:'crash-restart',studio:settings.studio,avatarProfiles:settings.avatarProfiles,sessions:store.loadSessions('demo'),utcNow:()=>UTC});
 restored.apply(present('200',8000));restored.tick(10000);
 const actual=restored.snapshot();
 expect(actual.session.avatarSpacing!.inputKey).not.toBe(stale.avatarSpacing!.inputKey);
 expect(actual.straightLength).toBeCloseTo(change==='profile'?6.3:6.5,12);
 expect(rear(actual)).toBeCloseTo(rear(initial),12);
 expect(actual.session.reservations).toEqual(initial.session.reservations);
});

test('geometry fingerprints validate strictly and do not depend on voice membership',()=>{
 const engine=create(),initial=engine.snapshot(),inputKey=initial.session.avatarSpacing!.inputKey;
 engine.apply({type:'participant-left',userId:'6',sourceGeneration:1,receivedAtMs:3000});engine.tick(4000);
 expect(engine.snapshot().session.avatarSpacing!.inputKey).toBe(inputKey);
 for(const value of ['',null,7,'A'.repeat(64),'g'.repeat(64),'a'.repeat(63),'a'.repeat(65)]){
  expect(()=>validateSession({...initial.session,avatarSpacing:{...initial.session.avatarSpacing,inputKey:value}})).toThrow('INVALID_AVATAR_SPACING');
 }
 const legacy=structuredClone(initial.session);delete legacy.avatarSpacing!.inputKey;
 expect(validateSession(legacy).avatarSpacing!.inputKey).toBeUndefined();
});
