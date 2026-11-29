import {test,expect} from 'bun:test';
import {createHash} from 'node:crypto';
import {zipSync,strToU8} from 'fflate';
import layout from '../../scripts/windows-package-layout.json';
import {verifyWindowsArchive} from '../../scripts/verify-package.ts';
import {VERSION,BUN_VERSION,RELEASE_STAGE} from '../../src/version.ts';

const sha='a'.repeat(40);
function packageFiles():Record<string,Uint8Array>{
  const files:Record<string,Uint8Array>={};
  for(const name of Object.keys(layout.copied))files[name]=strToU8('test file');
  files['ENTAKU-Overlay.exe']=strToU8('MZexample');
  files['BUILD-INFO.json']=strToU8(JSON.stringify({sourceCommit:sha,version:VERSION,bun:BUN_VERSION,target:'windows-x64-baseline',signed:false,releaseStage:RELEASE_STAGE}));
  return files;
}
function archive(files=packageFiles(),manifest?:string):Uint8Array{
  const sums=manifest??Object.entries(files).map(([name,bytes])=>createHash('sha256').update(bytes).digest('hex')+'  '+name).join('\n')+'\n';
  return zipSync(Object.fromEntries(Object.entries({...files,'SHA256SUMS.txt':strToU8(sums)}).map(([name,bytes])=>[layout.root+name,bytes])));
}
test('binary archive contains the executable, launchers, notices and integrity metadata only',()=>{
  const names=[...Object.keys(layout.copied),...layout.generated];
  expect(names).toContain('ENTAKU-Overlay.exe');
  expect(names).toContain('Start-Demo.cmd');
  expect(names).toContain('Start-Live.cmd');
  expect(names).toContain('LICENSE');
  expect(names).toContain('THIRD_PARTY_NOTICES.md');
  expect(names).toContain('licenses/Bun-LICENSE.md');
  expect(names.some(name=>/^(source|docs|examples|tests|data|config|node_modules)\//.test(name))).toBe(false);
  expect(verifyWindowsArchive(archive(),sha)).toBe(names.length);
});
test('unexpected source, test, private and config files are rejected even with matching hashes',()=>{
  for(const path of ['source/src/cli.ts','docs/image.png','examples/demo.zip','tests/test.ts','data/settings.sqlite','config/note-introduction.json','node_modules/file.js','.env']){
    expect(()=>verifyWindowsArchive(archive({...packageFiles(),[path]:strToU8('extra')}),sha)).toThrow('UNEXPECTED_PACKAGE_FILE');
  }
});
test('missing license, executable or launcher cannot pass verification',()=>{
  for(const path of ['licenses/Bun-LICENSE.md','ENTAKU-Overlay.exe','Start-Live.cmd']){
    const files=packageFiles();delete files[path];
    expect(()=>verifyWindowsArchive(archive(files),sha)).toThrow('PACKAGE_FILE_MISSING');
  }
});
test('package integrity rejects incomplete hashes and a wrong commit',()=>{
  expect(()=>verifyWindowsArchive(archive(packageFiles(),'a'.repeat(64)+'  LICENSE\n'),sha)).toThrow('PACKAGE_CONTENT_HASH_MISMATCH');
  expect(()=>verifyWindowsArchive(archive(), 'b'.repeat(40))).toThrow('PACKAGE_BUILD_INFO_INVALID');
  const files=packageFiles();
  const sum=createHash('sha256').update(files.LICENSE!).digest('hex')+'  LICENSE\n';
  expect(()=>verifyWindowsArchive(archive(files,sum),sha)).toThrow('PACKAGE_MANIFEST_INCOMPLETE');
});
test('package integrity rejects a mismatched release stage even with valid hashes',()=>{
  const files=packageFiles();
  const info=JSON.parse(new TextDecoder().decode(files['BUILD-INFO.json']!));
  info.releaseStage=RELEASE_STAGE==='stable'?'candidate':'stable';
  files['BUILD-INFO.json']=strToU8(JSON.stringify(info));
  expect(()=>verifyWindowsArchive(archive(files),sha)).toThrow('PACKAGE_BUILD_INFO_INVALID');
});
