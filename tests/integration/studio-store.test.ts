import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zipSync } from 'fflate';
import { StudioStore, unpackStudioZip, type StudioBundle } from '../../src/studio/store.ts';
import { DEFAULT_STUDIO_SCENE, MAX_GLB_BYTES } from '../../src/studio/manifest.ts';
import { SettingsStore } from '../../src/storage/settings-store.ts';
import { resolveStudioReference } from '../../src/studio/gltf.ts';
const json=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v));
const files=()=>[
 {path:'models/room.gltf',bytes:json({asset:{version:'2.0'},buffers:[{uri:'../shared/mesh.bin',byteLength:12}]})},
 {path:'shared/mesh.bin',bytes:new Uint8Array(12)},
];
test('bundles collect relative dependencies and survive disk restart with original relative paths',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-studio-'));
 try{
  const store=new StudioStore(dir),settings=new SettingsStore(dir);await store.initialize();await settings.initialize();
  const bundle=await store.importFiles(files());
  expect(bundle.files).toHaveLength(2);
  expect(await readFile(join(dir,'assets','studios',bundle.bundleId,'files','models','room.gltf'))).toEqual(Buffer.from(files()[0]!.bytes));
  expect((await store.importFiles(files())).bundleId).toBe(bundle.bundleId);
  const scene=structuredClone(DEFAULT_STUDIO_SCENE);
  scene.objects.push({id:'room',kind:'model',bundleId:bundle.bundleId,transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}});
  const saved=await store.validateDraft({...scene,revision:1});settings.commit({...settings.snapshot(),studio:saved});
  const restored=new StudioStore(dir);await restored.initialize();expect((await new SettingsStore(dir).initialize()).studio).toEqual(saved);
  expect(await restored.list()).toHaveLength(1);
  expect((await restored.file(bundle.bundleId,'shared/mesh.bin')).bytes).toEqual(new Uint8Array(12));
  await expect(restored.file(bundle.bundleId,'../scene.json')).rejects.toThrow('STUDIO_FILE_NOT_FOUND');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('ZIP import uses bounded inflate and rejects missing resources, duplicates and escaping paths',async()=>{
 const store=new StudioStore();
 const zipped=zipSync(Object.fromEntries(files().map(f=>[f.path,f.bytes])));
 expect((await store.importFiles(unpackStudioZip(zipped))).files).toHaveLength(2);
 await expect(store.importFiles(files().slice(0,1))).rejects.toThrow('STUDIO_DEPENDENCY_MISSING');
 await expect(store.importFiles([files()[0]!,files()[0]!])).rejects.toThrow('STUDIO_DUPLICATE_PATH');
 expect(()=>unpackStudioZip(zipSync({'../escape.bin':new Uint8Array(4)}))).toThrow('STUDIO_PATH_REJECTED');
 expect(()=>resolveStudioReference('models/room.gltf','../../escape.bin')).toThrow('STUDIO_PATH_REJECTED');
 expect(resolveStudioReference('models/room.gltf','../shared/mesh.bin')).toBe('shared/mesh.bin');
 expect(resolveStudioReference('room.gltf','./a%20b.png')).toBe('a b.png');
});
test('literal percent file names survive import and oversized ZIP members fail before expansion',async()=>{
 const store=new StudioStore();
 const b=await store.importFiles([{path:'room.gltf',bytes:json({asset:{version:'2.0'},images:[{uri:'100%25.png'}]})},{path:'100%.png',bytes:new Uint8Array([1])}]);
 expect((await store.file(b.bundleId,'100%.png')).bytes).toEqual(new Uint8Array([1]));
 const bomb=zipSync({'bomb.bin':new Uint8Array(4)},{level:6});
 new DataView(bomb.buffer,bomb.byteOffset,bomb.byteLength).setUint32(22,MAX_GLB_BYTES+1,true);
 expect(()=>unpackStudioZip(bomb)).toThrow('STUDIO_FILE_TOO_LARGE');
});

test('verified reimport repairs missing blobs and corrupt metadata without changing a bundle ID',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-studio-repair-'));
 try{
  const store=new StudioStore(dir),source=files(),bundle=await store.importFiles(source),root=join(dir,'assets','studios',bundle.bundleId);
  await rm(join(root,'files','shared','mesh.bin'));
  expect(await store.importFiles(source)).toEqual(bundle);
  expect((await store.file(bundle.bundleId,'shared/mesh.bin')).bytes).toEqual(source[1]!.bytes);
  await writeFile(join(root,'bundle.json'),'{incomplete');
  const restarted=new StudioStore(dir);expect(await restarted.importFiles(source)).toEqual(bundle);
  expect(await new StudioStore(dir).bundle(bundle.bundleId)).toEqual(bundle);
  expect(await restarted.list()).toHaveLength(1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a Studio batch validates every entry and counts distinct IDs before publishing any new bundle',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-studio-batch-quota-'));
 const source=(index:number)=>[{path:'room.gltf',bytes:json({asset:{version:'2.0',generator:String(index)}})}];
 try{
  const store=new StudioStore(dir);
  await expect(store.importBatch([{files:source(31)},{files:[]}])).rejects.toThrow('STUDIO_FILE_LIMIT');
  expect(await store.list()).toEqual([]);
  for(let index=0;index<31;index++)await store.importFiles(source(index));
  const before=(await readdir(join(dir,'assets','studios'))).sort();
  await expect(store.importBatch([{files:source(31)},{files:source(32)}])).rejects.toThrow('STUDIO_STORE_FULL');
  expect((await readdir(join(dir,'assets','studios'))).sort()).toEqual(before);
  const [first,duplicate]=await store.importBatch([{files:source(31)},{files:source(31)}]);
  expect(first).toEqual(duplicate);expect(await store.list()).toHaveLength(32);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a Studio batch charges every logical file and its combined size before repairing any index',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-studio-batch-bytes-'));
 const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
 try{
  const root=join(dir,'assets','studios'),block=new Uint8Array(1024*1024),blockHash=hash(block);
  // Five valid indexes each name the same 1 MiB blob through 201 logical paths.
  // Materialize the deduplicated files directly to keep fixture I/O small.
  for(let index=0;index<5;index++){
   const entry='room.gltf',model=json({asset:{version:'2.0',generator:String(index)}}),metadata=[
    ...Array.from({length:201},(_,i)=>({path:`part-${i}.bin`,hash:blockHash,byteLength:block.length,mime:'application/octet-stream'})),
    {path:entry,hash:hash(model),byteLength:model.length,mime:'model/gltf+json'},
   ].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
   const bundleId=hash(JSON.stringify({entry,files:metadata})),bundle:StudioBundle={schemaVersion:1,bundleId,entry,files:metadata,byteLength:metadata.reduce((sum,file)=>sum+file.byteLength,0)};
   const target=join(root,bundleId);await mkdir(target,{recursive:true});
   await writeFile(join(target,blockHash),block);await writeFile(join(target,hash(model)),model);await writeFile(join(target,'bundle.json'),JSON.stringify(bundle));
  }
  const store=new StudioStore(dir),before=(await readdir(root)).sort(),incoming=new Uint8Array(10*1024*1024);
  const sources=[0,1].map(index=>({files:[{path:'new.gltf',bytes:json({asset:{version:'2.0',generator:`new-${index}`}})},{path:'part.bin',bytes:incoming}]}));
  expect(await store.list()).toHaveLength(5);
  await expect(store.importBatch(sources)).rejects.toThrow('STUDIO_STORE_FULL');
  expect((await readdir(root)).sort()).toEqual(before);
  // One incoming item still fits, preserving ordinary single-import admission.
  await store.importFiles(sources[0]!.files);expect(await store.list()).toHaveLength(6);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a Studio batch rejects an obstructed destination before publishing and succeeds after the obstruction is removed',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'entaku-studio-batch-retry-'));
 const source=[{files:files()},{files:[{path:'second.gltf',bytes:json({asset:{version:'2.0'}})}]}];
 try{
  const expected=await new StudioStore().importBatch(source),root=join(dir,'assets','studios'),blocked=join(root,expected[1]!.bundleId);
  await mkdir(root,{recursive:true});await writeFile(blocked,'occupied');
  const store=new StudioStore(dir);
  await expect(store.importBatch(source)).rejects.toThrow('STUDIO_FILE_REJECTED');
  await expect(store.file(expected[0]!.bundleId,'shared/mesh.bin')).rejects.toThrow('STUDIO_BUNDLE_NOT_FOUND');
  expect(await readFile(blocked,'utf8')).toBe('occupied');
  expect((await readdir(root)).filter(name=>name.startsWith('.'))).toEqual([]);
  await rm(blocked);
  const restarted=new StudioStore(dir);expect(await restarted.importBatch(source)).toEqual(expected);
  expect(await new StudioStore(dir).list()).toHaveLength(2);
  for(const bundle of expected)for(const file of bundle.files)expect((await restarted.file(bundle.bundleId,file.path)).bytes.length).toBe(file.byteLength);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('a staged bundle must still match its admitted identity when reopened for publication',async()=>{
 const store=new StudioStore();
 let reads=0;
 const load=async()=>{
  const bundle=files();
  bundle[1]!.bytes[0]=reads++;
  return {files:bundle};
 };
 await expect(store.importBatch([load])).rejects.toThrow('ASSET_SOURCE_CHANGED');
 expect(reads).toBe(2);
 expect(await store.list()).toEqual([]);
});
