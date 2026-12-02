import {expect,test} from './fixtures.ts';
import {personAction} from './controls.ts';
import {png} from '../tests/helpers/png.ts';
import {rgbaPng} from '../tests/helpers/image-silhouette.ts';

for(const kind of ['mesh','gaussian'] as const)test(`saved 2D image keeps its calibration and preview across ${kind} mode`,async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 const person=page.locator('.person').first(),userId=(await person.getAttribute('data-user-id'))!;
 const uploaded=await page.request.post('/api/assets',{headers:{Origin:'http://127.0.0.1:31339','Content-Type':'image/png'},data:png()});
 expect(uploaded.ok()).toBe(true);const asset=await uploaded.json();
 // Seed through the production APIs so this case starts with a saved image
 // and a cold editor, independently of the upload/overlay regression test.
 await page.evaluate(async({asset,userId})=>{
  const revision=await new Promise<number>((resolve,reject)=>{
   const socket=new WebSocket('ws://'+location.host+'/ws'),timer=setTimeout(()=>{socket.close();reject(new Error('SNAPSHOT_TIMEOUT'));},10000);
   socket.onmessage=event=>{const message=JSON.parse(String(event.data));if(message.type==='snapshot'){clearTimeout(timer);socket.close();resolve(message.state.revision);}};
  });
  const profile={userId,assetId:asset.assetId,image:{width:asset.width,height:asset.height,mime:asset.mime},faceRect:[.25,.1,.5,.25],scale:1,offsetX:0,offsetY:.1};
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'avatar-set',profile,expectedRevision:revision,requestId:crypto.randomUUID()})});
  if(!response.ok)throw new Error(await response.text());
 },{asset,userId});
 await page.reload();await expect(page.locator('#transport')).toHaveText('接続済み');
 await personAction(page,person,'アバターを調整');
 await expect(page.locator('#avatar-size')).toContainText('64×128px');
 await expect(page.locator('#avatar-apply')).toBeEnabled();
 await page.locator('#avatar-kind').selectOption(kind);
 await expect(page.locator('#avatar-image-fields')).not.toBeVisible();
 await page.locator('#avatar-kind').selectOption('image');
 await expect(page.locator('#avatar-size')).toContainText('64×128px');
 await expect(page.locator('#avatar-offset-y')).toHaveValue('0.1');
 await expect(page.locator('#avatar-apply')).toBeEnabled();
 await page.locator('#avatar-cancel').click();await expect(page.locator('#avatar-editor')).not.toBeVisible();
 expect(errors).toEqual([]);
});

test('silhouette cutoff accepts a translucent front and an empty optional back',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 const person=page.locator('.person').first();await personAction(page,person,'アバターを調整');
 await page.locator('#avatar-file').setInputFiles({name:'translucent.png',mimeType:'image/png',buffer:rgbaPng(64,128,()=>26)});
 await expect(page.locator('#avatar-size')).toContainText('シルエット幅');
 await expect(page.locator('#avatar-apply')).toBeEnabled();
 await page.locator('#avatar-editor details').first().locator('summary').click();
 await page.locator('#avatar-back-file').setInputFiles({name:'empty-back.png',mimeType:'image/png',buffer:rgbaPng(64,128,()=>0)});
 await expect(page.locator('#avatar-back-preview')).toBeVisible();
 await expect(page.locator('#avatar-apply')).toBeEnabled();
 await page.locator('#avatar-apply').click();await expect(page.locator('#avatar-editor')).not.toBeVisible();
 await personAction(page,person,'アバターを調整');
 await expect(page.locator('#avatar-size')).toContainText('64×128px');
 await expect(page.locator('#avatar-apply')).toBeEnabled();
 await page.locator('#avatar-cancel').click();
 expect(errors).toEqual([]);
});
