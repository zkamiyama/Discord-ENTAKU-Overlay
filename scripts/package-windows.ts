import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { VERSION, BUN_VERSION, RELEASE_STAGE } from '../src/version.ts';
import { buildExecutable } from './build-executable.ts';
import layout from './windows-package-layout.json';

const git = (...args:string[]) => {
  const result=Bun.spawnSync(['git',...args]);
  if(result.exitCode!==0)throw new Error('GIT_SOURCE_UNAVAILABLE');
  return result.stdout.toString().trim();
};
if(git('status','--porcelain'))throw new Error('PACKAGE_REQUIRES_CLEAN_SOURCE');
const pkg=JSON.parse(await readFile('package.json','utf8'));
if(pkg.version!==VERSION)throw new Error('VERSION_MISMATCH');
if(Bun.version!==BUN_VERSION)throw new Error('BUILD_RUNTIME_VERSION_MISMATCH');
const sourceCommit=git('rev-parse','HEAD');
// Build from the clean source being packaged, never reuse a stale dist executable.
await buildExecutable('bun-windows-x64-baseline');
const root=layout.root;
const files:Record<string,Uint8Array>={};
const add=(path:string,bytes:Uint8Array)=>{files[root+path]=bytes;};
const executable=await readFile('dist/ENTAKU-Overlay.exe');
if(executable[0]!==0x4d||executable[1]!==0x5a)throw new Error('WINDOWS_EXECUTABLE_REQUIRED');
add('ENTAKU-Overlay.exe',executable);
// Only the explicitly reviewed runtime distribution files are copied.
// Source archives remain available from the release's exact Git tag.
for(const [target,source] of Object.entries(layout.copied)){
  const bytes=await readFile(source);
  add(target,target.endsWith('.cmd')?strToU8(bytes.toString('utf8').replace(/\r?\n/g,'\r\n')):bytes);
}
add('BUILD-INFO.json',strToU8(JSON.stringify({application:'Discord ENTAKU Overlay',version:VERSION,sourceCommit,bun:Bun.version,target:'windows-x64-baseline',signed:false,releaseStage:RELEASE_STAGE},null,2)+'\n'));
const sums=Object.entries(files).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,bytes])=>`${createHash('sha256').update(bytes).digest('hex')}  ${path.slice(root.length)}`).join('\n')+'\n';
add('SHA256SUMS.txt',strToU8(sums));
await mkdir('dist',{recursive:true});
const output=`dist/Discord-ENTAKU-Overlay-${VERSION}-windows-x64.zip`;
if(git('rev-parse','HEAD')!==sourceCommit||git('status','--porcelain'))throw new Error('SOURCE_CHANGED_DURING_PACKAGING');
const archive=zipSync(files,{level:6});await writeFile(output,archive);
const digest=createHash('sha256').update(archive).digest('hex');
await writeFile(output+'.sha256',`${digest}  ${output.slice(5)}\n`);
console.log(`Packaged ${output}: ${archive.length} bytes; source ${sourceCommit}; SHA-256 ${digest}`);
