import {expect,test} from 'bun:test';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AvatarStore} from '../../src/assets/store.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {defaultMeshProfile} from '../../src/assets/mesh-profile.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {SettingsService} from '../../src/server/settings-service.ts';
import {PresetStore} from '../../src/presets/store.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {studioFixture} from '../helpers/gltf.ts';

const bounds={min:[-1,0,0] as const,max:[1,2,0] as const};
const files=()=>Object.entries(studioFixture()).map(([path,bytes])=>({path,bytes}));

test('mesh profiles reference the shared model store and verify every external resource hash',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-mesh-store-'));
  try{
    const avatars=new AvatarStore(dir),studios=new StudioStore(dir),bundle=await studios.importFiles(files());
    const profile=defaultMeshProfile('100',bundle.bundleId,bounds);
    await expect(avatars.validateDraft(profile)).rejects.toThrow('MESH_STORE_REQUIRED');
    await expect(avatars.validateDraft(profile,new StudioStore())).rejects.toThrow('STUDIO_BUNDLE_NOT_FOUND');
    expect(await avatars.validateDraft(profile,studios)).toEqual(profile);
    expect(await avatars.validateProfiles([profile,{...profile,userId:'101'}],studios)).toHaveLength(2);
    const stored=bundle.files.find(file=>file.path==='textures/cutout.png')!;
    await writeFile(join(dir,'assets','studios',bundle.bundleId,'files',stored.path),new Uint8Array(stored.byteLength));
    await expect(avatars.validateDraft(profile,studios)).rejects.toThrow('STUDIO_FILE_CORRUPT');
    await expect(avatars.validateProfiles([profile],studios)).rejects.toThrow('STUDIO_FILE_CORRUPT');
    await expect(new AvatarStore(dir).validateProfiles([profile],new StudioStore(dir))).rejects.toThrow('STUDIO_FILE_CORRUPT');
    const restored=await studios.importFiles(files());
    expect(restored.bundleId).not.toBe(bundle.bundleId);
    expect(new Uint8Array(await readFile(join(dir,'assets','studios',bundle.bundleId,'files',stored.path)))).toEqual(new Uint8Array(stored.byteLength));
    await expect(avatars.validateDraft(profile,studios)).rejects.toThrow('STUDIO_FILE_CORRUPT');
    const restoredProfile={...profile,assetId:restored.bundleId};
    expect(await new AvatarStore(dir).validateProfiles([restoredProfile],new StudioStore(dir))).toEqual([restoredProfile]);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('mesh assignment, reset and preset restoration persist through restart; corrupt resources cannot change live settings',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-mesh-settings-'));
  try{
    const settings=new SettingsStore(dir);await settings.initialize();
    const avatars=new AvatarStore(dir),studios=new StudioStore(dir),presets=new PresetStore(dir);
    const bundle=await studios.importFiles(files()),engine=new AppEngine({source:'demo',serverEpoch:'mesh-settings'});
    for(const event of demoEvents())engine.apply(event);engine.tick(3000);
    const service=new SettingsService(engine,settings,studios,avatars,presets,()=>3500);
    const p={...defaultMeshProfile(engine.snapshot().participants[0]!.userId,bundle.bundleId,bounds),offsetZ:.35,yawRad:.4};
    await service.avatar(p,engine.currentRevision);
    expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual([p]);
    await presets.create('mesh',capturePreset(engine.snapshot(),'dark'));
    await service.resetAvatar(p.userId,engine.currentRevision);expect(engine.avatarProfiles()).toEqual([]);
    await service.preset('mesh.json',engine.currentRevision);expect(engine.avatarProfiles()).toEqual([p]);
    const saved=settings.snapshot(),before=engine.snapshot();
    const resource=bundle.files.find(file=>file.path==='shared/triangle.bin')!;
    await writeFile(join(dir,'assets','studios',bundle.bundleId,'files',resource.path),new Uint8Array(resource.byteLength).fill(1));
    await expect(service.avatar({...p,offsetZ:.5},engine.currentRevision)).rejects.toThrow('STUDIO_FILE_CORRUPT');
    await expect(service.preset('mesh.json',engine.currentRevision)).rejects.toThrow('STUDIO_FILE_CORRUPT');
    expect(engine.snapshot()).toEqual(before);expect(settings.snapshot()).toEqual(saved);
    expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual([p]);
    await service.resetAvatar(p.userId,engine.currentRevision);
    expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual([]);
  }finally{await rm(dir,{recursive:true,force:true});}
});
