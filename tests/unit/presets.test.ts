import {expect,test} from 'bun:test';
import {mkdtemp,rm,writeFile,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PresetStore} from '../../src/presets/store.ts';
import {capturePreset,presetFilename,seatingSession,validatePreset} from '../../src/presets/schema.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {DEFAULT_DIRECTION} from '../../src/studio/direction.ts';
const fixture=()=>{const e=new AppEngine({source:'demo',serverEpoch:'test'});for(const v of demoEvents())e.apply(v);return e;};
test('preset captures every settings group and role/seat assignments but not live state',()=>{
 const e=fixture(),p=capturePreset(e.snapshot(),'light');
 for(const group of ['exposure','direction','post','quality'])expect(Object.hasOwn(p.studio,group)).toBe(true);
 expect(p.seating.assignments).toHaveLength(6);expect(p.seating.moderatorSlots).toEqual([0]);
 expect(JSON.stringify(p)).not.toContain('speaking');expect(JSON.stringify(p)).not.toContain('avatarUrl');expect(JSON.stringify(p)).not.toContain('channelId');
 expect(validatePreset(p)).toEqual(p);expect(()=>validatePreset({...p,schemaVersion:99})).toThrow('PRESET_INVALID');
 expect(()=>seatingSession({...p.seating,channelId:'999'} as any,'1','x')).toThrow('PRESET_SEATING_INVALID');
});
test('older presets retain explicit direction settings and newly captured reactions round-trip',()=>{
 const engine=fixture(),preset=capturePreset(engine.snapshot(),'system');
 const older={manualReturnSeconds:30,portraitFov:26,wideHeightRatio:.5,nearClip:.3,splitEnabled:false,startGraceSeconds:1.5,endConfirmSeconds:2.5,endGraceSeconds:5,leadershipWindowSeconds:10};
 const upgraded=validatePreset({...preset,studio:{...preset.studio,direction:older}});
 expect(upgraded.studio.direction).toEqual({...DEFAULT_DIRECTION,...older});
 const direction={...upgraded.studio.direction!,reactionIntervalSeconds:0,reactionDurationSeconds:8,closeupScale:1.7,reactionWideScale:1.35,reactionSlideDistance:.9};
 engine.applyPreset({...upgraded,studio:{...upgraded.studio,direction}},engine.currentRevision,3000);
 const captured=capturePreset(engine.snapshot(),'system');
 expect(captured.studio.direction).toEqual(direction);
 expect(validatePreset(JSON.parse(JSON.stringify(captured))).studio.direction).toEqual(direction);
});
test('saved presets with the retired handheld control normalize before application and capture',()=>{
 for(const old of [0,.3]){
  const engine=fixture(),preset=capturePreset(engine.snapshot(),'system');
  const {reactionSlideDistance,...direction}=preset.studio.direction!;
  const legacy={...preset,studio:{...preset.studio,direction:{...direction,reactionHandheldDegrees:old}}};
  engine.applyPreset(validatePreset(legacy),engine.currentRevision,3000);
  const captured=capturePreset(engine.snapshot(),'system');
  expect(captured.studio.direction?.reactionSlideDistance).toBe(old===0?0:.6);
  expect(JSON.stringify(captured)).not.toContain('reactionHandheldDegrees');
 }
});
test('file-backed preset list reflects external edits; bad JSON is isolated; create cannot overwrite',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-presets-'));try{
 const store=new PresetStore(dir),p=capturePreset(fixture().snapshot(),'system');
 expect(await store.create('夜の討論',p)).toBe('夜の討論.json');expect((await store.list())[0]).toEqual({name:'夜の討論.json',valid:true});
 expect(await store.read('夜の討論.json')).toEqual(p);
 await expect(store.create('夜の討論.json',{...p,theme:'dark'})).rejects.toThrow('PRESET_EXISTS');
 expect(JSON.parse(await readFile(join(dir,'presets','夜の討論.json'),'utf8')).theme).toBe('system');
 await writeFile(join(dir,'presets','外部.json'),JSON.stringify({...p,theme:'dark'}));await writeFile(join(dir,'presets','壊れた.json'),'{');await writeFile(join(dir,'presets','大文字.JSON'),JSON.stringify(p));
 expect(await store.list()).toContainEqual({name:'外部.json',valid:true});expect(await store.list()).toContainEqual({name:'大文字.JSON',valid:true});expect((await store.list()).find(p=>p.name==='壊れた.json')?.valid).toBe(false);
 expect((await store.read('外部.json')).theme).toBe('dark');expect((await readdir(join(dir,'presets'))).filter(n=>n.endsWith('.tmp'))).toEqual([]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('unsafe filenames and missing assets are never redirected outside the preset folder',()=>{
 for(const name of ['../x','C:\\x','CON','NUL.json','foo.','a/b','a?b',''])expect(()=>presetFilename(name)).toThrow('PRESET_NAME_INVALID');
 expect(presetFilename('  討論 1.JSON  ')).toBe('討論 1.json');
});
test('applying a preset reconciles real presence, preserves Discord connection and restores reserved placement',()=>{
 const e=fixture(),p=capturePreset(e.snapshot(),'dark'),id=e.snapshot().participants[1]!.userId;
 e.control({type:'seat-move',userId:id,slotIndex:4},e.snapshot().revision,3000);
 const before=e.snapshot();e.applyPreset({...p,autoCamera:false},before.revision,3100);
 expect(e.snapshot().mode).toBe('HOLD');expect(e.snapshot().channel).toEqual(before.channel);expect(e.snapshot().connection).toBe(before.connection);
 expect(e.snapshot().session.reservations.find(r=>r.userId===id)?.slotIndex).toBe(p.seating.assignments.find(r=>r.userId===id)?.slotIndex);
 expect(e.snapshot().participants).toEqual(before.participants);expect(e.snapshot().camera.shot.kind).toBe('WIDE');
 expect(()=>e.applyPreset({...p,seating:{...p.seating,capacity:100}},e.snapshot().revision,3200)).toThrow();expect(e.snapshot().mode).toBe('HOLD');
});

test('preset automatic OFF survives application startup and a subsequent channel snapshot',()=>{
 const p=capturePreset(fixture().snapshot(),'dark');
 const e=new AppEngine({source:'demo',serverEpoch:'restart',seatingDefaults:p.seating,autoCamera:false});
 for(const event of demoEvents())e.apply(event);expect(e.snapshot().mode).toBe('HOLD');
 e.apply({type:'snapshot',channel:{channelId:'222',kind:'guild-voice',name:'another'},participants:[],sourceGeneration:2,receivedAtMs:5000});
 expect(e.snapshot().mode).toBe('HOLD');expect(e.snapshot().session.moderatorSlots).toEqual(p.seating.moderatorSlots);
});

test('presets preserve hidden participants and do not allocate them when applied or restarted',()=>{
 const engine=fixture(),state=engine.snapshot(),id=state.participants[2]!.userId;
 engine.setSeatVisibility(state.session.channelId,state.session.sessionId,id,false,state.revision,3000);
 const preset=capturePreset(engine.snapshot(),'dark');
 expect(preset.seating.hiddenUserIds).toEqual([id]);
 expect(preset.seating.assignments.some(seat=>seat.userId===id)).toBe(false);
 expect(validatePreset(JSON.parse(JSON.stringify(preset)))).toEqual(preset);
 const current=engine.snapshot();engine.setSeatVisibility(current.session.channelId,current.session.sessionId,id,true,current.revision,4000);
 engine.applyPreset(preset,engine.currentRevision,5000);
 expect(engine.snapshot().session.hiddenUserIds).toEqual([id]);
 expect(engine.snapshot().session.reservations.some(seat=>seat.userId===id)).toBe(false);
 expect(engine.snapshot().participants.find(person=>person.userId===id)?.presence).toBe('present');
 const restarted=new AppEngine({source:'demo',serverEpoch:'restart-hidden',seatingDefaults:preset.seating});
 for(const event of demoEvents())restarted.apply(event);
 expect(restarted.snapshot().session.hiddenUserIds).toEqual([id]);
 expect(restarted.snapshot().session.reservations.some(seat=>seat.userId===id)).toBe(false);
 expect(()=>seatingSession({...preset.seating,hiddenUserIds:[preset.seating.assignments[0]!.userId]},'200','overlap')).toThrow();
});
