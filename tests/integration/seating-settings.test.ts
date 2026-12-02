import {expect,test} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {AvatarStore} from '../../src/assets/store.ts';
import {PresetStore} from '../../src/presets/store.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {SettingsService} from '../../src/server/settings-service.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {DEFAULT_SEATING} from '../../src/studio/seating.ts';

test('silhouette controls save, restart, round-trip through a preset and reset durably',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-seating-settings-'));
 try{
  const store=new SettingsStore(directory),initial=await store.initialize();
  const studios=new StudioStore(directory),avatars=new AvatarStore(directory),presets=new PresetStore(directory);
  await Promise.all([studios.initialize(),avatars.initialize()]);
  const engine=new AppEngine({source:'demo',serverEpoch:'test',studio:initial.studio,avatarProfiles:initial.avatarProfiles});
  for(const event of demoEvents())engine.apply(event);engine.tick(3000);
  for(const session of engine.sessions())store.saveSession('demo',session,store.generation);
  const service=new SettingsService(engine,store,studios,avatars,presets,()=>3500);
  const seating={imageOverlapRatio:.27,maxImageBackoff:.41};
  await service.scene({...engine.snapshot().studio,seating},engine.currentRevision);
  expect(engine.snapshot().studio.seating).toEqual(seating);
  const reopened=new SettingsStore(directory),restored=await reopened.initialize();
  expect(restored.studio.seating).toEqual(seating);
  const restarted=new AppEngine({source:'demo',serverEpoch:'restart',studio:restored.studio,avatarProfiles:restored.avatarProfiles,sessions:reopened.loadSessions('demo')});
  for(const event of demoEvents())restarted.apply(event);restarted.tick(3500);
  expect(restarted.snapshot().studio.seating).toEqual(seating);

  await presets.create('spacing',capturePreset(engine.snapshot(),'system'));
  await service.scene({...engine.snapshot().studio,seating:{imageOverlapRatio:0,maxImageBackoff:0}},engine.currentRevision);
  await service.preset('spacing.json',engine.currentRevision);
  expect(engine.snapshot().studio.seating).toEqual(seating);
  await service.scene({...engine.snapshot().studio,seating:DEFAULT_SEATING},engine.currentRevision);
  expect((await new SettingsStore(directory).initialize()).studio.seating).toEqual(DEFAULT_SEATING);
 }finally{await rm(directory,{recursive:true,force:true});}
});
