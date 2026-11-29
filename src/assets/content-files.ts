import {randomUUID} from 'node:crypto';
import {lstat,open,writeFile,rename,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';

async function matches(path:string,expected:Uint8Array):Promise<boolean> {
  const info=await lstat(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!info?.isFile()||info.size!==expected.length)return false;
  const file=await open(path,'r');
  try{
    const buffer=new Uint8Array(Math.min(64*1024,expected.length));let offset=0;
    while(offset<expected.length){
      const {bytesRead}=await file.read(buffer,0,Math.min(buffer.length,expected.length-offset),null);
      if(!bytesRead)return false;
      for(let index=0;index<bytesRead;index++)if(buffer[index]!==expected[offset+index])return false;
      offset+=bytesRead;
    }
    return (await file.read(new Uint8Array(1),0,1,null)).bytesRead===0;
  }finally{await file.close();}
}

/** Call only with already-validated content. An ID identifies its expected
 * bytes, not the health of a previous disk write. Healthy files stay untouched;
 * a damaged file is replaced atomically, without exposing a partial repair. */
export async function publishContentFile(path:string,bytes:Uint8Array):Promise<void> {
  if(await matches(path,bytes))return;
  const temporary=join(dirname(path),`.repair-${randomUUID()}.tmp`);
  try{
    await writeFile(temporary,bytes,{flag:'wx',mode:0o600});
    await rename(temporary,path);
  }finally{await rm(temporary,{force:true}).catch(()=>{});}
}

/** Preserve atomic directory publication for new assets. For an existing ID,
 * repair each immutable blob first and its canonical metadata last. */
export async function repairContentDirectory(path:string,files:readonly (readonly [string,Uint8Array])[],code:string):Promise<boolean> {
  const info=await lstat(path).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!info)return false;
  if(!info.isDirectory())throw new Error(code);
  for(const [name,bytes] of files)await publishContentFile(join(path,name),bytes);
  return true;
}
