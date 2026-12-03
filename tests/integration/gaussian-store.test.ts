import {expect,test} from 'bun:test';
import {mkdtemp,mkdir,rm,writeFile,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipSync} from 'fflate';
import {GaussianStore,unpackGaussianZip} from '../../src/assets/gaussian-store.ts';
import {AvatarStore} from '../../src/assets/store.ts';
import {validateProfile,type AvatarProfile} from '../../src/assets/avatar-profile.ts';
import {SettingsStore} from '../../src/storage/settings-store.ts';
import {gaussianFixture,gaussianSpz} from '../helpers/gaussian.ts';
import {png} from '../helpers/png.ts';
import {GAUSSIAN_LIMITS} from '../../src/assets/gaussian-profile.ts';
const fixture=gaussianFixture();
async function saveProfiles(assets:AvatarStore,settings:SettingsStore,profiles:readonly AvatarProfile[]):Promise<void>{
 settings.commit({...settings.snapshot(),avatarProfiles:await assets.validateProfiles(profiles)});
}
test('character ZIP roundtrips with modified calibration into an empty directory and different participant',async()=>{
 const firstDir=await mkdtemp(join(tmpdir(),'entaku-gs-a-')),secondDir=await mkdtemp(join(tmpdir(),'entaku-gs-b-'));
 try{
  const first=new AvatarStore(firstDir),firstSettings=new SettingsStore(firstDir);await first.initialize();await firstSettings.initialize();const asset=await first.gaussian.importZip(fixture.archive);expect((await first.gaussian.importZip(fixture.archive)).assetId).toBe(asset.assetId);
  const manifest={...asset.manifest,normalization:{...asset.manifest.normalization,rotation:[0,.3,0] as const},placement:{scale:.8,offsetX:.1,offsetY:-.1,offsetZ:.2,yawRad:.4}};
  const profile=await first.validateDraft({kind:'gaussian',userId:'123',assetId:asset.assetId,manifest,...manifest.placement});await saveProfiles(first,firstSettings,[profile]);
  expect((await new SettingsStore(firstDir).initialize()).avatarProfiles).toEqual([profile]);
  const archive=await first.gaussian.exportZip(asset.assetId,manifest),second=new AvatarStore(secondDir),secondSettings=new SettingsStore(secondDir);await second.initialize();await secondSettings.initialize();const imported=await second.gaussian.importZip(archive);
  expect(imported.manifest).toEqual(manifest);expect(imported.manifest).not.toHaveProperty('userId');
  const other=await second.validateDraft({kind:'gaussian',userId:'456',assetId:imported.assetId,manifest:imported.manifest,...imported.manifest.placement});await saveProfiles(second,secondSettings,[other]);
  expect((await new SettingsStore(secondDir).initialize()).avatarProfiles[0]).toMatchObject({userId:'456',manifest,scale:.8,offsetZ:.2,yawRad:.4});
  expect((await second.gaussian.file(imported.assetId,'proxy.glb')).bytes).toEqual((await first.gaussian.file(asset.assetId,'proxy.glb')).bytes);
 }finally{await rm(firstDir,{recursive:true,force:true});await rm(secondDir,{recursive:true,force:true});}
});
test('legacy avatars.json schema1 and image presets retain back images, face and crop',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-legacy-'));
 try{const store=new AvatarStore(dir);await store.initialize();const image=await store.importImage(png()),legacy={userId:'1',assetId:image.assetId,image:{width:image.width,height:image.height,mime:image.mime},faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:0,back:{assetId:image.assetId,image:{width:image.width,height:image.height,mime:image.mime},faceRect:[.2,.1,.5,.25]},framingRect:[0,0,1,1]};
  await writeFile(join(dir,'avatars.json'),JSON.stringify({schemaVersion:1,profiles:[legacy]}));const restored=(await new SettingsStore(dir).initialize()).avatarProfiles;expect(restored).toEqual([validateProfile(legacy)]);expect(restored[0]).not.toHaveProperty('kind');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('eight fixtures represent different source geometry, counts and assets; optional proxy and raw SPZ import work',async()=>{
 const store=new GaussianStore(),ids=new Set<string>(),counts=new Set<number>();for(let index=0;index<8;index++){const f=gaussianFixture(index),asset=await store.importZip(f.archive);ids.add(asset.assetId);counts.add(asset.splatCount);}
 expect(ids.size).toBe(8);expect(counts.size).toBe(8);expect(await store.list()).toHaveLength(8);
 const noProxy=await store.importZip(gaussianFixture(0,{proxy:false}).archive);expect(noProxy.manifest.proxy).toBeUndefined();
 const raw=await store.importRaw({path:'avatar.spz',bytes:gaussianSpz(4)});expect(raw.splatCount).toBe(3);expect(raw.manifest.normalization.scale).toBeGreaterThan(1);
});
test('invalid manifests, missing references and failed saves never publish partial packages or profiles',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-gs-fail-'));
 try{
  const store=new AvatarStore(dir),settings=new SettingsStore(dir);await store.initialize();await settings.initialize();const asset=await store.gaussian.importZip(fixture.archive);const profile=await store.validateDraft({kind:'gaussian',userId:'1',assetId:asset.assetId,manifest:asset.manifest,scale:1,offsetX:0,offsetY:0});await saveProfiles(store,settings,[profile]);
  const old=settings.snapshot(),files=fixture.files.filter(f=>f.path!=='proxy.glb');await expect(store.gaussian.importFiles(files)).rejects.toThrow('GAUSSIAN_REFERENCE_MISSING');
  await expect(store.gaussian.importFiles(fixture.files.map(f=>f.path==='manifest.json'?{...f,bytes:Buffer.from('{broken')}:f))).rejects.toThrow('GAUSSIAN_MANIFEST_INVALID');
  await expect(store.validateDraft({...profile,manifest:{...asset.manifest,proxy:undefined}})).rejects.toThrow('GAUSSIAN_REFERENCE_INVALID');
  expect(settings.snapshot()).toEqual(old);expect(await store.gaussian.list()).toHaveLength(1);expect((await readdir(join(dir,'assets','gaussians'))).some(f=>f.startsWith('.pending'))).toBe(false);
  expect(await new SettingsStore(dir).initialize()).toEqual(old);
  const model=asset.files.find(f=>f.path==='avatar.ply')!;await writeFile(join(dir,'assets','gaussians',asset.assetId,'files',model.path),'broken');await expect(store.validateDraft(profile)).rejects.toThrow('GAUSSIAN_FILE_CORRUPT');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('archive paths/count/decompression bounds and store quota reject abuse without losing existing assets',async()=>{
 const store=new GaussianStore();const asset=await store.importZip(fixture.archive);
 expect(()=>unpackGaussianZip(fixture.archive.subarray(0,fixture.archive.length-1))).toThrow('GAUSSIAN_ARCHIVE_INVALID');
 expect(()=>unpackGaussianZip(zipSync({'../avatar.ply':new Uint8Array([1])}))).toThrow('GAUSSIAN_PATH_REJECTED');
 expect(()=>unpackGaussianZip(zipSync(Object.fromEntries(Array.from({length:65},(_,i)=>[`${i}.ply`,new Uint8Array([1])]))))).toThrow('GAUSSIAN_FILE_LIMIT');
 const huge=zipSync({'manifest.json':Buffer.alloc(65537,32)});expect(()=>unpackGaussianZip(huge)).toThrow(/GAUSSIAN_(FILE_TOO_LARGE|ARCHIVE_TOO_LARGE)/);
 const tiny=Buffer.from(zipSync({'a.ply':new Uint8Array([1])}));tiny.writeUInt32LE(GAUSSIAN_LIMITS.sourceFileBytes+1,22);expect(()=>unpackGaussianZip(tiny)).toThrow('GAUSSIAN_FILE_TOO_LARGE');
 await expect(store.importFiles([...fixture.files,fixture.files[1]!])).rejects.toThrow('GAUSSIAN_DUPLICATE_PATH');
 const raw=gaussianSpz(3);for(let i=1;i<128;i++)await store.importRaw({path:'avatar.spz',bytes:raw},[],{...fixture.manifest,name:`asset ${i}`,splat:'avatar.spz',proxy:undefined});
 await expect(store.importRaw({path:'avatar.spz',bytes:raw},[],{...fixture.manifest,name:'overflow',splat:'avatar.spz',proxy:undefined})).rejects.toThrow('GAUSSIAN_STORE_FULL');
 expect(await store.list()).toHaveLength(128);expect((await store.file(asset.assetId,'avatar.ply')).bytes).toEqual(fixture.files[1]!.bytes);
});
test('raw zero-extent source points receive finite editable default bounds, and malformed payloads never become assets',async()=>{
 const store=new GaussianStore();const asset=await store.importRaw({path:'one.spz',bytes:gaussianSpz(1,1)});
 expect(Number.isFinite(asset.manifest.normalization.scale)).toBe(true);
 for(const box of [asset.manifest.bodyBounds,asset.manifest.faceBounds,asset.manifest.framingBounds])expect(box.min.every((v,i)=>v<box.max[i]!)).toBe(true);
 const bytes=gaussianSpz(3,1);await expect(store.importRaw({path:'truncated.spz',bytes:bytes.subarray(0,bytes.length-1)})).rejects.toThrow('GAUSSIAN_SPZ_INVALID');
 expect((await store.list()).map(a=>a.assetId)).toEqual([asset.assetId]);
});
test('saved Gaussian instances share the eight-million source budget and failed overflow leaves disk unchanged',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-gs-budget-'));
 try{
  const store=new AvatarStore(dir),settings=new SettingsStore(dir);await store.initialize();await settings.initialize();
  const asset=await store.gaussian.importRaw({path:'million.spz',bytes:gaussianSpz(1,GAUSSIAN_LIMITS.splats)});
  const profile=await store.validateDraft({kind:'gaussian',userId:'1',assetId:asset.assetId,manifest:asset.manifest,scale:1,offsetX:0,offsetY:0});
  const atLimit=Array.from({length:8},(_,i)=>({...profile,userId:String(900+i)}));
  await saveProfiles(store,settings,atLimit);const before=await readFile(join(dir,'settings.sqlite'));
  await expect(saveProfiles(store,settings,[...atLimit,{...profile,userId:'908'}])).rejects.toThrow('GAUSSIAN_ACTIVE_SPLAT_LIMIT');
  expect(settings.snapshot().avatarProfiles).toEqual(atLimit);expect(await readFile(join(dir,'settings.sqlite'))).toEqual(before);
  expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual(atLimit);
  // Replacing an assignment keeps the same instance count; it is not an append.
  await saveProfiles(store,settings,atLimit.map((p,i)=>i===0?{...p,offsetX:.1}:p));expect(settings.snapshot().avatarProfiles[0]?.offsetX).toBe(.1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('verified reimport repairs corrupt Gaussian blobs and missing metadata under the original ID',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-gaussian-repair-'));
 try{
  const store=new GaussianStore(dir),asset=await store.importFiles(fixture.files),root=join(dir,'assets','gaussians',asset.assetId);
  const source=fixture.files.find(file=>file.path===asset.manifest.splat)!,blob=asset.files.find(file=>file.path===source.path)!;
  await writeFile(join(root,'files',blob.path),new Uint8Array(blob.byteLength).fill(1));
  await expect(store.file(asset.assetId,source.path)).rejects.toThrow('GAUSSIAN_FILE_CORRUPT');
  expect(await store.importFiles(fixture.files)).toEqual(asset);
  expect((await store.file(asset.assetId,source.path)).bytes).toEqual(source.bytes);
  await rm(join(root,'asset.json'));
  const restarted=new GaussianStore(dir);expect(await restarted.importFiles(fixture.files)).toEqual(asset);
  expect(await new GaussianStore(dir).asset(asset.assetId)).toEqual(asset);
  expect(await restarted.list()).toHaveLength(1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a Gaussian batch validates every entry and counts distinct IDs before publishing any new asset',async()=>{
 const store=new GaussianStore(),base=gaussianFixture(0,{proxy:false,format:'spz',count:3});
 const source=(index:number)=>base.files.map(file=>file.path==='manifest.json'?{...file,bytes:Buffer.from(JSON.stringify({...base.manifest,name:`batch-${index}`}))}:file);
 await expect(store.importBatch([source(127),[]])).rejects.toThrow('GAUSSIAN_FILE_LIMIT');
 expect(await store.list()).toEqual([]);
 for(let index=0;index<127;index++)await store.importFiles(source(index));
 const before=await store.list();
 await expect(store.importBatch([source(127),source(128)])).rejects.toThrow('GAUSSIAN_STORE_FULL');
 expect(await store.list()).toEqual(before);
 const [first,duplicate]=await store.importBatch([source(127),source(127)]);
 expect(first).toEqual(duplicate);expect(await store.list()).toHaveLength(128);
});

test('a Gaussian batch resumes after a later publication fails and leaves completed content reusable',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-gaussian-batch-retry-')),source=[gaussianFixture(0).files,gaussianFixture(1).files];
 try{
  const expected=await new GaussianStore().importBatch(source),root=join(dir,'assets','gaussians'),blocked=join(root,expected[1]!.assetId);
  await mkdir(root,{recursive:true});await writeFile(blocked,'occupied');
  const store=new GaussianStore(dir);
  await expect(store.importBatch(source)).rejects.toThrow('GAUSSIAN_FILE_REJECTED');
  expect((await store.file(expected[0]!.assetId,'avatar.ply')).bytes).toEqual(source[0]!.find(file=>file.path==='avatar.ply')!.bytes);
  expect(await readFile(blocked,'utf8')).toBe('occupied');
  expect((await readdir(root)).filter(name=>name.startsWith('.'))).toEqual([]);
  await rm(blocked);
  const restarted=new GaussianStore(dir);expect(await restarted.importBatch(source)).toEqual(expected);
  expect(await new GaussianStore(dir).list()).toHaveLength(2);
  for(const asset of expected)for(const file of asset.files)expect((await restarted.file(asset.assetId,file.path)).bytes.length).toBe(file.byteLength);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('Gaussian ZIP central-directory admission distinguishes SPZ and PLY from ordinary files without allocating hundreds of MiB',()=>{
 const declared=(name:string,size:number)=>{
  const bytes=Buffer.from(zipSync({[name]:new Uint8Array([1])}));
  const central=bytes.readUInt32LE(bytes.length-6);
  bytes.writeUInt32LE(size,22);bytes.writeUInt32LE(size,central+24);
  return bytes;
 };
 for(const path of ['avatar.spz','avatar.ply','nested/AVATAR.PLY']){
  expect(()=>unpackGaussianZip(declared(path,GAUSSIAN_LIMITS.sourceFileBytes+1))).toThrow('GAUSSIAN_FILE_TOO_LARGE');
  // Size admission succeeds but the forged ZIP's actual member length does not.
  expect(()=>unpackGaussianZip(declared(path,GAUSSIAN_LIMITS.sourceFileBytes))).toThrow('GAUSSIAN_ARCHIVE_INVALID');
 }
 expect(()=>unpackGaussianZip(declared('proxy.glb',GAUSSIAN_LIMITS.fileBytes+1))).toThrow('GAUSSIAN_FILE_TOO_LARGE');
});
