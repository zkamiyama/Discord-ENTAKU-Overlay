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
