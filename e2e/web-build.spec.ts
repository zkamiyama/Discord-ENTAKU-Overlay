import {test,expect} from './fixtures.ts';
test.use({webBuildFixture:true});

test('Dock identifies changed browser assets and keeps edits until the operator reloads',async({page,request})=>{
 await page.goto('/dock');await expect(page.locator('#misskey-save')).toBeEnabled();
 await expect(page.locator('#web-update')).toBeHidden();
 let documents=0;
 page.on('request',request=>{if(request.isNavigationRequest()&&new URL(request.url()).pathname==='/dock')documents++;});
 expect((await request.post('http://127.0.0.1:31343/',{data:{path:'/dock'}})).ok()).toBe(true);
 await page.reload();await expect(page.locator('#misskey-save')).toBeEnabled();
 await expect(page.locator('#web-update')).toBeVisible();
 await expect(page.locator('#web-update')).toContainText('未保存の変更');
 await page.locator('#misskey-panel').evaluate((element:HTMLDetailsElement)=>element.open=true);
 await page.locator('#misskey-instance').fill('unsaved.example.com');
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(documents).toBe(1);await expect(page.locator('#misskey-instance')).toHaveValue('unsaved.example.com');
 await page.locator('#web-update-reload').click();
 await expect.poll(()=>documents).toBe(2);await expect(page.locator('#misskey-save')).toBeEnabled();
 await expect(page.locator('#web-update')).toBeHidden();
 await expect(page.locator('#misskey-instance')).toHaveValue('https://otomad.site');
});

test('Overlay reloads stale browser assets once and renders the current build',async({page,request})=>{
 let documents=0;
 page.on('request',request=>{if(request.isNavigationRequest()&&new URL(request.url()).pathname==='/overlay')documents++;});
 expect((await request.post('http://127.0.0.1:31343/',{data:{path:'/overlay'}})).ok()).toBe(true);
 await page.goto('/overlay',{waitUntil:'commit'});
 await expect.poll(()=>documents).toBe(2);
 await expect(page.locator('#scene')).toHaveAttribute('data-studio-status','READY');
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 expect(documents).toBe(2);
 await expect(page.locator('meta[name="entaku-web-build"]')).not.toHaveAttribute('content','0'.repeat(64));
});
