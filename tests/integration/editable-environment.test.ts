import {expect,test} from 'bun:test';
import {lstat,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipSync} from 'fflate';
import {AvatarStore,imageContentId} from '../../src/assets/store.ts';
import {isGaussianProfile,isImageProfile} from '../../src/assets/avatar-profile.ts';
import {gaussianContentId} from '../../src/assets/gaussian-store.ts';
import {StudioStore} from '../../src/studio/store.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {capturePreset} from '../../src/presets/schema.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';
import {environmentHash,unpackEnvironmentArchive} from '../../src/environment/archive.ts';
import {collectEnvironmentPackage,exportEnvironmentPackage,inspectEnvironmentPackage,publishEnvironmentSnapshot,type EnvironmentContent,type EnvironmentStores} from '../../src/environment/package.ts';
import type {EnvironmentConfiguration} from '../../src/environment/types.ts';
import {gaussianFixture,gaussianPly} from '../helpers/gaussian.ts';
import {png} from '../helpers/png.ts';

const encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));
function configuration():EnvironmentConfiguration{
  const engine=new AppEngine({source:'demo',serverEpoch:'editable-environment'});
  return {appVersion:'0.1.18-test',createdAt:'2026-12-04T00:00:00.000Z',preset:capturePreset(engine.snapshot(),'dark'),
    misskey:structuredClone(DEFAULT_MISSKEY_SETTINGS),people:{identities:[],presentUserIds:[]}};
}
async function stores(directory?:string):Promise<EnvironmentStores>{
  const value={avatars:new AvatarStore(directory??null),studios:new StudioStore(directory??null)};
  await Promise.all([value.avatars.initialize(),value.studios.initialize()]);return value;
}
async function imageProfile(value:EnvironmentStores,userId:string,assetId:string,backId?:string){
  return value.avatars.validateDraft({userId,assetId,faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:0,
    ...(backId?{back:{assetId:backId,faceRect:[.25,.1,.5,.25]}}:{})});
}
function legacyArchive(content:EnvironmentContent):Uint8Array{
  const manifest=structuredClone(content.manifest);manifest.schemaVersion=1;delete manifest.imageFiles;
  return zipSync({'entaku.json':encode(manifest),...Object.fromEntries([...content.blobs].map(([hash,bytes])=>[`assets/${hash}`,bytes]))},{level:0});
}

test('image, Gaussian, and model stores can initialize concurrently in a fresh data directory',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-parallel-asset-init-'));
  try{
    for(let round=0;round<8;round++){
      const data=join(directory,String(round)),value=await stores(data);
      for(const kind of ['avatars','images','gaussians','studios'])expect((await lstat(join(data,'assets',kind))).isDirectory()).toBe(true);
      const image=await value.avatars.importImage(png(),'portrait.png');
      expect((await value.avatars.get(image.assetId)).bytes).toEqual(new Uint8Array(png()));
    }
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('recipient can edit restored original image and Gaussian files, re-export changes, and restore an older environment without overwriting edits',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-editable-environment-'));
  try{
    const source=await stores(),config=configuration(),frontBytes=png(),backBytes=png(96,128);
    const front=await source.avatars.importImage(frontBytes,'出演者.png'),back=await source.avatars.importImage(backBytes,'後ろ姿.png');
    const gaussian=await source.avatars.gaussian.importFiles(gaussianFixture(0,{proxy:false,count:12}).files);
    const modelBytes=encode({asset:{version:'2.0'},buffers:[{uri:'../共有/三角形.bin',byteLength:12}],images:[{uri:'../画像/出演者.png'}]});
    const model=await source.studios.importFiles([{path:'モデル/円卓.gltf',bytes:modelBytes},
      {path:'共有/三角形.bin',bytes:new Uint8Array(12)},{path:'画像/出演者.png',bytes:frontBytes}]);
    config.preset.avatarProfiles=[await imageProfile(source,'101',front.assetId,back.assetId),
      await source.avatars.validateDraft({kind:'gaussian',userId:'102',assetId:gaussian.assetId,
        manifest:{...gaussian.manifest,normalization:{...gaussian.manifest.normalization,rotation:[0,.3,0]}},scale:.8,offsetX:.1,offsetY:.2,offsetZ:.3,yawRad:.4}),
      await source.avatars.validateDraft({kind:'gaussian',userId:'103',assetId:gaussian.assetId,manifest:gaussian.manifest,scale:1,offsetX:0,offsetY:0})];
    config.preset.studio.objects.push({id:'stage',kind:'model',bundleId:model.bundleId,transform:{position:[1,2,3],yawDeg:25,scale:[1,1,1]}});
    config.preset.seating.assignments=[{userId:'101',slotIndex:0},{userId:'102',slotIndex:1},{userId:'103',slotIndex:2}];
    config.people={identities:[{userId:'101',username:'image',displayName:'画像の人',iconAssetId:front.assetId},
      {userId:'102',username:'gaussian',displayName:'3DGSの人'},{userId:'103',username:'shared',displayName:'同じ素材・別の調整'}],presentUserIds:['101','102','103']};

    const content=await collectEnvironmentPackage(config,source),zip=await exportEnvironmentPackage(content);
    expect(content.manifest.schemaVersion).toBe(2);
    const members=await unpackEnvironmentArchive(zip);
    expect(members.get(`assets/images/${imageContentId(front)}/出演者.png`)).toEqual(new Uint8Array(frontBytes));
    expect(members.get(`assets/images/${imageContentId(back)}/後ろ姿.png`)).toEqual(new Uint8Array(backBytes));
    expect(members.get(`assets/studios/${model.bundleId}/モデル/円卓.gltf`)).toEqual(modelBytes);
    expect(members.get(`assets/studios/${model.bundleId}/画像/出演者.png`)).toEqual(new Uint8Array(frontBytes));
    for(const file of gaussian.files)expect(members.get(`assets/gaussians/${gaussianContentId(gaussian)}/${file.path}`)).toEqual((await source.avatars.gaussian.file(gaussian.assetId,file.path)).bytes);
    expect([...members.keys()].some(name=>/^assets\/[a-f0-9]{64}$/.test(name))).toBe(false);

    const inspected=await inspectEnvironmentPackage(zip),recipient=await stores(directory);
    const local=await publishEnvironmentSnapshot(inspected.content,recipient);
    expect(local.preset).toEqual(config.preset);expect(local.people).toEqual(config.people);
    const image=local.preset.avatarProfiles.find(p=>p.userId==='101')!,gs=local.preset.avatarProfiles.find(p=>p.userId==='102')!;
    expect(isImageProfile(image)).toBe(true);expect(isGaussianProfile(gs)).toBe(true);
    expect(new Uint8Array(await readFile(join(directory,'assets','images',image.assetId,'files','出演者.png')))).toEqual(new Uint8Array(frontBytes));
    expect(await readFile(join(directory,'assets','studios',model.bundleId,'files','モデル','円卓.gltf'))).toEqual(Buffer.from(modelBytes));
    const changedImage=png(80,160),changedGaussian=gaussianPly(1,12,true);
    await writeFile(join(directory,'assets','images',image.assetId,'files','出演者.png'),changedImage);
    await writeFile(join(directory,'assets','gaussians',gs.assetId,'files','avatar.ply'),changedGaussian);
    // Runtime reads are pinned to the accepted startup index.
    await expect(recipient.avatars.get(image.assetId)).rejects.toThrow();
    await expect(recipient.avatars.gaussian.file(gs.assetId,'avatar.ply')).rejects.toThrow();

    const restarted=await stores(directory);
    expect((await restarted.avatars.get(image.assetId)).bytes).toEqual(new Uint8Array(changedImage));
    expect((await restarted.avatars.gaussian.file(gs.assetId,'avatar.ply')).bytes).toEqual(changedGaussian);
    // The caller still has the old profile dimensions; collection hydrates them from accepted source data.
    const edited=await collectEnvironmentPackage({...config,preset:local.preset,people:local.people},restarted);
    const editedProfile=edited.manifest.preset.avatarProfiles.find(p=>p.userId==='101')!;
    if(!isImageProfile(editedProfile))throw new Error('EXPECTED_IMAGE');
    expect(editedProfile.image).toMatchObject({width:80,height:160});expect(editedProfile.assetId).not.toBe(image.assetId);
    expect(edited.manifest.people.identities.find(p=>p.userId==='101')!.iconAssetId).toBe(editedProfile.assetId);
    const editedGs=edited.manifest.preset.avatarProfiles.find(p=>p.userId==='102')!;
    expect(editedGs.assetId).not.toBe(gs.assetId);
    expect(editedGs).toMatchObject({manifest:{normalization:{rotation:[0,.3,0]}},scale:.8,offsetX:.1,offsetY:.2,offsetZ:.3,yawRad:.4});
    await inspectEnvironmentPackage(await exportEnvironmentPackage(edited));

    const restored=await publishEnvironmentSnapshot(inspected.content,restarted),restoredImage=restored.preset.avatarProfiles.find(p=>p.userId==='101')!;
    const restoredGs=restored.preset.avatarProfiles.find(p=>p.userId==='102')!;
    expect(restoredImage.assetId).not.toBe(image.assetId);expect(restoredGs.assetId).not.toBe(gs.assetId);
    expect(restored.people.identities.find(p=>p.userId==='101')!.iconAssetId).toBe(restoredImage.assetId);
    expect((await restarted.avatars.get(restoredImage.assetId)).bytes).toEqual(new Uint8Array(frontBytes));
    expect((await restarted.avatars.get(image.assetId)).bytes).toEqual(new Uint8Array(changedImage));
    expect((await restarted.avatars.gaussian.file(restoredGs.assetId,'avatar.ply')).bytes).toEqual((await source.avatars.gaussian.file(gaussian.assetId,'avatar.ply')).bytes);
    expect((await restarted.avatars.gaussian.file(gs.assetId,'avatar.ply')).bytes).toEqual(changedGaussian);
    expect(await publishEnvironmentSnapshot(inspected.content,restarted)).toEqual(restored);
    if(!isImageProfile(restoredImage))throw new Error('EXPECTED_IMAGE');
    expect(restoredImage.back?.assetId).toBe(back.assetId);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('old hash-only stores and schema-1 packages recover original bytes and known names without pretending an unknown image name survived',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-legacy-environment-')),fresh=await mkdtemp(join(tmpdir(),'entaku-legacy-package-'));
  try{
    const source=await stores(),config=configuration(),image=await source.avatars.importImage(png());
    const gs=await source.avatars.gaussian.importFiles(gaussianFixture(0,{proxy:false,count:12}).files);
    const model=await source.studios.importFiles([{path:'旧モデル.gltf',bytes:encode({asset:{version:'2.0'}})}]);
    config.preset.avatarProfiles=[await imageProfile(source,'101',image.assetId),
      await source.avatars.validateDraft({kind:'gaussian',userId:'102',assetId:gs.assetId,manifest:gs.manifest,scale:1,offsetX:0,offsetY:0})];
    config.preset.studio.objects.push({id:'legacy',kind:'model',bundleId:model.bundleId,transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}});
    await mkdir(join(directory,'assets','avatars'),{recursive:true});await writeFile(join(directory,'assets','avatars',image.assetId),png());
    for(const [kind,id,index,value,read] of [
      ['studios',model.bundleId,'bundle.json',model,(path:string)=>source.studios.file(model.bundleId,path)],
      ['gaussians',gs.assetId,'asset.json',gs,(path:string)=>source.avatars.gaussian.file(gs.assetId,path)]
    ] as const){
      const root=join(directory,'assets',kind,id);await mkdir(root,{recursive:true});await writeFile(join(root,index),JSON.stringify(value));
      for(const file of value.files)await writeFile(join(root,file.hash),(await read(file.path)).bytes);
    }
    const migrated=await stores(directory);
    const recoveredImage=await migrated.avatars.get(image.assetId);
    expect(recoveredImage.bytes).toEqual(new Uint8Array(png()));expect(recoveredImage.info.filename).toMatch(/\.png$/);
    expect(recoveredImage.info.originalFilename).toBe(false);
    expect(new Uint8Array(await readFile(join(directory,'assets','images',image.assetId,'files',recoveredImage.info.filename)))).toEqual(new Uint8Array(png()));
    expect(await readFile(join(directory,'assets','studios',model.bundleId,'files','旧モデル.gltf'))).toEqual(Buffer.from((await source.studios.file(model.bundleId,'旧モデル.gltf')).bytes));
    expect(await readFile(join(directory,'assets','gaussians',gs.assetId,'files','avatar.ply'))).toEqual(Buffer.from((await source.avatars.gaussian.file(gs.assetId,'avatar.ply')).bytes));
    const old=legacyArchive(await collectEnvironmentPackage(config,source));
    const inspected=await inspectEnvironmentPackage(old),target=await stores(fresh);
    const local=await publishEnvironmentSnapshot(inspected.content,target);
    expect(local.preset).toEqual(config.preset);
    const exported=await collectEnvironmentPackage({...config,preset:local.preset,people:local.people},target);
    expect(exported.manifest.schemaVersion).toBe(2);
    expect(exported.manifest.imageFiles?.[0]).toMatchObject({originalFilename:false,blob:await environmentHash(png())});
    expect((await target.avatars.get(image.assetId)).bytes).toEqual(new Uint8Array(png()));
  }finally{await rm(directory,{recursive:true,force:true});await rm(fresh,{recursive:true,force:true});}
});

test('same bytes with different original names and same names with different bytes remain separate editable images',async()=>{
  const source=await stores(),config=configuration(),bytes=png();
  const one=await source.avatars.importImage(bytes,'顔.png'),alias=await source.avatars.importImage(bytes,'別名.png'),different=await source.avatars.importImage(png(80,160),'顔.png');
  expect(new Set([one.assetId,alias.assetId,different.assetId]).size).toBe(3);
  config.preset.avatarProfiles=await Promise.all([one,alias,different].map((asset,index)=>imageProfile(source,String(101+index),asset.assetId)));
  const content=await collectEnvironmentPackage(config,source),members=await unpackEnvironmentArchive(await exportEnvironmentPackage(content));
  expect(content.manifest.images).toHaveLength(3);expect(content.manifest.blobs).toHaveLength(2);
  expect(members.get(`assets/images/${imageContentId(one)}/顔.png`)).toEqual(new Uint8Array(bytes));
  expect(members.get(`assets/images/${imageContentId(alias)}/別名.png`)).toEqual(new Uint8Array(bytes));
  expect(members.get(`assets/images/${imageContentId(different)}/顔.png`)).toEqual(new Uint8Array(png(80,160)));
  const target=await stores(),local=await publishEnvironmentSnapshot((await inspectEnvironmentPackage(await exportEnvironmentPackage(content))).content,target);
  for(const profile of local.preset.avatarProfiles){
    const recovered=await target.avatars.get(profile.assetId);
    expect(recovered.info.filename).toBe(profile.userId==='102'?'別名.png':'顔.png');
  }
});

test('schema dispatch rejects mixed physical layouts and undeclared named copies',async()=>{
  const source=await stores(),config=configuration(),image=await source.avatars.importImage(png());
  config.preset.avatarProfiles=[await imageProfile(source,'101',image.assetId)];
  const content=await collectEnvironmentPackage(config,source),zip=await exportEnvironmentPackage(content),members=await unpackEnvironmentArchive(zip);
  const mixed=new Map(members);mixed.set(`assets/${await environmentHash(png())}`,png());
  await expect(inspectEnvironmentPackage(zipSync(Object.fromEntries(mixed),{level:0}))).rejects.toThrow();
  const oldManifest=structuredClone(content.manifest);oldManifest.schemaVersion=1;delete oldManifest.imageFiles;
  const wrongVersion=new Map(members);wrongVersion.set('entaku.json',encode(oldManifest));
  await expect(inspectEnvironmentPackage(zipSync(Object.fromEntries(wrongVersion),{level:0}))).rejects.toThrow();
  const extra=new Map(members);extra.set(`assets/images/${image.assetId}/undeclared.png`,png());
  await expect(inspectEnvironmentPackage(zipSync(Object.fromEntries(extra),{level:0}))).rejects.toThrow();
});

test('portable collection counts named copies even when every bundle shares the same underlying blob',async()=>{
  const source=await stores(),config=configuration(),model=encode({asset:{version:'2.0'}}),shared=new Uint8Array([42]);
  for(let index=0;index<17;index++){
    const bundle=await source.studios.importFiles([{path:`model-${index}.gltf`,bytes:model},
      ...Array.from({length:255},(_,file)=>({path:`part-${file}.bin`,bytes:shared}))]);
    config.preset.studio.objects.push({id:`model-${index}`,kind:'model',bundleId:bundle.bundleId,transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}});
  }
  await expect(collectEnvironmentPackage(config,source)).rejects.toThrow('ENVIRONMENT_FILE_LIMIT');
});
