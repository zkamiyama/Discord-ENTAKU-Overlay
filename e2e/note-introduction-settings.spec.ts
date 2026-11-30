import type {APIRequestContext} from '@playwright/test';
import type {NoteIntroductionSettings} from '../src/contracts/note-introduction.ts';
import {expect,test,type Page} from './fixtures.ts';

test.use({chatFixture:true,noteIntroductionFixture:true});
const controller='http://127.0.0.1:31342/';
const settingsUrl='/api/note-introduction/settings';
type Settings={generation:number;settings:NoteIntroductionSettings};

async function openSettings(page:Page):Promise<void> {
 await page.goto('/dock');await expect(page.locator('#vc-chat-status')).toContainText('受信中');
 await page.locator('#note-introduction-settings > summary').click();
 await expect(page.locator('#note-introduction-save')).toBeEnabled();
}
async function fillSettings(page:Page,settings:NoteIntroductionSettings,instances=settings.instances.join('\n')):Promise<void> {
 await expect(page.locator('#note-introduction-save')).toBeEnabled();
 await page.locator('#note-introduction-enabled').setChecked(settings.enabled);
 await page.locator('#note-introduction-instances').fill(instances);
 await page.locator('#note-introduction-home').setChecked(settings.includeHome);
}
async function expectSettings(page:Page,settings:NoteIntroductionSettings):Promise<void> {
 await expect(page.locator('#note-introduction-enabled')).toBeChecked({checked:settings.enabled});
 await expect(page.locator('#note-introduction-instances')).toHaveValue(settings.instances.join('\n'));
 await expect(page.locator('#note-introduction-home')).toBeChecked({checked:settings.includeHome});
}
async function saveSettings(page:Page):Promise<Settings> {
 const response=page.waitForResponse(value=>value.url().endsWith(settingsUrl)&&value.request().method()==='POST');
 await page.locator('#note-introduction-save').click();const saved=await response;
 expect(saved.ok()).toBe(true);
 await expect(page.locator('#note-introduction-save')).toBeEnabled();
 await expect(page.locator('#note-introduction-feedback')).toContainText('設定を保存');
 await expect(page.locator('#note-introduction-feedback')).toHaveAttribute('data-error','false');
 return saved.json();
}
async function readSettings(request:APIRequestContext):Promise<Settings> {
 const response=await request.get(settingsUrl);expect(response.ok()).toBe(true);return response.json();
}
async function share(request:APIRequestContext,id:string,url:string):Promise<void> {
 const response=await request.post('http://127.0.0.1:31340/',{data:{cmd:'DISPATCH',evt:'MESSAGE_CREATE',data:{channel_id:'200',message:{
  id,author:{id:'42',username:'設定を試す人'},content:url,timestamp:new Date().toISOString(),
 }}}});
 expect(response.ok()).toBe(true);
}

test('the settings form changes allowed origins, preserves them on reload, and rejects invalid hosts without disturbing the current note',async({page,request})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await openSettings(page);
 await expect(page.locator('#note-introduction-import,#note-introduction-export')).toHaveCount(0);
 const original=await readSettings(request);
 const oldOrigin=original.settings.instances[0]!;expect(oldOrigin).toBeTruthy();
 const settings:NoteIntroductionSettings={schemaVersion:1,enabled:true,instances:['https://stage.example.org','https://backup.example.org'],includeHome:true};
 expect(settings.instances).not.toContain(oldOrigin);

 await fillSettings(page,settings,'  STAGE.example.org  \nhttps://backup.example.org/\n\n');
 const saved=await saveSettings(page);await expectSettings(page,settings);
 expect(saved.settings).toEqual(settings);expect(saved.generation).toBeGreaterThan(original.generation);
 expect(await readSettings(request)).toEqual(saved);

 // Only the newly allowed origin may be fetched, including its home notes.
 await share(request,'1',`${oldOrigin}/notes/old-origin`);
 const ignored=await (await request.get(controller)).json();
 expect(ignored.requests).toEqual([]);expect(ignored.state.status).toBe('idle');
 await expect(page.locator('#note-introduction-current')).toBeHidden();
 const text='設定フォームで追加したインスタンスのノートです。';
 expect((await request.post(controller,{data:{action:'seed',id:'configured',note:{
  id:'configured',user:{id:'note-author',username:'creator',name:'映像実験室'},visibility:'home',cw:null,files:[],
  createdAt:'2026-11-28T00:00:00.000Z',text,
 }}})).ok()).toBe(true);
 await share(request,'2',`${settings.instances[0]}/notes/configured`);
 await expect(page.locator('#note-introduction-body')).toHaveText(text);
 await expect(page.locator('#note-introduction-link')).toHaveAttribute('href',`${settings.instances[0]}/notes/configured`);
 const fetched=await (await request.get(controller)).json();
 expect(fetched.requests.map((entry:{id:string;url:string})=>({id:entry.id,url:entry.url}))).toEqual([{id:'configured',url:`${settings.instances[0]}/api/notes/show`}]);

 await page.reload();await expect(page.locator('#vc-chat-status')).toContainText('受信中');
 await page.locator('#note-introduction-settings > summary').click();
 await expect(page.locator('#note-introduction-save')).toBeEnabled();
 await expectSettings(page,settings);await expect(page.locator('#note-introduction-body')).toHaveText(text);
 for(const [instances,message] of [
  ['http://stage.example.org','公開ホスト名'],
  ['127.0.0.1','公開ホスト名'],
  ['stage.example.org/notes/123','公開ホスト名'],
  ['stage.example.org\nSTAGE.example.org','重複なし'],
  [Array.from({length:9},(_,index)=>`instance${index}.example.org`).join('\n'),'最大8件'],
  ['','1件以上'],
 ] as const){
  await page.locator('#note-introduction-instances').fill(instances);
  await page.locator('#note-introduction-save').click();
  await expect(page.locator('#note-introduction-feedback')).toHaveAttribute('data-error','true');
  await expect(page.locator('#note-introduction-feedback')).toContainText(message);
  await expect(page.locator('#note-introduction-save')).toBeEnabled();
  await expect(page.locator('#note-introduction-instances')).toHaveValue(instances);
  expect(await readSettings(request)).toEqual(saved);
  await expect(page.locator('#note-introduction-body')).toHaveText(text);
 }

 // Turning the feature off also works with an empty allowlist and persists.
 const disabled={...settings,enabled:false,instances:[],includeHome:false};
 await fillSettings(page,disabled);const stopped=await saveSettings(page);
 expect(stopped.settings).toEqual(disabled);expect(stopped.generation).toBeGreaterThan(saved.generation);
 await expect(page.locator('#note-introduction-badge')).toHaveText('無効');
 await expect(page.locator('#note-introduction-current')).toBeHidden();
 await page.reload();await expect(page.locator('#vc-chat-status')).toContainText('受信中');
 await page.locator('#note-introduction-settings > summary').click();
 await expect(page.locator('#note-introduction-save')).toBeEnabled();await expectSettings(page,disabled);
 expect(await readSettings(request)).toEqual(stopped);expect(errors).toEqual([]);
});

test('an untouched Dock follows another Dock and finishes on the latest settings after a delayed refresh',async({page,context})=>{
 await openSettings(page);
 await expect(page.locator('#note-introduction-instances')).toHaveValue('https://otomad.site');
 const second=await context.newPage();await openSettings(second);
 const settings:NoteIntroductionSettings={schemaVersion:1,enabled:true,instances:['https://shared.example.org'],includeHome:true};
 await fillSettings(second,settings);const initial=await saveSettings(second);
 await expectSettings(page,settings);

 // Deliver an actual older response after a second update has arrived.
 let held=false,release=()=>{};const pending=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/note-introduction/settings',async route=>{
  const response=await route.fetch();if(!held){held=true;await pending;}await route.fulfill({response});
 });
 try{
  const middle={...settings,instances:['https://middle.example.org']};
  await fillSettings(second,middle);const intermediate=await saveSettings(second);
  expect(intermediate.generation).toBeGreaterThan(initial.generation);
  await expect.poll(()=>held).toBe(true);
  const latest={...settings,instances:['https://latest.example.org'],includeHome:false};
  await fillSettings(second,latest);const final=await saveSettings(second);
  expect(final.generation).toBeGreaterThan(intermediate.generation);release();
  await expectSettings(page,latest);await expect(page.locator('#note-introduction-save')).toBeEnabled();
 }finally{release();}
});

test('remote settings keep an unsaved form intact and a stale save reloads the current settings before retrying',async({page,context,request})=>{
 await openSettings(page);const second=await context.newPage();await openSettings(second);
 const draft:NoteIntroductionSettings={schemaVersion:1,enabled:true,instances:['https://draft.example.org'],includeHome:true};
 await fillSettings(page,draft);
 const remote={...draft,enabled:false,instances:['https://remote.example.org'],includeHome:false};
 await fillSettings(second,remote);const saved=await saveSettings(second);
 // The state update has reached this Dock, but it must not overwrite the form.
 await expect(page.locator('#note-introduction-badge')).toHaveText('無効');
 await expectSettings(page,draft);
 await page.locator('#note-introduction-save').click();
 await expect(page.locator('#note-introduction-feedback')).toContainText('設定が別の操作で変更されました');
 await expect(page.locator('#note-introduction-feedback')).toHaveAttribute('data-error','true');
 await expectSettings(page,remote);await expect(page.locator('#note-introduction-save')).toBeEnabled();
 expect(await readSettings(request)).toEqual(saved);

 await fillSettings(page,draft);const retried=await saveSettings(page);
 expect(retried.settings).toEqual(draft);expect(retried.generation).toBeGreaterThan(saved.generation);
 await expectSettings(second,draft);await expect(second.locator('#note-introduction-badge')).toHaveText('URL待ち');
});

test('a save racing another Dock uses the server conflict response and retains the winning settings',async({page,context,request})=>{
 await openSettings(page);const second=await context.newPage();await openSettings(second);
 const draft:NoteIntroductionSettings={schemaVersion:1,enabled:true,instances:['https://draft.example.org'],includeHome:true};
 await fillSettings(page,draft);
 let held=false,release=()=>{};const pending=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/note-introduction/settings',async route=>{
  if(route.request().method()==='POST'&&!held){held=true;await pending;}
  await route.continue();
 });
 try{
  const response=page.waitForResponse(value=>value.url().endsWith(settingsUrl)&&value.request().method()==='POST');
  await page.locator('#note-introduction-save').click();await expect.poll(()=>held).toBe(true);
  await expect(page.locator('#note-introduction-save')).toBeDisabled();
  const remote={...draft,enabled:false,instances:['https://winner.example.org'],includeHome:false};
  await fillSettings(second,remote);const saved=await saveSettings(second);
  release();expect((await response).status()).toBe(409);
  await expect(page.locator('#note-introduction-feedback')).toContainText('設定が別の操作で変更されました');
  await expectSettings(page,remote);await expect(page.locator('#note-introduction-save')).toBeEnabled();
  expect(await readSettings(request)).toEqual(saved);
 }finally{release();}
});

test('an unrelated settings generation can advance without discarding or blocking the introduction draft',async({page,context,request})=>{
 await openSettings(page);const original=await readSettings(request);
 const draft:NoteIntroductionSettings={...original.settings,instances:['https://draft.example.org'],includeHome:true};
 await fillSettings(page,draft);
 const second=await context.newPage();await openSettings(second);
 await second.locator('#misskey-panel').evaluate((element:HTMLDetailsElement)=>element.open=true);
 await expect(second.locator('#misskey-save')).toBeEnabled();
 await second.locator('#misskey-tag').fill('別の設定を変更');
 const unrelated=second.waitForResponse(value=>value.url().endsWith('/api/misskey/settings')&&value.request().method()==='POST');
 await second.locator('#misskey-save').click();expect((await unrelated).ok()).toBe(true);
 await expect(second.locator('#misskey-feedback')).toContainText('保存しました');
 const advanced=await readSettings(request);
 expect(advanced.settings).toEqual(original.settings);expect(advanced.generation).toBeGreaterThan(original.generation);
 await expectSettings(page,draft);

 const submission=page.waitForRequest(value=>value.url().endsWith(settingsUrl)&&value.method()==='POST');
 const saved=await saveSettings(page);
 expect((await submission).postDataJSON().generation).toBe(advanced.generation);
 expect(saved.settings).toEqual(draft);expect(saved.generation).toBeGreaterThan(advanced.generation);
 expect(await readSettings(request)).toEqual(saved);await expectSettings(second,draft);
});
