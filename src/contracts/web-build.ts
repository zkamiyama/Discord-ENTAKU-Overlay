/** Content identity of the browser assets, independent of the release version. */
export const WEB_BUILD_META='entaku-web-build';
export const WEB_BUILD_MANIFEST='/static/web-build.json';
export function validWebBuild(value:unknown):value is string {
 return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
}
export function parseWebBuildManifest(body:string|undefined):string|null {
 if(body===undefined)return null;
 try{
  const value:unknown=JSON.parse(body);
  return value&&typeof value==='object'&&!Array.isArray(value)&&validWebBuild((value as {id?:unknown}).id)?(value as {id:string}).id:null;
 }catch{return null;}
}
