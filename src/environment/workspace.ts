import {mkdtemp,rm,statfs} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export async function requireEnvironmentSpace(directory:string,needed:number):Promise<number>{
 const stats=await statfs(directory,{bigint:true});
 // Keep some working space for the running application and other disk users.
 const available=stats.bavail*stats.bsize-64n*1024n*1024n;
 if(BigInt(needed)>available)throw new Error('ENVIRONMENT_DISK_FULL');
 return Number(available);
}

export async function withEnvironmentWorkspace<T>(work:(directory:string)=>Promise<T>):Promise<T>{
 const directory=await mkdtemp(join(tmpdir(),'entaku-environment-'));
 try{return await work(directory);}
 finally{await rm(directory,{recursive:true,force:true,maxRetries:3});}
}
