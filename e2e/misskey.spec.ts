import {expect,test} from './fixtures.ts';
test.use({misskeyFixture:true});
test('public hashtag cards render in bounded resources, survive split views, and disappear on edits, pause and loss',async({page,request,context})=>{
 test.setTimeout(90000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('/dock');
 await page.locator('#misskey-panel').evaluate((el:HTMLDetailsElement)=>el.open=true);
 await expect(page.locator('#misskey-status')).toContainText('受信中');
 const overlay=await context.newPage();overlay.on('pageerror',e=>errors.push(e.message));await overlay.goto('/overlay');
 const scene=overlay.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:30}});
 await expect(scene).toHaveAttribute('data-misskey-cards','30');await expect(scene).toHaveAttribute('data-misskey-allocated','30');
 expect(Number(await scene.getAttribute('data-misskey-texture-bytes'))).toBe(30*512*256*4);
 const updates=await scene.getAttribute('data-misskey-texture-updates');
 await overlay.waitForTimeout(400);expect(await scene.getAttribute('data-misskey-texture-updates')).toBe(updates);
 await overlay.screenshot({path:'.work/misskey-cards-overlay.png'});
 await page.locator('#camera-settings > summary').click();await page.locator('#camera-split').check();
 const people=page.locator('.person');for(const i of [1,2])await people.nth(i).getByRole('button',{name:'発話 ON',exact:true}).click();
 await expect(scene).toHaveAttribute('data-split-count','2',{timeout:20000});await expect(scene).toHaveAttribute('data-misskey-cards','30');
 expect(await scene.getAttribute('data-misskey-texture-updates')).toBe(updates);
 await scene.screenshot({path:'.work/misskey-cards-split.png',omitBackground:true});
 await page.locator('#camera-split').uncheck();
 await expect(scene).toHaveAttribute('data-split-count','1',{timeout:20000});
 const state=await (await request.get('/api/diagnostics')).json();expect(JSON.stringify(state)).not.toContain('音朝生');
 await request.post('http://127.0.0.1:31341/',{data:{action:'edit',id:'1',text:'changed'}});await expect(scene).toHaveAttribute('data-misskey-cards','29');
 await request.post('http://127.0.0.1:31341/',{data:{action:'delete',id:'2'}});await expect(scene).toHaveAttribute('data-misskey-cards','28');
 await page.locator('#misskey-pause').click();await expect(scene).toHaveAttribute('data-misskey-cards','0');await expect(page.locator('#misskey-status')).toContainText('一時停止');
 await page.locator('#misskey-pause').click();await expect(scene).toHaveAttribute('data-misskey-cards','0');
 await request.post('http://127.0.0.1:31341/',{data:{action:'disconnect'}});await expect(page.locator('#misskey-status')).toContainText('再接続');
 expect(errors).toEqual([]);
});
test('Dock settings and synthetic input handle scope, safe text, responsive layout and suppression controls',async({page,request})=>{
 await page.goto('/dock');await page.locator('#misskey-panel').evaluate((el:HTMLDetailsElement)=>el.open=true);
 await expect(page.locator('#misskey-save')).toBeEnabled();
 await page.locator('#misskey-advanced > summary').click();
 await page.locator('#misskey-max').fill('12');await page.locator('#misskey-home').check();await page.locator('#misskey-save').click();
 await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
 const settings=await (await request.get('/api/misskey/settings')).json();expect(settings.settings.maxCards).toBe(12);expect(settings.settings.includeHome).toBe(true);
 await request.post('http://127.0.0.1:31341/',{data:{action:'live'}});
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:1,text:'#音朝生 <img src="https://invalid.example/a" onerror="alert(1)"> 合成本文'}});
 await page.locator('#misskey-notes').locator('..').evaluate((el:HTMLDetailsElement)=>el.open=true);
 await expect(page.locator('.misskey-note')).toHaveCount(1);await expect(page.locator('#misskey-notes img')).toHaveCount(0);
 await expect(page.locator('.misskey-note a')).toHaveAttribute('rel','noopener noreferrer');
 for(const width of [390,1280]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`.work/misskey-dock-${width}.png`,fullPage:true});}
 await page.locator('.misskey-block').click();await expect(page.locator('#misskey-feedback')).toContainText('この投稿者を除外しました');await expect(page.locator('.misskey-note')).toHaveCount(0);
 const blocked=await (await request.get('/api/misskey/settings')).json();expect(blocked.settings.blockedUsers).toEqual(['user1']);
 await request.post('http://127.0.0.1:31341/',{data:{action:'live'}});await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:1}});
 await expect(page.locator('.misskey-note')).toHaveCount(1);await page.locator('#misskey-clear').click();await expect(page.locator('.misskey-note')).toHaveCount(0);
 await page.locator('#misskey-enabled').uncheck();await page.locator('#misskey-save').click();await expect(page.locator('#misskey-status')).toContainText('停止中');
});

test('Dock pause and clear remain available while a source change is awaiting save',async({page,request})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#misskey-status')).toContainText('受信中');
 await expect(page.locator('#misskey-save')).toBeEnabled();
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:1}});
 expect((await (await request.get('/api/misskey')).json()).cards).toHaveLength(1);

 let held=false,release=()=>{};const pending=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/misskey/settings',async route=>{
  if(route.request().method()==='POST'){held=true;await pending;}
  await route.continue();
 });
 try{
  await page.locator('#misskey-tag').fill('#次の番組');await page.locator('#misskey-save').click();
  await expect.poll(()=>held).toBe(true);await expect(page.locator('#misskey-save')).toBeDisabled();
  await page.locator('#misskey-pause').click();
  await expect(page.locator('#misskey-status')).toContainText('一時停止');
  const paused=await (await request.get('/api/misskey')).json();
  expect(paused.paused).toBe(true);expect(paused.cards).toEqual([]);expect(paused.queued).toBe(0);
  const cleared=page.waitForResponse(response=>response.url().endsWith('/api/misskey/control')&&response.request().postDataJSON()?.action==='clear');
  await page.locator('#misskey-clear').click();expect((await cleared).ok()).toBe(true);
  await expect(page.locator('#misskey-feedback')).toContainText('表示と待機中のノートを消去しました');
  expect((await (await request.get('/api/misskey/settings')).json()).settings.hashtag).toBe('音朝生');

  release();await expect(page.locator('#misskey-save')).toBeEnabled();
  await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
  await expect(page.locator('#misskey-tag')).toHaveValue('次の番組');
  await expect(page.locator('#misskey-status')).toContainText('一時停止');
  const after=await (await request.get('/api/misskey')).json();
  expect(after.hashtag).toBe('次の番組');expect(after.paused).toBe(true);expect(after.cards).toEqual([]);
  expect(errors).toEqual([]);
 }finally{release();}
});

test.describe('Dock source configuration without external connections',()=>{
 test.use({misskeyFixture:false});
 test('numerical defaults and manual values are independent of slider bounds',async({page,request})=>{
  await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
  await page.locator('#misskey-advanced > summary').click();
  const fields=[['max','30','45','30'],['per-user','3','8','3'],['lifetime','0','240','120'],['characters','400','1200','400']] as const;
  for(const [id,initial,value,sliderMax] of fields){
   const input=page.locator('#misskey-'+id);
   await expect(input).toHaveValue(initial);
   expect(await input.getAttribute('max')).toBeNull();
   await expect(page.locator('#misskey-'+id+'-slider')).toHaveAttribute('max',sliderMax);
   await input.fill(value);
  }
  await page.locator('#misskey-save').click();
  await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
  expect((await (await request.get('/api/misskey/settings')).json()).settings).toMatchObject({
   maxCards:45,maxPerUser:8,lifetimeMs:240_000,maxCharacters:1200,
  });
  await page.reload();await expect(page.locator('#misskey-save')).toBeEnabled();
  for(const [id,,value] of fields)await expect(page.locator('#misskey-'+id)).toHaveValue(value);
  await page.locator('#misskey-advanced > summary').click();
  await page.locator('#misskey-lifetime').fill('1');await page.locator('#misskey-characters').fill('12');
  await page.locator('#misskey-save').click();
  await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
  expect((await (await request.get('/api/misskey/settings')).json()).settings).toMatchObject({lifetimeMs:1000,maxCharacters:12});
 });
 test('instance and hashtag inputs normalize, persist across reload, and reject invalid sources without changing settings',async({page,request})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
  await expect(page.locator('#misskey-instance')).toBeVisible();await expect(page.locator('#misskey-tag')).toBeVisible();
  await expect(page.locator('#misskey-save')).toBeEnabled();await expect(page.locator('#misskey-enabled')).not.toBeChecked();
  const original=await (await request.get('/api/misskey/settings')).json();expect(original.settings.enabled).toBe(false);

  await page.locator('#misskey-instance').fill('Misskey.IO');await page.locator('#misskey-tag').fill('＃配信テスト');
  await page.locator('#misskey-save').click();await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
  await expect(page.locator('#misskey-instance')).toHaveValue('https://misskey.io');
  await expect(page.locator('#misskey-tag')).toHaveValue('配信テスト');
  let saved=await (await request.get('/api/misskey/settings')).json();
  expect(saved.settings).toEqual({...original.settings,instanceUrl:'https://misskey.io',hashtag:'配信テスト'});
  expect(saved.generation).toBeGreaterThan(original.generation);
  const state=await (await request.get('/api/misskey')).json();
  expect(state.status).toBe('disabled');expect(state.instanceUrl).toBe('https://misskey.io');expect(state.hashtag).toBe('配信テスト');

  await page.reload();await expect(page.locator('#misskey-save')).toBeEnabled();
  await expect(page.locator('#misskey-instance')).toHaveValue('https://misskey.io');
  await expect(page.locator('#misskey-tag')).toHaveValue('配信テスト');
  await expect(page.locator('#misskey-enabled')).not.toBeChecked();
  // Full HTTPS URLs remain supported as well as host-only input.
  await page.locator('#misskey-instance').fill('https://OTOMAD.site/');await page.locator('#misskey-tag').fill('#次の配信');
  await page.locator('#misskey-save').click();await expect(page.locator('#misskey-instance')).toHaveValue('https://otomad.site');
  await expect(page.locator('#misskey-tag')).toHaveValue('次の配信');
  saved=await (await request.get('/api/misskey/settings')).json();
  expect(saved.settings).toEqual({...original.settings,instanceUrl:'https://otomad.site',hashtag:'次の配信'});

  const longTag='x'.repeat(128),longHost=`${'a'.repeat(63)}.${'b'.repeat(63)}.example.com`;
  await page.setViewportSize({width:390,height:900});
  await page.locator('#misskey-instance').fill(longHost);await page.locator('#misskey-tag').fill('#'+longTag);
  await page.locator('#misskey-save').click();await expect(page.locator('#misskey-tag')).toHaveValue(longTag);
  await expect(page.locator('#misskey-status')).toContainText(longHost);await expect(page.locator('#misskey-status')).toContainText(longTag);
  saved=await (await request.get('/api/misskey/settings')).json();
  expect(saved.settings).toEqual({...original.settings,instanceUrl:'https://'+longHost,hashtag:longTag});
  expect(await page.locator('#misskey-status').evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  for(const [instance,tag,message] of [
   ['http://misskey.io','次の配信','インスタンス'],
   ['127.0.0.1','次の配信','インスタンス'],
   ['misskey.io','複数 タグ','ハッシュタグ'],
  ] as const){
   await page.locator('#misskey-instance').fill(instance);await page.locator('#misskey-tag').fill(tag);
   await page.locator('#misskey-save').click();
   await expect(page.locator('#misskey-feedback')).toHaveAttribute('data-error','true');
   await expect(page.locator('#misskey-feedback')).toContainText(message);
   await expect(page.locator('#misskey-save')).toBeEnabled();
   expect(await (await request.get('/api/misskey/settings')).json()).toEqual(saved);
  }
  await page.reload();await expect(page.locator('#misskey-save')).toBeEnabled();
  await expect(page.locator('#misskey-instance')).toHaveValue(saved.settings.instanceUrl);
  await expect(page.locator('#misskey-tag')).toHaveValue(saved.settings.hashtag);
  await expect(page.locator('#misskey-status')).toContainText('停止中');expect(errors).toEqual([]);
 });
});

test('saving display settings preserves visible cards and supports more than thirty cards',async({page,request,context})=>{
 test.setTimeout(90000);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
 await page.locator('#misskey-advanced > summary').click();
 await page.locator('#misskey-lifetime').fill('0');await page.locator('#misskey-save').click();
 await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
 const overlay=await context.newPage();overlay.on('pageerror',error=>errors.push(error.message));
 await overlay.goto('/overlay');const scene=overlay.locator('#scene');
 await expect(scene).toHaveAttribute('data-studio-status','READY');
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:5}});
 await expect(scene).toHaveAttribute('data-misskey-cards','5');
 const before=(await (await request.get('/api/misskey')).json()).cards;
 await page.locator('#misskey-max').fill('45');await page.locator('#misskey-per-user').fill('8');
 await page.locator('#misskey-characters').fill('800');await page.locator('#misskey-lifetime').fill('240');
 const saved=page.waitForResponse(response=>response.url().endsWith('/api/misskey/settings')&&response.request().method()==='POST');
 await page.locator('#misskey-save').click();expect((await saved).ok()).toBe(true);
 await expect(page.locator('#misskey-status')).toContainText('受信中');
 await expect(scene).toHaveAttribute('data-misskey-cards','5');
 const after=(await (await request.get('/api/misskey')).json()).cards;
 expect(after.map((card:{id:string})=>card.id)).toEqual(before.map((card:{id:string})=>card.id));
 expect(after.every((card:{expiresAt:number|null})=>card.expiresAt!==null)).toBe(true);
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:30}});
 await expect(scene).toHaveAttribute('data-misskey-cards','35');
 await expect(scene).toHaveAttribute('data-misskey-allocated','35');
 const expanded=(await (await request.get('/api/misskey')).json()).cards;
 expect(new Set(expanded.map((card:{slot:number})=>card.slot)).size).toBe(35);
 await overlay.screenshot({path:'.work/misskey-settings-retained.png'});
 await page.locator('#misskey-max').fill('2');await page.locator('#misskey-save').click();
 await expect(scene).toHaveAttribute('data-misskey-cards','2');
 const retained=(await (await request.get('/api/misskey')).json()).cards;
 expect(retained.map((card:{id:string})=>card.id)).toEqual(expanded.slice(-2).map((card:{id:string})=>card.id));
 expect(errors).toEqual([]);
});

test('zero seconds is saved and oldest cards are replaced at the configured capacity',async({page,request,context})=>{
 test.setTimeout(90000);
 await page.goto('/dock');
 await expect(page.locator('#misskey-save')).toBeEnabled();
 await page.locator('#misskey-advanced > summary').click();
 await page.locator('#misskey-lifetime').fill('0');
 await page.locator('#misskey-max').fill('30');
 await page.locator('#misskey-save').click();
 await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
 expect((await (await request.get('/api/misskey/settings')).json()).settings.lifetimeMs).toBe(0);
 await page.reload();
 await expect(page.locator('#misskey-save')).toBeEnabled();
 await expect(page.locator('#misskey-lifetime')).toHaveValue('0');
 const overlay=await context.newPage();await overlay.goto('/overlay');
 const scene=overlay.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:30}});
 await expect(scene).toHaveAttribute('data-misskey-cards','30');
 const initial=(await (await request.get('/api/misskey')).json()).cards;
 expect(initial).toHaveLength(30);expect(initial.every((card:{expiresAt:unknown})=>card.expiresAt===null)).toBe(true);
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:1}});
 const latest=(await (await request.get('/api/misskey')).json()).cards;
 expect(latest).toHaveLength(30);expect(latest.slice(0,-1)).toEqual(initial.slice(1));expect(latest[29].slot).toBe(initial[0].slot);
 await expect(page.locator('.misskey-note')).toHaveCount(30);
 await expect(page.locator('.misskey-note').first()).toHaveAttribute('data-note-id',initial[1].id);
 await expect(scene).toHaveAttribute('data-misskey-cards','30');
 await expect(scene).toHaveAttribute('data-misskey-allocated','30');
 await page.locator('#misskey-clear').click();await expect(scene).toHaveAttribute('data-misskey-cards','0');
});
