import {expect,test} from 'bun:test';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StudioStore,studioContentId} from '../../src/studio/store.ts';

const model=(generator:string,uri='mesh.bin')=>new TextEncoder().encode(JSON.stringify({asset:{version:'2.0',generator},buffers:[{uri,byteLength:4}]}));
const source=()=>[{path:'model.gltf',bytes:model('original')},{path:'mesh.bin',bytes:new Uint8Array([1,2,3,4])}];

test('legacy hashed blobs are restored as raw files with a stable local ID and verified metadata',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-raw-migration-'));
  try{
    const files=source(),bundle=await new StudioStore().importFiles(files),target=join(directory,'assets','studios',bundle.bundleId);
    await mkdir(target,{recursive:true});
    await writeFile(join(target,'bundle.json'),JSON.stringify(bundle));
    for(const f of bundle.files)await writeFile(join(target,f.hash),files.find(v=>v.path===f.path)!.bytes);
    const store=new StudioStore(directory);await store.initialize();
    expect(await store.bundle(bundle.bundleId)).toEqual(bundle);
    expect(await readFile(join(target,'files','model.gltf'))).toEqual(Buffer.from(files[0]!.bytes));
    expect((await readdir(target)).sort()).toEqual(['bundle.json','files']);
    expect(await new StudioStore(directory).bundle(bundle.bundleId)).toEqual(bundle);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('valid offline changes keep the assignment ID; live edits fail closed until restart',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-raw-edit-'));
  try{
    const first=new StudioStore(directory),bundle=await first.importFiles(source()),id=bundle.bundleId,root=join(directory,'assets','studios',id,'files');
    const changed=model('edited');
    await writeFile(join(root,'model.gltf'),changed);
    await expect(first.file(id,'model.gltf')).rejects.toThrow('STUDIO_FILE_CORRUPT');
    const restarted=new StudioStore(directory);await restarted.initialize();
    const current=await restarted.bundle(id);
    expect(current.bundleId).toBe(id);expect(studioContentId(current)).not.toBe(id);
    expect((await restarted.file(id,'model.gltf')).bytes).toEqual(changed);
    await writeFile(join(root,'model.gltf'),model('invalid','missing.bin'));
    const invalid=new StudioStore(directory);await invalid.initialize();
    expect(await invalid.bundle(id)).toEqual(current);
    await expect(invalid.file(id,'model.gltf')).rejects.toThrow('STUDIO_FILE_CORRUPT');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('portable raw paths reject case collisions, reserved names, and file/directory aliases',async()=>{
  const store=new StudioStore();
  for(const paths of [['Mesh.bin','mesh.bin'],['NUL.txt'],['part','part/inner.bin'],['name.'],['a/one.bin','A/two.bin']]){
    await expect(store.importFiles([...source(),...paths.map(path=>({path,bytes:new Uint8Array([1])}))])).rejects.toThrow();
  }
  expect(await store.list()).toEqual([]);
});

test('a linked resource directory is rejected rather than followed',async()=>{
  if(process.platform==='win32')return; // Windows symlink creation may require privileges.
  const directory=await mkdtemp(join(tmpdir(),'entaku-raw-link-'));
  try{
    const store=new StudioStore(directory),bundle=await store.importFiles([{path:'model.gltf',bytes:model('original','textures/mesh.bin')},{path:'textures/mesh.bin',bytes:new Uint8Array([1,2,3,4])}]);
    const root=join(directory,'assets','studios',bundle.bundleId,'files'),outside=join(directory,'outside');
    await mkdir(outside);await writeFile(join(outside,'mesh.bin'),new Uint8Array([1,2,3,4]));
    await rm(join(root,'textures'),{recursive:true});await symlink(outside,join(root,'textures'));
    await expect(store.file(bundle.bundleId,'textures/mesh.bin')).rejects.toThrow('STUDIO_FILE_REJECTED');
    await expect(store.importFiles([{path:'model.gltf',bytes:model('original','textures/mesh.bin')},{path:'textures/mesh.bin',bytes:new Uint8Array([1,2,3,4])}])).rejects.toThrow('STUDIO_FILE_REJECTED');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('restoring a model preserves valid raw edits even before startup accepts them, including edits to a prior restore alias',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-model-live-edit-'));
  try{
    const store=new StudioStore(directory),original=await store.importFiles(source());
    const edited=model('edited before restart'),originalRoot=join(directory,'assets','studios',original.bundleId,'files');
    await writeFile(join(originalRoot,'model.gltf'),edited);
    const restored=await store.importFiles(source());
    expect(restored.bundleId).not.toBe(original.bundleId);
    expect(new Uint8Array(await readFile(join(originalRoot,'model.gltf')))).toEqual(edited);
    expect((await store.file(restored.bundleId,'model.gltf')).bytes).toEqual(model('original'));
    // The original assignment stays pinned until the next initialization.
    await expect(store.file(original.bundleId,'model.gltf')).rejects.toThrow('STUDIO_FILE_CORRUPT');
    const aliasEdit=model('edited restored alias');
    await writeFile(join(directory,'assets','studios',restored.bundleId,'files','model.gltf'),aliasEdit);
    const again=await store.importFiles(source());
    expect(new Set([original.bundleId,restored.bundleId,again.bundleId]).size).toBe(3);
    expect(new Uint8Array(await readFile(join(directory,'assets','studios',restored.bundleId,'files','model.gltf')))).toEqual(aliasEdit);
    expect((await store.file(again.bundleId,'model.gltf')).bytes).toEqual(model('original'));
    const restarted=new StudioStore(directory);await restarted.initialize();
    expect((await restarted.file(original.bundleId,'model.gltf')).bytes).toEqual(edited);
    expect((await restarted.file(restored.bundleId,'model.gltf')).bytes).toEqual(aliasEdit);
    expect((await restarted.importFiles(source())).bundleId).toBe(again.bundleId);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('an unknown model index cannot authorize overwriting changed source files',async()=>{
  for(const missing of [false,true]){
    const directory=await mkdtemp(join(tmpdir(),'entaku-model-unknown-index-'));
    try{
      const original=await new StudioStore(directory).importFiles(source()),target=join(directory,'assets','studios',original.bundleId);
      const edited=model('valuable local edit');await writeFile(join(target,'files','model.gltf'),edited);
      if(missing)await rm(join(target,'bundle.json'));else await writeFile(join(target,'bundle.json'),'{broken');
      const store=new StudioStore(directory);
      await expect(store.importFiles(source())).rejects.toThrow('STUDIO_FILE_CORRUPT');
      expect(new Uint8Array(await readFile(join(target,'files','model.gltf')))).toEqual(edited);
      expect((await readdir(join(directory,'assets','studios'))).filter(name=>!name.startsWith('.'))).toEqual([original.bundleId]);
      expect((await readdir(target)).some(name=>name.startsWith('.'))).toBe(false);
    }finally{await rm(directory,{recursive:true,force:true});}
  }
});

test('lost model indexes with matching surviving sources and damaged known sources remain repairable',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-model-safe-repair-'));
  try{
    const original=await new StudioStore(directory).importFiles(source()),target=join(directory,'assets','studios',original.bundleId);
    await writeFile(join(target,'bundle.json'),'{broken');await rm(join(target,'files','mesh.bin'));
    const recovered=await new StudioStore(directory).importFiles(source());expect(recovered.bundleId).toBe(original.bundleId);
    const known=new StudioStore(directory);await known.bundle(original.bundleId);
    await writeFile(join(target,'files','model.gltf'),new Uint8Array([0,1,2]));
    expect((await known.importFiles(source())).bundleId).toBe(original.bundleId);
    expect((await known.file(original.bundleId,'model.gltf')).bytes).toEqual(model('original'));
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('a linked assets parent cannot redirect a model import outside its data directory',async()=>{
  if(process.platform==='win32')return;
  const directory=await mkdtemp(join(tmpdir(),'entaku-model-parent-link-')),outside=await mkdtemp(join(tmpdir(),'entaku-model-outside-'));
  try{
    await symlink(outside,join(directory,'assets'));
    await expect(new StudioStore(directory).importFiles(source())).rejects.toThrow('STUDIO_FILE_REJECTED');
    expect(await readdir(outside)).toEqual([]);
  }finally{await rm(directory,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});
