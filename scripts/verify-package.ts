import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { VERSION, BUN_VERSION, RELEASE_STAGE } from '../src/version.ts';
import layout from './windows-package-layout.json';

export function verifyWindowsArchive(bytes:Uint8Array,sourceCommit:string):number {
  const expected=new Set([...Object.keys(layout.copied),...layout.generated].map(name=>layout.root+name));
  const seen=new Set<string>();
  let total=0;
  const files=unzipSync(bytes,{filter:entry=>{
    if(!expected.has(entry.name))throw new Error('UNEXPECTED_PACKAGE_FILE: '+entry.name);
    if(seen.has(entry.name))throw new Error('DUPLICATE_PACKAGE_FILE: '+entry.name);
    seen.add(entry.name);
    total+=entry.originalSize;
    if(entry.originalSize<=0||entry.originalSize>256*1024*1024||total>512*1024*1024)throw new Error('PACKAGE_EXPANSION_REJECTED');
    return true;
  }});
  const requireFile=(name:string):Uint8Array=>{
    const value=files[layout.root+name];
    if(!value?.length)throw new Error('PACKAGE_FILE_MISSING: '+name);
    return value;
  };
  for(const name of expected)requireFile(name.slice(layout.root.length));
  if(Object.keys(files).length!==expected.size)throw new Error('PACKAGE_LAYOUT_INVALID');
  const exe=requireFile('ENTAKU-Overlay.exe');
  if(exe[0]!==77||exe[1]!==90)throw new Error('PACKAGE_EXE_INVALID');
  const info=JSON.parse(strFromU8(requireFile('BUILD-INFO.json')));
  if(info.sourceCommit!==sourceCommit||info.version!==VERSION||info.bun!==BUN_VERSION||
    info.target!=='windows-x64-baseline'||info.signed!==false||info.releaseStage!==RELEASE_STAGE)throw new Error('PACKAGE_BUILD_INFO_INVALID');
  const checked=new Set<string>();
  for(const line of strFromU8(requireFile('SHA256SUMS.txt')).trim().split('\n')){
    const match=/^([a-f0-9]{64})  (.+)$/.exec(line);
    if(!match||checked.has(match[2]!)||match[2]==='SHA256SUMS.txt'||!expected.has(layout.root+match[2]))throw new Error('PACKAGE_MANIFEST_INVALID');
    checked.add(match[2]!);
    if(createHash('sha256').update(requireFile(match[2]!)).digest('hex')!==match[1])throw new Error('PACKAGE_CONTENT_HASH_MISMATCH');
  }
  if(checked.size!==expected.size-1)throw new Error('PACKAGE_MANIFEST_INCOMPLETE');
  return expected.size;
}

if(import.meta.main){
  const path=`dist/Discord-ENTAKU-Overlay-${VERSION}-windows-x64.zip`;
  if((await stat(path)).size>256*1024*1024)throw new Error('PACKAGE_TOO_LARGE');
  const bytes=await readFile(path),digest=createHash('sha256').update(bytes).digest('hex');
  if((await readFile(path+'.sha256','utf8')).trim()!==digest+'  '+path.slice(5))throw new Error('PACKAGE_HASH_MISMATCH');
  const head=Bun.spawnSync(['git','rev-parse','HEAD']);
  if(head.exitCode!==0)throw new Error('GIT_SOURCE_UNAVAILABLE');
  const sourceCommit=head.stdout.toString().trim();
  const count=verifyWindowsArchive(bytes,sourceCommit);
  console.log('Verified '+count+' package files; source '+sourceCommit+'; SHA-256 '+digest);
}
