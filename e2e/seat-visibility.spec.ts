import {expect,test,type Page} from './fixtures.ts';
import {personAction} from './controls.ts';
import type {AppSnapshot} from '../src/contracts/domain.ts';
import type {Command} from '../src/contracts/commands.ts';

// These scenarios use the real application and synthetic VC input, never Discord.
async function snapshot(page:Page):Promise<AppSnapshot>{
 return page.evaluate(()=>new Promise<AppSnapshot>((resolve,reject)=>{
  const socket=new WebSocket('ws://'+location.host+'/ws');
  const timer=setTimeout(()=>{socket.close();reject(new Error('SNAPSHOT_TIMEOUT'));},10000);
  socket.onmessage=event=>{const message=JSON.parse(String(event.data));if(message.type==='snapshot'){clearTimeout(timer);socket.close();resolve(message.state);}};
  socket.onerror=()=>{clearTimeout(timer);socket.close();reject(new Error('SNAPSHOT_FAILED'));};
 }));
}
async function command(page:Page,value:Command):Promise<{status:number;body:Record<string,unknown>}>{
 const current=await snapshot(page);
 return page.evaluate(async({value,revision})=>{
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...value,expectedRevision:revision,requestId:crypto.randomUUID()})});
  return {status:response.status,body:await response.json()};
 },{value,revision:current.revision});
}
const person=(page:Page,userId:string)=>page.locator(`.person[data-user-id="${userId}"]`);

test('hide connected people from their seats, shrink the table and restore them after reloading the Dock',async({page,context})=>{
 test.setTimeout(90000);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');await expect(page.locator('.person')).toHaveCount(6);
 const before=await snapshot(page),overlay=await context.newPage();overlay.on('pageerror',error=>errors.push(error.message));
 await overlay.goto('/overlay');await expect(overlay.locator('#scene')).toHaveAttribute('data-straight-length',/.+/);
 await expect.poll(async()=>Math.abs(Number(await overlay.locator('#scene').getAttribute('data-straight-length'))-before.straightLength)).toBeLessThan(.001);
 const originalLength=Number(await overlay.locator('#scene').getAttribute('data-straight-length'));
 expect(originalLength).toBeGreaterThan(0);
 const target=person(page,'105');
 await target.getByRole('button',{name:'この人を撮る',exact:true}).click();await expect(target.getByRole('button',{name:'この人を撮る',exact:true})).toHaveAttribute('aria-pressed','true');
 await personAction(page,target,'席に表示しない');await expect(target).toHaveAttribute('data-hidden','true');
 await expect(target).toHaveAttribute('data-presence','present');await expect(target.locator('.person-seat')).toHaveText('非表示');
 await expect(target.getByRole('button',{name:'この人を撮る',exact:true})).toBeDisabled();await expect(page.locator('#shot')).toHaveText('WIDE');
 await target.getByRole('button',{name:'参加者メニュー',exact:true}).click();
 await expect(page.getByRole('menuitem',{name:'席に表示する',exact:true})).toBeEnabled();
 await expect(page.getByRole('menuitem',{name:'アバターを調整',exact:true})).toBeEnabled();
 for(const label of ['司会に指定','共同司会に追加','席移動 ›'])await expect(page.getByRole('menuitem',{name:label,exact:true})).toBeDisabled();
 await page.getByRole('menu').press('Escape');
 await personAction(page,person(page,'104'),'席に表示しない');await expect(person(page,'104')).toHaveAttribute('data-hidden','true');
 await expect(page.locator('.person')).toHaveCount(6);await expect(page.locator('#counts')).toHaveText('表示 4人 / 4席');await expect(page.locator('#seat-counts')).toContainText('VC 6人 · 非表示設定 2人');
 const hidden=await snapshot(page);
 expect(hidden.participants.filter(person=>person.presence==='present').map(person=>person.userId).sort()).toEqual(before.participants.filter(person=>person.presence==='present').map(person=>person.userId).sort());
 expect(hidden.session.reservations.some(reservation=>['104','105'].includes(reservation.userId))).toBe(false);
 expect(hidden.session.waitingUserIds).not.toContain('105');expect(hidden.camera.shot.userIds).not.toContain('105');
 await page.getByRole('button',{name:'メンバーを選んで席を予約',exact:true}).click();
 const hiddenCandidate=page.locator('.seat-member[data-user-id="105"]');
 await expect(hiddenCandidate.getByRole('checkbox')).toBeDisabled();await expect(hiddenCandidate.locator('.seat-member-badge')).toHaveText('非表示');
 await page.locator('#seat-reservations-id-section').evaluate(element=>element.setAttribute('open',''));
 await page.locator('#seat-reservations-id-input').fill('105');await page.locator('#seat-reservations-id-check').click();
 await expect(page.locator('#seat-reservations-id-submit')).toBeDisabled();await expect(page.locator('#seat-reservations-id-submit')).toHaveText('席を非表示に設定中');
 await page.locator('#seat-reservations-close').click();
 const refused=await command(page,{type:'single',userId:'105'});expect(refused).toMatchObject({status:422,body:{error:'TARGET_NOT_PRESENT'}});
 await expect.poll(async()=>Number(await overlay.locator('#scene').getAttribute('data-straight-length'))).toBeLessThan(originalLength);
 await expect.poll(async()=>Math.abs(Number(await overlay.locator('#scene').getAttribute('data-straight-length'))-hidden.straightLength)).toBeLessThan(.001);
 const hiddenLength=Number(await overlay.locator('#scene').getAttribute('data-straight-length'));
 await overlay.locator('#scene').screenshot({path:'.work/seat-visibility-overlay-hidden.png'});
 await page.reload();await expect(page.locator('#transport')).toHaveText('接続済み');await expect(person(page,'105')).toHaveAttribute('data-hidden','true');await expect(person(page,'104')).toHaveAttribute('data-hidden','true');
 for(const userId of ['105','104']){await personAction(page,person(page,userId),'席に表示する');await expect(person(page,userId)).toHaveAttribute('data-hidden','false');await expect(person(page,userId).getByRole('button',{name:'この人を撮る',exact:true})).toBeEnabled();}
 await expect(page.locator('#counts')).toHaveText('6人 / 6席');await expect.poll(async()=>Number(await overlay.locator('#scene').getAttribute('data-straight-length'))).toBeGreaterThan(hiddenLength);
 expect((await snapshot(page)).session.hiddenUserIds??[]).toEqual([]);await expect(page.locator('#error')).toBeEmpty();expect(errors).toEqual([]);
});

test('a hidden person remains restorable after leaving and the controls fit a narrow Dock',async({page})=>{
 await page.setViewportSize({width:390,height:900});await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 const target=person(page,'105');await personAction(page,target,'席に表示しない');await expect(target).toHaveAttribute('data-hidden','true');
 await target.getByRole('button',{name:'参加者メニュー',exact:true}).click();await expect(page.getByRole('menuitem',{name:'席に表示する',exact:true})).toBeVisible();
 expect(await page.getByRole('menu').evaluate(menu=>{const box=menu.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&box.top>=0&&box.bottom<=innerHeight;})).toBe(true);
 expect(await target.locator('.person-seat').evaluate(label=>label.scrollWidth<=label.clientWidth)).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:'.work/seat-visibility-dock-390.png'});await page.getByRole('menu').press('Escape');
 expect((await command(page,{type:'demo-presence',userId:'105',present:false})).status).toBe(200);
 await expect(target).toHaveAttribute('data-presence','absent');await expect(target).toHaveAttribute('data-hidden','true');await expect(page.locator('.person')).toHaveCount(6);
 await page.reload();await expect(target).toHaveAttribute('data-hidden','true');await expect(target).toHaveAttribute('data-presence','absent');
 const before=await snapshot(page);await personAction(page,target,'席に表示する');await expect(target).toHaveCount(0);
 const restored=await snapshot(page);expect(restored.session.hiddenUserIds??[]).not.toContain('105');expect(restored.session.reservations.some(reservation=>reservation.userId==='105')).toBe(false);
 expect(restored.session.capacity).toBe(before.session.capacity);expect(restored.participants.filter(person=>person.presence==='present')).toHaveLength(5);await expect(page.locator('#error')).toBeEmpty();
});
