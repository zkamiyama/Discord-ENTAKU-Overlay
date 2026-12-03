import {expect,test} from 'bun:test';
import {AvatarStore} from '../../src/assets/store.ts';
import {isImageProfile} from '../../src/assets/avatar-profile.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';
import {collectEnvironmentPackage,exportEnvironmentPackage,inspectEnvironmentPackage,publishEnvironmentSnapshot,type EnvironmentContent} from '../../src/environment/package.ts';
import {png} from '../helpers/png.ts';

async function fixture():Promise<EnvironmentContent>{
  const stores={avatars:new AvatarStore(),studios:new StudioStore()},front=await stores.avatars.importImage(png()),back=await stores.avatars.importImage(png(96,144));
  const preset=capturePreset(new AppEngine({source:'demo',serverEpoch:'legacy-silhouette'}).snapshot(),'dark');
  preset.avatarProfiles=[await stores.avatars.validateDraft({userId:'101',assetId:front.assetId,faceRect:[.25,.1,.5,.25],scale:.75,offsetX:.1,offsetY:.2,
    back:{assetId:back.assetId,faceRect:[.2,.15,.4,.3]},framingRect:[.05,.02,.9,.96]})];
  return collectEnvironmentPackage({appVersion:'0.1.12',createdAt:'2026-12-01T00:00:00.000Z',preset,
    misskey:structuredClone(DEFAULT_MISSKEY_SETTINGS),people:{identities:[],presentUserIds:[]}},stores);
}
function image(content:EnvironmentContent){
  const profile=content.manifest.preset.avatarProfiles[0]!;
  if(!isImageProfile(profile)||!profile.back)throw new Error('EXPECTED_FRONT_AND_BACK_IMAGE');
  return profile;
}
function legacy(content:EnvironmentContent):EnvironmentContent{
  const value=structuredClone(content);value.manifest.schemaVersion=1;delete value.manifest.imageFiles;return value;
}

test('schema-1 image packages hydrate absent front and back alpha bounds without changing avatar calibration',async()=>{
  const original=await fixture();
  for(const missing of ['front','back','both']){
    const old=legacy(original),profile=image(old);
    if(missing!=='back')delete profile.image.alphaBounds;
    if(missing!=='front')delete profile.back!.image.alphaBounds;
    const inspected=await inspectEnvironmentPackage(await exportEnvironmentPackage(old));
    const target={avatars:new AvatarStore(),studios:new StudioStore()};
    const restored=await publishEnvironmentSnapshot(inspected.content,target);
    expect(restored.preset.avatarProfiles).toEqual(original.manifest.preset.avatarProfiles);
    const imported=restored.preset.avatarProfiles[0]!;
    if(!isImageProfile(imported))throw new Error('EXPECTED_IMAGE');
    expect(imported.image.alphaBounds).toEqual(image(original).image.alphaBounds);
    expect(imported.back!.image.alphaBounds).toEqual(image(original).back!.image.alphaBounds);
  }
});

test('legacy silhouette migration still rejects explicit image dimensions, MIME and bounds that disagree with the source',async()=>{
  const original=await fixture();
  for(const side of ['front','back'])for(const wrong of ['width','height','mime','alphaBounds']){
    const old=legacy(original),profile=image(old),metadata=side==='front'?profile.image:profile.back!.image;
    if(wrong==='width')metadata.width+=1;
    else if(wrong==='height')metadata.height+=1;
    else if(wrong==='mime')metadata.mime='image/webp';
    else metadata.alphaBounds=[0,0,1,1];
    // Missing metadata on the other image must not suppress the explicit error.
    delete (side==='front'?profile.back!.image:profile.image).alphaBounds;
    await expect(inspectEnvironmentPackage(await exportEnvironmentPackage(old))).rejects.toThrow('ENVIRONMENT_PROFILE_ASSET_MISMATCH');
  }
});

test('schema-2 packages require alpha metadata rather than silently adopting the schema-1 migration',async()=>{
  const original=await fixture();
  for(const side of ['front','back']){
    const current=structuredClone(original),profile=image(current);
    delete (side==='front'?profile.image:profile.back!.image).alphaBounds;
    await expect(inspectEnvironmentPackage(await exportEnvironmentPackage(current))).rejects.toThrow('ENVIRONMENT_PROFILE_ASSET_MISMATCH');
  }
});
