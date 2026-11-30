import {createHash} from 'node:crypto';
import type {WebAssets} from '../src/server/app.ts';
import {WEB_BUILD_MANIFEST,WEB_BUILD_META} from '../src/contracts/web-build.ts';

/** Stamp only completed assets: including the generated stamp in its own hash
 * would make the identity depend on a previous build. */
export function stampWebBuild(assets:WebAssets):string {
 if(assets[WEB_BUILD_MANIFEST])throw new Error('WEB_BUILD_ALREADY_STAMPED');
 const hash=createHash('sha256');
 for(const path of Object.keys(assets).sort()){
  const asset=assets[path]!;
  hash.update(JSON.stringify([path,asset.type,asset.encoding??null,asset.body]));
 }
 const id=hash.digest('hex');
 for(const path of ['/overlay','/dock']){
  const page=assets[path];
  if(!page||!page.body.includes('</head>'))throw new Error('WEB_BUILD_PAGE_MISSING');
  page.body=page.body.replace('</head>',`<meta name="${WEB_BUILD_META}" content="${id}"></head>`);
 }
 assets[WEB_BUILD_MANIFEST]={body:JSON.stringify({id}),type:'application/json; charset=utf-8'};
 return id;
}
