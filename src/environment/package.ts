import {open,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {requireEnvironmentSpace,withEnvironmentWorkspace} from './workspace.ts';
import {join} from 'node:path';
import {AvatarStore,imageContentId,validateImageFilename} from '../assets/store.ts';
import {IMAGE_STORE_BYTES} from '../assets/image-store.ts';
import {inspectImage} from '../assets/image.ts';
import {gaussianContentId} from '../assets/gaussian-store.ts';
import {isGaussianProfile,isMeshProfile,isImageProfile} from '../assets/avatar-profile.ts';
import {GAUSSIAN_LIMITS,safeGaussianPath,gaussianFileByteLimit} from '../assets/gaussian-profile.ts';
import {StudioStore,studioContentId} from '../studio/store.ts';
import {MAX_GLB_BYTES,MAX_STUDIO_UNPACKED_BYTES,MAX_STUDIO_STORE_BYTES,safeStudioPath} from '../studio/manifest.ts';
import {validatePreset,type ParameterPreset} from '../presets/schema.ts';
import {validateMisskeySettings} from '../misskey/settings.ts';
import {validateNoteIntroductionSettings} from '../note-introduction/settings.ts';
import {environmentByteLength,environmentHash,packEnvironmentArchive,openEnvironmentArchive,writeEnvironmentArchive,environmentArchiveSize} from './archive.ts';
import {validateEnvironmentPaths} from './paths.ts';
import {ENVIRONMENT_LIMITS as limits,validateEnvironmentPeople,type EnvironmentConfiguration,type EnvironmentFileReference,type EnvironmentImageReference,type EnvironmentPeople,type EnvironmentPackageManifest,type EnvironmentPackageSummary} from './types.ts';

export interface EnvironmentStores {studios:StudioStore;avatars:AvatarStore}
type Source=Uint8Array|Blob;
export interface EnvironmentContent<T extends Source=Uint8Array> {manifest:EnvironmentPackageManifest;blobs:Map<string,T>}
type Package=EnvironmentContent<Source>;
const bytesOf=async(source:Source)=>source instanceof Uint8Array?source:new Uint8Array(await source.arrayBuffer());
const encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value,null,2));
const validHash=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const fail=(code='MANIFEST_INVALID'):never=>{throw new Error(`ENVIRONMENT_${code}`);};
function shape(value:unknown,keys:readonly string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))return fail();
  return value as Record<string,unknown>;
}
function configuration(value:unknown):EnvironmentConfiguration {
  const v=value as EnvironmentConfiguration;
  if(!v||typeof v!=='object'||typeof v.appVersion!=='string'||!v.appVersion||v.appVersion.length>128||/[\x00-\x1f\x7f]/.test(v.appVersion)||
    typeof v.createdAt!=='string'||v.createdAt.length>40||!Number.isFinite(Date.parse(v.createdAt)))return fail();
  return {appVersion:v.appVersion,createdAt:v.createdAt,preset:validatePreset(v.preset),misskey:validateMisskeySettings(v.misskey),people:validateEnvironmentPeople(v.people),
    ...(v.noteIntroduction===undefined?{}:{noteIntroduction:validateNoteIntroductionSettings(v.noteIntroduction)})};
}
function references(value:EnvironmentConfiguration) {
  const images=new Set<string>(),studios=new Set<string>(),gaussians=new Set<string>();
  for(const object of value.preset.studio.objects)if(object.kind==='model')studios.add(object.bundleId);
  for(const profile of value.preset.avatarProfiles){
    if(isGaussianProfile(profile))gaussians.add(profile.assetId);
    else if(isMeshProfile(profile))studios.add(profile.assetId);
    else{images.add(profile.assetId);if(profile.back)images.add(profile.back.assetId);}
  }
  for(const person of value.people.identities)if(person.iconAssetId)images.add(person.iconAssetId);
  return {images,studios,gaussians};
}
function sameSet(actual:readonly string[],wanted:ReadonlySet<string>):void {
  if(new Set(actual).size!==actual.length||actual.length!==wanted.size||actual.some(id=>!wanted.has(id)))return fail('REFERENCE_MISMATCH');
}
function fileReferences(value:unknown,maximum:number,safePath:(path:string)=>string):EnvironmentFileReference[] {
  if(!Array.isArray(value)||!value.length||value.length>maximum)return fail('FILE_LIMIT');
  const paths=new Set<string>();
  return value.map(item=>{
    const f=shape(item,['path','blob']);
    if(typeof f.path!=='string'||!validHash(f.blob))return fail();
    const path=safePath(f.path);if(paths.has(path))return fail('DUPLICATE_PATH');paths.add(path);
    return {path,blob:f.blob};
  }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
function manifest(value:unknown):EnvironmentPackageManifest {
  const v=shape(value,['schemaVersion','kind','appVersion','createdAt','preset','misskey','people','noteIntroduction','images','imageFiles','studios','gaussians','blobs']);
  if((v.schemaVersion!==1&&v.schemaVersion!==2)||v.kind!=='entaku-environment')return fail();
  if(v.schemaVersion===1&&v.imageFiles!==undefined)return fail();
  const config=configuration(value),required=references(config);
  if(!Array.isArray(v.images)||v.images.length>256||v.images.some(id=>!validHash(id))||
    !Array.isArray(v.studios)||v.studios.length>32||!Array.isArray(v.gaussians)||v.gaussians.length>128||
    !Array.isArray(v.blobs)||v.blobs.length+1>limits.files)return fail('FILE_LIMIT');
  const images=(v.images as string[]).slice().sort();
  let imageFiles:EnvironmentImageReference[]|undefined;
  if(v.schemaVersion===2){
    if(!Array.isArray(v.imageFiles)||v.imageFiles.length>256)return fail('FILE_LIMIT');
    imageFiles=v.imageFiles.map(item=>{
      const f=shape(item,['assetId','filename','blob','originalFilename']);
      if(!validHash(f.assetId)||!validHash(f.blob)||typeof f.filename!=='string'||typeof f.originalFilename!=='boolean')return fail();
      validateImageFilename(f.filename);
      if(imageContentId({contentHash:f.blob,filename:f.filename,originalFilename:f.originalFilename})!==f.assetId)return fail('ASSET_ID_MISMATCH');
      return {assetId:f.assetId,filename:f.filename,blob:f.blob,originalFilename:f.originalFilename};
    }).sort((a,b)=>a.assetId.localeCompare(b.assetId));
    sameSet(imageFiles.map(f=>f.assetId),new Set(images));
  }
  const studios=v.studios.map(item=>{
    const s=shape(item,['bundleId','entry','files']);
    if(!validHash(s.bundleId)||typeof s.entry!=='string')return fail();
    return {bundleId:s.bundleId,entry:safeStudioPath(s.entry),files:fileReferences(s.files,256,safeStudioPath)};
  }).sort((a,b)=>a.bundleId.localeCompare(b.bundleId));
  const gaussians=v.gaussians.map(item=>{
    const g=shape(item,['assetId','files']);if(!validHash(g.assetId))return fail();
    return {assetId:g.assetId,files:fileReferences(g.files,64,safeGaussianPath)};
  }).sort((a,b)=>a.assetId.localeCompare(b.assetId));
  sameSet(images,required.images);sameSet(studios.map(s=>s.bundleId),required.studios);sameSet(gaussians.map(g=>g.assetId),required.gaussians);
  // Derive limits from every logical use, including an image that is also
  // referenced by a model; storage deduplication must not weaken its limit.
  const caps=new Map<string,number>();
  const addCap=(id:string,cap:number)=>caps.set(id,Math.min(caps.get(id)??limits.fileBytes,cap));
  for(const id of imageFiles?.map(f=>f.blob)??images)addCap(id,limits.ordinaryFileBytes);
  for(const asset of studios)for(const file of asset.files)addCap(file.blob,MAX_GLB_BYTES);
  for(const asset of gaussians)for(const file of asset.files)addCap(file.blob,gaussianFileByteLimit(file.path));
  const used=new Set(caps.keys());
  const blobs=v.blobs.map(item=>{
    const b=shape(item,['sha256','byteLength']);
    if(!validHash(b.sha256)||typeof b.byteLength!=='number'||!Number.isSafeInteger(b.byteLength)||b.byteLength<0||b.byteLength>(caps.get(b.sha256)??limits.ordinaryFileBytes))return fail('FILE_TOO_LARGE');
    return {sha256:b.sha256,byteLength:b.byteLength};
  }).sort((a,b)=>a.sha256.localeCompare(b.sha256));
  sameSet(blobs.map(b=>b.sha256),used);
  const clean:EnvironmentPackageManifest={schemaVersion:v.schemaVersion,kind:'entaku-environment',...config,images,...(imageFiles?{imageFiles}:{}),studios,gaussians,blobs};
  const size=encode(clean).length;if(size>limits.manifestBytes)return fail('MANIFEST_TOO_LARGE');
  const members=archiveReferences(clean),sizes=new Map(blobs.map(b=>[b.sha256,b.byteLength]));
  if(members.size+1>limits.files)return fail('FILE_LIMIT');
  validateEnvironmentPaths(['entaku.json',...members.keys()]);
  // Each store validates one bundle in memory. Enforce its existing budget
  // before materializing even the first file, counting repeated logical paths.
  const bundleBytes=(files:EnvironmentFileReference[])=>files.reduce((sum,file)=>sum+sizes.get(file.blob)!,0);
  const studioSizes=studios.map(studio=>bundleBytes(studio.files));
  const gaussianSizes=gaussians.map(gaussian=>bundleBytes(gaussian.files));
  if(studioSizes.some(size=>size>MAX_STUDIO_UNPACKED_BYTES))throw new Error('STUDIO_ARCHIVE_TOO_LARGE');
  if(gaussianSizes.some(size=>size>GAUSSIAN_LIMITS.unpackedBytes))throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');
  // A package that cannot fit even an empty store cannot be applied.
  const sum=(values:number[])=>values.reduce((total,n)=>total+n,0);
  if(sum(studioSizes)>MAX_STUDIO_STORE_BYTES)throw new Error('STUDIO_STORE_FULL');
  if(sum(gaussianSizes)>GAUSSIAN_LIMITS.storeBytes)throw new Error('GAUSSIAN_STORE_FULL');
  if(sum((imageFiles?.map(file=>file.blob)??images).map(hash=>sizes.get(hash)!))>IMAGE_STORE_BYTES)throw new Error('ASSET_STORE_FULL');
  return clean;
}
/** The manifest alone declares the complete archive. No member is blindly
 * extracted and no unreferenced or mixed-version payload is accepted. */
function archiveReferences(m:EnvironmentPackageManifest):Map<string,string>{
  if(m.schemaVersion===1)return new Map(m.blobs.map(b=>[`assets/${b.sha256}`,b.sha256]));
  const files=new Map<string,string>();
  for(const image of m.imageFiles!)files.set(`assets/images/${image.assetId}/${image.filename}`,image.blob);
  for(const asset of m.studios)for(const file of asset.files)files.set(`assets/studios/${asset.bundleId}/${file.path}`,file.blob);
  for(const asset of m.gaussians)for(const file of asset.files)files.set(`assets/gaussians/${asset.assetId}/${file.path}`,file.blob);
  return files;
}
/** Structural closure and actual hashes are checked again at each public boundary. */
async function validateContent<T extends Source>(input:EnvironmentContent<T>,signal?:AbortSignal):Promise<EnvironmentContent<T>> {
  if(!input||!(input.blobs instanceof Map))return fail();
  const clean=manifest(input.manifest),blobs=new Map(input.blobs);
  sameSet([...blobs.keys()],new Set(clean.blobs.map(b=>b.sha256)));
  for(const b of clean.blobs){
    const bytes=blobs.get(b.sha256);
    if(!bytes||environmentByteLength(bytes)!==b.byteLength||await environmentHash(bytes,signal)!==b.sha256)return fail('BLOB_CORRUPT');
  }
  return {manifest:clean,blobs};
}
async function assetFiles(files:readonly EnvironmentFileReference[],content:Package,signal?:AbortSignal){
  const result=[];
  signal?.throwIfAborted();
  for(const file of files){
    result.push({path:file.path,bytes:await bytesOf(content.blobs.get(file.blob)!)});
    signal?.throwIfAborted();
  }
  return result;
}
function verifyFileIds(actual:readonly {path:string;hash:string}[],expected:readonly EnvironmentFileReference[]):void {
  const byPath=new Map(actual.map(f=>[f.path,f.hash]));
  if(byPath.size!==expected.length||expected.some(f=>byPath.get(f.path)!==f.blob))return fail('ASSET_ID_MISMATCH');
}
interface AssetIds {images:Map<string,string>;studios:Map<string,string>;gaussians:Map<string,string>}
const emptyIds=():AssetIds=>({images:new Map(),studios:new Map(),gaussians:new Map()});
/** Local IDs survive offline edits; package IDs describe exported snapshots. */
function remapPreset(preset:ParameterPreset,ids:AssetIds):ParameterPreset{
  return {...preset,studio:{...preset.studio,objects:preset.studio.objects.map(object=>object.kind==='model'?{...object,bundleId:ids.studios.get(object.bundleId)??object.bundleId}:object)},
    avatarProfiles:preset.avatarProfiles.map(profile=>{
      if(isMeshProfile(profile))return {...profile,assetId:ids.studios.get(profile.assetId)??profile.assetId};
      if(isGaussianProfile(profile))return {...profile,assetId:ids.gaussians.get(profile.assetId)??profile.assetId};
      return {...profile,assetId:ids.images.get(profile.assetId)??profile.assetId,
        ...(profile.back?{back:{...profile.back,assetId:ids.images.get(profile.back.assetId)??profile.back.assetId}}:{})};
    })};
}
function remapPeople(people:EnvironmentPeople,ids:AssetIds):EnvironmentPeople{
  return {...people,identities:people.identities.map(person=>person.iconAssetId?{...person,iconAssetId:ids.images.get(person.iconAssetId)??person.iconAssetId}:person)};
}
async function importAssets(content:Package,stores:EnvironmentStores,signal?:AbortSignal):Promise<AssetIds> {
  const m=content.manifest,ids=emptyIds();
  const imageFiles:Array<{assetId:string;blob:string;filename?:string;originalFilename?:boolean}>=m.imageFiles??m.images.map(assetId=>({assetId,blob:assetId}));
  const images=await stores.avatars.importImages(imageFiles.map(file=>async()=>{
    signal?.throwIfAborted();
    return {bytes:await bytesOf(content.blobs.get(file.blob)!),...(file.filename===undefined?{}:{filename:file.filename,originalFilename:file.originalFilename})};
  }));
  for(const [i,file] of imageFiles.entries()){
    const actual=images[i]!;
    if(actual.contentHash!==file.blob||imageContentId(actual)!==file.assetId||(file.filename!==undefined&&(actual.filename!==file.filename||actual.originalFilename!==file.originalFilename)))return fail('ASSET_ID_MISMATCH');
    ids.images.set(file.assetId,actual.assetId);
  }
  const studios=await stores.studios.importBatch(m.studios.map(s=>async()=>({files:await assetFiles(s.files,content,signal),entry:s.entry})));
  for(const [i,s] of m.studios.entries()){
    const actual=studios[i]!;
    if(studioContentId(actual)!==s.bundleId||actual.entry!==s.entry)return fail('ASSET_ID_MISMATCH');
    verifyFileIds(actual.files,s.files);ids.studios.set(s.bundleId,actual.bundleId);
  }
  const gaussians=await stores.avatars.gaussian.importBatch(m.gaussians.map(g=>()=>assetFiles(g.files,content,signal)));
  for(const [i,g] of m.gaussians.entries()){
    const actual=gaussians[i]!;
    if(gaussianContentId(actual)!==g.assetId)return fail('ASSET_ID_MISMATCH');
    verifyFileIds(actual.files,g.files);ids.gaussians.set(g.assetId,actual.assetId);
  }
  return ids;
}
async function validateStored(content:Package,stores:EnvironmentStores,ids:AssetIds):Promise<ParameterPreset> {
  const m=content.manifest,preset=remapPreset(m.preset,ids);
  for(const id of m.images)await stores.avatars.get(ids.images.get(id)??id);
  for(const s of m.studios){
    const actual=await stores.studios.bundle(ids.studios.get(s.bundleId)??s.bundleId);if(studioContentId(actual)!==s.bundleId||actual.entry!==s.entry)return fail('ASSET_ID_MISMATCH');verifyFileIds(actual.files,s.files);
  }
  for(const g of m.gaussians){const id=ids.gaussians.get(g.assetId)??g.assetId;verifyFileIds((await stores.avatars.gaussian.asset(id)).files,g.files);for(const f of g.files)await stores.avatars.gaussian.file(id,f.path);}
  await stores.studios.validateDraft(preset.studio);
  const profiles=[];
  for(const profile of preset.avatarProfiles){
    const checked=await stores.avatars.validateDraft(profile,stores.studios);
    let expected=profile;
    // Early v1 exports predate derived silhouette bounds. Reconstruct only
    // missing metadata; never forgive an explicitly incorrect supplied value.
    if(m.schemaVersion===1&&isImageProfile(profile)&&isImageProfile(checked)){
      expected={...profile,image:{...profile.image,...(profile.image.alphaBounds===undefined?{alphaBounds:checked.image.alphaBounds}:{})},
        ...(profile.back&&checked.back?{back:{...profile.back,image:{...profile.back.image,...(profile.back.image.alphaBounds===undefined?{alphaBounds:checked.back.image.alphaBounds}:{})}}}:{})};
    }
    if(JSON.stringify(checked)!==JSON.stringify(expected))return fail('PROFILE_ASSET_MISMATCH');profiles.push(checked);
  }
  await stores.avatars.validateProfiles(profiles,stores.studios);
  return {...preset,avatarProfiles:profiles};
}
async function validateDetached(content:Package,signal?:AbortSignal):Promise<void> {
  // Disk-backed validation uses the production quotas (the safe-mode memory
  // image store is intentionally smaller) and never writes to the live stores.
  await withEnvironmentWorkspace(async directory=>{
    const sizes=new Map(content.manifest.blobs.map(b=>[b.sha256,b.byteLength]));
    const m=content.manifest;
    const refs=[...(m.imageFiles?.map(f=>f.blob)??m.images),...m.studios.flatMap(b=>b.files.map(f=>f.blob)),...m.gaussians.flatMap(b=>b.files.map(f=>f.blob))];
    await requireEnvironmentSpace(directory,refs.reduce((sum,ref)=>sum+sizes.get(ref)!,0));
    const stores:EnvironmentStores={studios:new StudioStore(directory),avatars:new AvatarStore(directory)};
    await stores.studios.initialize();await stores.avatars.initialize();const ids=await importAssets(content,stores,signal);await validateStored(content,stores,ids);
  });
}

/** Collect only active references, keeping each bundle's original paths and
 * immutable Gaussian manifest. Per-person calibration stays in the preset. */
export function collectEnvironmentPackage(input:EnvironmentConfiguration,stores:EnvironmentStores,extraImages?:ReadonlyMap<string,Uint8Array>):Promise<EnvironmentContent>;
export function collectEnvironmentPackage(input:EnvironmentConfiguration,stores:EnvironmentStores,extraImages:ReadonlyMap<string,Uint8Array>,directory:string,signal?:AbortSignal):Promise<Package>;
export async function collectEnvironmentPackage(input:EnvironmentConfiguration,stores:EnvironmentStores,extraImages:ReadonlyMap<string,Uint8Array>=new Map(),directory?:string,signal?:AbortSignal):Promise<Package> {
  shape(input,['appVersion','createdAt','preset','misskey','people','noteIntroduction']);
  const config=configuration(input),required=references(config),blobs=new Map<string,Source>();
  config.preset.avatarProfiles=await stores.avatars.validateProfiles(config.preset.avatarProfiles,stores.studios);
  if(required.images.size>256||required.studios.size>32||required.gaussians.size>128)return fail('FILE_LIMIT');
  if([...extraImages.keys()].some(id=>!required.images.has(id)))return fail('REFERENCE_MISMATCH');
  const add=async(id:string,bytes:Uint8Array)=>{
    if(!(bytes instanceof Uint8Array)||bytes.length>limits.fileBytes)return fail('FILE_TOO_LARGE');
    signal?.throwIfAborted();
    if(!validHash(id)||await environmentHash(bytes,signal)!==id)return fail('BLOB_CORRUPT');
    if(blobs.has(id))return;
    if(blobs.size+2>limits.files)return fail('FILE_LIMIT');
    if(directory){
      await requireEnvironmentSpace(directory,bytes.byteLength);
      const path=join(directory,id);
      await writeFile(path,bytes,{flag:'wx',mode:0o600});blobs.set(id,Bun.file(path));
    }else blobs.set(id,bytes);
  };
  const ids=emptyIds(),imagesByContent=new Map<string,EnvironmentImageReference>();
  for(const id of [...required.images].sort()){
    const extra=extraImages.get(id);
    let filename:string,contentHash:string,originalFilename:boolean;
    if(extra){
      await add(id,extra);const info=inspectImage(extra);contentHash=id;originalFilename=false;
      filename=info.mime==='image/jpeg'?'image.jpg':info.mime==='image/webp'?'image.webp':'image.png';
    }else{
      const stored=await stores.avatars.get(id);({filename,contentHash,originalFilename}=stored.info);await add(contentHash,stored.bytes);
    }
    const assetId=imageContentId({filename,contentHash,originalFilename});ids.images.set(id,assetId);
    imagesByContent.set(assetId,{assetId,filename,blob:contentHash,originalFilename});
  }
  const imageFiles=[...imagesByContent.values()].sort((a,b)=>a.assetId.localeCompare(b.assetId)),images=imageFiles.map(f=>f.assetId);
  const studiosByContent=new Map<string,EnvironmentPackageManifest['studios'][number]>();
  for(const id of [...required.studios].sort()){
    const asset=await stores.studios.bundle(id),files:EnvironmentFileReference[]=[];
    for(const f of asset.files){await add(f.hash,(await stores.studios.file(id,f.path)).bytes);files.push({path:f.path,blob:f.hash});}
    const contentId=studioContentId(asset);ids.studios.set(id,contentId);
    studiosByContent.set(contentId,{bundleId:contentId,entry:asset.entry,files});
  }
  const studios=[...studiosByContent.values()],gaussiansByContent=new Map<string,EnvironmentPackageManifest['gaussians'][number]>();
  for(const id of [...required.gaussians].sort()){
    const asset=await stores.avatars.gaussian.asset(id),files:EnvironmentFileReference[]=[];
    for(const f of asset.files){await add(f.hash,(await stores.avatars.gaussian.file(id,f.path)).bytes);files.push({path:f.path,blob:f.hash});}
    const contentId=gaussianContentId(asset);ids.gaussians.set(id,contentId);gaussiansByContent.set(contentId,{assetId:contentId,files});
  }
  config.preset=remapPreset(config.preset,ids);config.people=remapPeople(config.people,ids);
  const content=await validateContent({manifest:{schemaVersion:2,kind:'entaku-environment',...config,images,imageFiles,studios,gaussians:[...gaussiansByContent.values()],blobs:[...blobs].map(([sha256,bytes])=>({sha256,byteLength:environmentByteLength(bytes)}))},blobs},signal);
  await validateDetached(content,signal);return content;
}

async function environmentArchiveFiles(input:Package,signal?:AbortSignal):Promise<Map<string,Source>> {
  const content=await validateContent(input,signal),files=new Map<string,Source>([['entaku.json',encode(content.manifest)]]);
  for(const [path,hash] of archiveReferences(content.manifest))files.set(path,content.blobs.get(hash)!);
  return files;
}

export async function exportEnvironmentPackage(input:Package):Promise<Uint8Array> {
  return packEnvironmentArchive(await environmentArchiveFiles(input));
}

export async function writeEnvironmentPackage(input:Package,write:(chunk:Uint8Array)=>Promise<void>,signal?:AbortSignal):Promise<void> {
  const files=await environmentArchiveFiles(input,signal);
  await requireEnvironmentSpace(tmpdir(),environmentArchiveSize(files));
  await writeEnvironmentArchive(files,write);
}

type Inspection<T extends Source>={content:EnvironmentContent<T>;summary:EnvironmentPackageSummary};
export function inspectEnvironmentPackage(bytes:Source):Promise<Inspection<Uint8Array>>;
export function inspectEnvironmentPackage(bytes:Source,directory:string,signal?:AbortSignal):Promise<Inspection<Source>>;
export async function inspectEnvironmentPackage(bytes:Source,directory?:string,signal?:AbortSignal):Promise<Inspection<Source>> {
  signal?.throwIfAborted();
  const archive=await openEnvironmentArchive(bytes,signal);
  if(!archive.sizes.has('entaku.json'))return fail('MANIFEST_MISSING');
  const raw=await archive.read('entaku.json');
  let value:unknown;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return fail();}
  const m=manifest(value),wanted=archiveReferences(m),blobs=new Map<string,Source>();
  sameSet([...archive.sizes.keys()],new Set(['entaku.json',...wanted.keys()]));
  const sizes=new Map(m.blobs.map(b=>[b.sha256,b.byteLength]));
  for(const [path,hash] of wanted)if(archive.sizes.get(path)!==sizes.get(hash))return fail('BLOB_CORRUPT');
  if(directory)await requireEnvironmentSpace(directory,m.blobs.reduce((sum,b)=>sum+b.byteLength,0));
  for(const [path,hash] of wanted){
    signal?.throwIfAborted();
    if(directory){
      // Only a validated SHA-256 becomes a filename. Identical logical files
      // still undergo independent length, CRC and digest verification.
      const filename=join(directory,hash);
      const output=blobs.has(hash)?undefined:await open(filename,'wx',0o600);
      const digest=createHash('sha256');
      try{
        await archive.write(path,async chunk=>{
          signal?.throwIfAborted();digest.update(chunk);
          if(output)await output.writeFile(chunk);
        });
      }finally{await output?.close();}
      if(digest.digest('hex')!==hash)return fail('BLOB_CORRUPT');
      if(output)blobs.set(hash,Bun.file(filename));
    }else{
      const data=await archive.read(path);
      if(await environmentHash(data)!==hash)return fail('BLOB_CORRUPT');
      if(!blobs.has(hash))blobs.set(hash,data);
    }
  }
  const content={manifest:m,blobs};
  await validateDetached(content,signal);
  return {content,summary:{appVersion:m.appVersion,createdAt:m.createdAt,sha256:await environmentHash(bytes,signal),archiveBytes:environmentByteLength(bytes),
    unpackedBytes:[...archive.sizes.values()].reduce((total,size)=>total+size,0),
    counts:{studioBundles:m.studios.length,images:m.images.length,gaussians:m.gaussians.length,people:m.people.identities.length,files:archive.sizes.size},theme:m.preset.theme}};
}

/** Publish validated snapshots without replacing edited shared assets. Return
 * the preset with local IDs for the service's guarded atomic settings commit. */
export async function publishEnvironmentPackage(input:EnvironmentContent,stores:EnvironmentStores):Promise<ParameterPreset> {
  return (await publishEnvironmentSnapshot(input,stores)).preset;
}
export async function publishEnvironmentSnapshot(input:Package,stores:EnvironmentStores,signal?:AbortSignal):Promise<{preset:ParameterPreset;people:EnvironmentPeople}> {
  const content=await validateContent(input,signal);await validateDetached(content,signal);
  const ids=await importAssets(content,stores,signal),preset=await validateStored(content,stores,ids);
  return {preset,people:remapPeople(content.manifest.people,ids)};
}
