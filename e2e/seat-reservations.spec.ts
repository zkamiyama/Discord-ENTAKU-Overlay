import {expect,test,type Page} from './fixtures.ts';
import {personAction} from './controls.ts';
import type {AppSnapshot} from '../src/contracts/domain.ts';
import type {Command} from '../src/contracts/commands.ts';
import type {SeatMember,SeatMemberPage} from '../src/contracts/seat-members.ts';

// The normal scenarios use the in-memory demo server. Directory response mocks
// below exercise browser races and pagination; they are not Discord acceptance.
async function snapshot(page:Page):Promise<AppSnapshot>{
 return page.evaluate(()=>new Promise<any>((resolve,reject)=>{
  const ws=new WebSocket('ws://'+location.host+'/ws'),timer=setTimeout(()=>{ws.close();reject(new Error('SNAPSHOT_TIMEOUT'));},10000);
  ws.onmessage=event=>{const message=JSON.parse(String(event.data));if(message.type==='snapshot'){clearTimeout(timer);ws.close();resolve(message.state);}};
 }));
}
async function command(page:Page,value:Command):Promise<void>{
 const state=await snapshot(page);
 const response=await page.evaluate(async({value,revision})=>{
  const result=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...value,expectedRevision:revision,requestId:crypto.randomUUID()})});
  return {status:result.status,body:await result.text()};
 },{value,revision:state.revision});expect(response.status,response.body).toBe(200);
}
async function begin(page:Page):Promise<void>{
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');await expect(page.locator('.person')).toHaveCount(6);
}
async function releaseMember(page:Page,userId:string):Promise<void>{
 const row=page.locator(`.person[data-user-id="${userId}"]`);
 await personAction(page,row,'退出');await expect(row).toHaveAttribute('data-presence','absent');
 page.once('dialog',dialog=>void dialog.accept());await personAction(page,row,'予約を解放');await expect(row).toHaveCount(0);
}
const member=(page:Page,userId:string)=>page.locator(`#seat-reservations-members .seat-member[data-user-id="${userId}"]`);
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};

test('pick an absent member by name, retain the reservation after reload and use that seat on return',async({page})=>{
 await begin(page);const before=await snapshot(page),person=before.participants.find(p=>p.userId==='105')!;
 await releaseMember(page,person.userId);
 await page.locator('#seat-reservations-open').click();await expect(page.locator('#seat-reservations-dialog')).toHaveAttribute('data-phase','ready');
 await expect(page.locator('#seat-reservations-source')).toContainText('デモ入力');
 await expect(member(page,'100').locator('input')).toBeDisabled();await expect(member(page,'100')).toContainText('予約済み');
 await page.locator('#seat-reservations-search').fill(person.displayName);await expect(member(page,person.userId)).toBeVisible();
 await member(page,person.userId).locator('input').check();await expect(page.locator('#seat-reservations-count')).toContainText('1人を選択');
 await page.locator('#seat-reservations-submit').click();await expect(page.locator('#seat-reservations-dialog')).not.toBeVisible();
 const row=page.locator(`.person[data-user-id="${person.userId}"]`);
 await expect(row).toHaveAttribute('data-presence','absent');await expect(row.locator('.person-name')).toHaveText(person.displayName);
 await expect(row.getByRole('button',{name:'この人を撮る',exact:true})).toBeDisabled();
 const reserved=await snapshot(page),seat=reserved.session.reservations.find(r=>r.userId===person.userId)!;
 expect(reserved.participants.some(p=>p.userId===person.userId)).toBe(false);expect(reserved.speech.some(p=>p.userId===person.userId)).toBe(false);
 expect(reserved.participants.filter(p=>p.presence==='present')).toHaveLength(5);expect(reserved.session.peakPresentCount).toBe(before.session.peakPresentCount);
 await page.reload();await expect(row).toHaveAttribute('data-slot',String(seat.slotIndex));await expect(row.locator('.person-name')).toHaveText(person.displayName);
 await page.locator('#seat-reservations-open').click();await expect(member(page,person.userId).locator('input')).toBeDisabled();
 await page.locator('#seat-reservations-dialog').press('Escape');await expect(page.locator('#seat-reservations-open')).toBeFocused();
 await personAction(page,row,'復帰');await expect(row).toHaveAttribute('data-presence','present');await expect(row).toHaveAttribute('data-slot',String(seat.slotIndex));
 expect((await snapshot(page)).session.reservations.filter(r=>r.userId===person.userId)).toHaveLength(1);
});

test('select several members across searches and keep selection when a search is empty',async({page})=>{
 await begin(page);const before=await snapshot(page),people=before.participants.filter(p=>['104','105'].includes(p.userId));
 for(const person of people)await releaseMember(page,person.userId);
 await page.locator('#seat-reservations-open').click();
 await page.locator('#seat-reservations-search').fill(people[0]!.displayName);await member(page,people[0]!.userId).locator('input').check();
 await page.locator('#seat-reservations-search').fill('該当しないメンバー');await expect(page.locator('#seat-reservations-feedback')).toHaveText('該当するメンバーがいません。');
 await expect(page.locator('#seat-reservations-count')).toContainText('1人を選択');
 expect(await page.locator('#seat-reservations-search').evaluate(input=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})))).toBe(true);
 await page.locator('#seat-reservations-search').press('Enter');await expect(page.locator('#seat-reservations-dialog')).toBeVisible();
 expect((await snapshot(page)).session.reservations).toHaveLength(4);
 await page.locator('#seat-reservations-search').fill(people[1]!.displayName);await member(page,people[1]!.userId).locator('input').check();
 await expect(page.locator('#seat-reservations-count')).toContainText('2人を選択');
 await page.locator('#seat-reservations-submit').click();await expect(page.locator('#seat-reservations-dialog')).not.toBeVisible();
 for(const person of people)await expect(page.locator(`.person[data-user-id="${person.userId}"]`)).toHaveAttribute('data-presence','absent');
 const after=await snapshot(page);expect(after.session.reservations).toHaveLength(6);expect(after.participants.filter(p=>p.presence==='present')).toHaveLength(4);
});

test('a delayed search and a closed dialog cannot replace a newer member list',async({page})=>{
 await begin(page);const state=await snapshot(page),old=deferred(),closed=deferred();let oldStarted=false,oldCompleted=false,closedStarted=false,closedCompleted=false;
 const record=(userId:string,displayName:string):SeatMember=>({userId,username:'user'+userId,displayName});
 await page.route('**/api/seat-members?*',async route=>{
  const query=new URL(route.request().url()).searchParams.get('query');
  if(query==='old'){oldStarted=true;await old.promise;}
  if(query==='closed'){closedStarted=true;await closed.promise;}
  const item=query==='old'?record('2001','古い応答'):query==='closed'?record('2002','閉じた画面の応答'):query==='new'?record('2003','最新の応答'):record('2004','開き直した一覧');
  const page:SeatMemberPage={channelId:state.session.channelId,sessionId:state.session.sessionId,source:'history',members:[item],nextAfter:null,limited:false};
  try{await route.fulfill({json:page});}catch{/* The picker aborts retired reads. */}
  if(query==='old')oldCompleted=true;if(query==='closed')closedCompleted=true;
 });
 try{
  await page.locator('#seat-reservations-open').click();await expect(member(page,'2004')).toBeVisible();
  await expect(page.locator('#seat-reservations-source')).toHaveText('このVCで取得したメンバー。現在の入室権限は未確認です。');
  await page.locator('#seat-reservations-search').fill('old');await expect.poll(()=>oldStarted).toBe(true);
  await page.locator('#seat-reservations-search').fill('new');await expect(member(page,'2003')).toBeVisible();
  old.resolve();await expect.poll(()=>oldCompleted).toBe(true);await expect(member(page,'2001')).toHaveCount(0);await expect(member(page,'2003')).toBeVisible();
  await page.locator('#seat-reservations-search').fill('closed');await expect.poll(()=>closedStarted).toBe(true);
  await page.locator('#seat-reservations-dialog').press('Escape');await expect(page.locator('#seat-reservations-open')).toBeFocused();
  await page.locator('#seat-reservations-open').click();await expect(member(page,'2004')).toBeVisible();
  closed.resolve();await expect.poll(()=>closedCompleted).toBe(true);await expect(member(page,'2002')).toHaveCount(0);await expect(member(page,'2004')).toBeVisible();
  // Deliver the native queued close event after another opening in the same
  // task. It must not leave the visible picker with an internally closed state.
  await page.evaluate(()=>{
   (document.getElementById('seat-reservations-close') as HTMLButtonElement).click();
   (document.getElementById('seat-reservations-open') as HTMLButtonElement).click();
  });
  await member(page,'2004').locator('input').check();await expect(page.locator('#seat-reservations-count')).toContainText('1人を選択');
 }finally{old.resolve();closed.resolve();}
});

test('retry, pagination and session replacement preserve a usable narrow picker',async({page})=>{
 await page.setViewportSize({width:390,height:900});await begin(page);let fail=true;
 const records=Array.from({length:101},(_,i):SeatMember=>({userId:String(2000+i),username:`member-${i}`,displayName:`長い表示名のメンバー ${i} ${'テスト'.repeat(25)}`}));
 await page.route('**/api/seat-members?*',async route=>{
  if(fail){fail=false;await route.fulfill({status:503,json:{error:'MEMBER_LIST_UNAVAILABLE'}});return;}
  const response=await route.fetch(),actual=await response.json() as SeatMemberPage,more=new URL(route.request().url()).searchParams.has('after');
  await route.fulfill({json:{...actual,source:'history',members:more?records.slice(100):records.slice(0,100),nextAfter:more?null:'2099',limited:false}});
 });
 await page.locator('#seat-reservations-open').click();await expect(page.locator('#seat-reservations-dialog')).toHaveAttribute('data-phase','error');
 await expect(page.locator('#seat-reservations-feedback')).toContainText('メンバーを取得できません');await expect(page.locator('#seat-reservations-submit')).toBeDisabled();
 await page.locator('#seat-reservations-retry').click();await expect(member(page,'2000')).toBeVisible();await member(page,'2000').locator('input').check();
 await page.locator('#seat-reservations-more').click();await member(page,'2100').locator('input').check();
 await expect(page.locator('#seat-reservations-count')).toContainText('2人を選択');await expect(page.locator('#seat-reservations-more')).not.toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await page.locator('#seat-reservations-dialog').evaluate(dialog=>{const box=dialog.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&dialog.scrollWidth<=dialog.clientWidth;})).toBe(true);
 await page.screenshot({path:'.work/seat-reservations-390.png'});
 await command(page,{type:'new-session',confirm:true});await expect(page.locator('#seat-reservations-count')).toContainText('0人を選択');
 await expect(page.locator('#seat-reservations-dialog')).toHaveAttribute('data-phase','ready');await expect(member(page,'2000').locator('input')).not.toBeChecked();
 await expect(page.locator('#seat-reservations-submit')).toBeDisabled();
 await page.locator('#seat-reservations-close').click();await expect(page.locator('#seat-reservations-open')).toBeFocused();
});

test('a completed reservation response cannot close a newly opened picker',async({page})=>{
 await begin(page);await releaseMember(page,'105');const saved=deferred();let committed=false,responded=false,reservationRequests=0;
 await page.route('**/api/commands',async route=>{
  if(route.request().postDataJSON().type!=='seat-reserve'){await route.continue();return;}
  reservationRequests++;
  const response=await route.fetch();expect(response.status()).toBe(200);committed=true;await saved.promise;
  try{await route.fulfill({response});}finally{responded=true;}
 });
 try{
  await page.locator('#seat-reservations-open').click();await member(page,'105').locator('input').check();await page.locator('#seat-reservations-submit').click();
  await expect.poll(()=>committed).toBe(true);await expect(page.locator('#seat-reservations-dialog')).toHaveAttribute('data-phase','submitting');
  await expect(page.locator('#seat-reservations-submit')).toBeDisabled();
  await page.locator('#seat-reservations-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());
  await page.locator('#seat-reservations-close').click();await page.locator('#seat-reservations-open').click();await expect(member(page,'105').locator('input')).toBeDisabled();
  saved.resolve();await expect.poll(()=>responded).toBe(true);await expect(page.locator('#seat-reservations-dialog')).toBeVisible();
  await expect(page.locator('#seat-reservations-dialog')).toHaveAttribute('data-phase','ready');await expect(page.locator('#seat-reservations-result')).toBeEmpty();
  expect(reservationRequests).toBe(1);
  expect((await snapshot(page)).session.reservations.filter(r=>r.userId==='105')).toHaveLength(1);
 }finally{saved.resolve();}
});
