import {mkdtemp,open,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {requireEnvironmentSpace} from '../environment/workspace.ts';

type Producer=(write:(chunk:Uint8Array)=>Promise<void>)=>Promise<void>;

/** The generated directory is private and the archive name never comes from the request. */
export async function stageEnvironmentArchive(produce:Producer,signal:AbortSignal,expectedBytes=0) {
 signal.throwIfAborted();
 const directory=await mkdtemp(join(tmpdir(),'entaku-transfer-'));
 const path=join(directory,'archive.zip');
 const dispose=()=>rm(directory,{recursive:true,force:true,maxRetries:3});
 let size=0;
 try{
  await requireEnvironmentSpace(directory,expectedBytes);
  let remainingBudget=0;
  const output=await open(path,'wx',0o600);
  try{
   await produce(async chunk=>{
    signal.throwIfAborted();
    if(remainingBudget<chunk.byteLength){
     const available=await requireEnvironmentSpace(directory,chunk.byteLength);
     remainingBudget=Math.min(available,Math.max(chunk.byteLength,8*1024*1024));
    }
    remainingBudget-=chunk.byteLength;
    await output.writeFile(chunk);
    size+=chunk.byteLength;
   });
   signal.throwIfAborted();
  }finally{await output.close();}
  return {path,size,dispose};
 }catch(error){await dispose();throw error;}
}

type StagedArchive=Awaited<ReturnType<typeof stageEnvironmentArchive>>;

/** Keep the transfer slot and the temporary file until the last chunk has
 * been read, or until the client goes away. Never buffer a whole download. */
export async function downloadEnvironmentArchive(archive:StagedArchive,signal:AbortSignal,release:()=>void){
 const input=await open(archive.path,'r');
 let remaining=archive.size,closing:Promise<void>|undefined;
 let controller:ReadableStreamDefaultController<Uint8Array>;
 const close=():Promise<void>=>closing??=(async()=>{
  signal.removeEventListener('abort',abort);
  try{await input.close();}finally{try{await archive.dispose();}finally{release();}}
 })();
 const abort=()=>{
  controller.error(signal.reason);
  void close().catch(()=>{});
 };
 return new ReadableStream<Uint8Array>({
  start(target){
   controller=target;
   signal.addEventListener('abort',abort,{once:true});
   if(signal.aborted)abort();
  },
  async pull(target){
   try{
    const buffer=new Uint8Array(Math.min(256*1024,remaining));
    const {bytesRead}=await input.read(buffer);
    if(!bytesRead&&remaining)throw new Error('ENVIRONMENT_READ_FAILED');
    remaining-=bytesRead;
    if(remaining===0)await close();
    if(bytesRead)target.enqueue(buffer.subarray(0,bytesRead));
    if(remaining===0)target.close();
   }catch(error){try{target.error(error);}finally{await close();}}
  },
  cancel:close,
 });
}
