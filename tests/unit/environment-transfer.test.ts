import {expect,test} from 'bun:test';
import {stat} from 'node:fs/promises';
import {stageEnvironmentArchive,downloadEnvironmentArchive} from '../../src/server/environment-transfer.ts';

test('an upload too large for the temporary volume is rejected before reading its body',async()=>{
 let read=false;
 await expect(stageEnvironmentArchive(async()=>{read=true;},new AbortController().signal,Number.MAX_SAFE_INTEGER))
  .rejects.toThrow('ENVIRONMENT_DISK_FULL');
 expect(read).toBe(false);
});

test('cancelling a staged download releases admission once and removes the temporary ZIP',async()=>{
 const signal=new AbortController().signal;
 const archive=await stageEnvironmentArchive(write=>write(new Uint8Array(700*1024)),signal);
 let releases=0;
 const reader=(await downloadEnvironmentArchive(archive,signal,()=>{releases++;})).getReader();
 expect((await reader.read()).value?.length).toBe(256*1024);
 await reader.cancel();
 expect(releases).toBe(1);
 expect(await stat(archive.path).catch(()=>null)).toBeNull();
});
