import {expect,test,type Page} from './fixtures.ts';
import {personAction} from './controls.ts';
import type {AppSnapshot} from '../src/contracts/domain.ts';
import type {Command} from '../src/contracts/commands.ts';
import type {SeatMemberLookup} from '../src/contracts/seat-members.ts';

// These scenarios use the demo provider and deliberately controlled local API
// responses. They do not claim live Discord ID/profile lookup acceptance.
async function snapshot(page:Page):Promise<AppSnapshot>{
 return page.evaluate(()=>new Promise<any>((resolve,reject)=>{
  const socket=new WebSocket('ws://'+location.host+'/ws'),timer=setTimeout(()=>{socket.close();reject(new Error('SNAPSHOT_TIMEOUT'));},10000);
  socket.onmessage=event=>{const message=JSON.parse(String(event.data));if(message.type==='snapshot'){clearTimeout(timer);socket.close();resolve(message.state);}};
 }));
}
async function command(page:Page,value:Command):Promise<void>{
 const state=await snapshot(page);
 const result=await page.evaluate(async({value,revision})=>{
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...value,expectedRevision:revision,requestId:crypto.randomUUID()})});
  return {status:response.status,body:await response.text()};
 },{value,revision:state.revision});expect(result.status,result.body).toBe(200);
}
async function begin(page:Page):Promise<void>{
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');await expect(page.locator('.person')).toHaveCount(6);
}
async function openIds(page:Page):Promise<void>{
 await page.locator('#seat-reservations-open').click();await expect(page.locator('#seat-reservations-dialog')).toHaveAttribute('data-phase','ready');
 const section=page.locator('#seat-reservations-id-section');if(await section.getAttribute('open')===null)await section.locator('summary').click();
}
async function inspectId(page:Page,id:string):Promise<void>{
 await page.locator('#seat-reservations-id-input').fill(id);await page.locator('#seat-reservations-id-check').click();
 await expect(page.locator('#seat-reservations-id-section')).toHaveAttribute('data-phase','ready');
}
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
const unknown=(state:AppSnapshot,userId:string):SeatMemberLookup=>({channelId:state.session.channelId,sessionId:state.session.sessionId,source:'history',userId,member:null,reserved:false});

test('add an unseen ID with a local name, keep it absent after reload and allow avatar preparation',async({page})=>{
 await begin(page);const before=await snapshot(page),id='123456789012345678';
 await openIds(page);await inspectId(page,`https://discord.com/users/${id}`);
 await expect(page.locator('#seat-reservations-id-input')).toHaveValue(id);
 await expect(page.locator('#seat-reservations-id-preview')).toContainText('Discord情報未取得');
 await expect(page.locator('#seat-reservations-id-preview')).toContainText(`ID ${id}`);
 await expect(page.locator('#seat-reservations-id-preview img')).toHaveCount(0);
 await page.locator('#seat-reservations-id-label').fill('本番ゲスト');
 await page.screenshot({path:'.work/seat-reservation-id-preview.png'});
 await page.locator('#seat-reservations-id-submit').click();await expect(page.locator('#seat-reservations-dialog')).not.toBeVisible();
 const row=page.locator(`.person[data-user-id="${id}"]`);await expect(row.locator('.person-name')).toHaveText('本番ゲスト');
 await expect(row.locator('.person-identity-status')).toHaveText('Discord情報未取得');await expect(row).toHaveAttribute('data-presence','absent');
 await expect(row.getByRole('button',{name:'この人を撮る',exact:true})).toBeDisabled();
 const after=await snapshot(page),reservation=after.session.reservations.find(r=>r.userId===id)!;
 expect(reservation.label).toBe('本番ゲスト');expect(reservation.member).toBeUndefined();
 expect(after.participants.some(p=>p.userId===id)).toBe(false);expect(after.session.peakPresentCount).toBe(before.session.peakPresentCount);
 await page.reload();await expect(row.locator('.person-name')).toHaveText('本番ゲスト');await expect(row).toHaveAttribute('data-slot',String(reservation.slotIndex));
 await personAction(page,row,'アバターを調整');await expect(page.locator('#avatar-editor')).toBeVisible();await expect(page.locator('#avatar-person')).toHaveText('本番ゲスト');
});

test('known ID preview shows cached identity and a same-origin icon, while an existing reservation cannot be duplicated',async({page})=>{
 await begin(page);const state=await snapshot(page),id='105';
 await page.route('**/api/seat-members/105',route=>route.fulfill({json:{...unknown(state,id),reserved:true,member:{userId:id,username:'saved_user',displayName:'保存済みの名前',avatarUrl:'https://cdn.discordapp.com/avatars/105/abcdef.png?size=256'}}}));
 await page.route('**/api/avatars/105',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5y8AAAAASUVORK5CYII=','base64')}));
 await openIds(page);await inspectId(page,'<@105>');
 const preview=page.locator('#seat-reservations-id-preview');await expect(preview).toContainText('保存済みの名前');await expect(preview).toContainText('@saved_user');
 await expect(preview.locator('img')).toHaveAttribute('src','/api/avatars/105');await expect.poll(()=>preview.locator('img').evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBe(1);
 await expect(page.locator('#seat-reservations-id-label-field')).not.toBeVisible();await expect(page.locator('#seat-reservations-id-submit')).toBeDisabled();
 await expect(page.locator('#seat-reservations-id-submit')).toHaveText('予約済み');
 // A different avatar URL avoids Chromium's decoded-image cache hiding the 404.
 await page.route('**/api/seat-members/104',route=>route.fulfill({json:{...unknown(state,'104'),reserved:true,member:{userId:'104',username:'missing_icon',displayName:'画像なしの名前',avatarUrl:'https://cdn.discordapp.com/avatars/104/abcdef.png?size=256'}}}));
 await page.route('**/api/avatars/104',route=>route.fulfill({status:404}));
 await inspectId(page,'104');await expect(preview.locator('img')).toHaveCount(0);await expect(preview.locator('.seat-member-initial')).toHaveText('画');
});

test('editing an ID retires its lookup and only the newly checked ID can be reserved',async({page})=>{
 await begin(page);const state=await snapshot(page),old=deferred(),first='123456789012345678',second='234567890123456789';let started=false,completed=false;
 await page.route('**/api/seat-members/*',async route=>{
  const userId=new URL(route.request().url()).pathname.split('/').at(-1)!;
  if(userId===first){started=true;await old.promise;}
  try{await route.fulfill({json:unknown(state,userId)});}catch{/* Input changes cancel the retired read. */}
  if(userId===first)completed=true;
 });
 try{
  await openIds(page);await page.locator('#seat-reservations-id-input').fill(first);await page.locator('#seat-reservations-id-check').click();await expect.poll(()=>started).toBe(true);
  await page.locator('#seat-reservations-id-input').fill(second);await expect(page.locator('#seat-reservations-id-submit')).not.toBeVisible();
  await page.locator('#seat-reservations-id-check').click();await expect(page.locator('#seat-reservations-id-preview')).toContainText(second);
  old.resolve();await expect.poll(()=>completed).toBe(true);await expect(page.locator('#seat-reservations-id-preview')).not.toContainText(first);
  await page.locator('#seat-reservations-id-submit').click();await expect(page.locator('#seat-reservations-dialog')).not.toBeVisible();
  const reservations=(await snapshot(page)).session.reservations;expect(reservations.some(r=>r.userId===first)).toBe(false);expect(reservations.filter(r=>r.userId===second)).toHaveLength(1);
 }finally{old.resolve();}
});

test('closing the picker and replacing the seat session discard prior ID and local-name drafts',async({page})=>{
 await begin(page);const state=await snapshot(page),old=deferred(),id='123456789012345678';let started=false,completed=false;
 await page.route('**/api/seat-members/123456789012345678',async route=>{
  started=true;await old.promise;try{await route.fulfill({json:unknown(state,id)});}catch{/* Dialog close cancels its own lookup. */}completed=true;
 });
 try{
  await openIds(page);await page.locator('#seat-reservations-id-input').fill(id);await page.locator('#seat-reservations-id-check').click();await expect.poll(()=>started).toBe(true);
  await page.locator('#seat-reservations-dialog').press('Escape');await openIds(page);
  old.resolve();await expect.poll(()=>completed).toBe(true);await expect(page.locator('#seat-reservations-id-input')).toHaveValue('');await expect(page.locator('#seat-reservations-id-preview')).not.toBeVisible();
  await page.unroute('**/api/seat-members/123456789012345678');await inspectId(page,id);await page.locator('#seat-reservations-id-label').fill('古いセッションの名前');
  await command(page,{type:'new-session',confirm:true});
  await expect(page.locator('#seat-reservations-id-input')).toHaveValue('');await expect(page.locator('#seat-reservations-id-label')).toHaveValue('');
  await expect(page.locator('#seat-reservations-id-submit')).not.toBeVisible();await expect(page.locator('#seat-reservations-id-section')).toHaveAttribute('data-phase','idle');
 }finally{old.resolve();}
});

test('invalid IDs make no lookup and a failed lookup can be retried in a narrow dialog',async({page})=>{
 await page.setViewportSize({width:390,height:900});await begin(page);let lookups=0,fail=true;
 await page.route('**/api/seat-members/*',async route=>{lookups++;if(fail){fail=false;await route.fulfill({status:503,json:{error:'MEMBER_LIST_UNAVAILABLE'}});}else await route.continue();});
 await openIds(page);await page.locator('#seat-reservations-id-input').fill('18446744073709551616');await page.locator('#seat-reservations-id-check').click();
 await expect(page.locator('#seat-reservations-id-feedback')).toContainText('DiscordのユーザーIDを入力');expect(lookups).toBe(0);
 await page.locator('#seat-reservations-id-input').fill('<@!123456789012345678>');await page.locator('#seat-reservations-id-input').press('Enter');
 await expect(page.locator('#seat-reservations-id-feedback')).toContainText('メンバーを取得できません');await expect(page.locator('#seat-reservations-id-submit')).not.toBeVisible();
 await page.locator('#seat-reservations-id-check').click();await expect(page.locator('#seat-reservations-id-preview')).toContainText('123456789012345678');
 await page.locator('#seat-reservations-id-label').fill('長い管理用の名前'.repeat(10));
 expect(await page.locator('#seat-reservations-dialog').evaluate(dialog=>{const box=dialog.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&dialog.scrollWidth<=dialog.clientWidth;})).toBe(true);
 await page.screenshot({path:'.work/seat-reservation-id-390.png'});
});
