import {expect,test} from 'bun:test';
import {lstat,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {saveEnvironmentArchive,validEnvironmentSavePath} from '../../src/server/environment-native-save.ts';

test('native save accepts drive and UNC ZIP names and rejects device paths, aliases and alternate streams',()=>{
  expect(validEnvironmentSavePath('D:\\配信の設定\\夏の円卓.entaku.ZIP')).toBe(true);
  expect(validEnvironmentSavePath('\\\\server\\share\\夏の円卓.entaku.zip')).toBe(true);
  for(const path of ['C:setup.zip','\\\\.\\C:\\setup.zip','\\\\?\\UNC\\server\\share\\setup.zip','\\\\server\\Pipe\\setup.zip',
    '\\\\server\\MAILSLOT\\foo.zip','\\\\server\\IPC$\\setup.zip','\\\\server\\foo.zip','C:\\data\\file.txt',
    'C:\\data\\..\\file.zip','C:\\data\\file:secret.zip','C:\\data\\NUL.zip','C:\\COM¹.txt\\file.zip',
    'C:\\bad.\\file.zip','C:\\dir\\/file.zip','C:\\dir\\file.zip '])expect(validEnvironmentSavePath(path)).toBe(false);
});

test('stages a complete ZIP and never silently replaces a new occupant or a changed selection',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-save-')),path=join(dir,'setup.zip');
  const signal=new AbortController().signal,blob=new Blob([new Uint8Array(1024*1024),new Uint8Array([7,8,9])]);
  try{
    await saveEnvironmentArchive({path,overwrite:false},blob,signal);
    expect(await readFile(path)).toEqual(Buffer.from(await blob.arrayBuffer()));
    const initial=await lstat(path,{bigint:true});
    await expect(saveEnvironmentArchive({path,overwrite:false},new Blob(['oops']),signal)).rejects.toThrow('ENVIRONMENT_SAVE_DESTINATION_CHANGED');
    await saveEnvironmentArchive({path,overwrite:true,fingerprint:initial},new Blob(['replacement']),signal);
    await expect(saveEnvironmentArchive({path,overwrite:true,fingerprint:initial},blob,signal)).rejects.toThrow('ENVIRONMENT_SAVE_DESTINATION_CHANGED');
    expect(await readFile(path,'utf8')).toBe('replacement');
    expect(await readdir(dir)).toEqual(['setup.zip']);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('cancellation while staging cleans the temporary file and preserves the chosen ZIP',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'entaku-save-')),path=join(dir,'setup.zip'),controller=new AbortController();
  try{
    await writeFile(path,'previous');
    const input=new class extends Blob {
      override slice(start?:number,end?:number):Blob {controller.abort();return super.slice(start,end);}
    }(['cancel before publish']);
    await expect(saveEnvironmentArchive({path,overwrite:true,fingerprint:await lstat(path,{bigint:true})},input,controller.signal)).rejects.toThrow();
    expect(await readFile(path,'utf8')).toBe('previous');
    expect(await readdir(dir)).toEqual(['setup.zip']);
  }finally{await rm(dir,{recursive:true,force:true});}
});
