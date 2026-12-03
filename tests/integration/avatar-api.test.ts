import { expect, test } from 'bun:test';
import { AppEngine } from '../../src/domain/engine.ts';
import { startServer } from '../../src/server/app.ts';
import { AvatarStore } from '../../src/assets/store.ts';
import { SettingsStore } from '../../src/storage/settings-store.ts';
import { demoEvents } from '../../src/replay/demo.ts';
import { png } from '../helpers/png.ts';
import { jpeg } from '../helpers/jpeg.ts';
function start(store = new AvatarStore(), settingsStore = new SettingsStore()) {
  const engine = new AppEngine({ source: 'demo', serverEpoch: 'test' });
  for (const event of demoEvents()) engine.apply(event);
  const app = startServer({ engine, settingsStore, avatarStore: store, assets: {}, port: 0, now: () => 100 });
  const origin = `http://127.0.0.1:${app.server.port}`;
  const command = (body: Record<string,unknown>) => fetch(origin + '/api/commands', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { app, engine, origin, command };
}
test('asset API keeps drafts out of program and serializes conflicting edits without keys', async () => {
  const { app, engine, origin, command } = start();
  try {
    const cases: Record<string,string>[] = [{}, { Origin: 'http://attacker.invalid' }];
    for(const headers of cases){
      expect((await fetch(origin + '/api/assets', { method: 'POST', headers: { ...headers, 'Content-Type': 'image/png' }, body: new Uint8Array(png()) })).status).toBe(403);
    }
    const imported = await fetch(origin + '/api/assets', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: new Uint8Array(png()) });
    expect(imported.status).toBe(201);
    const asset = await imported.json();
    expect(engine.snapshot().avatarProfiles).toEqual([]);
    const image = await fetch(origin + '/api/assets/' + asset.assetId);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array(png()));
    const profile = { userId: engine.snapshot().participants[0]!.userId, assetId: asset.assetId, faceRect: [.25, .1, .5, .25], scale: 1, offsetX: 0, offsetY: 0 };
    const first = { type: 'avatar-set', profile, expectedRevision: 0, requestId: 'first' };
    const replies = await Promise.all([command(first), command({ ...first, requestId: 'second' })]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
    expect(engine.snapshot().revision).toBe(1);
    expect(engine.snapshot().avatarProfiles[0]?.image).toEqual({ width: 64, height: 128, mime: 'image/png', alphaBounds: [7/64,8/128,48/64,120/128] });
    expect((await command(first)).status).toBe(200); // Same request is idempotent even after revision advances.
    const rejected = await command({ ...first, profile: { ...profile, faceRect: [.9, 0, 1, 1] }, expectedRevision: 1, requestId: 'invalid' });
    expect((await rejected.json()).error).toBe('INVALID_FACE_RECT');
    expect(engine.snapshot().revision).toBe(1);
    expect((await command({ type: 'avatar-reset', userId: profile.userId, expectedRevision: 1, requestId: 'reset' })).status).toBe(200);
    expect(engine.snapshot().avatarProfiles).toEqual([]);
  } finally { await app.stop(); }
});
test('failed profile save cannot change program state or edit revision', async () => {
  class FailingStore extends SettingsStore { override commit(): void { throw new Error('SETTINGS_WRITE_FAILED'); } }
  const { app, engine, origin, command } = start(new AvatarStore(),new FailingStore());
  try {
    const response = await fetch(origin + '/api/assets', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: new Uint8Array(png()) });
    const { assetId } = await response.json();
    const result = await command({ type: 'avatar-set', profile: { userId: '1', assetId, faceRect: [.25, .1, .5, .25], scale: 1, offsetX: 0, offsetY: 0 }, expectedRevision: 0, requestId: 'save-fails' });
    expect(result.status).toBe(500); expect((await result.json()).error).toBe('SETTINGS_WRITE_FAILED');
    expect(engine.snapshot().revision).toBe(0); expect(engine.snapshot().avatarProfiles).toEqual([]);
  } finally { await app.stop(); }
});

test('JPEG uploads preserve bytes and apply oriented front and back images', async () => {
  const { app, engine, origin, command } = start();
  try {
    const front=jpeg({orientation:6}),back=jpeg({progressive:true,orientation:8}),assets=[];
    for(const bytes of [front,back]){
      const response=await fetch(origin+'/api/assets',{method:'POST',headers:{Origin:origin,'Content-Type':'image/jpeg'},body:new Uint8Array(bytes)});
      expect(response.status).toBe(201);
      const asset=await response.json();assets.push(asset);
      expect(asset).toMatchObject({width:16,height:32,mime:'image/jpeg',alphaBounds:[0,0,1,1],byteLength:bytes.length});
      const saved=await fetch(origin+'/api/assets/'+asset.assetId);
      expect(saved.headers.get('content-type')).toBe('image/jpeg');
      expect(new Uint8Array(await saved.arrayBuffer())).toEqual(new Uint8Array(bytes));
    }
    const response=await command({type:'avatar-set',expectedRevision:0,requestId:'jpeg-avatar',profile:{
      userId:engine.snapshot().participants[0]!.userId,assetId:assets[0].assetId,faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:0,
      back:{assetId:assets[1].assetId,faceRect:[.25,.1,.5,.25]},
    }});
    expect(response.status).toBe(200);
    expect(engine.snapshot().avatarProfiles[0]).toMatchObject({
      image:{width:16,height:32,mime:'image/jpeg',alphaBounds:[0,0,1,1]},
      back:{image:{width:16,height:32,mime:'image/jpeg',alphaBounds:[0,0,1,1]}},
    });
    const invalid=await fetch(origin+'/api/assets',{method:'POST',headers:{Origin:origin,'Content-Type':'image/jpeg'},body:new Uint8Array([0xff,0xd8,0xff,0xd9])});
    expect(invalid.status).toBe(422);expect((await invalid.json()).error).toBe('INVALID_IMAGE');
    expect(engine.snapshot().revision).toBe(1);
  } finally { await app.stop(); }
});

test('image upload retains encoded original names and rejects unsafe or mismatched names before publication',async()=>{
  const {app,origin}=start();
  const upload=(filename:string,type='image/png')=>fetch(origin+'/api/assets',{method:'POST',headers:{Origin:origin,'Content-Type':type,'X-ENTAKU-Filename':encodeURIComponent(filename)},body:new Uint8Array(png())});
  try{
    const first=await upload('出演者の正面 🌸.png','application/octet-stream');expect(first.status).toBe(201);
    const named=await first.json();expect(named).toMatchObject({filename:'出演者の正面 🌸.png',originalFilename:true,mime:'image/png'});
    const second=await upload('別の名前.png');expect(second.status).toBe(201);
    const renamed=await second.json();expect(renamed.assetId).not.toBe(named.assetId);expect(renamed.contentHash).toBe(named.contentHash);
    expect(new Uint8Array(await (await fetch(origin+'/api/assets/'+named.assetId)).arrayBuffer())).toEqual(new Uint8Array(png()));
    for(const filename of ['../人物.png','CON.png','wrong.jpg','image.png.','folder\\image.png']){
      const response=await upload(filename);expect(response.status).toBe(422);expect((await response.json()).error).toBe('ASSET_FILENAME_REJECTED');
    }
    const invalidEncoding=await fetch(origin+'/api/assets',{method:'POST',headers:{Origin:origin,'Content-Type':'image/png','X-ENTAKU-Filename':'%ZZ'},body:new Uint8Array(png())});
    expect(invalidEncoding.status).toBe(422);expect((await invalidEncoding.json()).error).toBe('ASSET_FILENAME_REJECTED');
    const mismatch=await upload('image.png','image/jpeg');expect(mismatch.status).toBe(422);expect((await mismatch.json()).error).toBe('IMAGE_FORMAT_REJECTED');
  }finally{await app.stop();}
});
