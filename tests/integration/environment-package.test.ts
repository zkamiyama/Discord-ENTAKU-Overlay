import {expect,test} from 'bun:test';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipSync} from 'fflate';
import {AvatarStore} from '../../src/assets/store.ts';
import {isImageProfile} from '../../src/assets/avatar-profile.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';
import {environmentHash} from '../../src/environment/archive.ts';
import {collectEnvironmentPackage,exportEnvironmentPackage,inspectEnvironmentPackage,publishEnvironmentPackage,type EnvironmentContent,type EnvironmentStores} from '../../src/environment/package.ts';
import type {EnvironmentConfiguration} from '../../src/environment/types.ts';
import {gaussianFixture,gaussianSpz} from '../helpers/gaussian.ts';
import {png} from '../helpers/png.ts';
import {jpeg} from '../helpers/jpeg.ts';

const json=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));
function configuration():EnvironmentConfiguration {
  const engine=new AppEngine({source:'demo',serverEpoch:'package-fixture'});for(const event of demoEvents())engine.apply(event);
  return {appVersion:'0.1.0-test',createdAt:'2026-11-28T00:00:00.000Z',preset:capturePreset(engine.snapshot(),'dark'),
    misskey:{...structuredClone(DEFAULT_MISSKEY_SETTINGS),enabled:true,blockedWords:['例の禁止語'],blockedUsers:['blocked-1']},people:{identities:[],presentUserIds:[]}};
}
async function fixture() {
  const stores:EnvironmentStores={avatars:new AvatarStore(),studios:new StudioStore()},config=configuration();
  const front=png(),back=png(96,128),icon=png(64,64),image=await stores.avatars.importImage(front),backImage=await stores.avatars.importImage(back),iconId=await environmentHash(icon);
  const modelBytes=json({asset:{version:'2.0'},buffers:[{uri:'../shared/mesh.bin',byteLength:12}],images:[{uri:'../shared/front.png'}]});
  const model=await stores.studios.importFiles([{path:'models/stage.gltf',bytes:modelBytes},{path:'shared/mesh.bin',bytes:new Uint8Array(12)},
    {path:'shared/front.png',bytes:front},{path:'source-metadata.json',bytes:json({note:'元のbundle IDを維持する未参照ファイル'})}]);
  const gaussian=await stores.avatars.gaussian.importFiles(gaussianFixture().files);
  config.preset.avatarProfiles=[await stores.avatars.validateDraft({userId:'101',assetId:image.assetId,image,faceRect:[.25,.1,.5,.25],scale:1,offsetX:.1,offsetY:-.1,
    back:{assetId:backImage.assetId,image:backImage,faceRect:[.25,.1,.5,.25]},framingRect:[0,0,1,1]}),
    await stores.avatars.validateDraft({kind:'gaussian',userId:'102',assetId:gaussian.assetId,manifest:{...gaussian.manifest,normalization:{...gaussian.manifest.normalization,rotation:[0,.3,0]}},scale:.8,offsetX:0,offsetY:.1,offsetZ:.2,yawRad:.4}),
    await stores.avatars.validateDraft({kind:'gaussian',userId:'103',assetId:gaussian.assetId,manifest:gaussian.manifest,scale:1,offsetX:0,offsetY:0,offsetZ:0,yawRad:0})];
  config.preset.studio.objects.push({id:'external-stage',kind:'model',bundleId:model.bundleId,transform:{position:[4,1,-2],yawDeg:23,scale:[1.5,2,.5]},speakerUserId:'101'});
  config.preset.studio.exposure={...config.preset.studio.exposure!,compensationEV:-1.25};config.preset.autoCamera=false;
  config.preset.seating.assignments=[{userId:'101',slotIndex:0},{userId:'102',slotIndex:1},{userId:'103',slotIndex:2}];
  config.people={identities:[{userId:'101',username:'one',displayName:'画像の人物',iconAssetId:image.assetId},{userId:'102',username:'two',displayName:'3Dの人物',iconAssetId:iconId},{userId:'103',username:'three',displayName:'もう一人'}],presentUserIds:['101','102','103']};
  return {stores,config,model,modelBytes,gaussian,image,backImage,iconId,extra:new Map([[iconId,icon]])};
}
function unsafeArchive(content:EnvironmentContent):Uint8Array {
  // Deliberately construct legacy v1 payloads to keep its validation covered.
  const manifest={...content.manifest,schemaVersion:1};delete manifest.imageFiles;
  return zipSync({'entaku.json':json(manifest),...Object.fromEntries([...content.blobs].map(([hash,bytes])=>[`assets/${hash}`,bytes]))},{level:0});
}

test('one package recreates settings, logical model paths, both avatar sides, Gaussian calibration and standard icons in an empty environment',async()=>{
  const f=await fixture(),directory=await mkdtemp(join(tmpdir(),'entaku-environment-target-'));
  try{
    const content=await collectEnvironmentPackage(f.config,f.stores,f.extra);
    // PNG shared by a custom avatar, a standard icon and a GLTF texture occurs once.
    expect(content.manifest.images).toHaveLength(3);expect(content.manifest.gaussians).toHaveLength(1);
    expect(content.manifest.blobs.filter(b=>b.sha256===f.image.assetId)).toHaveLength(1);
    expect(content.manifest.studios[0]?.files.some(file=>file.path==='source-metadata.json')).toBe(true);
    const bytes=await exportEnvironmentPackage(content),target:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    await target.avatars.initialize();await target.studios.initialize();
    const {content:inspected,summary}=await inspectEnvironmentPackage(bytes);
    expect(await target.studios.list()).toEqual([]);expect(await target.avatars.gaussian.list()).toEqual([]);expect(await readdir(join(directory,'assets','avatars'))).toEqual([]);
    expect(summary).toMatchObject({appVersion:f.config.appVersion,createdAt:f.config.createdAt,theme:'dark',sha256:await environmentHash(bytes),counts:{studioBundles:1,images:3,gaussians:1,people:3}});
    expect(inspected.manifest.preset).toEqual(f.config.preset);expect(inspected.manifest.people).toEqual(f.config.people);expect(inspected.manifest.misskey).toEqual(f.config.misskey);
    await publishEnvironmentPackage(inspected,target);
    const restarted:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    expect((await restarted.studios.bundle(f.model.bundleId)).entry).toBe('models/stage.gltf');
    expect((await restarted.studios.file(f.model.bundleId,'models/stage.gltf')).bytes).toEqual(new Uint8Array(f.modelBytes));
    expect((await restarted.avatars.get(f.backImage.assetId)).info.assetId).toBe(f.backImage.assetId);
    expect((await restarted.avatars.get(f.iconId)).info.mime).toBe('image/png');
    expect((await restarted.avatars.gaussian.asset(f.gaussian.assetId)).manifest).toEqual(f.gaussian.manifest);
    expect(inspected.manifest.preset.avatarProfiles[1]).toMatchObject({assetId:f.gaussian.assetId,manifest:{normalization:{rotation:[0,.3,0]}}});
    expect((await collectEnvironmentPackage(f.config,restarted)).manifest).toEqual(content.manifest);
    // Repeated import is content-addressed and does not duplicate assets.
    await publishEnvironmentPackage(inspected,restarted);expect(await restarted.studios.list()).toHaveLength(1);expect(await restarted.avatars.gaussian.list()).toHaveLength(1);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('export collects fresh icon bytes without modifying the source store and fails when a required source is absent',async()=>{
  const f=await fixture();await collectEnvironmentPackage(f.config,f.stores,f.extra);
  await expect(f.stores.avatars.get(f.iconId)).rejects.toThrow('ASSET_NOT_FOUND');
  await expect(collectEnvironmentPackage(f.config,f.stores)).rejects.toThrow('ASSET_NOT_FOUND');
  await expect(collectEnvironmentPackage(f.config,f.stores,new Map([[f.iconId,new Uint8Array([1])]]))).rejects.toThrow('ENVIRONMENT_BLOB_CORRUPT');
});

test('JPEG front and back images roundtrip through ZIP and a fresh disk store with displayed dimensions',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-jpeg-environment-'));
  try{
    const config=configuration(),source:EnvironmentStores={avatars:new AvatarStore(),studios:new StudioStore()};
    const frontBytes=jpeg({orientation:6}),backBytes=jpeg({progressive:true,orientation:8});
    const front=await source.avatars.importImage(frontBytes),back=await source.avatars.importImage(backBytes);
    const profile=await source.avatars.validateDraft({userId:'101',assetId:front.assetId,faceRect:[.25,.1,.5,.25],scale:1,offsetX:.1,offsetY:0,
      back:{assetId:back.assetId,faceRect:[.25,.1,.5,.25]}});
    config.preset.avatarProfiles=[profile];
    const content=await collectEnvironmentPackage(config,source);
    const inspected=await inspectEnvironmentPackage(await exportEnvironmentPackage(content));
    const target:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    await target.avatars.initialize();await target.studios.initialize();
    const restored=await publishEnvironmentPackage(inspected.content,target);
    expect(restored.avatarProfiles).toEqual([profile]);
    const restarted:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    for(const [asset,bytes] of [[front,frontBytes],[back,backBytes]] as const){
      const saved=await restarted.avatars.get(asset.assetId);
      expect(saved.bytes).toEqual(new Uint8Array(bytes));
      expect(saved.info).toEqual(asset);
      expect(saved.info).toMatchObject({width:16,height:32,mime:'image/jpeg',alphaBounds:[0,0,1,1]});
    }
    expect(await restarted.avatars.validateDraft(restored.avatarProfiles[0]!)).toEqual(profile);
    expect((await collectEnvironmentPackage({...config,preset:restored},restarted)).manifest).toEqual(content.manifest);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('inspection rejects missing/extra references, corrupt hashes, forged bundle IDs and unexpected manifest fields',async()=>{
  const f=await fixture(),base=await collectEnvironmentPackage(f.config,f.stores,f.extra);
  const missing=structuredClone(base);missing.blobs.delete(f.image.assetId);
  await expect(inspectEnvironmentPackage(unsafeArchive(missing))).rejects.toThrow('ENVIRONMENT_REFERENCE_MISMATCH');
  const extra=structuredClone(base),bytes=json({unrelated:true}),id=await environmentHash(bytes);extra.blobs.set(id,bytes);extra.manifest.blobs.push({sha256:id,byteLength:bytes.length});
  await expect(inspectEnvironmentPackage(unsafeArchive(extra))).rejects.toThrow('ENVIRONMENT_REFERENCE_MISMATCH');
  const corrupt=structuredClone(base),source=corrupt.blobs.get(f.image.assetId)!;source[0]=0;
  await expect(inspectEnvironmentPackage(unsafeArchive(corrupt))).rejects.toThrow('ENVIRONMENT_BLOB_CORRUPT');
  const forged=structuredClone(base),oldId=forged.manifest.studios[0]!.bundleId,newId='f'.repeat(64);forged.manifest.studios[0]!.bundleId=newId;
  for(const object of forged.manifest.preset.studio.objects)if(object.kind==='model'&&object.bundleId===oldId)object.bundleId=newId;
  await expect(inspectEnvironmentPackage(unsafeArchive(forged))).rejects.toThrow('ENVIRONMENT_ASSET_ID_MISMATCH');
  const unexpected=structuredClone(base);Object.assign(unexpected.manifest,{discordToken:'not-a-real-token'});
  await expect(inspectEnvironmentPackage(unsafeArchive(unexpected))).rejects.toThrow('ENVIRONMENT_MANIFEST_INVALID');
});

test('materialized IDs and image dimensions are verified before publishing any live assets',async()=>{
  const f=await fixture(),content=await collectEnvironmentPackage(f.config,f.stores,f.extra),target:EnvironmentStores={avatars:new AvatarStore(),studios:new StudioStore()};
  const badDimensions=structuredClone(content),profile=badDimensions.manifest.preset.avatarProfiles[0]!;
  if(isImageProfile(profile))profile.image.width+=1;
  await expect(publishEnvironmentPackage(badDimensions,target)).rejects.toThrow('ENVIRONMENT_PROFILE_ASSET_MISMATCH');
  expect(await target.studios.list()).toEqual([]);await expect(target.avatars.get(f.image.assetId)).rejects.toThrow('ASSET_NOT_FOUND');
  const forged=structuredClone(content),gaussian=forged.manifest.gaussians[0]!,originalId=gaussian.assetId;gaussian.assetId='e'.repeat(64);
  for(const p of forged.manifest.preset.avatarProfiles)if(p.kind==='gaussian'&&p.assetId===originalId)p.assetId=gaussian.assetId;
  await expect(publishEnvironmentPackage(forged,target)).rejects.toThrow('ENVIRONMENT_ASSET_ID_MISMATCH');expect(await target.studios.list()).toEqual([]);
});

test('a missing GLTF dependency is rejected even if blob hashes and the outer reference closure agree',async()=>{
  const f=await fixture(),content=await collectEnvironmentPackage(f.config,f.stores,f.extra),model=content.manifest.studios[0]!,removed=model.files.find(file=>file.path==='shared/mesh.bin')!;
  model.files=model.files.filter(file=>file!==removed);content.blobs.delete(removed.blob);content.manifest.blobs=content.manifest.blobs.filter(blob=>blob.sha256!==removed.blob);
  await expect(inspectEnvironmentPackage(unsafeArchive(content))).rejects.toThrow('STUDIO_DEPENDENCY_MISSING');
});

test('package validation enforces the shared source splat budget for all saved assignments',async()=>{
  const config=configuration(),stores:EnvironmentStores={avatars:new AvatarStore(),studios:new StudioStore()},source=await stores.avatars.gaussian.importRaw({path:'million.spz',bytes:gaussianSpz(1,1_000_000)});
  const profile=await stores.avatars.validateDraft({kind:'gaussian',userId:'1',assetId:source.assetId,manifest:source.manifest,scale:1,offsetX:0,offsetY:0});
  config.preset.avatarProfiles=Array.from({length:9},(_,i)=>({...profile,userId:String(100+i)}));
  await expect(collectEnvironmentPackage(config,stores)).rejects.toThrow('GAUSSIAN_ACTIVE_SPLAT_LIMIT');
  expect(await stores.avatars.gaussian.list()).toHaveLength(1);
});

test('a verified environment backup repairs damaged images, model dependencies and Gaussian metadata under their original IDs',async()=>{
  const f=await fixture(),content=await collectEnvironmentPackage(f.config,f.stores,f.extra),directory=await mkdtemp(join(tmpdir(),'entaku-environment-corrupt-'));
  try{
    const stores:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};await publishEnvironmentPackage(content,stores);
    await writeFile(join(directory,'assets','images',f.image.assetId,'files',f.image.filename),new Uint8Array([1]));
    await rm(join(directory,'assets','studios',f.model.bundleId,'files','shared','mesh.bin'));
    await writeFile(join(directory,'assets','gaussians',f.gaussian.assetId,'asset.json'),'{incomplete');
    // Invalid backup bytes are rejected before they can repair any target.
    const corrupt=structuredClone(content);corrupt.blobs.get(f.image.assetId)![0]=0;
    await expect(publishEnvironmentPackage(corrupt,stores)).rejects.toThrow('ENVIRONMENT_BLOB_CORRUPT');
    await expect(stores.avatars.get(f.image.assetId)).rejects.toThrow('ASSET_NOT_FOUND');
    await publishEnvironmentPackage(content,stores);
    const restarted:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    expect((await restarted.avatars.get(f.image.assetId)).bytes).toEqual(png());
    expect((await restarted.studios.file(f.model.bundleId,'shared/mesh.bin')).bytes).toEqual(new Uint8Array(12));
    expect(await restarted.avatars.gaussian.asset(f.gaussian.assetId)).toEqual(f.gaussian);
    expect((await collectEnvironmentPackage(f.config,restarted)).manifest).toEqual(content.manifest);
  }finally{await rm(directory,{recursive:true,force:true});}
});

for(const kind of ['studios','gaussians'] as const)test(`one backup restores multiple damaged ${kind} indexes after restart without an import-order dependency`,async()=>{
  const f=await fixture(),directory=await mkdtemp(join(tmpdir(),'entaku-environment-multiple-repair-'));
  try{
    const secondModel=await f.stores.studios.importFiles([{path:'second.gltf',bytes:json({asset:{version:'2.0',generator:'second'}})}]);
    f.config.preset.studio.objects.push({id:'second-model',kind:'model',bundleId:secondModel.bundleId,transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}});
    const secondGaussian=await f.stores.avatars.gaussian.importFiles(gaussianFixture(1).files);
    f.config.preset.avatarProfiles.push(await f.stores.avatars.validateDraft({kind:'gaussian',userId:'104',assetId:secondGaussian.assetId,manifest:secondGaussian.manifest,scale:1,offsetX:0,offsetY:0}));
    const content=await collectEnvironmentPackage(f.config,f.stores,f.extra);
    await publishEnvironmentPackage(content,{avatars:new AvatarStore(directory),studios:new StudioStore(directory)});
    const ids=kind==='studios'?content.manifest.studios.map(asset=>asset.bundleId):content.manifest.gaussians.map(asset=>asset.assetId);
    for(const id of ids)await writeFile(join(directory,'assets',kind,id,kind==='studios'?'bundle.json':'asset.json'),'{incomplete');
    const restarted:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    await publishEnvironmentPackage(content,restarted);
    const recovered:EnvironmentStores={avatars:new AvatarStore(directory),studios:new StudioStore(directory)};
    expect(await recovered.studios.list()).toHaveLength(2);expect(await recovered.avatars.gaussian.list()).toHaveLength(2);
    expect((await collectEnvironmentPackage(f.config,recovered)).manifest).toEqual(content.manifest);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('environment manifests keep the ordinary image cap when model limits increase',async()=>{
 const f=await fixture(),content=await collectEnvironmentPackage(f.config,f.stores,f.extra);
 const image=content.manifest.blobs.find(blob=>blob.sha256===f.image.assetId)!;
 image.byteLength=128*1024*1024+1;
 await expect(exportEnvironmentPackage(content)).rejects.toThrow('ENVIRONMENT_FILE_TOO_LARGE');
});

test('environment manifests admit studio declarations through 512 MiB before checking actual bytes',async()=>{
 const f=await fixture(),content=await collectEnvironmentPackage(f.config,f.stores,f.extra);
 const studio=content.manifest.studios[0]!,source=studio.files.find(file=>/\.(?:gltf|glb)$/i.test(file.path))!;
 const blob=content.manifest.blobs.find(blob=>blob.sha256===source.blob)!;
 // Exercise model-specific manifest limits with metadata, not a 512 MiB copy.
 blob.byteLength=512*1024*1024;
 await expect(exportEnvironmentPackage(content)).rejects.toThrow('ENVIRONMENT_BLOB_CORRUPT');
 blob.byteLength++;
 await expect(exportEnvironmentPackage(content)).rejects.toThrow('ENVIRONMENT_FILE_TOO_LARGE');
});

test('environment manifests admit large PLY and SPZ declarations through 512 MiB before checking actual bytes',async()=>{
 const f=await fixture(),original=await collectEnvironmentPackage(f.config,f.stores,f.extra);
 // Use small fixtures and synthetic metadata to test admission without
 // allocating 512 MiB. Actual blob validation must still reject the mismatch.
 for(const extension of ['ply','spz']){
  const content=structuredClone(original),gaussian=content.manifest.gaussians[0]!;
  const source=gaussian.files.find(file=>/\.(?:ply|spz)$/i.test(file.path))!;
  source.path='avatar.'+extension;
  const blob=content.manifest.blobs.find(blob=>blob.sha256===source.blob)!;
  blob.byteLength=512*1024*1024;
  await expect(exportEnvironmentPackage(content)).rejects.toThrow('ENVIRONMENT_BLOB_CORRUPT');
  blob.byteLength++;
  await expect(exportEnvironmentPackage(content)).rejects.toThrow('ENVIRONMENT_FILE_TOO_LARGE');
 }
});
