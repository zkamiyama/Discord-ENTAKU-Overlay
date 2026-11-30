import {expect,test} from './fixtures.ts';
test.use({misskeyFixture:true});
const control='http://127.0.0.1:31341/';
test('hashtag cards render static author avatars into the existing card texture',async({page,request})=>{
 const external:string[]=[];page.on('request',req=>{if(/^https?:/.test(req.url())&&!req.url().startsWith('http://127.0.0.1:31339/'))external.push(req.url());});
 // Inspect actual card-canvas drawing rather than only a network success.
 await page.addInitScript(()=>{
  const original=CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage=function(this:CanvasRenderingContext2D,image:CanvasImageSource,...args:number[]){
   Reflect.apply(original,this,[image,...args]);
   if(this.canvas.width===512&&this.canvas.height>=148&&this.canvas.height<=661&&image instanceof HTMLCanvasElement&&image.width===64&&args[0]===31){
    document.documentElement.dataset.avatarPixel=Array.from(this.getImageData(51,29,1,1).data).join(',');
   }
  } as typeof original;
 });
 await page.goto('/overlay');const scene=page.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 await request.post(control,{data:{action:'seed',count:1,avatarUrl:'https://cdn.example.com/animated.gif'}});
 await expect(scene).toHaveAttribute('data-misskey-avatar-count','1');
 await expect(page.locator('html')).toHaveAttribute('data-avatar-pixel','230,160,100,255');
 const state=await (await request.get('/api/misskey')).json(),key=state.cards[0].avatarKey;
 expect(key).toMatch(/^[a-f0-9]{64}$/);expect(JSON.stringify(state)).not.toContain('cdn.example.com');
 expect(external).toEqual([]);
 expect((await request.get('/api/misskey/avatars/'+key)).headers()['content-type']).toBe('image/png');
 await request.post(control,{data:{action:'delete',id:state.cards[0].id}});
 await expect(scene).toHaveAttribute('data-misskey-avatar-count','0');
 expect((await request.get('/api/misskey/avatars/'+key)).status()).toBe(404);
});
test('live public Misskey notes yield real static author icons on the overlay',async({page,request})=>{
 test.skip(process.env.ENTAKU_LIVE_MISSKEY_AVATAR!=='1','explicit read-only network probe only');
 test.setTimeout(120000);
 await page.goto('/overlay');const scene=page.locator('#scene');await expect(scene).toHaveAttribute('data-studio-status','READY');
 const response=await request.post(control,{data:{action:'live-avatar-probe'},timeout:20000});
 expect(response.ok()).toBe(true);
 const result=await response.json();expect(result.cards).toBeGreaterThan(0);
 await expect.poll(async()=>Number(await scene.getAttribute('data-misskey-avatar-count')),{timeout:85000}).toBe(result.cards);
 console.log('LIVE_MISSKEY_AVATAR_PROBE '+JSON.stringify({...result,rendered:Number(await scene.getAttribute('data-misskey-avatar-count'))}));
});
