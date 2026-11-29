import {createHash} from 'node:crypto';
import {normalizeMisskeyInstance} from './settings.ts';

export interface MisskeyAvatarSource {readonly key:string;readonly origin:string;readonly url:string}

/** Only the configured instance is contacted by ENTAKU. Never fetch an
 * arbitrary avatar host directly or follow a redirect from the instance. */
function imageUrl(value:unknown,origin:string):URL|null {
 if(typeof value!=='string'||!value||value.length>2048||/[\s\\\p{Cc}\p{Cf}]/u.test(value))return null;
 const authority=/^https:\/\/([^/?#]+)/i.exec(value)?.[1];
 if(!authority&&(!value.startsWith('/')||value.startsWith('//'))||authority&&/[:@%]/.test(authority))return null;
 try{
  const url=new URL(value,origin);
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||url.href.length>2048)return null;
  if(normalizeMisskeyInstance(url.origin)!==url.origin)return null;
  return url;
 }catch{return null;}
}
const proxyPath=(url:URL)=>/(?:^|\/)(?:avatar|image|static|preview)\.webp$/.test(url.pathname)&&url.searchParams.has('url');
export function misskeyAvatarSource(value:unknown,origin:string):MisskeyAvatarSource|undefined {
 try{if(normalizeMisskeyInstance(origin)!==origin)return undefined;}catch{return undefined;}
 let url=imageUrl(value,origin);if(!url)return undefined;
 // The packed Misskey avatarUrl frequently wraps the real file in a media
 // proxy. Unwrap exactly once to avoid asking a proxy to fetch another proxy.
 if(proxyPath(url)){
  const targets=url.searchParams.getAll('url');
  if(targets.length!==1||!/^https:\/\//i.test(targets[0]!))return undefined;
  url=imageUrl(targets[0],origin);if(!url||proxyPath(url))return undefined;
 }
 if(url.origin===origin&&/^\/proxy(?:\/|$)/.test(url.pathname))return undefined;
 const key=createHash('sha256').update(JSON.stringify([origin,url.href])).digest('hex');
 return {key,origin,url:url.href};
}
export function staticMisskeyAvatarUrl(source:MisskeyAvatarSource):string {
 const url=new URL('/proxy/avatar.webp',source.origin);
 url.searchParams.set('url',source.url);url.searchParams.set('avatar','1');url.searchParams.set('static','1');url.searchParams.set('origin','1');
 return url.href;
}
