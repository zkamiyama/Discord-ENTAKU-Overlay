import { createHash } from 'node:crypto';
import { mkdir, open, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectImage, MAX_IMAGE_BYTES, type ImageInfo } from './image.ts';
import {inspectImageSilhouette} from './image-silhouette.ts';
import {GaussianStore} from './gaussian-store.ts';
import {GAUSSIAN_LIMITS,type GaussianAvatarProfile} from './gaussian-profile.ts';
import { validateProfile, isGaussianProfile, isMeshProfile, isImageProfile, type ImageAvatarProfile, type MeshAvatarProfile, type AvatarProfile } from './avatar-profile.ts';
import type {StudioStore} from '../studio/store.ts';
import {publishContentFile} from './content-files.ts';
export interface StoredImage extends ImageInfo { assetId: string; byteLength: number }
const validId = (id: string) => /^[a-f0-9]{64}$/.test(id);
async function readBounded(path: string, maximum: number): Promise<Buffer> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maximum) throw new Error('ASSET_FILE_REJECTED');
  const handle = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(Math.min(maximum + 1, stat.size + 1)); let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) break; length += bytesRead;
    }
    if (length !== stat.size || length > maximum) throw new Error('ASSET_FILE_REJECTED');
    return bytes.subarray(0, length);
  } finally { await handle.close(); }
}
/** null directory is the safe-mode / test memory store, never a disk fallback. */
export class AvatarStore {
  private memory = new Map<string, Uint8Array>();
  private metadata = new Map<string, StoredImage>();
  private pendingMetadata = new Map<string, Promise<StoredImage>>();
  private inspection: Promise<unknown> = Promise.resolve();
  private imageBytes = 0;
  readonly gaussian: GaussianStore;
  constructor(private directory: string | null = null) { this.gaussian=new GaussianStore(directory); }
  async initialize(): Promise<void> {
    if (this.directory) await mkdir(join(this.directory, 'assets', 'avatars'), { recursive: true, mode: 0o700 });
  }
  private imageInfo(input:Uint8Array,assetId:string):Promise<StoredImage>{
    const cached=this.metadata.get(assetId);if(cached)return Promise.resolve(cached);
    const pending=this.pendingMetadata.get(assetId);if(pending)return pending;
    // One full-resolution decode at a time, even when several requests refer
    // to different files. Keep only the small result, never decoded pixels.
    const operation=this.inspection.then(async()=>{
      const info={...await inspectImageSilhouette(input),assetId,byteLength:input.byteLength};
      if(this.metadata.size>=256)this.metadata.delete(this.metadata.keys().next().value!);
      this.metadata.set(assetId,info);return info;
    }).finally(()=>this.pendingMetadata.delete(assetId));
    this.pendingMetadata.set(assetId,operation);this.inspection=operation.catch(()=>{});return operation;
  }
  async importImage(input: Uint8Array): Promise<StoredImage> {
    inspectImage(input);
    const assetId = createHash('sha256').update(input).digest('hex'),result=await this.imageInfo(input,assetId);
    if (!this.directory&&this.memory.has(assetId)) return result;
    if (!this.directory) {
      if (this.memory.size >= 256 || this.imageBytes + input.byteLength > 128 * 1024 * 1024) throw new Error('ASSET_STORE_FULL');
      this.memory.set(assetId, input.slice()); this.imageBytes += input.byteLength;
    } else {
      const root = join(this.directory, 'assets', 'avatars');
      await mkdir(root, { recursive: true, mode: 0o700 });
      const existing = (await readdir(root)).filter(n => /^[a-f0-9]{64}$/.test(n));
      let otherBytes = 0; for (const name of existing) if(name!==assetId)otherBytes += (await lstat(join(root, name))).size;
      if ((!existing.includes(assetId) && existing.length >= 256) || otherBytes + input.byteLength > 512 * 1024 * 1024) throw new Error('ASSET_STORE_FULL');
      await publishContentFile(join(root,assetId),input);
    }
    return result;
  }
  async get(assetId: string): Promise<{ info: StoredImage; bytes: Uint8Array }> {
    if (typeof assetId !== 'string' || !validId(assetId)) throw new Error('ASSET_NOT_FOUND');
    const bytes = this.directory ? await readBounded(join(this.directory, 'assets', 'avatars', assetId), MAX_IMAGE_BYTES) : this.memory.get(assetId);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== assetId) throw new Error('ASSET_NOT_FOUND');
    const info = await this.imageInfo(bytes,assetId);
    return { info, bytes };
  }
  async validateDraft(draft: {kind:'gaussian'} & Record<string,unknown>, studios?:StudioStore): Promise<GaussianAvatarProfile>;
  async validateDraft(draft: {kind:'mesh'} & Record<string,unknown>, studios?:StudioStore): Promise<MeshAvatarProfile>;
  async validateDraft(draft: {kind?:'image'} & Record<string,unknown>, studios?:StudioStore): Promise<ImageAvatarProfile>;
  async validateDraft(draft: unknown, studios?:StudioStore): Promise<AvatarProfile>;
  async validateDraft(draft: unknown, studios?:StudioStore): Promise<AvatarProfile> {
    if (!draft || typeof draft !== 'object') throw new Error('INVALID_AVATAR_PROFILE');
    const p = draft as AvatarProfile;
    if (isGaussianProfile(p)) { const clean=validateProfile(p) as GaussianAvatarProfile; await this.gaussian.validateProfileAssets(clean); return clean; }
    if (isMeshProfile(p)) { const clean=validateProfile(p); await this.validateMeshAssets(clean.assetId,studios); return clean; }
    const { info } = await this.get(p.assetId).catch(()=>{throw new Error('ASSET_NOT_FOUND');});
    let back;
    if(p.back){const b=await this.get(p.back.assetId).catch(()=>{throw new Error('ASSET_NOT_FOUND');});back={...p.back,image:this.profileImage(b.info)};}
    if(info.alphaBounds===null)throw new Error('EMPTY_AVATAR_IMAGE');
    return validateProfile({ ...p, ...(back?{back}:{}), image: this.profileImage(info) });
  }
  private profileImage(info:ImageInfo):ImageInfo{
    return {width:info.width,height:info.height,mime:info.mime,...(info.alphaBounds===undefined?{}:{alphaBounds:info.alphaBounds})};
  }
  /** Upgrade older saved assignments without making one missing/corrupt image
   * prevent startup or an unrelated settings edit. Imports use validateDraft
   * and therefore require every referenced asset to be readable. */
  async hydrateImageProfiles(profiles:readonly AvatarProfile[]):Promise<AvatarProfile[]>{
    const hydrated:AvatarProfile[]=[];
    for(const profile of profiles){
      if(!isImageProfile(profile)){hydrated.push(profile);continue;}
      const front=await this.get(profile.assetId).catch(()=>null);
      const back=profile.back?await this.get(profile.back.assetId).catch(()=>null):null;
      hydrated.push(validateProfile({...profile,...(front?{image:this.profileImage(front.info)}:{}),
        ...(profile.back&&back?{back:{...profile.back,image:this.profileImage(back.info)}}:{})}));
    }
    return hydrated;
  }
  /** Count every saved assignment, including absent participants. Sharing a
   * package saves decode/storage work, but each participant is a render instance. */
  async validateGaussianBudget(profiles: readonly AvatarProfile[]): Promise<void> {
    let splats = 0;
    for (const profile of profiles) if (isGaussianProfile(profile)) {
      splats += (await this.gaussian.asset(profile.assetId)).splatCount;
      if (splats > GAUSSIAN_LIMITS.activeSplats) throw new Error('GAUSSIAN_ACTIVE_SPLAT_LIMIT');
    }
  }
  private async validateMeshAssets(assetId:string,studios?:StudioStore):Promise<void> {
    if(!studios)throw new Error('MESH_STORE_REQUIRED');
    for(const file of (await studios.bundle(assetId)).files)await studios.file(assetId,file.path);
  }
  async validateProfiles(profiles: readonly AvatarProfile[], studios?:StudioStore): Promise<AvatarProfile[]> {
    if (profiles.length > 256) throw new Error('TOO_MANY_AVATAR_PROFILES');
    const clean = await this.hydrateImageProfiles(profiles.map(validateProfile));
    if (new Set(clean.map(p => p.userId)).size !== clean.length) throw new Error('INVALID_AVATAR_PROFILE');
    await this.validateGaussianBudget(clean);
    for(const profile of clean)if(isGaussianProfile(profile))await this.gaussian.validateProfileAssets(profile);
    for(const id of new Set(clean.filter(isMeshProfile).map(profile=>profile.assetId)))await this.validateMeshAssets(id,studios);
    return clean;
  }
}
