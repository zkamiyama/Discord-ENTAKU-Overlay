import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile, truncate, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AvatarStore } from '../../src/assets/store.ts';
import { SettingsStore } from '../../src/storage/settings-store.ts';
import { png } from '../helpers/png.ts';
import {rgbaPng} from '../helpers/image-silhouette.ts';
import {isImageProfile,type ImageAvatarProfile} from '../../src/assets/avatar-profile.ts';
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
    const store=new AvatarStore(dir),bytes=png(),image=await store.importImage(bytes),path=join(dir,'assets','images',image.assetId,'files',image.filename);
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
    const store=new AvatarStore(dir),bytes=png(),image=await store.importImage(bytes),root=join(dir,'assets','avatars'),path=join(dir,'assets','images',image.assetId,'files',image.filename);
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

test('stored pixels override forged alpha bounds on both faces and survive settings restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-silhouette-'));
  try{
    const store=new AvatarStore(dir),settings=new SettingsStore(dir);await settings.initialize();
    const front=await store.importImage(rgbaPng(32,64,(x,y)=>x>=4&&x<28&&y>=8?255:0));
    const back=await store.importImage(rgbaPng(32,64,(x,y)=>x>=12&&x<20&&y>=4&&y<60?255:0));
    const forged={width:32,height:64,mime:'image/png' as const,alphaBounds:[0,0,.01,.01] as const};
    const profile=await store.validateDraft({userId:'1',assetId:front.assetId,image:forged,faceRect:[.25,.125,.5,.25],scale:1,offsetX:0,offsetY:0,
      back:{assetId:back.assetId,image:forged,faceRect:[.25,.125,.5,.25]}});
    expect(profile.image.alphaBounds).toEqual([.125,.125,.75,.875]);
    expect(profile.back?.image.alphaBounds).toEqual([.375,.0625,.25,.875]);
    settings.commit({...settings.snapshot(),avatarProfiles:[profile]});
    expect((await new SettingsStore(dir).initialize()).avatarProfiles).toEqual([profile]);
    expect((await new AvatarStore(dir).get(front.assetId)).info.alphaBounds).toEqual(profile.image.alphaBounds);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('legacy assignments hydrate independently of missing and corrupt assets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-silhouette-legacy-'));
  try{
    const store=new AvatarStore(dir),front=await store.importImage(png());
    const image={width:front.width,height:front.height,mime:front.mime};
    const legacy:ImageAvatarProfile={userId:'1',assetId:front.assetId,image,faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:0};
    const missing={...legacy,userId:'2',assetId:'0'.repeat(64)};
    const backMissing={...legacy,userId:'3',back:{assetId:'0'.repeat(64),image,faceRect:legacy.faceRect}};
    const result=await new AvatarStore(dir).hydrateImageProfiles([legacy,missing,backMissing]);
    expect(result[0]).toMatchObject({image:{alphaBounds:front.alphaBounds}});
    expect(result[1]).toEqual(missing);
    expect(result[2]).toMatchObject({image:{alphaBounds:front.alphaBounds},back:backMissing.back});
    expect(legacy.image.alphaBounds).toBeUndefined();
    await writeFile(join(dir,'assets','images',front.assetId,'files',front.filename),'broken');
    expect(await store.hydrateImageProfiles([legacy])).toEqual([legacy]);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('an empty image can be a back but cannot be assigned as the visible front',async()=>{
  const store=new AvatarStore(),front=await store.importImage(png()),empty=await store.importImage(rgbaPng(32,64,()=>0));
  expect(empty.alphaBounds).toBeNull();
  const draft={userId:'1',assetId:front.assetId,faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:0,
    back:{assetId:empty.assetId,faceRect:[.25,.1,.5,.25]}};
  const valid=await store.validateDraft(draft);expect(isImageProfile(valid)&&valid.back?.image.alphaBounds).toBeNull();
  await expect(store.validateDraft({...draft,assetId:empty.assetId})).rejects.toThrow('EMPTY_AVATAR_IMAGE');
});
