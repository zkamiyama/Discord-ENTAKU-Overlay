import {test,expect,type Page} from './fixtures.ts';
import type {AppSnapshot} from '../src/contracts/domain.ts';
async function state(page:Page):Promise<AppSnapshot>{
 return page.evaluate(()=>new Promise<AppSnapshot>((resolve,reject)=>{
  const socket=new WebSocket('ws://'+location.host+'/ws'),timer=setTimeout(()=>{socket.close();reject(new Error('SNAPSHOT_TIMEOUT'));},5000);
  socket.onmessage=event=>{const message=JSON.parse(event.data);if(message.type==='snapshot'){clearTimeout(timer);socket.close();resolve(message.state);}};
 }));
}

test('silhouette controls use percent units, restore saved values and reset together',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 await page.locator('#seating-settings > summary').click();
 const overlap=page.locator('#seating-image-overlap'),backoff=page.locator('#seating-image-backoff');
 await expect(overlap).toHaveValue('15');await expect(backoff).toHaveValue('0.25');
 await overlap.fill('27');await overlap.press('Tab');
 await expect.poll(async()=>(await state(page)).studio.seating?.imageOverlapRatio).toBe(.27);
 await backoff.fill('0.41');await backoff.press('Tab');
 await expect.poll(async()=>(await state(page)).studio.seating).toEqual({imageOverlapRatio:.27,maxImageBackoff:.41});
 await page.reload();await expect(page.locator('#transport')).toHaveText('接続済み');
 await page.locator('#seating-settings > summary').click();
 await expect(overlap).toHaveValue('27');await expect(backoff).toHaveValue('0.41');
 const overlapSlider=page.locator('#seating-image-overlap-slider');
 await expect(overlapSlider).toHaveValue('27');await overlapSlider.focus();await overlapSlider.press('Home');await overlapSlider.press('Tab');
 await expect.poll(async()=>(await state(page)).studio.seating?.imageOverlapRatio).toBe(0);
 await backoff.fill('0');await backoff.press('Tab');
 await expect.poll(async()=>(await state(page)).studio.seating).toEqual({imageOverlapRatio:0,maxImageBackoff:0});
 await page.locator('#seating-reset').click();
 await expect(overlap).toHaveValue('15');await expect(backoff).toHaveValue('0.25');
 await expect(overlapSlider).toHaveValue('15');await expect(page.locator('#seating-image-backoff-slider')).toHaveValue('0.25');
 await expect.poll(async()=>(await state(page)).studio.seating).toEqual({imageOverlapRatio:.15,maxImageBackoff:.25});
 await expect(page.locator('#seating-message')).toBeEmpty();expect(errors).toEqual([]);
});

test('a delayed spacing save cannot replace a newer Dock value and unlocks the sliders after conflict',async({page,context})=>{
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 await page.locator('#seating-settings > summary').click();
 const second=await context.newPage();await second.goto('/dock');await expect(second.locator('#transport')).toHaveText('接続済み');
 await second.locator('#seating-settings > summary').click();
 let held=false,submissions=0,release=()=>{};const pending=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/commands',async route=>{
  if(route.request().method()==='POST'&&route.request().postDataJSON().type==='studio-set'){
   submissions++;if(!held){held=true;await pending;}
  }
  await route.continue();
 });
 try{
  const response=page.waitForResponse(value=>value.url().endsWith('/api/commands')&&value.request().method()==='POST');
  await page.locator('#seating-image-overlap').fill('20');await page.locator('#seating-image-overlap').press('Tab');
  await expect.poll(()=>held).toBe(true);await expect(page.locator('#seating-image-overlap-slider')).toBeDisabled();
  await second.locator('#seating-image-overlap').fill('35');await second.locator('#seating-image-overlap').press('Tab');
  await expect.poll(async()=>(await state(second)).studio.seating?.imageOverlapRatio).toBe(.35);
  release();expect((await response).status()).toBe(409);
  await expect(page.locator('#seating-message')).toHaveText('REVISION_CONFLICT');
  await expect(page.locator('#seating-image-overlap')).toHaveValue('35');await expect(page.locator('#seating-image-overlap-slider')).toHaveValue('35');
  await expect(page.locator('#seating-image-overlap-slider')).toBeEnabled();
  expect((await state(page)).studio.seating?.imageOverlapRatio).toBe(.35);expect(submissions).toBe(1);
 }finally{release();}
});
