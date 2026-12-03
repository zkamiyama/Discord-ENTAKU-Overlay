import {expect,test} from 'bun:test';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GaussianStore,gaussianContentId,type GaussianFile,type StoredGaussianAsset} from '../../src/assets/gaussian-store.ts';
import {gaussianFixture,gaussianPly} from '../helpers/gaussian.ts';

async function oldStore(directory:string,files:GaussianFile[]):Promise<{asset:StoredGaussianAsset;target:string}>{
  const asset=await new GaussianStore().importFiles(files),target=join(directory,'assets','gaussians',asset.assetId);
  await mkdir(target,{recursive:true});await writeFile(join(target,'asset.json'),JSON.stringify(asset));
  for(const file of asset.files)await writeFile(join(target,file.hash),files.find(source=>source.path===file.path)!.bytes);
  return {asset,target};
}

test('Gaussian legacy hashes restore original paths and all source bytes without changing assignments',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-migrate-'));
  try{
    const fixture=gaussianFixture(),{asset,target}=await oldStore(directory,fixture.files),store=new GaussianStore(directory);
    await store.initialize();expect(await store.asset(asset.assetId)).toEqual(asset);
    for(const file of fixture.files){expect(await readFile(join(target,'files',file.path))).toEqual(Buffer.from(file.bytes));expect((await store.file(asset.assetId,file.path)).bytes).toEqual(file.bytes);}
    expect((await readdir(target)).sort()).toEqual(['asset.json','files']);
    const index=JSON.parse(await readFile(join(target,'asset.json'),'utf8'));
    expect(index.layout).toBe('raw-v1');expect(index.contentId).toBe(asset.assetId);
    expect(await new GaussianStore(directory).asset(asset.assetId)).toEqual(asset);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('an interruption after raw directory publication completes using the unchanged Gaussian legacy index',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-resume-'));
  try{
    const fixture=gaussianFixture(),{asset,target}=await oldStore(directory,fixture.files);
    await mkdir(join(target,'files'));for(const file of fixture.files)await writeFile(join(target,'files',file.path),file.bytes);
    const store=new GaussianStore(directory);await store.initialize();
    expect((await readdir(target)).sort()).toEqual(['asset.json','files']);expect(await store.asset(asset.assetId)).toEqual(asset);
    expect((await store.file(asset.assetId,'avatar.ply')).bytes).toEqual(fixture.files[1]!.bytes);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('corrupt legacy Gaussian sources keep original hashes and index while other assets migrate',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-isolate-'));
  try{
    const bad=await oldStore(directory,gaussianFixture(0).files),good=await oldStore(directory,gaussianFixture(1).files),source=bad.asset.files.find(file=>file.path==='avatar.ply')!;
    const index=await readFile(join(bad.target,'asset.json'));await writeFile(join(bad.target,source.hash),'corrupt');
    const store=new GaussianStore(directory);await store.initialize();
    expect(await readFile(join(bad.target,'asset.json'))).toEqual(index);expect(await readFile(join(bad.target,source.hash),'utf8')).toBe('corrupt');
    expect((await readdir(bad.target)).some(name=>name.startsWith('.pending'))).toBe(false);
    expect(await readFile(join(good.target,'files','avatar.ply'))).toEqual(Buffer.from(gaussianFixture(1).files[1]!.bytes));
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('validated Gaussian offline source edits keep local IDs and update the source budget only after restart',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-edit-'));
  try{
    const first=new GaussianStore(directory),asset=await first.importFiles(gaussianFixture().files),path=join(directory,'assets','gaussians',asset.assetId,'files','avatar.ply');
    const changed=gaussianPly(2,40);await writeFile(path,changed);
    await expect(first.file(asset.assetId,'avatar.ply')).rejects.toThrow('GAUSSIAN_FILE_CORRUPT');
    const restarted=new GaussianStore(directory);await restarted.initialize();const current=await restarted.asset(asset.assetId);
    expect(current.assetId).toBe(asset.assetId);expect(current.splatCount).toBe(40);expect(gaussianContentId(current)).not.toBe(asset.assetId);
    expect((await restarted.file(asset.assetId,'avatar.ply')).bytes).toEqual(changed);
    await restarted.validateProfileAssets({kind:'gaussian',userId:'1',assetId:asset.assetId,manifest:{...asset.manifest,name:'personal adjustment'},scale:1,offsetX:0,offsetY:0,offsetZ:0,yawRad:0});
    await writeFile(path,'not a PLY');const invalid=new GaussianStore(directory);await invalid.initialize();
    expect(await invalid.asset(asset.assetId)).toEqual(current);await expect(invalid.file(asset.assetId,'avatar.ply')).rejects.toThrow('GAUSSIAN_FILE_CORRUPT');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('restoring an older Gaussian snapshot allocates a reusable local ID and preserves accepted offline changes',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-collision-'));
  try{
    const files=gaussianFixture().files,asset=await new GaussianStore(directory).importFiles(files),changed=gaussianPly(3,50),path=join(directory,'assets','gaussians',asset.assetId,'files','avatar.ply');
    await writeFile(path,changed);const store=new GaussianStore(directory);await store.initialize();
    const imported=await store.importFiles(files);expect(imported.assetId).not.toBe(asset.assetId);expect(gaussianContentId(imported)).toBe(asset.assetId);
    expect((await store.file(asset.assetId,'avatar.ply')).bytes).toEqual(changed);expect((await store.file(imported.assetId,'avatar.ply')).bytes).toEqual(files[1]!.bytes);
    expect((await store.importFiles(files)).assetId).toBe(imported.assetId);expect(await store.list()).toHaveLength(2);
    const restarted=new GaussianStore(directory);await restarted.initialize();expect((await restarted.importFiles(files)).assetId).toBe(imported.assetId);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('restoring cannot overwrite valid Gaussian edits hidden behind a still-valid or cached old index',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-pending-'));
  try{
    const files=gaussianFixture().files,store=new GaussianStore(directory),asset=await store.importFiles(files),target=join(directory,'assets','gaussians',asset.assetId),changed=gaussianPly(4,50);
    const index=await readFile(join(target,'asset.json'));await writeFile(join(target,'files','avatar.ply'),changed);
    await expect(store.importFiles(files)).rejects.toThrow('GAUSSIAN_OFFLINE_EDIT_PENDING');
    await expect(new GaussianStore(directory).importFiles(files)).rejects.toThrow('GAUSSIAN_OFFLINE_EDIT_PENDING');
    expect(await readFile(join(target,'files','avatar.ply'))).toEqual(Buffer.from(changed));expect(await readFile(join(target,'asset.json'))).toEqual(index);
    // A partially edited manifest must not hide a valid source change either.
    await writeFile(join(target,'files','manifest.json'),'{broken');
    await expect(store.importFiles(files)).rejects.toThrow('GAUSSIAN_OFFLINE_EDIT_PENDING');
    expect(await readFile(join(target,'files','avatar.ply'))).toEqual(Buffer.from(changed));
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('valid edited Gaussian sources remain protected even if their index was lost before restore',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-index-loss-'));
  try{
    const files=gaussianFixture().files,asset=await new GaussianStore(directory).importFiles(files),target=join(directory,'assets','gaussians',asset.assetId),changed=gaussianPly(3,50);
    await writeFile(join(target,'files','avatar.ply'),changed);await rm(join(target,'asset.json'));
    const store=new GaussianStore(directory),restored=await store.importFiles(files);
    expect(restored.assetId).not.toBe(asset.assetId);expect((await store.file(asset.assetId,'avatar.ply')).bytes).toEqual(changed);
    expect((await store.asset(asset.assetId)).splatCount).toBe(50);expect(await store.list()).toHaveLength(2);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('Gaussian imported JSON, Unicode filenames and relative source paths are retained byte-for-byte',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-names-'));
  try{
    const fixture=gaussianFixture(0,{proxy:false}),path='人物/修正版.ply',manifest={...fixture.manifest,splat:path},manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
    const files=[{path:'manifest.json',bytes:manifestBytes},{path,bytes:fixture.files[1]!.bytes}],store=new GaussianStore(directory),asset=await store.importFiles(files);
    expect(await readFile(join(directory,'assets','gaussians',asset.assetId,'files',path))).toEqual(Buffer.from(files[1]!.bytes));
    expect((await store.file(asset.assetId,'manifest.json')).bytes).toEqual(manifestBytes);
    const roundtrip=await new GaussianStore().importZip(await store.exportZip(asset.assetId));
    expect(roundtrip.assetId).toBe(asset.assetId);expect(roundtrip.files).toEqual(asset.files);
    await new GaussianStore(directory).initialize();expect(await readFile(join(directory,'assets','gaussians',asset.assetId,'files','manifest.json'))).toEqual(manifestBytes);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('a lost Gaussian index with ambiguous raw files never allows an old backup to overwrite edited bytes',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-ambiguous-'));
  try{
    const files=gaussianFixture().files,asset=await new GaussianStore(directory).importFiles(files),target=join(directory,'assets','gaussians',asset.assetId),changed=gaussianPly(3,50);
    await writeFile(join(target,'files','avatar.ply'),changed);await writeFile(join(target,'files','unrelated.bin'),'extra');await rm(join(target,'asset.json'));
    await expect(new GaussianStore(directory).importFiles(files)).rejects.toThrow('GAUSSIAN_UNREFERENCED_FILE');
    expect(await readFile(join(target,'files','avatar.ply'))).toEqual(Buffer.from(changed));expect(await readFile(join(target,'files','unrelated.bin'),'utf8')).toBe('extra');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('same Gaussian source filename with different contents creates separate editable packages',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-same-name-'));
  try{
    const store=new GaussianStore(directory),a=await store.importFiles(gaussianFixture(0).files),b=await store.importFiles(gaussianFixture(1).files);
    expect(a.assetId).not.toBe(b.assetId);
    for(const asset of [a,b])expect((await readFile(join(directory,'assets','gaussians',asset.assetId,'files','avatar.ply'))).length).toBe(asset.files.find(file=>file.path==='avatar.ply')!.byteLength);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('portable Gaussian path validation rejects reserved names and case or normalization aliases',async()=>{
  const fixture=gaussianFixture(0,{proxy:false}),store=new GaussianStore();
  for(const path of ['NUL.ply','CON.txt/avatar.ply','../avatar.ply','bad?.ply','trail ./avatar.ply']){
    const manifest={...fixture.manifest,splat:path};
    await expect(store.importFiles([{path:'manifest.json',bytes:Buffer.from(JSON.stringify(manifest))},{path,bytes:fixture.files[1]!.bytes}])).rejects.toThrow('GAUSSIAN_PATH_REJECTED');
  }
  for(const names of [['avatar.ply','Avatar.ply'],['あ.ply','あ.ply'],['é.ply','e\u0301.ply']]){
    await expect(store.importFiles([{path:'manifest.json',bytes:fixture.files[0]!.bytes},...names.map(path=>({path,bytes:fixture.files[1]!.bytes}))])).rejects.toThrow('GAUSSIAN_DUPLICATE_PATH');
  }
  expect(await store.list()).toEqual([]);
});

test('linked Gaussian source directories and files are rejected without modifying their targets',async()=>{
  if(process.platform==='win32')return;
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-symlink-'));
  try{
    const fixture=gaussianFixture(),store=new GaussianStore(directory),asset=await store.importFiles(fixture.files),root=join(directory,'assets','gaussians',asset.assetId,'files'),outside=join(directory,'outside.ply');
    await writeFile(outside,fixture.files[1]!.bytes);await rm(join(root,'avatar.ply'));await symlink(outside,join(root,'avatar.ply'));
    await expect(store.file(asset.assetId,'avatar.ply')).rejects.toThrow('GAUSSIAN_FILE_REJECTED');await expect(store.importFiles(fixture.files)).rejects.toThrow('GAUSSIAN_FILE_REJECTED');
    expect(await readFile(outside)).toEqual(Buffer.from(fixture.files[1]!.bytes));
    await rm(root,{recursive:true});const outsideDirectory=join(directory,'external');await mkdir(outsideDirectory);await symlink(outsideDirectory,root);
    await expect(store.importFiles(fixture.files)).rejects.toThrow('GAUSSIAN_FILE_REJECTED');expect(await readdir(outsideDirectory)).toEqual([]);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('changing Gaussian manifest references offline is rejected while calibration edits remain source defaults',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-manifest-edit-'));
  try{
    const asset=await new GaussianStore(directory).importFiles(gaussianFixture().files),path=join(directory,'assets','gaussians',asset.assetId,'files','manifest.json'),edited={...asset.manifest,name:'edited source defaults',normalization:{...asset.manifest.normalization,scale:.75}};
    await writeFile(path,JSON.stringify(edited,null,2));const store=new GaussianStore(directory);await store.initialize();const accepted=await store.asset(asset.assetId);
    expect(accepted.manifest.normalization.scale).toBe(.75);
    const personal={kind:'gaussian' as const,userId:'1',assetId:asset.assetId,manifest:{...asset.manifest,normalization:{...asset.manifest.normalization,scale:1.25}},scale:1,offsetX:0,offsetY:0,offsetZ:0,yawRad:0};
    await store.validateProfileAssets(personal);expect(personal.manifest.normalization.scale).toBe(1.25);
    await writeFile(path,JSON.stringify({...edited,splat:'missing.ply'}));const invalid=new GaussianStore(directory);await invalid.initialize();expect(await invalid.asset(asset.assetId)).toEqual(accepted);
    await expect(invalid.file(asset.assetId,'manifest.json')).rejects.toThrow('GAUSSIAN_FILE_CORRUPT');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('direct Gaussian reads reject a data-directory symlink even before initialize is called',async()=>{
  if(process.platform==='win32')return;
  const directory=await mkdtemp(join(tmpdir(),'entaku-gs-data-link-'));
  try{
    const real=join(directory,'real'),linked=join(directory,'linked'),asset=await new GaussianStore(real).importFiles(gaussianFixture().files);
    await symlink(real,linked);
    const store=new GaussianStore(linked);
    await expect(store.asset(asset.assetId)).rejects.toThrow('GAUSSIAN_ASSET_NOT_FOUND');
    await expect(store.file(asset.assetId,'avatar.ply')).rejects.toThrow('GAUSSIAN_ASSET_NOT_FOUND');
  }finally{await rm(directory,{recursive:true,force:true});}
});
