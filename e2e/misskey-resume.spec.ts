import {test,expect} from './fixtures.ts';
test.use({misskeyFixture:true,misskeyStreamFixture:true});

test('Dock pause, clear and resume fetches recent history again and restores its cards to the overlay',async({page,request,context})=>{
 test.setTimeout(90000);
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#misskey-status')).toContainText('受信中');
 const overlay=await context.newPage();overlay.on('pageerror',error=>errors.push(error.message));await overlay.goto('/overlay');
 const scene=overlay.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 const note={id:'resume0001',user:{id:'resumeuser',username:'resume_fixture',name:'再開の確認'},visibility:'public',
  createdAt:new Date(Date.now()-1000).toISOString(),cw:null,tags:['音朝生'],files:[],text:'再開すると同じノートも取得し直します。 #音朝生'};
 expect((await request.post('http://127.0.0.1:31341/',{data:{action:'history',notes:[note]}})).ok()).toBe(true);
 expect((await request.post('http://127.0.0.1:31341/',{data:{action:'note',note}})).ok()).toBe(true);
 await expect(scene).toHaveAttribute('data-misskey-cards','1');
 const searches=async()=>((await (await request.get('http://127.0.0.1:31341/')).json()).requests as Array<{body:Record<string,unknown>;at:number}>);
 const before=(await searches()).length;expect(before).toBe(1);

 await page.locator('#misskey-pause').click();await expect(page.locator('#misskey-status')).toContainText('一時停止');
 await expect(scene).toHaveAttribute('data-misskey-allocated','0');
 await page.locator('#misskey-clear').click();await expect(page.locator('#misskey-feedback')).toContainText('消去しました');
 expect((await searches()).length).toBe(before);
 expect((await (await request.get('/api/misskey')).json()).cards).toEqual([]);

 await page.locator('#misskey-pause').click();await expect(page.locator('#misskey-status')).not.toContainText('一時停止');
 // Normal search pacing and Retry-After remain effective for manual resumes.
 await expect.poll(async()=>(await searches()).length,{timeout:20000}).toBe(before+1);
 expect((await searches()).at(-1)!.body).toEqual({tag:'音朝生',limit:100});
 await expect(scene).toHaveAttribute('data-misskey-cards','1');
 const restored=await (await request.get('/api/misskey')).json();expect(restored.cards.map((card:{id:string})=>card.id)).toEqual([note.id]);
 await expect(scene).toHaveAttribute('data-misskey-allocated','1');
 expect(errors).toEqual([]);
});
