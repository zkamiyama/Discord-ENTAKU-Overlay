import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {safeStudioPath} from './manifest.ts';

// Disk paths must be portable even when the import takes place on Linux.
function portablePath(value:string):string {
  const path=safeStudioPath(value);
  for(const part of path.split('/')){
    const encoded=new TextEncoder().encode(part);
    if(encoded.length>255||new TextDecoder('utf-8',{fatal:true}).decode(encoded)!==part)throw new Error('STUDIO_PATH_REJECTED');
    if(/[<>:"|?*]/.test(part)||/[. ]$/.test(part)||/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(part.split('.')[0]!.trimEnd()))
      throw new Error('STUDIO_PATH_REJECTED');
  }
  return path;
}
export function validateRawPaths(paths:readonly string[]):void {
  const seen=new Map<string,{name:string;file:boolean}>();
  for(const path of paths){
    const parts=portablePath(path).split('/');
    for(let i=1;i<=parts.length;i++){
      const name=parts.slice(0,i).join('/'),key=name.normalize('NFC').toLowerCase(),file=i===parts.length;
      const previous=seen.get(key);
      if(previous&&(previous.name!==name||previous.file!==file||file))throw new Error('STUDIO_DUPLICATE_PATH');
      seen.set(key,{name,file});
    }
  }
}
export async function pathInfo(path:string) {
  return lstat(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
}
export async function checkedDirectory(path:string,create=false):Promise<void>{
  if(create)await mkdir(path,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
  if(!(await pathInfo(path))?.isDirectory())throw new Error('STUDIO_FILE_REJECTED');
}
// Walk each component rather than following symlinks or Windows junctions.
export async function rawFilePath(root:string,relative:string,create=false):Promise<string>{
  await checkedDirectory(root,create);
  const parts=portablePath(relative).split('/');
  let parent=root;
  for(const part of parts.slice(0,-1)){
    parent=join(parent,part);await checkedDirectory(parent,create);
  }
  return join(parent,parts[parts.length-1]!);
}
