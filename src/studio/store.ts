import {prepareImportBatch,type ImportInput} from '../assets/import-batch.ts';
import { createHash, randomUUID } from 'node:crypto';
import {constants} from 'node:fs';
import { mkdir, open, writeFile, rename, rm, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {selectStudioEntry} from './archive.ts';
export {unpackStudioZip,selectStudioEntry} from './archive.ts';
import { inspectGltfEntry } from './gltf.ts';
import { MAX_GLB_BYTES, MAX_STUDIO_UNPACKED_BYTES, MAX_STUDIO_STORE_BYTES, safeStudioPath, validateStudioScene, type StudioScene } from './manifest.ts';
import {publishContentFile} from '../assets/content-files.ts';
import {checkedDirectory,pathInfo,rawFilePath,validateRawPaths} from './raw-files.ts';

export interface StudioFile { path: string; bytes: Uint8Array }
export interface BundleFile { path: string; hash: string; byteLength: number; mime: string }
export interface StudioBundle { schemaVersion: 1; bundleId: string; entry: string; files: BundleFile[]; byteLength: number }
interface PreparedBundle {bundle:StudioBundle;files:Map<string,Uint8Array>}
type DiskBundle=StudioBundle&{layout?:'raw-v1';contentId?:string};
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const validId = (value: string) => /^[a-f0-9]{64}$/.test(value);
const mime = (path: string) => ({ png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',avif:'image/avif',ktx2:'image/ktx2',gltf:'model/gltf+json',glb:'model/gltf-binary' }[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream');
export const studioContentId=(bundle:Pick<StudioBundle,'entry'|'files'>)=>hash(JSON.stringify({entry:bundle.entry,files:bundle.files}));
const encodeIndex=(bundle:StudioBundle)=>new TextEncoder().encode(JSON.stringify({...bundle,layout:'raw-v1',contentId:studioContentId(bundle)}));
const metadata=(path:string,bytes:Uint8Array):BundleFile=>({path,hash:hash(bytes),byteLength:bytes.byteLength,mime:mime(path)});
async function bounded(path: string, maximum: number): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > maximum) throw new Error('STUDIO_FILE_REJECTED');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try{
    const current=await file.stat();
    if(!current.isFile()||current.size!==info.size||current.dev!==info.dev||current.ino!==info.ino)throw new Error('STUDIO_FILE_REJECTED');
    const bytes=Buffer.alloc(Math.min(maximum+1,current.size+1));let size=0;
    while(size<bytes.length){const read=await file.read(bytes,size,bytes.length-size,null);if(!read.bytesRead)break;size+=read.bytesRead;}
    if(size!==current.size||size>maximum)throw new Error('STUDIO_FILE_REJECTED');return bytes.subarray(0,size);
  }finally{await file.close();}
}
function verify(bytes:Uint8Array,f:BundleFile):void {
  if(bytes.byteLength!==f.byteLength||hash(bytes)!==f.hash)throw new Error('STUDIO_FILE_CORRUPT');
}
function checkDependencies(entry:string,bytes:Uint8Array,paths:ReadonlySet<string>):void{
  for(const path of inspectGltfEntry(bytes,entry).externalPaths)if(!paths.has(path))throw new Error('STUDIO_DEPENDENCY_MISSING');
}

/** Local IDs keep assignments stable; bytes are pinned for the running server.
 * Offline edits are accepted only at initialization, after bounded validation. */
export class StudioStore {
  private bundles = new Map<string,StudioBundle>();
  private data = new Map<string,Uint8Array>();
  private raw=new Set<string>();
  private legacyIndex=new Set<string>();
  constructor(private directory: string | null = null) {}
  private root():string {return join(this.directory!,'assets','studios');}
  private async ensureRoot():Promise<void>{
    await mkdir(this.directory!,{recursive:true,mode:0o700});await checkedDirectory(this.directory!);
    await checkedDirectory(join(this.directory!,'assets'),true);await checkedDirectory(this.root(),true);
  }
  async initialize(): Promise<void> {
    if(!this.directory)return;
    await this.ensureRoot();
    const names=(await readdir(this.root())).filter(validId);
    if(names.length>32){console.warn('STUDIO_STORE_FULL: offline edits not accepted');return;}
    let total=0,unknown=false;
    const updates:StudioBundle[]=[];
    for(const id of names){
      let before:StudioBundle;
      try{before=await this.bundle(id);total+=before.byteLength;}
      catch{unknown=true;console.warn('STUDIO_BUNDLE_NOT_FOUND: '+id);continue;}
      try{
        if(!this.raw.has(id)){
          await this.migrate(before);
          continue;
        }
        const after=await this.scanRaw(before);
        if(studioContentId(after)!==studioContentId(before)||this.legacyIndex.has(id))updates.push(after);
      }catch(error){
        // Keep the prior index and never substitute unverified bytes. One bad
        // asset must not prevent the local server from starting.
        console.warn('STUDIO_OFFLINE_EDIT_REJECTED: '+id, error instanceof Error&&/^STUDIO_[A-Z_]+$/.test(error.message)?error.message:'STUDIO_FILE_REJECTED');
      }
    }
    if(unknown){
      if(updates.length)console.warn('STUDIO_STORE_FULL: offline edits not accepted');
      return;
    }
    // Publish shrinking indexes before growing ones, and only account for a
    // shrink after its index is durable. A failed write cannot free quota.
    const delta=(bundle:StudioBundle)=>bundle.byteLength-this.bundles.get(bundle.bundleId)!.byteLength;
    updates.sort((a,b)=>delta(a)-delta(b));
    for(const bundle of updates){
      const old=this.bundles.get(bundle.bundleId)!,change=delta(bundle);
      if(change>0&&total+change>MAX_STUDIO_STORE_BYTES){console.warn('STUDIO_STORE_FULL: '+bundle.bundleId);continue;}
      try{
        const target=join(this.root(),bundle.bundleId);await checkedDirectory(target);
        await publishContentFile(join(target,'bundle.json'),encodeIndex(bundle));
        this.bundles.set(bundle.bundleId,bundle);total+=change;
        if(this.legacyIndex.delete(bundle.bundleId)&&studioContentId(old)===studioContentId(bundle))await this.removeLegacy(target,old);
      }catch{console.warn('STUDIO_OFFLINE_EDIT_REJECTED: '+bundle.bundleId);}
    }
  }
  private async scanRaw(before:StudioBundle):Promise<StudioBundle>{
    const target=join(this.root(),before.bundleId);await checkedDirectory(target);
    const root=join(target,'files'),paths=new Set(before.files.map(f=>f.path));
    validateRawPaths([...paths]);
    let total=0;const files:BundleFile[]=[];
    for(const f of before.files){
      const bytes=await bounded(await rawFilePath(root,f.path),MAX_GLB_BYTES);
      total+=bytes.length;if(total>MAX_STUDIO_UNPACKED_BYTES)throw new Error('STUDIO_ARCHIVE_TOO_LARGE');
      if(f.path===before.entry)checkDependencies(before.entry,bytes,paths);
      files.push(metadata(f.path,bytes));
    }
    return {...before,files,byteLength:total};
  }
  private async removeLegacy(target:string,bundle:StudioBundle):Promise<void>{
    // Cleanup is after successful publication. A locked legacy blob is harmless
    // and can be retained for manual cleanup without invalidating the new store.
    for(const name of new Set(bundle.files.map(f=>f.hash))){
      try{
        const file=join(target,name);
        if((await pathInfo(file))?.isFile())await rm(file);
      }catch{console.warn('STUDIO_LEGACY_CLEANUP_FAILED: '+bundle.bundleId);}
    }
  }
  private async migrate(bundle:StudioBundle):Promise<void>{
    const target=join(this.root(),bundle.bundleId);await checkedDirectory(target);
    validateRawPaths(bundle.files.map(f=>f.path));
    const temporary=join(target,'.pending-files-'+randomUUID());
    try{
      await mkdir(temporary,{mode:0o700});
      for(const f of bundle.files){
        const bytes=await bounded(join(target,f.hash),MAX_GLB_BYTES);verify(bytes,f);
        await writeFile(await rawFilePath(temporary,f.path,true),bytes,{flag:'wx',mode:0o600});
      }
      await rename(temporary,join(target,'files'));
      // Raw directory is complete before the index is committed. An interruption
      // between these operations is recoverable using the unchanged legacy index.
      this.raw.add(bundle.bundleId);
      await publishContentFile(join(target,'bundle.json'),encodeIndex(bundle));
      this.legacyIndex.delete(bundle.bundleId);
      await this.removeLegacy(target,bundle);
    }finally{await rm(temporary,{recursive:true,force:true});}
  }
  async importFiles(input: readonly StudioFile[], requested?: string): Promise<StudioBundle> {
    return (await this.importBatch([{files:input,entry:requested}]))[0]!;
  }
  /** A valid newer raw model must survive even if initialize has not accepted
   * it yet. Unknown indexes allow repair only when every surviving file is an
   * exact subset of the incoming snapshot; uncertain ownership fails closed. */
  private async importSnapshot(id:string,incoming:StudioBundle,saved:StudioBundle|null):Promise<StudioBundle|null>{
    if(!this.directory||saved&&studioContentId(saved)!==incoming.bundleId)return saved;
    const target=join(this.root(),id),present=await pathInfo(target);if(!present)return null;
    await checkedDirectory(this.root());await checkedDirectory(target);
    const root=join(target,'files');if(!await pathInfo(root))return saved;
    const files:StudioFile[]=[];let total=0,entries=0;
    const walk=async(relative:string):Promise<void>=>{
      const folder=relative?join(root,...relative.split('/')):root;await checkedDirectory(folder);
      for(const name of await readdir(folder)){
        if(++entries>4096)throw new Error('STUDIO_FILE_LIMIT');
        const path=relative?relative+'/'+name:name;validateRawPaths([path]);
        const absolute=join(folder,name),info=await lstat(absolute);
        if(info.isDirectory())await walk(path);
        else{
          if(!info.isFile()||files.length>=256)throw new Error('STUDIO_FILE_REJECTED');
          const bytes=await bounded(absolute,MAX_GLB_BYTES);total+=bytes.length;
          if(total>MAX_STUDIO_UNPACKED_BYTES)throw new Error('STUDIO_ARCHIVE_TOO_LARGE');files.push({path,bytes});
        }
      }
    };
    await walk('');validateRawPaths(files.map(file=>file.path));
    const expected=new Map(incoming.files.map(file=>[file.path,file]));
    const unchanged=files.every(file=>{const match=expected.get(file.path);return match&&match.byteLength===file.bytes.length&&match.hash===hash(file.bytes);});
    if(unchanged)return saved;
    if(!saved)throw new Error('STUDIO_FILE_CORRUPT');
    try{return {...this.prepareFiles(files,saved.entry).bundle,bundleId:id};}
    catch{
      // The old verified index establishes what belonged here. Broken model
      // data or missing dependencies can be restored from that same snapshot.
      return saved;
    }
  }
  /** Import snapshots without overwriting an accepted offline edit. If the
   * canonical ID now belongs to different bytes, reserve a separate local ID. */
  async importBatch(input:readonly ImportInput<{files:readonly StudioFile[];entry?:string}>[]):Promise<StudioBundle[]> {
    if(!input.length)return [];
    if(input.length>32)throw new Error('STUDIO_STORE_FULL');
    const {order,items}=await prepareImportBatch(input,item=>this.prepareFiles(item.files,item.entry),item=>item.bundle,bundle=>bundle.bundleId);
    const canonical=new Set(items.keys());
    const existing=new Map((await this.stored(canonical)).map(b=>[b.bundleId,b]));
    const unique=new Map<string,StudioBundle>(),assigned=new Map<string,string>();
    for(const [contentId,{meta:bundle}] of items){
      let localId=contentId;
      for(let attempt=1;;attempt++){
        const saved=existing.get(localId)??await this.bundle(localId).catch(()=>null);
        const current=await this.importSnapshot(localId,bundle,saved);
        if(!current||studioContentId(current)===contentId)break;
        existing.set(localId,current);
        // Alias IDs are still 64 hex digits, but are independent of the bytes.
        if(attempt>32)throw new Error('STUDIO_STORE_FULL');
        localId=hash('entaku-studio-local:'+contentId+':'+attempt);
        if(canonical.has(localId)||unique.has(localId))throw new Error('STUDIO_STORE_FULL');
      }
      existing.delete(localId);
      unique.set(localId,{...bundle,bundleId:localId});assigned.set(contentId,localId);
    }
    if(existing.size+unique.size>32||[...existing.values()].reduce((sum,bundle)=>sum+bundle.byteLength,0)+[...unique.values()].reduce((sum,item)=>sum+item.byteLength,0)>MAX_STUDIO_STORE_BYTES)throw new Error('STUDIO_STORE_FULL');
    for(const [contentId,localId] of assigned){
      const {files}=await items.get(contentId)!.load();
      await this.publish({bundle:unique.get(localId)!,files});
    }
    return order.map(id=>structuredClone(unique.get(assigned.get(id)!)!));
  }
  private prepareFiles(input:readonly StudioFile[],requested?:string):PreparedBundle {
    if (!input.length || input.length > 256) throw new Error('STUDIO_FILE_LIMIT');
    const files = new Map<string,Uint8Array>(); let total=0;
    for (const f of input) {
      const path=safeStudioPath(f.path);
      if (files.has(path)) throw new Error('STUDIO_DUPLICATE_PATH');
      if (f.bytes.byteLength > MAX_GLB_BYTES) throw new Error('STUDIO_FILE_TOO_LARGE');
      total += f.bytes.byteLength;
      if (total > MAX_STUDIO_UNPACKED_BYTES) throw new Error('STUDIO_ARCHIVE_TOO_LARGE');
      files.set(path,f.bytes);
    }
    validateRawPaths([...files.keys()]);
    const entry=selectStudioEntry([...files].map(([path,bytes])=>({path,bytes})),requested);
    const source=files.get(entry); if (!source) throw new Error('STUDIO_ENTRY_NOT_FOUND');
    checkDependencies(entry,source,new Set(files.keys()));
    const entries=[...files].map(([path,bytes])=>metadata(path,bytes)).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    const bundleId=studioContentId({entry,files:entries});
    const bundle: StudioBundle={schemaVersion:1,bundleId,entry,files:entries,byteLength:total};
    return {bundle,files};
  }
  private async writeRaw(root:string,bundle:StudioBundle,files:Map<string,Uint8Array>,repair:boolean):Promise<void>{
    await checkedDirectory(root,true);
    for(const f of bundle.files){
      const destination=await rawFilePath(root,f.path,true),bytes=files.get(f.path)!;
      if(repair)await publishContentFile(destination,bytes);
      else await writeFile(destination,bytes,{flag:'wx',mode:0o600});
    }
  }
  private async publish({bundle,files}:PreparedBundle):Promise<void> {
    const {bundleId,files:entries}=bundle;
    if(this.directory){
      await this.ensureRoot();
      const root=this.root(),target=join(root,bundleId),info=await pathInfo(target);
      if(!info){
        const temporary=join(root,'.pending-'+randomUUID());
        try{
          await mkdir(temporary,{mode:0o700});
          await this.writeRaw(join(temporary,'files'),bundle,files,false);
          await writeFile(join(temporary,'bundle.json'),encodeIndex(bundle),{flag:'wx',mode:0o600});
          await rename(temporary,target);
        }finally{await rm(temporary,{recursive:true,force:true});}
      }else{
        await checkedDirectory(target);
        const raw=join(target,'files');
        if(await pathInfo(raw)){
          await this.writeRaw(raw,bundle,files,true);
        }else{
          const temporary=join(target,'.pending-files-'+randomUUID());
          try{
            await this.writeRaw(temporary,bundle,files,false);
            await rename(temporary,raw);
          }finally{await rm(temporary,{recursive:true,force:true});}
        }
        await publishContentFile(join(target,'bundle.json'),encodeIndex(bundle));
        if(this.legacyIndex.has(bundleId))await this.removeLegacy(target,this.bundles.get(bundleId)??bundle);
      }
      this.raw.add(bundleId);this.legacyIndex.delete(bundleId);
    }else for(const f of entries)this.data.set(bundleId+'/'+f.hash,files.get(f.path)!.slice());
    this.bundles.set(bundleId,bundle);
  }
  async list(): Promise<StudioBundle[]> {return this.stored();}
  private async stored(except?:ReadonlySet<string>): Promise<StudioBundle[]> {
    if (this.directory) {
      await this.ensureRoot();
      const names=(await readdir(this.root())).filter(validId);
      if(names.length>32)throw new Error('STUDIO_STORE_FULL');
      for (const name of names) if(!except?.has(name))await this.bundle(name);
    }
    return structuredClone([...this.bundles.values()].filter(bundle=>!except?.has(bundle.bundleId)));
  }
  async bundle(id: string): Promise<StudioBundle> {
    if (!validId(id)) throw new Error('STUDIO_BUNDLE_NOT_FOUND');
    const cached=this.bundles.get(id); if(cached)return structuredClone(cached);
    if (!this.directory) throw new Error('STUDIO_BUNDLE_NOT_FOUND');
    try {
      const root=this.root(),target=join(root,id);await checkedDirectory(this.directory);await checkedDirectory(join(this.directory,'assets'));await checkedDirectory(root);await checkedDirectory(target);
      const b:DiskBundle=JSON.parse((await bounded(join(target,'bundle.json'),1024*1024)).toString('utf8'));
      if (b.schemaVersion!==1 || b.bundleId!==id || !Array.isArray(b.files) || !b.files.length || b.files.length>256) throw new Error();
      if(b.files.some(f=>safeStudioPath(f.path)!==f.path||!validId(f.hash)||!Number.isSafeInteger(f.byteLength)||f.byteLength<0||f.byteLength>MAX_GLB_BYTES||f.mime!==mime(f.path)))throw new Error();
      if(new Set(b.files.map(f=>f.path)).size!==b.files.length||!b.files.some(f=>f.path===b.entry)||b.byteLength!==b.files.reduce((s,f)=>s+f.byteLength,0)||b.byteLength>MAX_STUDIO_UNPACKED_BYTES)throw new Error();
      const digest=studioContentId(b);
      if(b.layout==='raw-v1'){
        if(b.contentId!==digest)throw new Error();
        validateRawPaths(b.files.map(f=>f.path));this.raw.add(id);
      }else{
        if(b.layout!==undefined||b.contentId!==undefined||digest!==id)throw new Error();
        this.legacyIndex.add(id);
        // A migration may have completed its directory rename before the index
        // write. Never switch back to legacy blobs if the raw directory exists.
        if(await pathInfo(join(target,'files'))){validateRawPaths(b.files.map(f=>f.path));this.raw.add(id);}
      }
      const clean:StudioBundle={schemaVersion:1,bundleId:id,entry:b.entry,files:b.files,byteLength:b.byteLength};
      this.bundles.set(id,clean);return structuredClone(clean);
    } catch { throw new Error('STUDIO_BUNDLE_NOT_FOUND'); }
  }
  async file(id: string, path: string): Promise<{ bytes: Uint8Array; mime: string }> {
    const b=await this.bundle(id),f=b.files.find(f=>f.path===path);
    if (!f) throw new Error('STUDIO_FILE_NOT_FOUND');
    let bytes:Uint8Array|undefined;
    if(this.directory){
      const target=join(this.root(),id);await checkedDirectory(this.directory);await checkedDirectory(join(this.directory,'assets'));await checkedDirectory(this.root());await checkedDirectory(target);
      const filename=this.raw.has(id)?await rawFilePath(join(target,'files'),f.path):join(target,f.hash);
      bytes=await bounded(filename,MAX_GLB_BYTES);
    }else bytes=this.data.get(id+'/'+f.hash);
    if(!bytes)throw new Error('STUDIO_FILE_CORRUPT');verify(bytes,f);
    return {bytes:bytes.slice(),mime:f.mime};
  }
  async validateDraft(input: unknown): Promise<StudioScene> {
    const scene=validateStudioScene(input);
    const ids=new Set(scene.objects.filter(o=>o.kind==='model').map(o=>o.bundleId));
    for(const id of ids)for(const file of (await this.bundle(id)).files)await this.file(id,file.path);
    return scene;
  }
}
