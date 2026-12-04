import {prepareImportBatch,type ImportInput} from './import-batch.ts';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,open,writeFile,rename,rm,lstat,readdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {Unzip,UnzipInflate,unzipSync,zipSync} from 'fflate';
import {inspectGltfEntry} from '../studio/gltf.ts';
import {inspectImage} from './image.ts';
import {GAUSSIAN_LIMITS,gaussianFileByteLimit,validateGaussianFileSize,safeGaussianPath,validateGaussianManifest,type GaussianAvatarManifest,type GaussianAvatarProfile} from './gaussian-profile.ts';
import {inspectGaussianSourceAsync,type GaussianSourceInfo} from './gaussian-format.ts';
import {publishContentFile} from './content-files.ts';
import {checkedDirectory,pathInfo,rawFilePath,validateRawPaths} from '../studio/raw-files.ts';
import {DEFAULT_GAUSSIAN_COORDINATES,gaussianCanonicalBounds} from '../geometry/gaussian-coordinates.ts';
export interface GaussianFile {path:string;bytes:Uint8Array}
export interface StoredGaussianAsset {
  schemaVersion:1;assetId:string;manifest:GaussianAvatarManifest;
  files:Array<{path:string;hash:string;byteLength:number;mime:string}>;
  byteLength:number;splatCount:number;format:'ply'|'spz';
}
interface PreparedGaussianAsset {asset:StoredGaussianAsset;files:Map<string,Uint8Array>}
type DiskGaussianAsset=StoredGaussianAsset&{layout?:'raw-v1';contentId?:string};
const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const validId=(id:string)=>/^[a-f0-9]{64}$/.test(id);
const mime=(path:string)=>({json:'application/json',spz:'application/octet-stream',ply:'application/octet-stream',glb:'model/gltf-binary',bin:'application/octet-stream',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',avif:'image/avif',ktx2:'image/ktx2'}[path.split('.').at(-1)?.toLowerCase()??'']);
const compare=(a:{path:string},b:{path:string})=>a.path<b.path?-1:a.path>b.path?1:0;
export const gaussianContentId=(asset:Pick<StoredGaussianAsset,'manifest'|'files'>)=>hash(JSON.stringify({manifest:asset.manifest,files:asset.files}));
const encodeIndex=(asset:StoredGaussianAsset)=>new TextEncoder().encode(JSON.stringify({...asset,layout:'raw-v1',contentId:gaussianContentId(asset)}));
const pathError=(error:unknown):never=>{throw error instanceof Error&&error.message.startsWith('STUDIO_')?new Error(error.message.replace(/^STUDIO_/,'GAUSSIAN_')):error;};
function portablePaths(paths:readonly string[]):void {try{validateRawPaths(paths);}catch(error){pathError(error);}}
const directoryPath=(path:string,create=false)=>checkedDirectory(path,create).catch(pathError);
const sourcePath=(root:string,path:string,create=false)=>rawFilePath(root,path,create).catch(pathError);
async function bounded(path:string,max:number):Promise<Uint8Array>{
  const info=await lstat(path);if(!info.isFile()||info.size>max)throw new Error('GAUSSIAN_FILE_REJECTED');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const opened=await file.stat();
    if(!opened.isFile()||opened.dev!==info.dev||opened.ino!==info.ino||opened.size!==info.size)throw new Error('GAUSSIAN_FILE_REJECTED');
    const bytes=new Uint8Array(Math.min(max+1,info.size+1));let offset=0;
    while(offset<bytes.length){const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,null);if(!bytesRead)break;offset+=bytesRead;}
    const after=await file.stat();
    if(offset!==info.size||offset>max||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs)throw new Error('GAUSSIAN_FILE_REJECTED');
    return bytes.subarray(0,offset);
  }finally{await file.close();}
}
function verify(bytes:Uint8Array,file:StoredGaussianAsset['files'][number]):void {
  if(bytes.length!==file.byteLength||hash(bytes)!==file.hash)throw new Error('GAUSSIAN_FILE_CORRUPT');
}
/** Inflate limits count actual output, not just attacker-controlled ZIP headers.
 * Imported member names pass portable path validation before disk publication. */
export function unpackGaussianZip(bytes:Uint8Array):GaussianFile[]{
  if(bytes.byteLength>GAUSSIAN_LIMITS.archiveBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');
  const declared=new Map<string,number>();let entries=0,declaredBytes=0;
  // fflate's streaming reader consumes local entries only. Its central-directory
  // reader validates that the archive has a complete end record without inflating.
  try{unzipSync(bytes,{filter:file=>{
    if(++entries>GAUSSIAN_LIMITS.files)throw new Error('GAUSSIAN_FILE_LIMIT');
    const path=safeGaussianPath(file.name.endsWith('/')?file.name.slice(0,-1):file.name);
    if(file.name.endsWith('/'))return false;
    if(declared.has(path))throw new Error('GAUSSIAN_DUPLICATE_PATH');
    validateGaussianFileSize(path,file.originalSize);
    declaredBytes+=file.originalSize;if(declaredBytes>GAUSSIAN_LIMITS.unpackedBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');
    declared.set(path,file.originalSize);return false;
  }});}catch(e){throw e instanceof Error&&e.message.startsWith('GAUSSIAN_')?e:new Error('GAUSSIAN_ARCHIVE_INVALID');}
  const files:GaussianFile[]=[],names=new Set<string>();let total=0,pending=0,failure:Error|null=null,localEntries=0;
  const archive=new Unzip(file=>{
    if(++localEntries>GAUSSIAN_LIMITS.files)throw new Error('GAUSSIAN_FILE_LIMIT');
    if(file.name.endsWith('/')){safeGaussianPath(file.name.slice(0,-1));return;}
    const path=safeGaussianPath(file.name);
    if(!declared.has(path))throw new Error('GAUSSIAN_ARCHIVE_INVALID');
    if(names.has(path))throw new Error('GAUSSIAN_DUPLICATE_PATH');
    if(names.size>=GAUSSIAN_LIMITS.files)throw new Error('GAUSSIAN_FILE_LIMIT');names.add(path);
    const limit=gaussianFileByteLimit(path);
    if(file.originalSize!==undefined&&file.originalSize>limit)throw new Error('GAUSSIAN_FILE_TOO_LARGE');
    const chunks:Uint8Array[]=[];let size=0;pending++;
    file.ondata=(error,chunk,final)=>{
      if(failure){file.terminate();return;}if(error){failure=new Error('GAUSSIAN_ARCHIVE_INVALID');return;}
      size+=chunk.length;total+=chunk.length;
      if(size>limit||total>GAUSSIAN_LIMITS.unpackedBytes){failure=new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');file.terminate();return;}
      chunks.push(chunk);if(final){if(size!==declared.get(path)){failure=new Error('GAUSSIAN_ARCHIVE_INVALID');return;}const output=new Uint8Array(size);let at=0;for(const c of chunks){output.set(c,at);at+=c.length;}files.push({path,bytes:output});pending--;}
    };file.start();
  });archive.register(UnzipInflate);
  try{for(let offset=0;offset<bytes.length;offset+=4096){archive.push(bytes.subarray(offset,offset+4096),offset+4096>=bytes.length);if(failure)throw failure;}}
  catch(e){throw e instanceof Error&&e.message.startsWith('GAUSSIAN_')?e:new Error('GAUSSIAN_ARCHIVE_INVALID');}
  if(failure)throw failure;if(pending||!files.length||files.length!==declared.size)throw new Error('GAUSSIAN_ARCHIVE_INVALID');return files;
}
/** A raw upload starts with editable calibration. The detected point envelope
 * estimates scale only; a user must check the face and source axes in preview. */
export function defaultGaussianManifest(splat:string,source?:GaussianSourceInfo):GaussianAvatarManifest{
  const coordinates={...DEFAULT_GAUSSIAN_COORDINATES};
  const b=gaussianCanonicalBounds(source?.bounds??{min:[-.15,-.3,0],max:[.15,.3,1.6]},coordinates);
  const width=b.max[0]!-b.min[0]!,height=b.max[1]!-b.min[1]!,depth=b.max[2]!-b.min[2]!;
  const scale=Math.max(.000001,Math.min(1000000,1.6/height,1.6/width,1/depth)),cx=(b.min[0]!+b.max[0]!)/2,cz=(b.min[2]!+b.max[2]!)/2;
  const halfWidth=Math.max(.16,width*scale/2+.03),halfDepth=Math.max(.12,depth*scale/2+.03),top=Math.max(.32,height*scale+.03),faceY=top-.15;
  return {schemaVersion:1,kind:'entaku-gaussian-avatar',name:splat.replace(/\.[^.]+$/,'').slice(0,80)||'3DGS avatar',splat,
    coordinates,normalization:{scale,rotation:[0,0,0],translation:[-cx*scale,-b.min[1]!*scale,-cz*scale]},
    faceAnchor:[0,faceY,0],faceBounds:{min:[-.14,faceY-.14,-.1],max:[.14,faceY+.14,.1]},
    bodyBounds:{min:[-halfWidth,-.03,-halfDepth],max:[halfWidth,top,halfDepth]},framingBounds:{min:[-halfWidth,-.03,-halfDepth],max:[halfWidth,top,halfDepth]}};
}
/** Stable local IDs keep participant assignments intact across validated offline
 * source edits. Each running instance serves only its accepted content hashes. */
export class GaussianStore {
  private assets=new Map<string,StoredGaussianAsset>();private data=new Map<string,Uint8Array>();
  private raw=new Set<string>();private legacyIndex=new Set<string>();
  constructor(private directory:string|null=null){}
  private root():string{return join(this.directory!,'assets','gaussians');}
  private async ensureRoot():Promise<void>{
    await mkdir(this.directory!,{recursive:true,mode:0o700});await directoryPath(this.directory!);
    await directoryPath(join(this.directory!,'assets'),true);await directoryPath(this.root(),true);
  }
  async initialize():Promise<void>{
    if(!this.directory)return;
    await this.ensureRoot();const names=(await readdir(this.root())).filter(validId);
    if(names.length>GAUSSIAN_LIMITS.storeAssets){console.warn('GAUSSIAN_STORE_FULL: offline edits not accepted');return;}
    let total=0,unknown=false;const updates:StoredGaussianAsset[]=[];
    for(const id of names){
      let before:StoredGaussianAsset;
      try{before=await this.asset(id);total+=before.byteLength;}
      catch{unknown=true;console.warn('GAUSSIAN_ASSET_NOT_FOUND: '+id);continue;}
      try{
        if(!this.raw.has(id)){await this.migrate(before);continue;}
        const after=await this.scanRaw(before);
        if(gaussianContentId(after)!==gaussianContentId(before)||this.legacyIndex.has(id))updates.push(after);
      }catch(error){console.warn('GAUSSIAN_OFFLINE_EDIT_REJECTED: '+id,error instanceof Error&&/^GAUSSIAN_[A-Z0-9_]+$/.test(error.message)?error.message:'GAUSSIAN_FILE_REJECTED');}
    }
    if(unknown){if(updates.length)console.warn('GAUSSIAN_STORE_FULL: offline edits not accepted');return;}
    const delta=(asset:StoredGaussianAsset)=>asset.byteLength-this.assets.get(asset.assetId)!.byteLength;
    updates.sort((a,b)=>delta(a)-delta(b));
    for(const asset of updates){
      const before=this.assets.get(asset.assetId)!,change=delta(asset);
      if(change>0&&total+change>GAUSSIAN_LIMITS.storeBytes){console.warn('GAUSSIAN_STORE_FULL: '+asset.assetId);continue;}
      try{
        const target=join(this.root(),asset.assetId);await directoryPath(target);
        for(const file of asset.files)verify(await bounded(await sourcePath(join(target,'files'),file.path),gaussianFileByteLimit(file.path)),file);
        await publishContentFile(join(target,'asset.json'),encodeIndex(asset));
        this.assets.set(asset.assetId,asset);total+=change;
        if(this.legacyIndex.delete(asset.assetId)&&gaussianContentId(before)===gaussianContentId(asset))await this.removeLegacy(target,before);
      }catch{console.warn('GAUSSIAN_OFFLINE_EDIT_REJECTED: '+asset.assetId);}
    }
  }
  private async scanRaw(before:StoredGaussianAsset):Promise<StoredGaussianAsset>{
    const target=join(this.root(),before.assetId);await directoryPath(target);
    portablePaths(before.files.map(file=>file.path));const files:GaussianFile[]=[];let total=0;
    for(const file of before.files){
      const bytes=await bounded(await sourcePath(join(target,'files'),file.path),Math.min(gaussianFileByteLimit(file.path),GAUSSIAN_LIMITS.unpackedBytes-total));
      total+=bytes.length;files.push({path:file.path,bytes});
    }
    const {asset}=await this.prepareFiles(files),previous=before.manifest,current=asset.manifest;
    // Per-person calibration is independent of the source manifest. Preserve
    // its referenced file set; changing the package structure needs reimport.
    if(current.splat!==previous.splat||current.proxy!==previous.proxy||current.preview!==previous.preview)throw new Error('GAUSSIAN_REFERENCE_INVALID');
    return {...asset,assetId:before.assetId};
  }
  private async removeLegacy(target:string,asset:StoredGaussianAsset):Promise<void>{
    for(const name of new Set(asset.files.map(file=>file.hash)))try{
      const path=join(target,name);if((await pathInfo(path))?.isFile())await rm(path);
    }catch{console.warn('GAUSSIAN_LEGACY_CLEANUP_FAILED: '+asset.assetId);}
  }
  private async migrate(asset:StoredGaussianAsset):Promise<void>{
    const target=join(this.root(),asset.assetId);await directoryPath(target);portablePaths(asset.files.map(file=>file.path));
    const originals:GaussianFile[]=[];
    for(const file of asset.files){const bytes=await bounded(join(target,file.hash),gaussianFileByteLimit(file.path));verify(bytes,file);originals.push({path:file.path,bytes});}
    const prepared=await this.prepareFiles(originals);
    if(gaussianContentId(prepared.asset)!==gaussianContentId(asset)||prepared.asset.splatCount!==asset.splatCount||prepared.asset.format!==asset.format)throw new Error('GAUSSIAN_FILE_CORRUPT');
    const temporary=join(target,'.pending-files-'+randomUUID());
    try{
      await mkdir(temporary,{mode:0o700});
      for(const file of originals)await writeFile(await sourcePath(temporary,file.path,true),file.bytes,{flag:'wx',mode:0o600});
      await rename(temporary,join(target,'files'));this.raw.add(asset.assetId);
      await publishContentFile(join(target,'asset.json'),encodeIndex(asset));this.legacyIndex.delete(asset.assetId);
      await this.removeLegacy(target,asset);
    }finally{await rm(temporary,{recursive:true,force:true});}
  }
  private async recoverRaw(id:string):Promise<StoredGaussianAsset|null>{
    if(!this.directory)return null;
    const target=join(this.root(),id),info=await pathInfo(target);if(!info||info.isFile())return null;await directoryPath(target);
    const root=join(target,'files');if(!await pathInfo(root))return null;
    const files:GaussianFile[]=[];let total=0,entries=0;
    const walk=async(relative:string):Promise<void>=>{
      const folder=relative?join(root,...relative.split('/')):root;await directoryPath(folder);
      for(const name of await readdir(folder)){
        if(++entries>GAUSSIAN_LIMITS.files*128)throw new Error('GAUSSIAN_FILE_LIMIT');
        const path=relative?relative+'/'+name:name;safeGaussianPath(path);portablePaths([path]);
        const absolute=join(folder,name),info=await lstat(absolute);
        if(info.isDirectory())await walk(path);
        else{
          if(!info.isFile()||files.length>=GAUSSIAN_LIMITS.files)throw new Error('GAUSSIAN_FILE_REJECTED');
          const bytes=await bounded(absolute,Math.min(gaussianFileByteLimit(path),GAUSSIAN_LIMITS.unpackedBytes-total));total+=bytes.length;
          if(total>GAUSSIAN_LIMITS.unpackedBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');files.push({path,bytes});
        }
      }
    };
    await walk('');return {...(await this.prepareFiles(files)).asset,assetId:id};
  }
  private async assertNoPendingEdit(before:StoredGaussianAsset):Promise<void>{
    if(!this.directory)return;
    const target=join(this.root(),before.assetId);await directoryPath(target);
    // An incomplete edit may fail package validation while a changed source is
    // itself valid. Preserve it too; only demonstrably invalid bytes are repaired.
    for(const file of before.files){
      let bytes:Uint8Array;
      try{
        const path=this.raw.has(before.assetId)?await sourcePath(join(target,'files'),file.path):join(target,file.hash);
        bytes=await bounded(path,gaussianFileByteLimit(file.path));
      }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
      if(bytes.length===file.byteLength&&hash(bytes)===file.hash)continue;
      try{
        if(file.path==='manifest.json')validateGaussianManifest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
        else if(file.path===before.manifest.splat)await inspectGaussianSourceAsync(bytes,file.path);
        else if(file.path===before.manifest.proxy)inspectGltfEntry(bytes,file.path);
        else if(/\.(?:png|jpg|jpeg|webp)$/i.test(file.path))inspectImage(bytes);
        // Unknown auxiliary buffers cannot be distinguished from deliberate edits.
      }catch{continue;}
      throw new Error('GAUSSIAN_OFFLINE_EDIT_PENDING');
    }
  }
  async importZip(bytes:Uint8Array):Promise<StoredGaussianAsset>{return this.importFiles(unpackGaussianZip(bytes));}
  async importRaw(splat:GaussianFile,extras:GaussianFile[]=[],manifest?:unknown):Promise<StoredGaussianAsset>{
    const source=await inspectGaussianSourceAsync(splat.bytes,splat.path);
    const draft=manifest??{...defaultGaussianManifest(splat.path,source),...(extras.find(f=>/\.glb$/i.test(f.path))?{proxy:extras.find(f=>/\.glb$/i.test(f.path))!.path}:{}),...(extras.find(f=>/\.png$/i.test(f.path))?{preview:extras.find(f=>/\.png$/i.test(f.path))!.path}:{})};
    return this.importFiles([{path:'manifest.json',bytes:new TextEncoder().encode(JSON.stringify(draft))},splat,...extras]);
  }
  async importFiles(input:readonly GaussianFile[]):Promise<StoredGaussianAsset>{
    return (await this.importBatch([input]))[0]!;
  }
  /** Admit the entire batch before writing. A backup may repair damaged content,
   * but a local ID accepted with different bytes must be preserved. */
  async importBatch(input:readonly ImportInput<readonly GaussianFile[]>[]):Promise<StoredGaussianAsset[]> {
    if(!input.length)return [];
    if(input.length>GAUSSIAN_LIMITS.storeAssets)throw new Error('GAUSSIAN_STORE_FULL');
    const {order,items}=await prepareImportBatch(input,files=>this.prepareFiles(files),item=>item.asset,asset=>asset.assetId);
    const canonical=new Set(items.keys());
    const existing=new Map((await this.stored(canonical)).map(asset=>[asset.assetId,asset]));
    const recovered=new Map<string,StoredGaussianAsset>();
    for(const id of canonical){
      let saved=await this.asset(id).catch(()=>null);
      // A damaged index is repairable only when raw content can be identified.
      // Do not turn an ambiguous edited directory into permission to overwrite.
      if(!saved){saved=await this.recoverRaw(id);if(saved&&gaussianContentId(saved)!==id)recovered.set(id,saved);}
      if(saved&&gaussianContentId(saved)!==id)existing.set(id,saved);
    }
    const unique=new Map<string,StoredGaussianAsset>(),assigned=new Map<string,string>();
    for(const [contentId,{meta:asset}] of items){
      let localId=contentId;
      for(let attempt=1;existing.has(localId)&&gaussianContentId(existing.get(localId)!)!==contentId;attempt++){
        if(attempt>GAUSSIAN_LIMITS.storeAssets)throw new Error('GAUSSIAN_STORE_FULL');
        localId=hash('entaku-gaussian-local:'+contentId+':'+attempt);
        if(canonical.has(localId)||unique.has(localId))throw new Error('GAUSSIAN_STORE_FULL');
      }
      existing.delete(localId);unique.set(localId,{...asset,assetId:localId});assigned.set(contentId,localId);
    }
    if(existing.size+unique.size>GAUSSIAN_LIMITS.storeAssets||[...existing.values()].reduce((sum,asset)=>sum+asset.byteLength,0)+[...unique.values()].reduce((sum,item)=>sum+item.byteLength,0)>GAUSSIAN_LIMITS.storeBytes)throw new Error('GAUSSIAN_STORE_FULL');
    for(const [id] of unique){const saved=this.assets.get(id);if(saved)await this.assertNoPendingEdit(saved);}
    for(const asset of recovered.values()){
      const target=join(this.root(),asset.assetId);await directoryPath(target);
      for(const file of asset.files)verify(await bounded(await sourcePath(join(target,'files'),file.path),gaussianFileByteLimit(file.path)),file);
      await publishContentFile(join(target,'asset.json'),encodeIndex(asset));this.assets.set(asset.assetId,asset);this.raw.add(asset.assetId);
    }
    for(const [contentId,localId] of assigned){
      const {files}=await items.get(contentId)!.load();
      await this.publish({asset:unique.get(localId)!,files});
    }
    return order.map(id=>structuredClone(unique.get(assigned.get(id)!)!));
  }
  private async prepareFiles(input:readonly GaussianFile[]):Promise<PreparedGaussianAsset>{
    if(!input.length||input.length>GAUSSIAN_LIMITS.files)throw new Error('GAUSSIAN_FILE_LIMIT');
    const files=new Map<string,Uint8Array>();let total=0;
    for(const item of input){if(!(item.bytes instanceof Uint8Array))throw new Error('GAUSSIAN_FILE_REJECTED');const path=safeGaussianPath(item.path);if(files.has(path))throw new Error('GAUSSIAN_DUPLICATE_PATH');if(!mime(path))throw new Error('GAUSSIAN_FILE_FORMAT_REJECTED');
      validateGaussianFileSize(path,item.bytes.length);total+=item.bytes.length;
      if(total>GAUSSIAN_LIMITS.unpackedBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');files.set(path,item.bytes);}
    portablePaths([...files.keys()]);
    const rawManifest=files.get('manifest.json');if(!rawManifest)throw new Error('GAUSSIAN_MANIFEST_MISSING');
    let manifest:GaussianAvatarManifest;try{manifest=validateGaussianManifest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(rawManifest)));}catch(e){throw e instanceof Error&&e.message.startsWith('GAUSSIAN_')?e:new Error('GAUSSIAN_MANIFEST_INVALID');}
    const source=files.get(manifest.splat);if(!source)throw new Error('GAUSSIAN_REFERENCE_MISSING');const info=await inspectGaussianSourceAsync(source,manifest.splat);
    const referenced=new Set(['manifest.json',manifest.splat]);
    if(manifest.proxy){const proxy=files.get(manifest.proxy);if(!proxy)throw new Error('GAUSSIAN_REFERENCE_MISSING');referenced.add(manifest.proxy);
      let doc;try{doc=inspectGltfEntry(proxy,manifest.proxy);}catch{throw new Error('GAUSSIAN_PROXY_INVALID');}
      for(const path of doc.externalPaths){if(!files.has(path))throw new Error('GAUSSIAN_REFERENCE_MISSING');referenced.add(path);}}
    if(manifest.preview){const preview=files.get(manifest.preview);if(!preview)throw new Error('GAUSSIAN_REFERENCE_MISSING');try{if(inspectImage(preview).mime!=='image/png')throw new Error();}catch{throw new Error('GAUSSIAN_PREVIEW_INVALID');}referenced.add(manifest.preview);}
    if([...files.keys()].some(p=>!referenced.has(p)))throw new Error('GAUSSIAN_UNREFERENCED_FILE');
    // Keep the validated source JSON byte-for-byte. The parsed manifest is used
    // for rendering; formatting and original filenames belong to the source.
    const metadata=[...files].map(([path,bytes])=>({path,hash:hash(bytes),byteLength:bytes.length,mime:mime(path)!})).sort(compare);
    const assetId=gaussianContentId({manifest,files:metadata});total=metadata.reduce((s,f)=>s+f.byteLength,0);
    const asset:StoredGaussianAsset={schemaVersion:1,assetId,manifest,files:metadata,byteLength:total,splatCount:info.splatCount,format:info.format};
    return {asset,files};
  }
  private async publish({asset,files}:PreparedGaussianAsset):Promise<void>{
    const {assetId,files:metadata}=asset;
    if(this.directory){
      await this.ensureRoot();const root=this.root(),target=join(root,assetId),info=await pathInfo(target);
      if(!info){
        const temporary=join(root,'.pending-'+randomUUID());
        try{
          await mkdir(temporary,{mode:0o700});await this.writeRaw(join(temporary,'files'),asset,files,false);
          await writeFile(join(temporary,'asset.json'),encodeIndex(asset),{flag:'wx',mode:0o600});await rename(temporary,target);
        }finally{await rm(temporary,{recursive:true,force:true});}
      }else{
        await directoryPath(target);const raw=join(target,'files');
        if(await pathInfo(raw))await this.writeRaw(raw,asset,files,true);
        else{
          const temporary=join(target,'.pending-files-'+randomUUID());
          try{await this.writeRaw(temporary,asset,files,false);await rename(temporary,raw);}finally{await rm(temporary,{recursive:true,force:true});}
        }
        await publishContentFile(join(target,'asset.json'),encodeIndex(asset));
        if(this.legacyIndex.has(assetId))await this.removeLegacy(target,this.assets.get(assetId)??asset);
      }
      this.raw.add(assetId);this.legacyIndex.delete(assetId);
    }
    else for(const f of metadata)this.data.set(`${assetId}/${f.hash}`,files.get(f.path)!.slice());
    this.assets.set(assetId,asset);
  }
  private async writeRaw(root:string,asset:StoredGaussianAsset,files:ReadonlyMap<string,Uint8Array>,repair:boolean):Promise<void>{
    await directoryPath(root,true);
    for(const file of asset.files){
      const destination=await sourcePath(root,file.path,true),bytes=files.get(file.path)!;
      const previous=await pathInfo(destination);if(previous&&!previous.isFile())throw new Error('GAUSSIAN_FILE_REJECTED');
      if(repair)await publishContentFile(destination,bytes);else await writeFile(destination,bytes,{flag:'wx',mode:0o600});
    }
  }
  async list():Promise<StoredGaussianAsset[]>{return this.stored();}
  private async stored(except?:ReadonlySet<string>):Promise<StoredGaussianAsset[]>{
    if(this.directory){await this.ensureRoot();const names=(await readdir(this.root())).filter(validId);if(names.length>GAUSSIAN_LIMITS.storeAssets)throw new Error('GAUSSIAN_STORE_FULL');for(const name of names)if(!except?.has(name))await this.asset(name);}
    return structuredClone([...this.assets.values()].filter(asset=>!except?.has(asset.assetId)));
  }
  async asset(id:string):Promise<StoredGaussianAsset>{
    if(!validId(id))throw new Error('GAUSSIAN_ASSET_NOT_FOUND');const cached=this.assets.get(id);if(cached)return structuredClone(cached);if(!this.directory)throw new Error('GAUSSIAN_ASSET_NOT_FOUND');
    try{
      const root=this.root(),target=join(root,id);await directoryPath(this.directory);await directoryPath(join(this.directory,'assets'));await directoryPath(root);await directoryPath(target);
      const a:DiskGaussianAsset=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bounded(join(target,'asset.json'),256*1024)));a.manifest=validateGaussianManifest(a.manifest);
      if(a.schemaVersion!==1||a.assetId!==id||!Array.isArray(a.files)||a.files.length<2||a.files.length>GAUSSIAN_LIMITS.files||!['spz','ply'].includes(a.format)||!Number.isSafeInteger(a.splatCount)||a.splatCount<1||a.splatCount>GAUSSIAN_LIMITS.splats)throw new Error();
      if(a.files.some(f=>safeGaussianPath(f.path)!==f.path||!validId(f.hash)||!Number.isSafeInteger(f.byteLength)||f.byteLength<0||f.byteLength>gaussianFileByteLimit(f.path)||mime(f.path)!==f.mime)||new Set(a.files.map(f=>f.path)).size!==a.files.length)throw new Error();
      if(a.byteLength!==a.files.reduce((s,f)=>s+f.byteLength,0)||a.byteLength>GAUSSIAN_LIMITS.unpackedBytes)throw new Error();
      for(const p of ['manifest.json',a.manifest.splat,a.manifest.proxy,a.manifest.preview].filter(p=>p!==undefined))if(!a.files.some(f=>f.path===p))throw new Error();
      const digest=gaussianContentId(a);
      if(a.layout==='raw-v1'){
        if(a.contentId!==digest)throw new Error();portablePaths(a.files.map(file=>file.path));this.raw.add(id);
      }else{
        if(a.layout!==undefined||a.contentId!==undefined||digest!==id)throw new Error();this.legacyIndex.add(id);
        if(await pathInfo(join(target,'files'))){portablePaths(a.files.map(file=>file.path));this.raw.add(id);}
      }
      const clean:StoredGaussianAsset={schemaVersion:1,assetId:id,manifest:a.manifest,files:a.files,byteLength:a.byteLength,splatCount:a.splatCount,format:a.format};
      this.assets.set(id,clean);return structuredClone(clean);
    }catch{throw new Error('GAUSSIAN_ASSET_NOT_FOUND');}
  }
  async file(id:string,path:string):Promise<{bytes:Uint8Array;mime:string}>{
    const a=await this.asset(id),f=a.files.find(f=>f.path===path);if(!f)throw new Error('GAUSSIAN_FILE_NOT_FOUND');
    let bytes:Uint8Array|undefined;
    if(this.directory){
      const target=join(this.root(),id);await directoryPath(this.directory);await directoryPath(join(this.directory,'assets'));await directoryPath(this.root());await directoryPath(target);
      const path=this.raw.has(id)?await sourcePath(join(target,'files'),f.path):join(target,f.hash);bytes=await bounded(path,gaussianFileByteLimit(f.path));
    }else bytes=this.data.get(`${id}/${f.hash}`);
    if(!bytes)throw new Error('GAUSSIAN_FILE_CORRUPT');verify(bytes,f);return {bytes:this.directory?bytes:bytes.slice(),mime:f.mime};
  }
  async validateProfileAssets(profile:GaussianAvatarProfile):Promise<void>{
    const asset=await this.asset(profile.assetId),m=profile.manifest;
    if(m.splat!==asset.manifest.splat||m.proxy!==asset.manifest.proxy||m.preview!==asset.manifest.preview)throw new Error('GAUSSIAN_REFERENCE_INVALID');
    for(const file of asset.files)await this.file(asset.assetId,file.path);
  }
  async exportZip(id:string,override?:unknown):Promise<Uint8Array>{
    const a=await this.asset(id),manifest=override===undefined?a.manifest:validateGaussianManifest(override);
    if(manifest.splat!==a.manifest.splat||manifest.proxy!==a.manifest.proxy||manifest.preview!==a.manifest.preview)throw new Error('GAUSSIAN_REFERENCE_INVALID');
    const files:Record<string,Uint8Array>={};for(const f of a.files)files[f.path]=(await this.file(id,f.path)).bytes;
    if(override!==undefined)files['manifest.json']=new TextEncoder().encode(JSON.stringify(manifest,null,2));const output=zipSync(files,{level:1});if(output.length>GAUSSIAN_LIMITS.archiveBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');return output;
  }
}
