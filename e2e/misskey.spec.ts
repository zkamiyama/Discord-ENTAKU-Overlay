import type {APIRequestContext,BrowserContext} from '@playwright/test';
import {expect,test,type Page} from './fixtures.ts';
test.use({misskeyFixture:true});
async function thirtyCards(page:Page,request:APIRequestContext,context:BrowserContext){
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('/dock');
 await page.locator('#misskey-panel').evaluate((el:HTMLDetailsElement)=>el.open=true);
 await expect(page.locator('#misskey-status')).toContainText('受信中');
 const overlay=await context.newPage();overlay.on('pageerror',e=>errors.push(e.message));await overlay.goto('/overlay');
 const scene=overlay.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:30}});
 await expect(scene).toHaveAttribute('data-misskey-cards','30');await expect(scene).toHaveAttribute('data-misskey-allocated','30');
 return {errors,overlay,scene};
}
// These are separate rendering and lifecycle contracts. Each gets a fresh
// server/page and the same 90-second budget: slow software rendering must not
// consume the time reserved for unrelated edits, pause and disconnect checks.
test('thirty public hashtag cards use bounded resources and retain their textures across rendered frames',async({page,request,context})=>{
 test.setTimeout(90000);
 const {errors,overlay,scene}=await thirtyCards(page,request,context);
 const textureBytes=Number(await scene.getAttribute('data-misskey-texture-bytes'));
 expect(textureBytes).toBeGreaterThanOrEqual(30*512*148*4);
 // These short fixture notes no longer reserve the old five-line height.
 expect(textureBytes).toBeLessThan(30*512*256*4);
 const updates=await scene.getAttribute('data-misskey-texture-updates');
 // The production render loop completes before the next rAF boundary. Observe
 // two rendered frames instead of assuming a fixed sleep produced any frames.
 await overlay.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await scene.getAttribute('data-misskey-texture-updates')).toBe(updates);
 await overlay.screenshot({path:'.work/misskey-cards-overlay.png'});
 expect(errors).toEqual([]);
});

test('body limits use ellipsis and retained cards grow and shrink with their displayed text',async({page,request,context})=>{
 test.setTimeout(90000);
 type Draw={width:number;height:number;lines:string[];font:string;lastBaseline:number;footerBaseline:number;pixel:number[]};
 type DisplayCard={id:string;text:string;truncated:boolean};
 const errors:string[]=[],createdAt=new Date().toISOString();
 await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
 await page.locator('#misskey-advanced > summary').click();
 await page.locator('#misskey-lifetime').fill('0');await page.locator('#misskey-save').click();
 await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
 const characters=page.getByRole('spinbutton',{name:/^本文の表示文字数(?:\s|$)/});
 await expect(characters).toHaveValue('400');
 await expect(characters).toHaveAccessibleDescription(/…/);
 await characters.fill('500');
 const initialSave=page.waitForResponse(response=>response.url().endsWith('/api/misskey/settings')&&response.request().method()==='POST');
 await page.locator('#misskey-save').click();expect((await initialSave).ok()).toBe(true);
 const overlay=await context.newPage();
 overlay.on('pageerror',error=>errors.push(error.message));
 overlay.on('console',message=>{if(/OVERLAY_FRAME_FAILED|GL_INVALID|THREE\.WebGL/.test(message.text()))errors.push(message.text());});
 // Observe the production card canvases without exposing synthetic text in
 // application diagnostics. The final footer draw marks a complete repaint.
 await overlay.addInitScript(()=>{
  const draws:Record<string,Draw>={},current=new WeakMap<HTMLCanvasElement,{name:string;draw:Draw}>();
  (window as any).misskeyBodyDraws=draws;
  const original=CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText=function(this:CanvasRenderingContext2D,text:string,x:number,y:number,maxWidth?:number){
   Reflect.apply(original,this,maxWidth===undefined?[text,x,y]:[text,x,y,maxWidth]);
   if(this.canvas.width!==512)return;
   if(text.startsWith('@adaptive_'))current.set(this.canvas,{name:text.slice(1),draw:{width:this.canvas.width,height:this.canvas.height,lines:[],font:'',lastBaseline:0,footerBaseline:0,pixel:[]}});
   const value=current.get(this.canvas);if(!value)return;
   if(x===20&&this.font.includes('22px')){value.draw.lines.push(text);value.draw.font=this.font;value.draw.lastBaseline=y;}
   if(text==='MISSKEY'){
    value.draw.footerBaseline=y;value.draw.pixel=Array.from(this.getImageData(10,Math.floor(this.canvas.height/2),1,1).data);
    draws[value.name]=value.draw;current.delete(this.canvas);
   }
  } as typeof original;
 });
 await overlay.setViewportSize({width:960,height:540});await overlay.goto('/overlay');
 const scene=overlay.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 const samples=[
  {name:'short',text:'短いノートです。'},
  {name:'medium',text:'最初の話題です。\n次の作品も楽しみです。\nみんなで観ています。'},
  {name:'long',text:Array.from({length:20},(_,i)=>`${i+1}番目の話題です。`).join('\n')},
  {name:'fivehundred',text:Array.from({length:50},(_,i)=>`${String(i+1).padStart(2,'0')}音と映像の話題。`).join('')},
 ];
 const notes=samples.map(sample=>({id:'adaptive-'+sample.name,
  user:{id:'adaptive-user-'+sample.name,username:'adaptive_'+sample.name,name:sample.name},
  visibility:'public',createdAt,cw:null,tags:['音朝生'],files:[],text:sample.text}));
 for(const note of notes){
  const result=await request.post('http://127.0.0.1:31341/',{data:{action:'note',note}});
  expect(result.ok()).toBe(true);
 }
 // Replaying an ID advances the fixture clock without introducing another card.
 for(let index=0;index<2;index++)await request.post('http://127.0.0.1:31341/',{data:{action:'note',note:notes.at(-1)}});
 const received=await (await request.get('/api/misskey')).json();
 expect(received).toMatchObject({accepted:4,queued:0,rejected:{duplicate:2}});
 await expect(scene).toHaveAttribute('data-misskey-cards','4');
 const capture=()=>overlay.evaluate(()=>((window as any).misskeyBodyDraws as Record<string,Draw>));
 await expect.poll(async()=>Object.keys(await capture()).length).toBe(4);
 const initial=await capture(),before:DisplayCard[]=(await (await request.get('/api/misskey')).json()).cards;
 for(const [index,sample] of samples.entries()){
  const draw=initial['adaptive_'+sample.name]!;
  expect(draw.width).toBe(512);
  if(index<3){expect(draw.height).toBe([148,202,661][index]);expect(draw.lines.join('\n')).toBe(sample.text);}
  else{
   expect(sample.text).toHaveLength(500);expect(draw.lines.join('')).toBe(sample.text);
   expect(draw.lines.length).toBeGreaterThan(20);expect(draw.height).toBe(121+27*draw.lines.length);
   expect(draw.lines.join('')).not.toContain('…');
  }
  expect(draw.font).toContain('22px');
  expect(draw.lastBaseline).toBeLessThan(draw.footerBaseline-20);expect(draw.pixel).toEqual([251,252,247,255]);
 }
 expect(before.map(card=>card.id)).toEqual(samples.map(sample=>'adaptive-'+sample.name));
 expect(before.every(card=>!card.truncated)).toBe(true);
 const initialBytes=512*Object.values(initial).reduce((sum,draw)=>sum+draw.height,0)*4;
 await expect(scene).toHaveAttribute('data-misskey-texture-bytes',String(initialBytes));
 const textureCount=await scene.getAttribute('data-render-textures');
 await overlay.screenshot({path:'.work/misskey-content-sized-cards.png'});

 const saveLimit=async(limit:number)=>{
  await characters.fill(String(limit));
  const saved=page.waitForResponse(response=>response.url().endsWith('/api/misskey/settings')&&response.request().method()==='POST');
  await page.locator('#misskey-save').click();expect((await saved).ok()).toBe(true);
 };
 await saveLimit(40);
 await expect.poll(async()=>(await capture()).adaptive_long?.height).toBeLessThan(661);
 const shortened=await capture(),shortState:DisplayCard[]=(await (await request.get('/api/misskey')).json()).cards;
 expect(shortState.map(card=>card.id)).toEqual(before.map(card=>card.id));
 expect(shortState[2]!.truncated).toBe(true);expect(shortState[2]!.text.endsWith('…')).toBe(true);
 expect([...new Intl.Segmenter('ja',{granularity:'grapheme'}).segment(shortState[2]!.text)]).toHaveLength(40);
 expect(shortened.adaptive_long!.lines.at(-1)).toMatch(/…$/);
 expect(shortened.adaptive_short).toEqual(initial.adaptive_short);
 await expect(scene).toHaveAttribute('data-misskey-allocated','4');
 expect(Number(await scene.getAttribute('data-misskey-texture-bytes'))).toBeLessThan(initialBytes);
 await expect(scene).toHaveAttribute('data-render-textures',textureCount!);

 await saveLimit(500);
 await expect.poll(capture).toEqual(initial);
 expect((await (await request.get('/api/misskey')).json()).cards).toEqual(before);
 await expect(scene).toHaveAttribute('data-misskey-texture-bytes',String(initialBytes));
 await expect(scene).toHaveAttribute('data-render-textures',textureCount!);
 const updates=await scene.getAttribute('data-misskey-texture-updates');
 await overlay.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(await scene.getAttribute('data-misskey-texture-updates')).toBe(updates);
 await page.locator('#misskey-clear').click();
 await expect(scene).toHaveAttribute('data-misskey-allocated','0');await expect(scene).toHaveAttribute('data-misskey-texture-bytes','0');
 expect(errors).toEqual([]);
});

test('thirty public hashtag cards keep their textures when entering and leaving split views',async({page,request,context})=>{
 test.setTimeout(90000);
 const {errors,scene}=await thirtyCards(page,request,context);
 const updates=await scene.getAttribute('data-misskey-texture-updates');
 await page.locator('#camera-settings > summary').click();await page.locator('#camera-split').check();
 const people=page.locator('.person');for(const i of [1,2])await people.nth(i).getByRole('button',{name:'発話 ON',exact:true}).click();
 await expect(scene).toHaveAttribute('data-split-count','2',{timeout:20000});await expect(scene).toHaveAttribute('data-misskey-cards','30');
 expect(await scene.getAttribute('data-misskey-texture-updates')).toBe(updates);
 await scene.screenshot({path:'.work/misskey-cards-split.png',omitBackground:true});
 await page.locator('#camera-split').uncheck();
 await expect(scene).toHaveAttribute('data-split-count','1',{timeout:20000});
 expect(await scene.getAttribute('data-misskey-texture-updates')).toBe(updates);
 expect(errors).toEqual([]);
});
test('public hashtag cards leave diagnostics private and disappear on edits, pause and connection loss',async({page,request,context})=>{
 test.setTimeout(90000);
 const {errors,scene}=await thirtyCards(page,request,context);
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
 await page.locator('.misskey-block').click();await expect(page.locator('#misskey-feedback')).toContainText('この投稿者の表示中・待機中のノート');await expect(page.locator('.misskey-note')).toHaveCount(0);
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

test('Dock shows recent rejected notes with reasons without publishing their previews to the overlay',async({page,request,context})=>{
 test.setTimeout(90000);
 const errors:string[]=[],auditRequests:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',req=>{if(req.url().endsWith('/api/misskey/rejections'))auditRequests.push(req.url());});
 await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
 await page.locator('#misskey-advanced > summary').click();
 await page.locator('#misskey-words').locator('..').evaluate((el:HTMLDetailsElement)=>el.open=true);
 await page.locator('#misskey-words').fill('DOCK_ONLY_REJECT');
 await page.locator('#misskey-users').fill('audit-blocked');
 await page.locator('#misskey-save').click();await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:1}});
 const onAir=await (await request.get('/api/misskey')).json(),createdAt=onAir.cards[0].createdAt;
 const note=(id:string,patch:Record<string,unknown>={})=>({id,
  user:{id:'audit-user-'+id,username:'audit_user',name:'除外確認の投稿者'},visibility:'public',createdAt,cw:null,
  tags:['音朝生'],files:[],text:'#音朝生 合成ノート '+id,...patch});
 const publicMarker='DOCK_ONLY_REJECT <img src="https://invalid.example/a" onerror="alert(1)">';
 const hidden=['FOLLOWERS_BODY_PRIVATE','CW_BODY_PRIVATE','SENSITIVE_BODY_PRIVATE','DUPLICATE_BODY_PRIVATE'];
 for(const raw of [
  note('audit-blocked-word',{text:'#音朝生 '+publicMarker}),
  note('audit-private',{visibility:'followers',text:hidden[0]}),
  note('audit-cw',{user:{id:'audit-blocked',username:'blocked_author',name:'CW確認'},cw:'伏せる本文',text:hidden[1]}),
  note('audit-sensitive',{isSensitive:true,text:hidden[2]}),
  note(onAir.cards[0].id,{visibility:'specified',visibleUserIds:['private-recipient'],text:hidden[3]}),
 ])await request.post('http://127.0.0.1:31341/',{data:{action:'note',note:raw}});
 expect(auditRequests).toHaveLength(0);
 await page.locator('#misskey-rejections-panel > summary').click();
 const list=page.locator('#misskey-rejections-list');
 await expect(list.locator('li')).toHaveCount(5);
 await expect(list.locator('[data-reason="blocked-word"]')).toContainText('DOCK_ONLY_REJECT');
 await expect(list.locator('[data-reason="blocked-word"]')).toContainText('除外語句');
 await expect(list.locator('[data-reason="not-public"]')).toContainText('公開範囲');
 await expect(list.locator('[data-reason="blocked-user"]')).toContainText('除外する投稿者');
 await expect(list.locator('[data-reason="sensitive"]')).toContainText('センシティブ');
 await expect(list.locator('[data-reason="duplicate"]')).toContainText('重複');
 await expect(list.locator('img,script,iframe')).toHaveCount(0);
 const audit=await (await request.get('/api/misskey/rejections')).json();
 expect(audit.entries).toHaveLength(5);
 expect(audit.entries.find((entry:{reason:string})=>entry.reason==='blocked-word').preview).toContain('DOCK_ONLY_REJECT');
 for(const marker of hidden){expect(JSON.stringify(audit)).not.toContain(marker);await expect(list).not.toContainText(marker);}
 const state=await (await request.get('/api/misskey')).json();
 expect(state.cards.map((card:{id:string})=>card.id)).toEqual(onAir.cards.map((card:{id:string})=>card.id));
 expect(JSON.stringify(state)).not.toContain('DOCK_ONLY_REJECT');expect(state).not.toHaveProperty('entries');

 const overlay=await context.newPage(),overlayUrls:string[]=[],frames:string[]=[];
 overlay.on('pageerror',error=>errors.push(error.message));overlay.on('request',req=>overlayUrls.push(req.url()));
 overlay.on('websocket',socket=>socket.on('framereceived',frame=>frames.push(String(frame.payload))));
 await overlay.goto('/overlay');await expect(overlay.locator('#scene')).toHaveAttribute('data-misskey-cards','1');
 expect(overlayUrls.some(url=>url.endsWith('/api/misskey/rejections'))).toBe(false);
 expect(frames.join('\n')).not.toContain('DOCK_ONLY_REJECT');
 await page.locator('#misskey-panel').screenshot({path:'.work/misskey-rejected-notes.png'});
 await page.locator('#misskey-clear').click();
 await expect(overlay.locator('#scene')).toHaveAttribute('data-misskey-cards','0');
 await expect(list.locator('li')).toHaveCount(5);
 expect((await (await request.get('/api/misskey/rejections')).json()).entries).toHaveLength(5);
 expect(errors).toEqual([]);
});

test('a delayed rejected-note response cannot restore the old subscription history',async({page,request})=>{
 await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
 await request.post('http://127.0.0.1:31341/',{data:{action:'seed',count:1}});
 const createdAt=(await (await request.get('/api/misskey')).json()).cards[0].createdAt;
 const reject=async(id:string,text:string)=>request.post('http://127.0.0.1:31341/',{data:{action:'note',note:{id,
  user:{id:'audit-user-'+id,username:'audit_user',name:'履歴確認'},visibility:'public',createdAt,cw:null,files:[],tags:['対象外'],text}}});
 await reject('old-scope-first','OLD_SCOPE_REJECT_1');
 await page.locator('#misskey-rejections-panel > summary').click();
 const list=page.locator('#misskey-rejections-list');await expect(list).toContainText('OLD_SCOPE_REJECT_1');
 let held=false,holdNext=true,release=()=>{};const pending=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/misskey/rejections',async route=>{
  if(!holdNext){await route.continue();return;}
  holdNext=false;const response=await route.fetch();held=true;await pending;
  await route.fulfill({response}).catch(()=>{});
 });
 try{
  await reject('old-scope-second','OLD_SCOPE_REJECT_2');await expect.poll(()=>held).toBe(true);
  await page.locator('#misskey-tag').fill('変更後のタグ');await page.locator('#misskey-save').click();
  await expect(page.locator('#misskey-feedback')).toContainText('保存しました');
  await expect(page.locator('#misskey-tag')).toHaveValue('変更後のタグ');
  await expect(list).not.toContainText('OLD_SCOPE_REJECT_1');
  await reject('new-scope','NEW_SCOPE_REJECT');release();
  await expect(list).toContainText('NEW_SCOPE_REJECT');
  await expect(list).not.toContainText('OLD_SCOPE_REJECT');
  const audit=await (await request.get('/api/misskey/rejections')).json();
  expect(audit.hashtag).toBe('変更後のタグ');expect(audit.entries).toHaveLength(1);
 }finally{release();}
});

test.describe('Dock source configuration without external connections',()=>{
 test.use({misskeyFixture:false});
 test('numerical defaults and manual values are independent of slider bounds',async({page,request})=>{
  await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
  await page.locator('#misskey-advanced > summary').click();
  const fields=[['max','50','75','50'],['per-user','5','8','5'],['lifetime','0','240','120'],['characters','400','1200','400']] as const;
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
   maxCards:75,maxPerUser:8,lifetimeMs:240_000,maxCharacters:1200,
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
