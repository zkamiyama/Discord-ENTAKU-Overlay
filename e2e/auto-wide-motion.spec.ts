import {expect,test,type Locator,type Page} from './fixtures.ts';
import type {AppSnapshot} from '../src/contracts/domain.ts';

async function position(scene:Locator):Promise<number[]> {
 return (await scene.getAttribute('data-camera-local-position'))!.split(',').map(Number);
}
async function snapshot(page:Page):Promise<AppSnapshot> {
 return page.evaluate(()=>new Promise<AppSnapshot>((resolve,reject)=>{
  const socket=new WebSocket('ws://'+location.host+'/ws');
  const timer=setTimeout(()=>{socket.close();reject(new Error('STATE_TIMEOUT'));},10000);
  socket.onmessage=event=>{
   const message=JSON.parse(event.data);
   if(message.type==='snapshot'){clearTimeout(timer);socket.close();resolve(message.state);}
  };
  socket.onerror=()=>{clearTimeout(timer);socket.close();reject(new Error('STATE_CONNECTION_FAILED'));};
 }));
}

test('automatic wide moves the rendered camera after its dwell, HOLD freezes it and manual wide restores the center',async({page,context})=>{
 test.setTimeout(90000);
 const errors:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');
 await expect(page.locator('#transport')).toHaveText('接続済み');
 // Start the real server's countdown only after the renderer has initialized.
 await page.locator('#auto').click();
 await expect(page.locator('#mode')).toHaveText('HOLD');
 const overlay=await context.newPage();
 overlay.on('pageerror',error=>errors.push(error.message));
 await overlay.goto(await page.locator('#overlay-url').inputValue());
 const scene=overlay.locator('#scene');
 await expect(scene).toHaveAttribute('data-studio-status','READY');
 const initial=await position(scene);
 expect(initial.every(Number.isFinite)).toBe(true);
 expect(initial[0]).toBe(0);

 const started=Date.now();
 await page.locator('#auto').click();
 await expect(page.locator('#mode')).toHaveText('AUTO');
 await expect(page.locator('#reason')).toHaveText('俯瞰ループ',{timeout:45000});
 expect(Date.now()-started).toBeGreaterThanOrEqual(29000);
 await expect(page.locator('#shot')).toHaveText('WIDE');
 await expect(page.locator('#camera-transition')).toHaveText('MOVE');
 await expect.poll(async()=>{
  const current=await position(scene);
  return Math.abs(current[0]!)>.03&&current[1]!>initial[1]!+.03;
 },{timeout:12000}).toBe(true);
 const moving=await position(scene);
 await expect.poll(async()=>{
  const current=await position(scene);
  return Math.hypot(...current.map((value,index)=>value-moving[index]!));
 },{timeout:7000}).toBeGreaterThan(.02);

 await page.locator('#auto').click();
 await expect(page.locator('#mode')).toHaveText('HOLD');
 const held=await snapshot(page);
 expect(held.camera.durationMs).toBe(0);
 await expect.poll(()=>position(scene)).toEqual(held.camera.to.position);
 await overlay.waitForTimeout(800);
 expect(await position(scene)).toEqual(held.camera.to.position);

 // The director still calls this WIDE; the explicit button must reframe it.
 await page.locator('#wide').click();
 await expect(page.locator('#mode')).toHaveText('HOLD');
 await expect.poll(()=>position(scene)).toEqual(initial);
 await expect(page.locator('#reason')).not.toHaveText('俯瞰ループ');
 expect(errors).toEqual([]);
});

test('pinning the overview from a speaking close-up starts the rendered sweep and wide returns to center',async({page,context})=>{
 await page.goto('/dock');
 await expect(page.locator('#transport')).toHaveText('接続済み');
 const overlay=await context.newPage();
 await overlay.goto(await page.locator('#overlay-url').inputValue());
 const scene=overlay.locator('#scene');
 await expect(scene).toHaveAttribute('data-studio-status','READY');

 const speaker=page.locator('.person').nth(1);
 await speaker.getByRole('button',{name:'発話 ON',exact:true}).click();
 await expect(page.locator('#shot')).toHaveText('SINGLE');
 await page.getByRole('button',{name:'俯瞰',exact:true}).click();
 await expect(page.locator('#mode')).toHaveText('HOLD');
 const pinned=await snapshot(page);
 expect(pinned.autoResumeAtMs).toBeNull();
 expect(pinned.camera).toMatchObject({shot:{kind:'WIDE'},reason:'AUTO_WIDE_MOTION',transition:'MOVE'});
 const center=pinned.camera.from.position;
 await expect.poll(async()=>{
  const current=await position(scene);
  return Math.abs(current[0]!-center[0])>.03 && current[1]!>center[1]+.03;
 },{timeout:12000}).toBe(true);

 await page.getByRole('button',{name:'ワイド',exact:true}).click();
 await expect.poll(()=>position(scene)).toEqual(center);
 await page.locator('#auto').click();
 await expect(page.locator('#shot')).toHaveText('SINGLE');
});
