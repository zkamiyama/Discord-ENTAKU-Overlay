import {expect,test} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AvatarStore} from '../../src/assets/store.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {defaultMeshProfile} from '../../src/assets/mesh-profile.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';
import {collectEnvironmentPackage,exportEnvironmentPackage,inspectEnvironmentPackage,publishEnvironmentPackage,type EnvironmentStores} from '../../src/environment/package.ts';
import type {EnvironmentConfiguration} from '../../src/environment/types.ts';
import {studioFixture} from '../helpers/gltf.ts';

async function fixture(){
  const stores:EnvironmentStores={avatars:new AvatarStore(),studios:new StudioStore()};
  const bundle=await stores.studios.importFiles(Object.entries(studioFixture()).map(([path,bytes])=>({path,bytes})));
  const profile=defaultMeshProfile('100',bundle.bundleId,{min:[-1,0,0],max:[1,2,0]});
  const engine=new AppEngine({source:'demo',serverEpoch:'mesh-environment'});
  const config:EnvironmentConfiguration={appVersion:'0.1.1-test',createdAt:'2026-11-30T00:00:00.000Z',preset:capturePreset(engine.snapshot(),'dark'),
    misskey:structuredClone(DEFAULT_MISSKEY_SETTINGS),people:{identities:[],presentUserIds:[]}};
  config.preset.avatarProfiles=[profile,{...profile,userId:'101',offsetZ:.3,yawRad:.2}];
  return {stores,bundle,profile,config};
}

test('avatar-only glTF bundles, source-relative dependencies and calibration roundtrip into a fresh environment',async()=>{
  const f=await fixture(),dir=await mkdtemp(join(tmpdir(),'entaku-mesh-environment-'));
  try{
    const content=await collectEnvironmentPackage(f.config,f.stores);
    expect(content.manifest.images).toEqual([]);expect(content.manifest.gaussians).toEqual([]);
    expect(content.manifest.studios).toHaveLength(1);expect(content.manifest.studios[0]!.bundleId).toBe(f.bundle.bundleId);
    const inspected=await inspectEnvironmentPackage(await exportEnvironmentPackage(content));
    const target:EnvironmentStores={avatars:new AvatarStore(dir),studios:new StudioStore(dir)};
    await publishEnvironmentPackage(inspected.content,target);
    const restarted:EnvironmentStores={avatars:new AvatarStore(dir),studios:new StudioStore(dir)};
    const profiles=inspected.content.manifest.preset.avatarProfiles;
    expect(await restarted.avatars.validateProfiles(profiles,restarted.studios)).toEqual(f.config.preset.avatarProfiles);
    expect((await restarted.studios.bundle(f.bundle.bundleId)).entry).toBe('models/room.gltf');
    for(const [path,bytes] of Object.entries(studioFixture()))expect((await restarted.studios.file(f.bundle.bundleId,path)).bytes).toEqual(new Uint8Array(bytes));
    expect((await collectEnvironmentPackage(f.config,restarted)).manifest).toEqual(content.manifest);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('a model shared by stage and several mesh avatars is bundled once and a missing mesh reference fails before publication',async()=>{
  const f=await fixture();
  f.config.preset.studio.objects.push({id:'shared-stage',kind:'model',bundleId:f.bundle.bundleId,transform:{position:[4,0,0],yawDeg:0,scale:[1,1,1]}});
  const content=await collectEnvironmentPackage(f.config,f.stores);
  expect(content.manifest.studios).toHaveLength(1);expect(content.manifest.blobs).toHaveLength(f.bundle.files.length);
  const damaged=structuredClone(content);damaged.manifest.preset.avatarProfiles[0]!.assetId='b'.repeat(64);
  const target:EnvironmentStores={avatars:new AvatarStore(),studios:new StudioStore()};
  await expect(publishEnvironmentPackage(damaged,target)).rejects.toThrow('ENVIRONMENT_REFERENCE_MISMATCH');
  expect(await target.studios.list()).toEqual([]);
});
