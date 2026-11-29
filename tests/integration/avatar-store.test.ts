import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile, truncate, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AvatarStore } from '../../src/assets/store.ts';
import { SettingsStore } from '../../src/storage/settings-store.ts';
import { png } from '../helpers/png.ts';
test('custom assets roundtrip with content IDs and profiles persist through the settings owner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'entaku-avatars-'));
  try {
    const store = new AvatarStore(dir), settings = new SettingsStore(dir); await store.initialize(); await settings.initialize();
    const image = await store.importImage(png());
    expect(await store.importImage(png())).toEqual(image);
    expect((await store.get(image.assetId)).bytes).toEqual(png());
    await expect(store.get('../../avatars.json')).rejects.toThrow('ASSET_NOT_FOUND');
    const profile = await store.validateDraft({ userId: '1', assetId: image.assetId, faceRect: [.25, .1, .5, .25], scale: 1, offsetX: 0, offsetY: 0, image: { width: 999, height: 999 } });
    expect(profile.image.width).toBe(64);
    settings.commit({...settings.snapshot(),avatarProfiles:await store.validateProfiles([profile])});
    expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual([profile]);
    const restored = new AvatarStore(dir); await restored.initialize();
    expect((await restored.get(image.assetId)).bytes).toEqual(png());
    settings.commit({...settings.snapshot(),avatarProfiles:[]});
    expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
});

test('reimporting verified image bytes repairs a corrupt or missing cached disk asset',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-avatar-repair-'));
  try{
    const store=new AvatarStore(dir),bytes=png(),image=await store.importImage(bytes),path=join(dir,'assets','avatars',image.assetId);
    for(const missing of [false,true]){
      if(missing)await rm(path);else await writeFile(path,new Uint8Array(bytes.length).fill(1));
      await expect(store.get(image.assetId)).rejects.toThrow();
      expect(await store.importImage(bytes)).toEqual(image);
      expect((await store.get(image.assetId)).bytes).toEqual(bytes);
      expect((await new AvatarStore(dir).get(image.assetId)).bytes).toEqual(bytes);
    }
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('repairing a truncated image still respects the store byte limit after other assets filled the space',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-avatar-repair-quota-'));
  try{
    const store=new AvatarStore(dir),bytes=png(),image=await store.importImage(bytes),root=join(dir,'assets','avatars'),path=join(root,image.assetId);
    await writeFile(path,new Uint8Array([1]));
    // Sparse files exercise aggregate occupancy without allocating 512 MiB.
    for(let index=0;index<64;index++){
      const file=join(root,String(index).padStart(64,'0'));await writeFile(file,new Uint8Array());
      await truncate(file,8*1024*1024-(index===63?bytes.length-1:0));
    }
    await expect(store.importImage(bytes)).rejects.toThrow('ASSET_STORE_FULL');
    expect(await readFile(path)).toEqual(Buffer.from([1]));
    await rm(join(root,'0'.repeat(64)));
    expect(await store.importImage(bytes)).toEqual(image);
    expect((await store.get(image.assetId)).bytes).toEqual(bytes);
  }finally{await rm(dir,{recursive:true,force:true});}
});
