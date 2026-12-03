import {safeStudioPath} from '../studio/manifest.ts';
import {validateRawPaths} from '../studio/raw-files.ts';

const legacy=/^assets\/[a-f0-9]{64}$/;
const portable=/^assets\/(images|studios|gaussians)\/([a-f0-9]{64})\/(.+)$/;
const encoder=new TextEncoder();
export const MAX_ENVIRONMENT_PATH_BYTES=1024;

/** Archive names are declarations, never paths to extract without validation. */
export function environmentPath(path:string):string {
  if(path==='entaku.json'||legacy.test(path))return path;
  const match=portable.exec(path);
  if(!match||encoder.encode(path).length>MAX_ENVIRONMENT_PATH_BYTES)throw new Error('ENVIRONMENT_PATH_REJECTED');
  try{safeStudioPath(match[3]);validateRawPaths([match[3]!]);}
  catch{throw new Error('ENVIRONMENT_PATH_REJECTED');}
  return path;
}

/** Reject aliases on Windows and normalization-insensitive filesystems, and
 * reject a regular file being used as an ancestor of another member. */
export function validateEnvironmentPaths(paths:Iterable<string>):void {
  const seen=new Map<string,{name:string;file:boolean}>();
  for(const value of paths){
    const parts=environmentPath(value).split('/');
    for(let i=1;i<=parts.length;i++){
      const name=parts.slice(0,i).join('/'),key=name.normalize('NFC').toLowerCase(),file=i===parts.length;
      const previous=seen.get(key);
      if(previous&&(previous.name!==name||previous.file!==file||file))throw new Error('ENVIRONMENT_DUPLICATE_PATH');
      seen.set(key,{name,file});
    }
  }
}
