import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {selectStudioEntry} from './archive.ts';
export {unpackStudioZip,selectStudioEntry} from './archive.ts';
import { inspectGltfEntry } from './gltf.ts';
import { MAX_GLB_BYTES, MAX_STUDIO_UNPACKED_BYTES, MAX_STUDIO_STORE_BYTES, safeStudioPath, validateStudioScene, type StudioScene } from './manifest.ts';
import {repairContentDirectory} from '../assets/content-files.ts';
export interface StudioFile { path: string; bytes: Uint8Array }
export interface BundleFile { path: string; hash: string; byteLength: number; mime: string }
export interface StudioBundle { schemaVersion: 1; bundleId: string; entry: string; files: BundleFile[]; byteLength: number }
interface PreparedBundle {bundle:StudioBundle;files:Map<string,Uint8Array>}
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const validId = (value: string) => /^[a-f0-9]{64}$/.test(value);
const mime = (path: string) => ({ png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',avif:'image/avif',ktx2:'image/ktx2',gltf:'model/gltf+json',glb:'model/gltf-binary' }[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'application/octet-stream');
async function bounded(path: string, maximum: number): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > maximum) throw new Error('STUDIO_FILE_REJECTED');
  const bytes = await readFile(path);
  if (bytes.byteLength !== info.size || bytes.byteLength > maximum) throw new Error('STUDIO_FILE_REJECTED');
  return bytes;
}
/** Immutable bundles and asset validation. Editable settings belong to SettingsStore. */
export class StudioStore {
  private bundles = new Map<string,StudioBundle>();
  private data = new Map<string,Uint8Array>();
  constructor(private directory: string | null = null) {}
  async initialize(): Promise<void> {
    if (this.directory) await mkdir(join(this.directory,'assets','studios'),{recursive:true,mode:0o700});
  }
  async importFiles(input: readonly StudioFile[], requested?: string): Promise<StudioBundle> {
    return (await this.importBatch([{files:input,entry:requested}]))[0]!;
  }
  /** Validate the complete replacement set before publication. A backup may
   * repair several damaged indexes, so their known original sizes must replace
   * all of those indexes together when checking the existing logical quota. */
  async importBatch(input:readonly {files:readonly StudioFile[];entry?:string}[]):Promise<StudioBundle[]> {
    if(!input.length)return [];
    if(input.length>32)throw new Error('STUDIO_STORE_FULL');
    const prepared=input.map(item=>this.prepareFiles(item.files,item.entry));
    const unique=new Map(prepared.map(item=>[item.bundle.bundleId,item]));
    const existing=await this.stored(new Set(unique.keys()));
    if(existing.length+unique.size>32||existing.reduce((sum,bundle)=>sum+bundle.byteLength,0)+[...unique.values()].reduce((sum,item)=>sum+item.bundle.byteLength,0)>MAX_STUDIO_STORE_BYTES)throw new Error('STUDIO_STORE_FULL');
    for(const item of unique.values())await this.publish(item);
    return prepared.map(item=>structuredClone(item.bundle));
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
    const entry=selectStudioEntry([...files].map(([path,bytes])=>({path,bytes})),requested);
    const source=files.get(entry); if (!source) throw new Error('STUDIO_ENTRY_NOT_FOUND');
    // Only inspect resource references. GLTFLoader remains responsible for model interpretation.
    const document=inspectGltfEntry(source,entry);
    for (const path of document.externalPaths) if (!files.has(path)) throw new Error('STUDIO_DEPENDENCY_MISSING');
    const metadata=[...files].map(([path,bytes])=>({path,hash:hash(bytes),byteLength:bytes.byteLength,mime:mime(path)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    const bundleId=hash(JSON.stringify({entry,files:metadata}));
    const bundle: StudioBundle={schemaVersion:1,bundleId,entry,files:metadata,byteLength:total};
    return {bundle,files};
  }
  private async publish({bundle,files}:PreparedBundle):Promise<void> {
    const {bundleId,files:metadata}=bundle;
    if (this.directory) {
      const root=join(this.directory,'assets','studios'),temporary=join(root,'.pending-'+randomUUID());
      const target=join(root,bundleId);
      const contents: Array<readonly [string,Uint8Array]>=metadata.map(f=>[f.hash,files.get(f.path)!]);
      contents.push(['bundle.json',new TextEncoder().encode(JSON.stringify(bundle))]);
      if (!await repairContentDirectory(target,contents,'STUDIO_FILE_REJECTED')) {
        await mkdir(temporary,{recursive:true,mode:0o700});
        try {
          for (const f of metadata) await writeFile(join(temporary,f.hash),files.get(f.path)!,{mode:0o600});
          await writeFile(join(temporary,'bundle.json'),JSON.stringify(bundle),{flag:'wx',mode:0o600});
          await rename(temporary,target);
        } finally { await rm(temporary,{recursive:true,force:true}); }
      }
    } else for (const f of metadata) this.data.set(`${bundleId}/${f.hash}`,files.get(f.path)!.slice());
    this.bundles.set(bundleId,bundle);
  }
  async list(): Promise<StudioBundle[]> {return this.stored();}
  private async stored(except?:ReadonlySet<string>): Promise<StudioBundle[]> {
    if (this.directory) {
      const root=join(this.directory,'assets','studios'); await mkdir(root,{recursive:true,mode:0o700});
      const names=(await readdir(root)).filter(validId);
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
      const b: StudioBundle=JSON.parse((await bounded(join(this.directory,'assets','studios',id,'bundle.json'),1024*1024)).toString('utf8'));
      if (b.schemaVersion!==1 || b.bundleId!==id || !Array.isArray(b.files) || !b.files.length || b.files.length>256) throw new Error();
      if(b.files.some(f=>safeStudioPath(f.path)!==f.path||!validId(f.hash)||!Number.isSafeInteger(f.byteLength)||f.byteLength<0||f.byteLength>MAX_GLB_BYTES||f.mime!==mime(f.path)))throw new Error();
      if(new Set(b.files.map(f=>f.path)).size!==b.files.length||!b.files.some(f=>f.path===b.entry)||b.byteLength!==b.files.reduce((s,f)=>s+f.byteLength,0)||b.byteLength>MAX_STUDIO_UNPACKED_BYTES)throw new Error();
      if(hash(JSON.stringify({entry:b.entry,files:b.files}))!==id)throw new Error();
      this.bundles.set(id,b); return structuredClone(b);
    } catch { throw new Error('STUDIO_BUNDLE_NOT_FOUND'); }
  }
  async file(id: string, path: string): Promise<{ bytes: Uint8Array; mime: string }> {
    const b=await this.bundle(id),f=b.files.find(f=>f.path===path);
    if (!f) throw new Error('STUDIO_FILE_NOT_FOUND');
    const bytes=this.directory ? await bounded(join(this.directory,'assets','studios',id,f.hash),MAX_GLB_BYTES) : this.data.get(`${id}/${f.hash}`);
    if (!bytes || bytes.byteLength!==f.byteLength || hash(bytes)!==f.hash) throw new Error('STUDIO_FILE_CORRUPT');
    return {bytes:bytes.slice(),mime:f.mime};
  }
  async validateDraft(input: unknown): Promise<StudioScene> {
    const scene=validateStudioScene(input);
    const ids=new Set(scene.objects.filter(o=>o.kind==='model').map(o=>o.bundleId));
    for(const id of ids)for(const file of (await this.bundle(id)).files)await this.file(id,file.path);
    return scene;
  }
}
