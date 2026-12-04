import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import type {BigIntStats} from 'node:fs';
import {link,lstat,open,rename,unlink} from 'node:fs/promises';
import {dirname,join,win32} from 'node:path';
import {promisify} from 'node:util';
import {requireEnvironmentSpace} from '../environment/workspace.ts';

const run=promisify(execFile);
const pickerScript=`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.SaveFileDialog
$owner = New-Object System.Windows.Forms.Form
try {
  $owner.ShowInTaskbar = $false
  $owner.Opacity = 0
  $owner.TopMost = $true
  $owner.Show()
  $dialog.Title = 'ENTAKU - 環境パッケージの保存先'
  $dialog.FileName = 'entaku-environment.entaku.zip'
  $dialog.Filter = 'ENTAKU ZIP (*.zip)|*.zip'
  $dialog.DefaultExt = 'zip'
  $dialog.AddExtension = $true
  $dialog.DereferenceLinks = $false
  $dialog.OverwritePrompt = $false
  $dialog.CheckPathExists = $true
  $dialog.RestoreDirectory = $true
  while ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    # Record whether replacement was explicitly confirmed. A file appearing
    # after this check remains a new-name collision for the publisher.
    $overwrite = [IO.File]::Exists($dialog.FileName)
    if ($overwrite) {
      $answer = [System.Windows.Forms.MessageBox]::Show($owner, ($dialog.FileName + [Environment]::NewLine + 'このファイルを置き換えますか？'),
        'ENTAKU', 'YesNo', 'Warning', 'Button2')
      if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) { continue }
    }
    [Console]::Write((@{path=$dialog.FileName; overwrite=$overwrite} | ConvertTo-Json -Compress))
    break
  }
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}
`;

// The shell receives fixed commands only. A destination is selected by the OS
// dialog and never accepted from an HTTP request or evaluated as PowerShell.
function powershell(script:string,signal:AbortSignal,extraEnv:Record<string,string>={}) {
  const root=process.env.SystemRoot;
  if(process.platform!=='win32'||!root||!win32.isAbsolute(root))throw new Error('ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE');
  const executable=win32.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return run(executable,['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',script],{
    encoding:'utf8',windowsHide:true,signal,maxBuffer:256*1024,env:{...process.env,...extraEnv},
  });
}

export type EnvironmentSaveDestination={path:string}&(
  {overwrite:false}|{overwrite:true;fingerprint:BigIntStats}
);

export function validEnvironmentSavePath(path:unknown):path is string {
  if(typeof path!=='string'||!path.toLowerCase().endsWith('.zip'))return false;
  let parts:string[];
  if(/^[a-z]:\\/i.test(path))parts=path.slice(3).split('\\');
  else if(path.startsWith('\\\\')){
    parts=path.slice(2).split('\\');
    // A UNC file needs a server, share and name. Named pipes, mailslots
    // and the IPC share are Windows IPC namespaces, not file destinations.
    if(parts.length<3||/^(?:pipe|mailslot|ipc\$)$/i.test(parts[1]!))return false;
  }else return false;
  return parts.every(part=>part.length>0&&!/[\x00-\x1f<>:"/|?*]/.test(part)&&!/[. ]$/.test(part)&&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(part.split('.')[0]!.trimEnd()));
}

function fileState(path:string) {
  return lstat(path,{bigint:true}).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error;});
}

export async function chooseEnvironmentDestination(signal:AbortSignal):Promise<EnvironmentSaveDestination|null> {
  signal.throwIfAborted();
  let result:unknown;
  try {
    const {stdout}=await powershell(pickerScript,signal);
    signal.throwIfAborted();
    if(!stdout.trim())return null;
    result=JSON.parse(stdout);
  }catch(cause){
    signal.throwIfAborted();
    throw new Error('ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE',{cause});
  }
  if(!result||typeof result!=='object'||!('path' in result)||!validEnvironmentSavePath(result.path)||
    !('overwrite' in result)||typeof result.overwrite!=='boolean')throw new Error('ENVIRONMENT_SAVE_PATH_REJECTED');
  const fingerprint=await fileState(result.path);
  if(result.overwrite&&fingerprint?.isFile())return {path:result.path,overwrite:true,fingerprint};
  if(!result.overwrite&&!fingerprint)return {path:result.path,overwrite:false};
  throw new Error('ENVIRONMENT_SAVE_DESTINATION_CHANGED');
}

async function publishNewFile(staged:string,target:string,signal:AbortSignal):Promise<void> {
  try{
    // A hard link publishes a complete file without replacing a new occupant.
    await link(staged,target);
  }catch(error){
    const code=(error as NodeJS.ErrnoException).code;
    if(code==='EEXIST')throw new Error('ENVIRONMENT_SAVE_DESTINATION_CHANGED');
    if(process.platform!=='win32')throw error;
    // FAT/exFAT do not support hard links. File.Move is a same-volume rename
    // which also fails if another writer has claimed the name. After launching
    // the commit, observe its actual result even if the client disconnects.
    signal.throwIfAborted();
    const script="$ErrorActionPreference = 'Stop'; [IO.File]::Move($env:ENTAKU_EXPORT_STAGED,$env:ENTAKU_EXPORT_TARGET)";
    try{
      await powershell(script,new AbortController().signal,{ENTAKU_EXPORT_STAGED:staged,ENTAKU_EXPORT_TARGET:target});
    }catch(cause){
      if(await fileState(target))throw new Error('ENVIRONMENT_SAVE_DESTINATION_CHANGED');
      throw cause;
    }
  }
}

/** Stage next to the selected file so publishing cannot cross volumes.
 * A failed write, changed target or cancellation leaves the old ZIP intact. */
export async function saveEnvironmentArchive(destination:EnvironmentSaveDestination,source:Blob,signal:AbortSignal):Promise<void> {
  const {path}=destination,staged=join(dirname(path),'.entaku-'+randomUUID()+'.tmp');
  signal.throwIfAborted();
  try {
    await requireEnvironmentSpace(dirname(path),source.size);
    const handle=await open(staged,'wx',0o600);
    try{
      try{
        const chunkBytes=1024*1024;
        for(let offset=0;offset<source.size;offset+=chunkBytes){
          signal.throwIfAborted();
          const chunk=await source.slice(offset,offset+chunkBytes).arrayBuffer();
          if(chunk.byteLength!==Math.min(chunkBytes,source.size-offset))throw new Error('ENVIRONMENT_WRITE_FAILED');
          await handle.writeFile(new Uint8Array(chunk));
        }
        await handle.sync();
      }finally{await handle.close();}
      signal.throwIfAborted();
      if(destination.overwrite){
        const current=await fileState(path),before=destination.fingerprint;
        if(!current?.isFile()||current.dev!==before.dev||current.ino!==before.ino||current.size!==before.size||
          current.mtimeNs!==before.mtimeNs||current.ctimeNs!==before.ctimeNs)throw new Error('ENVIRONMENT_SAVE_DESTINATION_CHANGED');
        signal.throwIfAborted();
        await rename(staged,path);
      }else await publishNewFile(staged,path,signal);
    }finally{
      await unlink(staged).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;});
    }
  }catch(cause){
    signal.throwIfAborted();
    if(cause instanceof Error&&['ENVIRONMENT_SAVE_DESTINATION_CHANGED','ENVIRONMENT_DISK_FULL'].includes(cause.message))throw cause;
    if(['ENOSPC','EDQUOT'].includes((cause as NodeJS.ErrnoException|undefined)?.code??''))throw new Error('ENVIRONMENT_DISK_FULL',{cause});
    throw new Error('ENVIRONMENT_WRITE_FAILED',{cause});
  }
}
