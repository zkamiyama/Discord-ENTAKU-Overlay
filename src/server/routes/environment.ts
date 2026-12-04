import {randomUUID} from 'node:crypto';
import type {EnvironmentExportRequest,EnvironmentImportRequest} from '../../environment/types.ts';
import {boundedText,consumeBoundedBody} from '../bounded-body.ts';
import {readEnvironmentMultipart} from '../environment-multipart.ts';
import {chooseEnvironmentDestination,saveEnvironmentArchive} from '../environment-native-save.ts';
import {downloadEnvironmentArchive,stageEnvironmentArchive} from '../environment-transfer.ts';
import {headers,json} from '../http.ts';
import {validOrigin} from '../security.ts';
import type {HttpRoute,RouteContext} from './context.ts';

const operations=new Set(['/api/environment/export','/api/environment/export/save','/api/environment/inspect','/api/environment/import']);
const downloadPrefix='/api/environment/download/';
const downloadTicketLifetimeMs=60_000;
export interface EnvironmentNativeSave {
 available:boolean;
 choose:typeof chooseEnvironmentDestination;
 save:typeof saveEnvironmentArchive;
}
const systemNativeSave:EnvironmentNativeSave={available:process.platform==='win32',choose:chooseEnvironmentDestination,save:saveEnvironmentArchive};
type StagedArchive=Awaited<ReturnType<typeof stageEnvironmentArchive>>;

function version(value:FormDataEntryValue|null):number {
 if(typeof value!=='string'||!/^\d{1,16}$/.test(value)||!Number.isSafeInteger(Number(value)))throw new Error('ENVIRONMENT_REQUEST_INVALID');
 return Number(value);
}
function importRequest(hash:FormDataEntryValue|null,revision:FormDataEntryValue|null,generation:FormDataEntryValue|null):EnvironmentImportRequest {
 if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))throw new Error('ENVIRONMENT_REQUEST_INVALID');
 return {sha256:hash,expectedRevision:version(revision),expectedGeneration:version(generation)};
}
function outOfSpace(error:unknown):boolean {
 const seen=new Set<unknown>();
 while(error instanceof Error&&!seen.has(error)){
  if(['ENOSPC','EDQUOT','SQLITE_FULL'].includes((error as NodeJS.ErrnoException).code??'')||error.message==='ENVIRONMENT_DISK_FULL')return true;
  seen.add(error);error=error.cause;
 }
 return false;
}
function failure(error:unknown):Response {
 const message=error instanceof Error?error.message:'';
 const code=outOfSpace(error)?'ENVIRONMENT_DISK_FULL':
  /^(?:ENVIRONMENT|STUDIO|GAUSSIAN|SETTINGS|IMAGE|ASSET)_[A-Z0-9_]+$/.test(message)||message==='REVISION_CONFLICT'?message:'ENVIRONMENT_REQUEST_INVALID';
 const status=code==='ENVIRONMENT_DISK_FULL'?507:/TOO_LARGE|FILE_LIMIT/.test(code)?413:
  /CONFLICT|CONTEXT_CHANGED|PACKAGE_CHANGED|DESTINATION_CHANGED|INSPECTION_REQUIRED/.test(code)?409:
  /WRITE_FAILED|STORAGE_UNAVAILABLE/.test(code)?500:code==='ENVIRONMENT_ICON_UNAVAILABLE'?502:
  code==='ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE'?503:422;
 return json({error:code},status);
}
async function attachment(archive:StagedArchive,signal:AbortSignal,release:()=>void):Promise<Response> {
 const stream=await downloadEnvironmentArchive(archive,signal,release);
 return new Response(stream,{headers:{...headers('application/zip'),'Content-Length':String(archive.size),
  'Content-Disposition':'attachment; filename="entaku-environment.entaku.zip"'}});
}

/** One disk-backed transfer at a time. Only snapshot creation and publication
 * enter the settings queue; user interaction and network transfers happen outside. */
export function environmentRoutes(context:RouteContext,shutdown?:AbortSignal,native=systemNativeSave):HttpRoute {
 const {environment,serial,settings,misskey,misskeyStream}=context;
 let busy=false;
 let ticket:{path:string;archive:StagedArchive;release:()=>void;timer:ReturnType<typeof setTimeout>}|undefined;
 const discardTicket=()=>{
  if(!ticket)return;
  const current=ticket;ticket=undefined;clearTimeout(current.timer);
  void current.archive.dispose().finally(current.release).catch(()=>{});
 };
 shutdown?.addEventListener('abort',discardTicket,{once:true});
 return async(request,url,port,setIdleTimeout)=>{
  if(request.method==='GET'&&url.pathname==='/api/environment')return json({...environment.status(),nativeSaveAvailable:native.available});
  const signal=shutdown?AbortSignal.any([shutdown,request.signal]):request.signal;
  if(request.method==='GET'&&url.pathname.startsWith(downloadPrefix)){
   if(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.has('origin')&&!validOrigin(request,port)))return json({error:'ORIGIN_REJECTED'},403);
   if(!ticket||ticket.path!==url.pathname||signal.aborted)return json({error:'ENVIRONMENT_DOWNLOAD_EXPIRED'},404);
   const current=ticket;ticket=undefined;clearTimeout(current.timer);
   try{setIdleTimeout?.(60);return await attachment(current.archive,signal,current.release);}
   catch(error){try{await current.archive.dispose();}finally{current.release();}return failure(error);}
  }
  if(request.method!=='POST'||!operations.has(url.pathname))return;
  if(!validOrigin(request,port))return json({error:'ORIGIN_REJECTED'},403);
  if(busy)return json({error:'ENVIRONMENT_BUSY'},503);
  const exporting=url.pathname.startsWith('/api/environment/export'),saving=url.pathname.endsWith('/save'),importing=url.pathname.endsWith('/import');
  const type=request.headers.get('content-type')??'',raw=/^application\/zip(?:;|$)/i.test(type);
  if(exporting?!/^application\/json(?:;|$)/i.test(type):!raw&&!/^multipart\/form-data(?:;|$)/i.test(type))return json({error:exporting?'JSON_REQUIRED':'MULTIPART_REQUIRED'},415);
  const length=request.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||!Number.isSafeInteger(Number(length))))return json({error:'ENVIRONMENT_REQUEST_INVALID'},422);
  if(exporting&&Number(length)>4096)return json({error:'ENVIRONMENT_ARCHIVE_TOO_LARGE'},413);
  if(saving&&!native.available)return failure(new Error('ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE'));
  busy=true;
  let archive:StagedArchive|undefined,transferred=false;
  const release=()=>{busy=false;};
  try{
   if(exporting){
    const input:unknown=JSON.parse(await boundedText(request,4096,'ENVIRONMENT_ARCHIVE_TOO_LARGE'));
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['theme','expectedRevision','expectedGeneration'].includes(key)))throw new Error('ENVIRONMENT_REQUEST_INVALID');
    const exportRequest=input as EnvironmentExportRequest,check=environment.checkExport(exportRequest);
    setIdleTimeout?.(0);signal.throwIfAborted();
    const destination=saving?await native.choose(signal):null;
    if(saving&&!destination)return json({saved:false});
    // The settings may have changed while the native dialog was open.
    const prepared=await serial(async()=>{
     check();archive=await stageEnvironmentArchive(write=>environment.writeExport(exportRequest,write,signal),signal);
     return new Response(null,{status:204});
    },signal);
    if(!prepared.ok||!archive)return prepared;
    signal.throwIfAborted();
    if(destination){
     await native.save(destination,Bun.file(archive.path),signal);
     return json({saved:true});
    }
    if(request.headers.get('X-Entaku-Download')==='browser'){
     const path=downloadPrefix+randomUUID();
     ticket={path,archive,release,timer:setTimeout(discardTicket,downloadTicketLifetimeMs)};
     transferred=true;return json({url:path});
    }
    setIdleTimeout?.(60);
    const response=await attachment(archive,signal,release);
    transferred=true;return response;
   }
   let input:EnvironmentImportRequest|undefined;
   setIdleTimeout?.(60);
   if(raw){
    if(importing)input=importRequest(request.headers.get('X-Entaku-SHA256'),request.headers.get('X-Entaku-Revision'),request.headers.get('X-Entaku-Generation'));
    archive=await stageEnvironmentArchive(write=>consumeBoundedBody(request,Number.MAX_SAFE_INTEGER,'ENVIRONMENT_ARCHIVE_TOO_LARGE',write,signal),signal,Number(length));
   }else{
    const names=importing?['sha256','expectedRevision','expectedGeneration']:[],fields=new Map<string,string>();
    archive=await stageEnvironmentArchive(write=>readEnvironmentMultipart(request,names,fields,write,signal),signal,Number(length));
    if(importing)input=importRequest(fields.get('sha256')??null,fields.get('expectedRevision')??null,fields.get('expectedGeneration')??null);
   }
   const blob=Bun.file(archive.path);
   setIdleTimeout?.(0);signal.throwIfAborted();
   return await serial(async()=>{
    if(!input)return json(await environment.inspect(blob,signal));
    const result=await environment.import(blob,input,signal),current=settings.misskey().settings;
    misskey.configure(current);misskeyStream?.configure(current);
    context.noteIntroduction.configure(settings.noteIntroduction().settings);
    context.options.onChange?.();context.broadcast();return json(result);
   },signal);
  }catch(error){return failure(error);}finally{
   if(!transferred){try{await archive?.dispose();}finally{release();}}
  }
 };
}
