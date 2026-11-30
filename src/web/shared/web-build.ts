import {WEB_BUILD_META,validWebBuild} from '../../contracts/web-build.ts';

export function loadedWebBuild():string|null {
 if(typeof document==='undefined')return null;
 const id=document.querySelector<HTMLMetaElement>(`meta[name="${WEB_BUILD_META}"]`)?.content;
 return validWebBuild(id)?id:null;
}

interface ReloadEnvironment {
 href:()=>string;
 storage:()=>Pick<Storage,'getItem'|'setItem'>;
 reload:()=>void;
 replace:(url:string)=>void;
}
const browserEnvironment:ReloadEnvironment={
 href:()=>location.href,storage:()=>sessionStorage,reload:()=>location.reload(),replace:url=>location.replace(url),
};
const marker='_entaku_web_build';

/** At most one automatic navigation to a particular build in this tab. An
 * unavailable sessionStorage uses the URL as a persistent loop guard instead. */
export function reloadWebBuild(id:string,environment:ReloadEnvironment=browserEnvironment):boolean {
 if(!validWebBuild(id))return false;
 const url=new URL(environment.href());
 if(url.searchParams.get(marker)===id)return false;
 const key=`entaku:web-build:${url.pathname}`;
 try{
  const storage=environment.storage();
  if(storage.getItem(key)===id)return false;
  storage.setItem(key,id);
 }catch{
  url.searchParams.set(marker,id);environment.replace(url.href);return true;
 }
 environment.reload();return true;
}
