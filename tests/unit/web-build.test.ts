import {expect,test} from 'bun:test';
import {stampWebBuild} from '../../scripts/web-build.ts';
import {parseWebBuildManifest,WEB_BUILD_MANIFEST} from '../../src/contracts/web-build.ts';
import {loadedWebBuild,reloadWebBuild} from '../../src/web/shared/web-build.ts';
import type {WebAssets} from '../../src/server/app.ts';

function assets():WebAssets {
 return {
  '/overlay':{body:'<html><head><title>Overlay</title></head><body></body></html>',type:'text/html'},
  '/dock':{body:'<html><head><title>Dock</title></head><body></body></html>',type:'text/html'},
  '/static/overlay.js':{body:'const release="0.1.3";',type:'text/javascript'},
  '/static/dock.css':{body:'body{color:white}',type:'text/css'},
  '/static/decoder.wasm':{body:'AQID',type:'application/wasm',encoding:'base64'},
 };
}
test('web identity follows asset content rather than release labels or property order',()=>{
 const first=assets(),id=stampWebBuild(first);
 expect(id).toMatch(/^[a-f0-9]{64}$/);
 expect(stampWebBuild(Object.fromEntries(Object.entries(assets()).reverse()))).toBe(id);
 expect(parseWebBuildManifest(first[WEB_BUILD_MANIFEST]!.body)).toBe(id);
 for(const page of ['/overlay','/dock'])expect(first[page]!.body).toContain(`<meta name="entaku-web-build" content="${id}">`);
 for(const path of ['/overlay','/static/overlay.js','/static/dock.css','/static/decoder.wasm']){
  const changed=assets();changed[path]!.body+=' changed';
  expect(stampWebBuild(changed)).not.toBe(id);
 }
 expect(()=>stampWebBuild(first)).toThrow('WEB_BUILD_ALREADY_STAMPED');
});

test('missing and invalid metadata cannot request a browser update',()=>{
 for(const value of [undefined,'{','null','[]','{"id":7}','{"id":"javascript:alert(1)"}'])expect(parseWebBuildManifest(value)).toBeNull();
 const original=Object.getOwnPropertyDescriptor(globalThis,'document');
 let content:string|undefined='a'.repeat(64);
 Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>content===undefined?null:{content}}});
 try{
  expect(loadedWebBuild()).toBe(content);content='invalid';expect(loadedWebBuild()).toBeNull();content=undefined;expect(loadedWebBuild()).toBeNull();
 }finally{if(original)Object.defineProperty(globalThis,'document',original);else Reflect.deleteProperty(globalThis,'document');}
});

function reloadFixture(){
 let href='http://127.0.0.1:3000/overlay?environment=preview',reloads=0,replacements=0;
 const data=new Map<string,string>();
 const environment={href:()=>href,storage:()=>({getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);}}),reload:()=>{reloads++;},replace:(url:string)=>{href=url;replacements++;}};
 return {environment,counts:()=>({href,reloads,replacements}),data};
}
test('overlay reloads once per changed asset identity and preserves preview mode',()=>{
 const f=reloadFixture(),first='a'.repeat(64),next='b'.repeat(64);
 expect(reloadWebBuild('invalid',f.environment)).toBe(false);
 expect(reloadWebBuild(first,f.environment)).toBe(true);
 expect(reloadWebBuild(first,f.environment)).toBe(false);
 expect(reloadWebBuild(next,f.environment)).toBe(true);
 expect(f.counts()).toEqual({href:'http://127.0.0.1:3000/overlay?environment=preview',reloads:2,replacements:0});
});
test('unavailable storage still updates once, with a URL guard that survives navigation',()=>{
 for(const failure of ['getter','read','write']){
  const f=reloadFixture(),id='c'.repeat(64);
  f.environment.storage=()=>{
   if(failure==='getter')throw new Error('STORAGE_DENIED');
   return {getItem:()=>{if(failure==='read')throw new Error('STORAGE_DENIED');return null;},setItem:()=>{throw new Error('STORAGE_DENIED');}};
  };
  expect(reloadWebBuild(id,f.environment)).toBe(true);expect(reloadWebBuild(id,f.environment)).toBe(false);
  const {href,reloads,replacements}=f.counts();expect(reloads).toBe(0);expect(replacements).toBe(1);
  expect(new URL(href).searchParams.get('environment')).toBe('preview');
  // Storage may become available after navigation; the URL guard still wins.
  f.environment.storage=()=>({getItem:()=>null,setItem:()=>{}});
  expect(reloadWebBuild(id,f.environment)).toBe(false);
 }
});
