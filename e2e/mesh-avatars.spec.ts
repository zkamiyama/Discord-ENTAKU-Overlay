import {expect,test,type Page} from './fixtures.ts';
import {personAction} from './controls.ts';
import {zipSync} from 'fflate';
import {meshAvatarFixture} from '../tests/helpers/mesh-avatar.ts';
import {defaultMeshProfile} from '../src/assets/mesh-profile.ts';
import type {AppSnapshot} from '../src/contracts/domain.ts';
import type {StudioBundle} from '../src/studio/store.ts';

async function snapshot(page:Page):Promise<AppSnapshot>{
 return page.evaluate(()=>new Promise<any>((resolve,reject)=>{
  const socket=new WebSocket('ws://'+location.host+'/ws'),timer=setTimeout(()=>{socket.close();reject(new Error('SNAPSHOT_TIMEOUT'));},10000);
  socket.onmessage=event=>{const message=JSON.parse(String(event.data));if(message.type==='snapshot'){clearTimeout(timer);socket.close();resolve(message.state);}};
 }));
}
async function command(page:Page,command:Record<string,unknown>):Promise<void>{
 const state=await snapshot(page);
 const result=await page.evaluate(async({command,revision})=>{
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...command,expectedRevision:revision,requestId:crypto.randomUUID()})});
  return {status:response.status,body:await response.text()};
 },{command,revision:state.revision});expect(result.status,result.body).toBe(200);
}
async function importModel(page:Page,glb:boolean):Promise<StudioBundle>{
 const fixture=meshAvatarFixture(glb),bytes=Array.from(zipSync(fixture.files));
 return page.evaluate(async bytes=>{
  const form=new FormData();form.set('archive',new File([new Uint8Array(bytes)],'person.zip',{type:'application/zip'}));
  const response=await fetch('/api/studio/import',{method:'POST',body:form});if(!response.ok)throw new Error(await response.text());return response.json();
 },bytes);
}
async function ready(page:Page,count:number):Promise<void>{
 await expect(page.locator('#scene')).toHaveAttribute('data-mesh-avatar-count',String(count));
 await expect.poll(async()=>JSON.parse(await page.locator('#scene').getAttribute('data-mesh-avatar-status')??'[]').filter((s:any)=>s.phase==='ready').length,{timeout:60000}).toBe(count);
}

test('Dock imports GLB and relative glTF, calibrates without numeric clipping, and restores or resets the saved avatar',async({page})=>{
 test.setTimeout(150000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 const original=await snapshot(page),userId=original.participants[0]!.userId;
 await personAction(page,page.locator('.person').first(),'アバターを調整');
 await page.locator('#avatar-kind').selectOption('mesh');await expect(page.locator('#avatar-image-fields')).not.toBeVisible();await expect(page.locator('#avatar-gaussian-fields')).not.toBeVisible();
 const binary=meshAvatarFixture(true);
 await page.locator('#mesh-files').setInputFiles({name:'avatar.glb',mimeType:'model/gltf-binary',buffer:binary.files['avatar.glb']!});
 await page.locator('#mesh-import').click();await expect(page.locator('#mesh-status')).toHaveAttribute('data-phase','ready',{timeout:60000});
 await expect(page.locator('#avatar-apply')).toBeEnabled();
 await page.locator('#mesh-offset-x').fill('2.75');await page.locator('#mesh-offset-y').fill('-2.25');await page.locator('#mesh-offset-z').fill('2.5');await page.locator('#mesh-yaw').fill('25');
 expect((await snapshot(page)).avatarProfiles).toEqual(original.avatarProfiles);
 await page.locator('#avatar-apply').click();await expect(page.locator('#avatar-editor')).not.toBeVisible();
 const saved=(await snapshot(page)).avatarProfiles.find(profile=>profile.userId===userId)!;
 expect(saved.kind).toBe('mesh');expect(saved.offsetX).toBe(2.75);expect(saved.offsetY).toBe(-2.25);
 if(saved.kind!=='mesh')throw new Error('MESH_PROFILE_MISSING');expect(saved.offsetZ).toBe(2.5);expect(saved.yawRad).toBeCloseTo(25*Math.PI/180);
 expect(saved).not.toHaveProperty('image');expect(saved).not.toHaveProperty('manifest');
 await page.reload();await expect(page.locator('#transport')).toHaveText('接続済み');await personAction(page,page.locator('.person').first(),'アバターを調整');
 await expect(page.locator('#avatar-kind')).toHaveValue('mesh');await expect(page.locator('#avatar-apply')).toBeEnabled({timeout:60000});await expect(page.locator('#mesh-offset-x')).toHaveValue('2.75');
 await page.locator('#mesh-files').setInputFiles({name:'missing.gltf',mimeType:'model/gltf+json',buffer:Buffer.from(JSON.stringify({asset:{version:'2.0'},buffers:[{uri:'missing.bin',byteLength:12}]}))});
 await page.locator('#mesh-import').click();await expect(page.locator('#mesh-status')).toHaveAttribute('data-error-code','STUDIO_DEPENDENCY_MISSING');
 expect((await snapshot(page)).avatarProfiles.find(profile=>profile.userId===userId)).toEqual(saved);
 const relative=meshAvatarFixture();
 await page.locator('#mesh-files').setInputFiles({name:'avatar.zip',mimeType:'application/zip',buffer:Buffer.from(zipSync(relative.files))});
 await page.locator('#mesh-import').click();await expect(page.locator('#mesh-status')).toHaveAttribute('data-phase','ready',{timeout:60000});
 expect(await page.locator('#mesh-assets option:checked').textContent()).toBe(relative.entry);
 await page.setViewportSize({width:390,height:844});
 expect(await page.locator('#avatar-editor').evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 await page.locator('#avatar-cancel').click();expect((await snapshot(page)).avatarProfiles.find(profile=>profile.userId===userId)).toEqual(saved);
 await personAction(page,page.locator('.person').first(),'アバターを調整');await expect(page.locator('#mesh-offset-x')).toHaveValue('2.75');
 page.once('dialog',dialog=>dialog.accept());await page.locator('#avatar-reset').click();await expect(page.locator('#avatar-editor')).not.toBeVisible();
 expect((await snapshot(page)).avatarProfiles.some(profile=>profile.userId===userId)).toBe(false);expect(errors).toEqual([]);
});

test('PBR avatars share one model, follow seats and speech, survive an unavailable replacement, and release when reset',async({page,context})=>{
 test.setTimeout(150000);await page.goto('/dock');await expect(page.locator('#transport')).toHaveText('接続済み');
 let state=await snapshot(page);const users=state.participants.slice(1,3).map(person=>person.userId);
 await command(page,{type:'studio-set',scene:{...state.studio,quality:{...state.studio.quality,shadows:'off',ao:'off',reflections:false,msaa:0,fxaa:false,gi:'off'},post:{...state.studio.post,enabled:false}}});
 const asset=await importModel(page,true),bounds={min:[.7,.1,-.71] as const,max:[1.3,1.67,-.29] as const};
 for(const userId of users)await command(page,{type:'avatar-set',profile:defaultMeshProfile(userId,asset.bundleId,bounds)});
 await command(page,{type:'wide'});await command(page,{type:'mode',mode:'HOLD'});
 const overlay=await context.newPage(),errors:string[]=[],external:string[]=[];
 overlay.on('pageerror',error=>errors.push(error.message));overlay.on('request',request=>{if(/^https?:/.test(request.url())&&new URL(request.url()).host!=='127.0.0.1:31339')external.push(request.url());});
 await overlay.setViewportSize({width:640,height:360});await overlay.goto('/overlay');await ready(overlay,2);
 const diagnostic=()=>overlay.evaluate(()=>(window as any).entakuMeshDiagnostics());
 let report=await diagnostic();expect(report.assets).toHaveLength(1);expect(report.assets[0].references).toBe(2);expect(report.instances.every((instance:any)=>instance.visible&&!instance.iconVisible)).toBe(true);
 const firstGeometry=report.instances.find((instance:any)=>instance.userId===users[0]).geometryId;
 await command(page,{type:'mode',mode:'AUTO'});
 for(const userId of users)await command(page,{type:'demo-speaking',userId,active:true});
 await expect(overlay.locator('#scene')).toHaveAttribute('data-split-count','2',{timeout:25000});
 expect((await overlay.locator('#scene').getAttribute('data-split-users'))?.split(',').sort()).toEqual([...users].sort());
 expect((await diagnostic()).instances.every((instance:any)=>instance.visible&&!instance.iconVisible)).toBe(true);
 for(const userId of users)await command(page,{type:'demo-speaking',userId,active:false});
 await command(page,{type:'wide'});await command(page,{type:'mode',mode:'HOLD'});
 await expect(overlay.locator('#scene')).toHaveAttribute('data-split-count','1');
 expect((await diagnostic()).instances.find((instance:any)=>instance.userId===users[0]).geometryId).toBe(firstGeometry);
 state=await snapshot(page);const target=state.session.reservations.find(reservation=>reservation.userId===users[1])!.slotIndex;
 await command(page,{type:'seat-move',userId:users[0],slotIndex:target});
 await expect.poll(async()=>{const current=await snapshot(page),data=await diagnostic(),reservation=current.session.reservations.find(r=>r.userId===users[0])!,seat=current.seats[reservation.slotIndex]!,instance=data.instances.find((i:any)=>i.userId===users[0]);return Math.abs(instance.position[0]-seat.faceAnchor[0])+Math.abs(instance.position[2]-seat.faceAnchor[2]);},{timeout:15000}).toBeLessThan(.02);
 await command(page,{type:'demo-presence',userId:users[0],present:false});
 await expect.poll(async()=>(await diagnostic()).instances.find((i:any)=>i.userId===users[0])?.visible??false,{timeout:15000}).toBe(false);
 await command(page,{type:'demo-presence',userId:users[0],present:true});await ready(overlay,2);
 await expect.poll(async()=>(await diagnostic()).instances.find((i:any)=>i.userId===users[0])?.visible).toBe(true);
 const replacement=await importModel(page,false);
 const unavailable=`**/api/studio/bundles/${replacement.bundleId}`;let attempts=0;
 await overlay.route(unavailable,route=>{attempts++;return route.fulfill({status:404,contentType:'application/json',body:'{"error":"STUDIO_BUNDLE_NOT_FOUND"}'});});
 const repairedProfile=defaultMeshProfile(users[0]!,replacement.bundleId,bounds);
 await command(page,{type:'avatar-set',profile:repairedProfile});
 await expect.poll(()=>attempts,{timeout:15000}).toBe(3);
 await expect.poll(async()=>(await diagnostic()).instances.find((i:any)=>i.userId===users[0])?.phase).toBe('error');
 report=await diagnostic();expect(report.instances.find((i:any)=>i.userId===users[0]).iconVisible).toBe(true);expect(report.instances.find((i:any)=>i.userId===users[1]).visible).toBe(true);
 await overlay.unroute(unavailable);
 expect((await importModel(page,false)).bundleId).toBe(replacement.bundleId);
 await command(page,{type:'avatar-set',profile:repairedProfile});await ready(overlay,2);
 expect((await diagnostic()).instances.find((i:any)=>i.userId===users[0]).iconVisible).toBe(false);
 await command(page,{type:'avatar-set',profile:defaultMeshProfile(users[0]!,asset.bundleId,bounds)});await ready(overlay,2);
 await command(page,{type:'avatar-reset',userId:users[0]});await ready(overlay,1);report=await diagnostic();expect(report.assets[0].references).toBe(1);
 await command(page,{type:'avatar-reset',userId:users[1]});await ready(overlay,0);expect((await diagnostic()).assets).toEqual([]);
 expect(external).toEqual([]);expect(errors).toEqual([]);
});
