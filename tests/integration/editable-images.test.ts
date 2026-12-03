import {expect,test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm,symlink,lstat,truncate} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AvatarStore,imageContentId,type StoredImage} from '../../src/assets/store.ts';
import {png} from '../helpers/png.ts';
import {jpeg} from '../helpers/jpeg.ts';
import {silhouetteWebps} from '../helpers/image-silhouette.ts';
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const readBytes=async(path:string)=>new Uint8Array(await readFile(path));
const raw=(root:string,image:StoredImage)=>join(root,'assets','images',image.assetId,'files',image.filename);
const index=(root:string,image:StoredImage)=>join(root,'assets','images',image.assetId,'image.json');
async function fixture(fn:(directory:string)=>Promise<void>){
  const directory=await mkdtemp(join(tmpdir(),'entaku-editable-images-'));
  try{await fn(directory);}finally{await rm(directory,{recursive:true,force:true});}
}

test('named image bytes and names survive restart, identical names do not conflate different content',async()=>{
  await fixture(async directory=>{
    const store=new AvatarStore(directory),a=png(),b=png(32,64);
    const first=await store.importImage(a,'出演者 正面.PNG'),second=await store.importImage(b,'出演者 正面.PNG');
    expect(first.assetId).not.toBe(second.assetId);expect(first.originalFilename).toBe(true);
    expect(first.assetId).toBe(imageContentId(first));expect(first.contentHash).toBe(digest(a));
    expect(await readBytes(raw(directory,first))).toEqual(new Uint8Array(a));expect(await readBytes(raw(directory,second))).toEqual(new Uint8Array(b));
    const restarted=new AvatarStore(directory);await restarted.initialize();
    expect((await restarted.get(first.assetId)).info).toEqual(first);
    expect((await restarted.get(second.assetId)).bytes).toEqual(b);
    expect(await restarted.importImage(a,first.filename)).toEqual(first);
  });
});

test('image identity preserves distinct original filenames independently of import order',async()=>{
  const first=new AvatarStore(),second=new AvatarStore(),bytes=png();
  const a=await first.importImage(bytes,'a.png'),b=await first.importImage(bytes,'b.png');
  expect(a.assetId).not.toBe(b.assetId);expect(a.contentHash).toBe(b.contentHash);
  expect(await second.importImage(bytes,'b.png')).toEqual(b);expect(await second.importImage(bytes,'a.png')).toEqual(a);
  const legacy=await first.importImage(bytes);expect(legacy.assetId).toBe(digest(bytes));expect(legacy.originalFilename).toBe(false);
});

test('legacy hashes are restored with correct extensions and original bytes before their sources are removed',async()=>{
  await fixture(async directory=>{
    const legacy=join(directory,'assets','avatars');await mkdir(legacy,{recursive:true});
    const inputs=[{bytes:png(),filename:'image.png'},{bytes:jpeg(),filename:'image.jpg'},{bytes:silhouetteWebps[0]!,filename:'image.webp'}];
    for(const input of inputs)await writeFile(join(legacy,digest(input.bytes)),input.bytes);
    const store=new AvatarStore(directory);await store.initialize();
    for(const input of inputs){
      const saved=await store.get(digest(input.bytes));
      expect(saved.info).toMatchObject({assetId:digest(input.bytes),contentHash:digest(input.bytes),filename:input.filename,originalFilename:false});
      expect(saved.bytes).toEqual(input.bytes);expect(await readBytes(raw(directory,saved.info))).toEqual(new Uint8Array(input.bytes));
    }
    expect(await readdir(legacy)).toEqual([]);
  });
});

test('a completed raw copy remains authoritative if migration stopped before legacy cleanup',async()=>{
  await fixture(async directory=>{
    const bytes=png(),store=new AvatarStore(directory),image=await store.importImage(bytes);
    await writeFile(join(directory,'assets','avatars',image.assetId),bytes);
    const edit=png(48,96);await writeFile(raw(directory,image),edit);
    const restarted=new AvatarStore(directory);await restarted.initialize();
    const actual=await restarted.get(image.assetId);expect(actual.bytes).toEqual(edit);expect(actual.info.contentHash).toBe(digest(edit));
    // Old migration sources are not allowed to roll back an edited raw image.
    expect(await readBytes(join(directory,'assets','avatars',image.assetId))).toEqual(new Uint8Array(bytes));
  });
});

test('a retained verified legacy image safely reconstructs a missing or damaged matching raw index',async()=>{
  for(const damage of ['missing','corrupt','missing-files'])await fixture(async directory=>{
    const bytes=png(),image=await new AvatarStore(directory).importImage(bytes),legacy=join(directory,'assets','avatars',image.assetId);
    await writeFile(legacy,bytes);
    if(damage==='corrupt')await writeFile(index(directory,image),'{unfinished index');else await rm(index(directory,image));
    if(damage==='missing-files')await rm(join(directory,'assets','images',image.assetId,'files'),{recursive:true});
    const restarted=new AvatarStore(directory);await restarted.initialize();
    expect((await restarted.get(image.assetId)).info).toEqual(image);
    expect(await readBytes(raw(directory,image))).toEqual(new Uint8Array(bytes));
    expect((await readdir(join(directory,'assets','avatars')))).toEqual([]);
    expect(JSON.parse(await readFile(index(directory,image),'utf8')).contentHash).toBe(image.contentHash);
  });
});

test('legacy index recovery preserves divergent raw edits and unknown editor files',async()=>{
  for(const ambiguity of ['edited-source','unknown-file'])await fixture(async directory=>{
    const bytes=png(),image=await new AvatarStore(directory).importImage(bytes),legacy=join(directory,'assets','avatars',image.assetId);
    const source=ambiguity==='edited-source'?png(48,96):bytes,extra=join(directory,'assets','images',image.assetId,'files','editor-backup.bin');
    await writeFile(legacy,bytes);await writeFile(index(directory,image),'unrecoverable index');await writeFile(raw(directory,image),source);
    if(ambiguity==='unknown-file')await writeFile(extra,'keep this edit');
    const restarted=new AvatarStore(directory);await restarted.initialize();
    await expect(restarted.get(image.assetId)).rejects.toThrow('ASSET_LEGACY_RECOVERY_AMBIGUOUS');
    expect(await readBytes(legacy)).toEqual(new Uint8Array(bytes));expect(await readBytes(raw(directory,image))).toEqual(new Uint8Array(source));
    expect(await readFile(index(directory,image),'utf8')).toBe('unrecoverable index');
    if(ambiguity==='unknown-file')expect(await readFile(extra,'utf8')).toBe('keep this edit');
  });
});

test('a blocked migration leaves the original hash file and permits unrelated images to migrate',async()=>{
  await fixture(async directory=>{
    const legacy=join(directory,'assets','avatars'),images=join(directory,'assets','images');
    await mkdir(legacy,{recursive:true});const original=png(),other=png(32,64),id=digest(original);
    await writeFile(join(legacy,id),original);await writeFile(join(legacy,digest(other)),other);
    // Never remove the only verified source because the destination index
    // cannot be published after an interruption or external file damage.
    await mkdir(join(images,id,'image.json'),{recursive:true});
    const store=new AvatarStore(directory);await store.initialize();
    expect(await readBytes(join(legacy,id))).toEqual(new Uint8Array(original));
    expect((await store.get(digest(other))).bytes).toEqual(other);
    expect((await readdir(images)).filter(name=>name.startsWith('.pending-'))).toEqual([]);
  });
});

test('offline edits keep local IDs, reject live changes, and restoring old bytes does not overwrite edits',async()=>{
  await fixture(async directory=>{
    const old=png(),edited=png(48,96),store=new AvatarStore(directory),image=await store.importImage(old,'front.png');
    await writeFile(raw(directory,image),edited);
    await expect(store.get(image.assetId)).rejects.toThrow('ASSET_NOT_FOUND');
    const restarted=new AvatarStore(directory);await restarted.initialize();
    const accepted=await restarted.get(image.assetId);expect(accepted.bytes).toEqual(edited);expect(accepted.info.assetId).toBe(image.assetId);
    expect(accepted.info.width).toBe(48);expect(accepted.info.contentHash).toBe(digest(edited));
    const restored=await restarted.importImage(old,'front.png');expect(restored.assetId).not.toBe(image.assetId);
    expect((await restarted.get(image.assetId)).bytes).toEqual(edited);expect((await restarted.get(restored.assetId)).bytes).toEqual(old);
    expect(await restarted.importImage(old,'front.png')).toEqual(restored);
  });
});

test('invalid offline edits are isolated and a supplied verified snapshot repairs the bytes',async()=>{
  await fixture(async directory=>{
    const store=new AvatarStore(directory),first=await store.importImage(png(),'front.png'),second=await store.importImage(png(32,64),'other.png');
    await writeFile(raw(directory,first),'incomplete edit');
    const restarted=new AvatarStore(directory);await restarted.initialize();
    await expect(restarted.get(first.assetId)).rejects.toThrow();expect((await restarted.get(second.assetId)).info).toEqual(second);
    expect(await restarted.importImage(png(),'front.png')).toEqual(first);expect((await restarted.get(first.assetId)).bytes).toEqual(png());
  });
});

test('a valid raw edit is preserved during import even before restart accepts its new hash',async()=>{
  await fixture(async directory=>{
    const original=png(),edited=png(48,96),store=new AvatarStore(directory),image=await store.importImage(original,'front.png');
    await writeFile(raw(directory,image),edited);
    // The old index is still cached, but its content identity does not grant
    // permission to replace valid changed bytes in the editor's file.
    const restored=await store.importImage(original,'front.png');
    expect(restored.assetId).not.toBe(image.assetId);
    expect(await readBytes(raw(directory,image))).toEqual(new Uint8Array(edited));
    const restarted=new AvatarStore(directory);await restarted.initialize();
    expect((await restarted.get(image.assetId)).bytes).toEqual(edited);
    expect((await restarted.get(restored.assetId)).bytes).toEqual(original);
  });
});

test('batch restore repairs several damaged indexes while preserving an independently valid edited image',async()=>{
  await fixture(async directory=>{
    const store=new AvatarStore(directory),a=await store.importImage(png(),'a.png'),b=await store.importImage(png(32,64),'b.png');
    await writeFile(index(directory,a),'invalid index');await writeFile(index(directory,b),'invalid index');
    const restarted=new AvatarStore(directory),restored=await restarted.importImages([{bytes:png(),filename:'a.png'},{bytes:png(32,64),filename:'b.png'}]);
    expect(restored).toEqual([a,b]);expect((await restarted.get(a.assetId)).bytes).toEqual(png());
    const edited=png(40,80);await writeFile(raw(directory,a),edited);await writeFile(index(directory,a),'unknown ownership');
    const next=new AvatarStore(directory),old=await next.importImage(png(),'a.png');
    expect(old.assetId).not.toBe(a.assetId);expect(await readBytes(raw(directory,a))).toEqual(new Uint8Array(edited));
  });
});

test('batch restore counts retained editor backups before admitting additional images',async()=>{
  await fixture(async directory=>{
    const store=new AvatarStore(directory),bytes=png(),image=await store.importImage(bytes,'front.png');
    const extra=join(directory,'assets','images',image.assetId,'files','editor-backup.bin'),size=512*1024*1024-bytes.length;
    await writeFile(extra,'');await truncate(extra,size);
    const before=await readBytes(index(directory,image));
    await expect(store.importImages([{bytes,filename:'front.png'},{bytes:png(32,64),filename:'new.png'}])).rejects.toThrow('ASSET_STORE_FULL');
    expect((await lstat(extra)).size).toBe(size);expect(await readBytes(raw(directory,image))).toEqual(new Uint8Array(bytes));
    expect(await readBytes(index(directory,image))).toEqual(before);
    expect((await readdir(join(directory,'assets','images'))).filter(name=>/^[a-f0-9]{64}$/.test(name))).toEqual([image.assetId]);
    await truncate(extra,8);
    expect(await store.importImages([{bytes,filename:'front.png'},{bytes:png(32,64),filename:'new.png'}])).toHaveLength(2);
    expect(await readBytes(extra)).toEqual(new Uint8Array(8));
  });
});

test('offline image admission includes retained editor backups in its storage budget',async()=>{
  await fixture(async directory=>{
    const bytes=png(),image=await new AvatarStore(directory).importImage(bytes,'front.png'),changed=png(128,256);
    const extra=join(directory,'assets','images',image.assetId,'files','editor-backup.bin');
    await writeFile(extra,'');await truncate(extra,512*1024*1024-bytes.length);
    const before=await readBytes(index(directory,image));await writeFile(raw(directory,image),changed);
    const restarted=new AvatarStore(directory);await restarted.initialize();
    await expect(restarted.get(image.assetId)).rejects.toThrow('ASSET_NOT_FOUND');
    expect(await readBytes(index(directory,image))).toEqual(before);expect(await readBytes(raw(directory,image))).toEqual(new Uint8Array(changed));
  });
});

test('invalid and nonportable filenames are rejected before any assets are published',async()=>{
  const store=new AvatarStore();
  for(const filename of ['../x.png','dir/x.png','dir\\x.png','C:x.png','CON.png','NUL.jpg','front.png.','front.png ','x\u0000.png','a%2f.png','bad\ud800.png','a'.repeat(121)+'.png','image.jpg']){
    await expect(store.importImage(png(),filename)).rejects.toThrow('ASSET_FILENAME_REJECTED');
  }
  await expect(store.importImages([{bytes:png(),filename:'guessed.png',originalFilename:false}])).rejects.toThrow('ASSET_FILENAME_REJECTED');
  await expect(store.importImages([{bytes:png(),originalFilename:true}])).rejects.toThrow('ASSET_FILENAME_REJECTED');
});

test('asset symlinks cannot read or overwrite outside files',async()=>{
  if(process.platform==='win32')return;
  await fixture(async directory=>{
    const store=new AvatarStore(directory),image=await store.importImage(png(),'front.png'),outside=join(directory,'outside.png');
    await writeFile(outside,png(32,64));await rm(raw(directory,image));await symlink(outside,raw(directory,image));
    await expect(store.get(image.assetId)).rejects.toThrow();await expect(store.importImage(png(),'front.png')).rejects.toThrow();
    expect(await readBytes(outside)).toEqual(new Uint8Array(png(32,64)));
  });
});

test('new dimensions that invalidate saved calibration do not prevent unrelated profile hydration',async()=>{
  await fixture(async directory=>{
    const store=new AvatarStore(directory),image=await store.importImage(png(),'front.png');
    const profile=await store.validateDraft({userId:'1',assetId:image.assetId,faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:0});
    await writeFile(raw(directory,image),png(4,8));const restarted=new AvatarStore(directory);await restarted.initialize();
    expect(await restarted.hydrateImageProfiles([profile])).toEqual([profile]);
    await expect(restarted.validateDraft(profile)).rejects.toThrow('FACE_RECT_TOO_SMALL');
  });
});
