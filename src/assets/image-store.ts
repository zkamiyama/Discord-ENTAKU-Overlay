import {prepareImportBatch,type ImportInput} from './import-batch.ts';
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,lstat,readdir,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {inspectImage,MAX_IMAGE_BYTES,type ImageInfo} from './image.ts';
import {inspectImageSilhouette} from './image-silhouette.ts';
import {publishContentFile} from './content-files.ts';
import {checkedDirectory,pathInfo,validateRawPaths} from '../studio/raw-files.ts';

export const IMAGE_STORE_BYTES=512*1024*1024;
export interface StoredImage extends ImageInfo {
  assetId:string;byteLength:number;contentHash:string;filename:string;originalFilename:boolean;
}
export interface ImageImport {bytes:Uint8Array;filename?:string;originalFilename?:boolean}
interface ImageIndex {
  schemaVersion:1;layout:'raw-v1';assetId:string;byteLength:number;
  contentHash:string;filename:string;originalFilename:boolean;
}
interface PreparedImage {index:ImageIndex;bytes:Uint8Array;info:ImageInfo}
interface Occupancy {size:number;index?:ImageIndex;files?:Map<string,number>;legacySize?:number}
const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const fail=(code='ASSET_FILE_REJECTED'):never=>{throw new Error(code);};
const encode=(index:ImageIndex)=>new TextEncoder().encode(JSON.stringify(index));
const fallback=(mime:ImageInfo['mime'])=>mime==='image/jpeg'?'image.jpg':mime==='image/webp'?'image.webp':'image.png';
/** A name is part of a named asset's portable identity. Older images have no
 * recorded name and retain their original content ID without guessing a name. */
export function imageContentId(image:Pick<StoredImage,'contentHash'|'filename'|'originalFilename'>):string {
  return image.originalFilename?hash(JSON.stringify({contentHash:image.contentHash,filename:image.filename})):image.contentHash;
}
export function validateImageFilename(value:unknown):string {
  if(typeof value!=='string'||value.includes('/'))return fail('ASSET_FILENAME_REJECTED');
  try{validateRawPaths([value]);}catch{return fail('ASSET_FILENAME_REJECTED');}
  return value;
}
function filenameFor(info:ImageInfo,filename:unknown,original:boolean):string {
  const name=filename===undefined?fallback(info.mime):validateImageFilename(filename);
  if(!original&&name!==fallback(info.mime))return fail('ASSET_FILENAME_REJECTED');
  const extensions=info.mime==='image/jpeg'?['jpg','jpeg']:info.mime==='image/png'?['png']:['webp'];
  if(!extensions.includes(name.split('.').at(-1)!.toLowerCase()))return fail('ASSET_FILENAME_REJECTED');
  return name;
}
async function directory(path:string,create=false):Promise<void>{
  try{await checkedDirectory(path,create);}catch{return fail();}
}
/** Read through one verified file handle, with a bound independent of metadata.
 * O_NOFOLLOW and the handle identity prevent a replaced final symlink from
 * turning an asset read into a read of an unrelated file. */
async function bounded(path:string,maximum:number):Promise<Uint8Array>{
  const before=await lstat(path);
  if(!before.isFile()||before.size>maximum)return fail();
  const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size!==before.size||stat.dev!==before.dev||stat.ino!==before.ino)return fail();
    const bytes=new Uint8Array(Math.min(maximum+1,stat.size+1));let length=0;
    while(length<bytes.length){const read=await handle.read(bytes,length,bytes.length-length,null);if(!read.bytesRead)break;length+=read.bytesRead;}
    if(length!==stat.size||length>maximum)return fail();return bytes.subarray(0,length);
  }finally{await handle.close();}
}

/** Editable disk images have stable local IDs. Only initialize accepts valid
 * offline edits; get pins reads to the last committed content hash. */
export class EditableImageStore {
  private indexes=new Map<string,ImageIndex>();
  private memory=new Map<string,Uint8Array>();
  private decoded=new Map<string,ImageInfo>();
  private pendingDecoded=new Map<string,Promise<ImageInfo>>();
  private inspection:Promise<unknown>=Promise.resolve();
  private writes:Promise<unknown>=Promise.resolve();
  private initialization:Promise<void>|null=null;
  constructor(private dataDirectory:string|null){}
  private root():string{return join(this.dataDirectory!,'assets','images');}
  private legacyRoot():string{return join(this.dataDirectory!,'assets','avatars');}
  private async roots():Promise<void>{
    if(!this.dataDirectory)return;
    await mkdir(this.dataDirectory,{recursive:true,mode:0o700});await directory(this.dataDirectory);
    const assets=join(this.dataDirectory,'assets');await directory(assets,true);
    await directory(this.root(),true);await directory(this.legacyRoot(),true);
  }
  private serial<T>(operation:()=>Promise<T>):Promise<T>{
    const result=this.writes.then(operation);this.writes=result.catch(()=>{});return result;
  }
  initialize():Promise<void>{
    return this.initialization??=this.serial(()=>this.initializeDisk());
  }
  private async initializeDisk():Promise<void>{
    if(!this.dataDirectory)return;await this.roots();
    const ids=new Set([...(await readdir(this.root())).filter(validId),...(await readdir(this.legacyRoot())).filter(validId)]);
    if(ids.size>256){console.warn('ASSET_STORE_FULL: image edits not accepted');return;}
    let total=0,unknown=false;const changes:PreparedImage[]=[];
    for(const id of ids){
      try{
        const index=await this.loadIndex(id);total+=index.byteLength;
        const bytes=await this.readRaw(index),contentHash=hash(bytes);
        if(contentHash!==index.contentHash||bytes.length!==index.byteLength){
          const info=await this.inspect(bytes,contentHash);filenameFor(info,index.filename,index.originalFilename);
          changes.push({index:{...index,contentHash,byteLength:bytes.length},bytes,info});
        }
      }catch(error){
        // Retain the prior index and raw file for repair; one bad asset does not
        // prevent other valid assets or the rest of ENTAKU from starting.
        console.warn('ASSET_OFFLINE_EDIT_REJECTED: '+id,error instanceof Error?error.message:'ASSET_FILE_REJECTED');
        if(!this.indexes.has(id))unknown=true;
      }
    }
    if(unknown&&changes.length){console.warn('ASSET_STORE_FULL: image edits not accepted');return;}
    if(changes.length){
      try{
        const occupied=await this.occupancy();
        // Charge retained files as well as each previously accepted source.
        // The deltas below then admit shrinking edits before growing edits.
        total=[...occupied.values()].reduce((sum,item)=>sum+item.size-(item.index?item.files?.get(item.index.filename)??0:0)+(item.index?.byteLength??0),0);
      }catch{console.warn('ASSET_STORE_FULL: image edits not accepted');return;}
    }
    changes.sort((a,b)=>(a.index.byteLength-this.indexes.get(a.index.assetId)!.byteLength)-(b.index.byteLength-this.indexes.get(b.index.assetId)!.byteLength));
    for(const item of changes){
      const previous=this.indexes.get(item.index.assetId)!,delta=item.index.byteLength-previous.byteLength;
      if(delta>0&&total+delta>IMAGE_STORE_BYTES){console.warn('ASSET_STORE_FULL: '+item.index.assetId);continue;}
      try{
        // Check again before committing an edit examined earlier in this scan.
        const bytes=await this.readRaw(item.index);if(hash(bytes)!==item.index.contentHash)return fail();
        await publishContentFile(join(this.root(),item.index.assetId,'image.json'),encode(item.index));
        this.indexes.set(item.index.assetId,item.index);total+=delta;
      }catch{console.warn('ASSET_OFFLINE_EDIT_REJECTED: '+item.index.assetId);}
    }
  }
  private inspect(bytes:Uint8Array,digest:string):Promise<ImageInfo>{
    const cached=this.decoded.get(digest);if(cached)return Promise.resolve(structuredClone(cached));
    const pending=this.pendingDecoded.get(digest);if(pending)return pending.then(info=>structuredClone(info));
    const result=this.inspection.then(async()=>{
      const info=await inspectImageSilhouette(bytes);
      if(this.decoded.size>=256)this.decoded.delete(this.decoded.keys().next().value!);
      this.decoded.set(digest,info);return info;
    }).finally(()=>this.pendingDecoded.delete(digest));
    this.pendingDecoded.set(digest,result);this.inspection=result.catch(()=>{});return result.then(info=>structuredClone(info));
  }
  private async prepare(input:ImageImport):Promise<PreparedImage>{
    if(!(input.bytes instanceof Uint8Array))return fail('INVALID_IMAGE');
    inspectImage(input.bytes);
    const bytes=new Uint8Array(input.bytes),contentHash=hash(bytes),info=await this.inspect(bytes,contentHash);
    if(input.originalFilename!==undefined&&typeof input.originalFilename!=='boolean')return fail('ASSET_FILENAME_REJECTED');
    const originalFilename=input.originalFilename??input.filename!==undefined;
    if(originalFilename&&input.filename===undefined)return fail('ASSET_FILENAME_REJECTED');
    const filename=filenameFor(info,input.filename,originalFilename);
    const identity={contentHash,filename,originalFilename},assetId=imageContentId(identity);
    return {index:{schemaVersion:1,layout:'raw-v1',assetId,byteLength:bytes.length,...identity},bytes,info};
  }
  async importImages(input:readonly ImportInput<ImageImport>[]):Promise<StoredImage[]>{
    return this.serial(async()=>{
      if(input.length>256)return fail('ASSET_STORE_FULL');if(!input.length)return [];
      const {order,items}=await prepareImportBatch(input,image=>this.prepare(image),({info,index})=>({info,index}),item=>item.index.assetId);
      const existing=await this.occupancy(),unique=new Map<string,Omit<PreparedImage,'bytes'>>(),assigned=new Map<string,string>();
      let retainedBytes=0;
      for(const [canonical,{meta:item}] of items){
        let id=canonical;
        for(let attempt=0;existing.has(id);attempt++){
          if(attempt>256)return fail('ASSET_STORE_FULL');
          const saved=existing.get(id)!;
          const sameIdentity=!saved.index||imageContentId(saved.index)===canonical;
          if(sameIdentity&&(!this.dataDirectory||await this.repairable(id,item)))break;
          id=hash('entaku-image-local:'+canonical+':'+(attempt+1));
          if(items.has(id)||unique.has(id))return fail('ASSET_STORE_FULL');
        }
        const previous=existing.get(id);
        if(this.dataDirectory&&previous){
          // Publication replaces just this source path. Editor backups and
          // unknown files survive, so they must not become fictitious free space.
          retainedBytes+=previous.size-(previous.files?.get(item.index.filename)??0);
          if(previous.legacySize){
            const legacy=await bounded(join(this.legacyRoot(),id),MAX_IMAGE_BYTES).catch(()=>null);
            if(legacy&&hash(legacy)===item.index.contentHash)retainedBytes-=previous.legacySize;
          }
        }
        existing.delete(id);unique.set(id,{...item,index:{...item.index,assetId:id}});assigned.set(canonical,id);
      }
      const limit=this.dataDirectory?IMAGE_STORE_BYTES:128*1024*1024;
      if(existing.size+unique.size>256||retainedBytes+[...existing.values()].reduce((sum,item)=>sum+item.size,0)+[...unique.values()].reduce((sum,item)=>sum+item.index.byteLength,0)>limit)return fail('ASSET_STORE_FULL');
      for(const [contentId,localId] of assigned){
        const {bytes}=await items.get(contentId)!.load();
        await this.publish({...unique.get(localId)!,bytes});
      }
      return order.map(id=>{const saved=unique.get(assigned.get(id)!)!;return {...saved.info,...this.publicIndex(saved.index)};});
    });
  }
  private publicIndex(index:ImageIndex):Omit<StoredImage,keyof ImageInfo>{
    const {assetId,byteLength,contentHash,filename,originalFilename}=index;return {assetId,byteLength,contentHash,filename,originalFilename};
  }
  private async occupancy():Promise<Map<string,Occupancy>>{
    if(!this.dataDirectory)return new Map([...this.indexes].map(([id,index])=>[id,{index,size:index.byteLength}]));
    await this.roots();
    const ids=new Set([...(await readdir(this.root())).filter(validId),...(await readdir(this.legacyRoot())).filter(validId)]);
    if(ids.size>256)return fail('ASSET_STORE_FULL');
    const result=new Map<string,Occupancy>();
    for(const id of ids){
      const target=join(this.root(),id),present=await pathInfo(target),legacy=await pathInfo(join(this.legacyRoot(),id));
      if(legacy&&!legacy.isFile())return fail();
      let index:ImageIndex|undefined;const files=new Map<string,number>();let size=legacy?.size??0;
      if(present){
        await directory(target);
        try{index=await this.loadIndex(id,false);}catch{/* Quota counts unknown files too. */}
      }
      const root=join(target,'files');
      if(present&&await pathInfo(root)){
        await directory(root);const names=await readdir(root);if(names.length>256)return fail('ASSET_STORE_FULL');
        for(const name of names){const stat=await lstat(join(root,name));if(!stat.isFile())return fail();size+=stat.size;files.set(name,stat.size);}
      }
      result.set(id,{size,files,...(legacy?{legacySize:legacy.size}:{}),...(index?{index}:{})});
    }
    return result;
  }
  /** A damaged index may be repaired, but never overwrite a valid image whose
   * ownership cannot be established from that index. */
  private async repairable(id:string,incoming:Pick<PreparedImage,'index'>):Promise<boolean>{
    if(!this.dataDirectory)return false;
    const target=join(this.root(),id);
    if(!await pathInfo(target)){
      const legacy=await bounded(join(this.legacyRoot(),id),MAX_IMAGE_BYTES).catch(()=>null);
      if(!legacy)return true;
      try{inspectImage(legacy);return hash(legacy)===incoming.index.contentHash;}catch{return true;}
    }
    await directory(target);const raw=join(target,'files');if(!await pathInfo(raw))return true;
    await directory(raw);
    for(const name of await readdir(raw)){
      const bytes=await bounded(join(raw,name),MAX_IMAGE_BYTES).catch(()=>null);
      if(!bytes)continue;
      try{inspectImage(bytes);}catch{continue;}
      if(name!==incoming.index.filename||hash(bytes)!==incoming.index.contentHash)return false;
    }
    return true;
  }
  private async publish(item:PreparedImage):Promise<void>{
    const {index,bytes}=item;
    if(!this.dataDirectory){this.memory.set(index.assetId,bytes.slice());this.indexes.set(index.assetId,index);return;}
    await this.roots();const target=join(this.root(),index.assetId);
    if(!await pathInfo(target)){
      const temporary=join(this.root(),'.pending-'+randomUUID());
      try{
        await mkdir(temporary,{mode:0o700});await directory(join(temporary,'files'),true);
        await writeFile(join(temporary,'files',index.filename),bytes,{flag:'wx',mode:0o600});
        await writeFile(join(temporary,'image.json'),encode(index),{flag:'wx',mode:0o600});
        await rename(temporary,target);
      }finally{await rm(temporary,{recursive:true,force:true}).catch(()=>{});}
    }else{
      await directory(target);const raw=join(target,'files');await directory(raw,true);
      // A person can save an edit after admission was checked. Check again
      // immediately before repair, rather than trusting the cached index.
      if(!await this.repairable(index.assetId,item))return fail();
      const destination=join(raw,index.filename),stat=await pathInfo(destination);
      if(stat&&!stat.isFile())return fail();
      await publishContentFile(destination,bytes);
      await publishContentFile(join(target,'image.json'),encode(index));
    }
    this.indexes.set(index.assetId,index);
    await this.cleanupLegacy(index);
  }
  private async cleanupLegacy(index:ImageIndex):Promise<void>{
    // This is intentionally after complete publication and byte verification.
    // Failure retains a harmless recovery source and never reverts the raw index.
    const path=join(this.legacyRoot(),index.assetId);
    try{
      if(!await pathInfo(path))return;
      const source=await bounded(path,MAX_IMAGE_BYTES),raw=await this.readRaw(index);
      if(hash(source)===index.contentHash&&hash(raw)===index.contentHash)await rm(path);
    }catch{console.warn('ASSET_LEGACY_CLEANUP_FAILED: '+index.assetId);}
  }
  /** Resume only an unambiguous legacy restoration. A retained old source is
   * never authority to replace an editor's changed or unrecognized raw file. */
  private async recoverLegacyIndex(id:string):Promise<ImageIndex>{
    const bytes=await bounded(join(this.legacyRoot(),id),MAX_IMAGE_BYTES).catch(()=>null);
    if(!bytes||hash(bytes)!==id)return fail('ASSET_NOT_FOUND');
    const item=await this.prepare({bytes}),target=join(this.root(),id),index=await pathInfo(join(target,'image.json'));
    if(index&&!index.isFile())return fail();
    const raw=join(target,'files');
    if(await pathInfo(raw)){
      await directory(raw);
      for(const name of await readdir(raw)){
        if(name!==item.index.filename)return fail('ASSET_LEGACY_RECOVERY_AMBIGUOUS');
        const source=await bounded(join(raw,name),MAX_IMAGE_BYTES).catch(()=>null);
        if(!source||source.length!==bytes.length||hash(source)!==id)return fail('ASSET_LEGACY_RECOVERY_AMBIGUOUS');
      }
    }
    await this.publish(item);return item.index;
  }
  private async loadIndex(id:string,recover=true):Promise<ImageIndex>{
    const cached=this.indexes.get(id);if(cached)return cached;
    if(!this.dataDirectory)return fail('ASSET_NOT_FOUND');
    await this.roots();const target=join(this.root(),id);
    if(!await pathInfo(target)){
      const bytes=await bounded(join(this.legacyRoot(),id),MAX_IMAGE_BYTES);
      if(hash(bytes)!==id)return fail('ASSET_NOT_FOUND');
      const item=await this.prepare({bytes});await this.publish(item);return item.index;
    }
    await directory(target);
    try{
      const raw:ImageIndex=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bounded(join(target,'image.json'),16*1024)));
      if(!raw||raw.schemaVersion!==1||raw.layout!=='raw-v1'||raw.assetId!==id||!validId(raw.contentHash)||
        !Number.isSafeInteger(raw.byteLength)||raw.byteLength<1||raw.byteLength>MAX_IMAGE_BYTES||typeof raw.originalFilename!=='boolean')return fail('ASSET_NOT_FOUND');
      validateImageFilename(raw.filename);
      const index:ImageIndex={schemaVersion:1,layout:'raw-v1',assetId:id,byteLength:raw.byteLength,contentHash:raw.contentHash,filename:raw.filename,originalFilename:raw.originalFilename};
      this.indexes.set(id,index);return index;
    }catch{
      if(recover)return this.recoverLegacyIndex(id);
      return fail('ASSET_NOT_FOUND');
    }
  }
  private async readRaw(index:ImageIndex):Promise<Uint8Array>{
    if(!this.dataDirectory){const bytes=this.memory.get(index.assetId);if(!bytes)return fail('ASSET_NOT_FOUND');return bytes.slice();}
    await directory(this.dataDirectory);await directory(join(this.dataDirectory,'assets'));await directory(this.root());
    const target=join(this.root(),index.assetId);await directory(target);await directory(join(target,'files'));
    return bounded(join(target,'files',index.filename),MAX_IMAGE_BYTES);
  }
  async get(id:string):Promise<{info:StoredImage;bytes:Uint8Array}>{
    if(!validId(id))return fail('ASSET_NOT_FOUND');
    const index=await this.loadIndex(id),bytes=await this.readRaw(index);
    if(bytes.length!==index.byteLength||hash(bytes)!==index.contentHash)return fail('ASSET_NOT_FOUND');
    const info=await this.inspect(bytes,index.contentHash);filenameFor(info,index.filename,index.originalFilename);
    return {info:{...info,...this.publicIndex(index)},bytes};
  }
}
