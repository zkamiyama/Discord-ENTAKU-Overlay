import { createHash } from 'node:crypto';
import { mkdir, open, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectImage, MAX_IMAGE_BYTES, type ImageInfo } from './image.ts';
import {GaussianStore} from './gaussian-store.ts';
import {GAUSSIAN_LIMITS,type GaussianAvatarProfile} from './gaussian-profile.ts';
import { validateProfile, isGaussianProfile, isMeshProfile, type ImageAvatarProfile, type MeshAvatarProfile, type AvatarProfile } from './avatar-profile.ts';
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
  private imageBytes = 0;
  readonly gaussian: GaussianStore;
  constructor(private directory: string | null = null) { this.gaussian=new GaussianStore(directory); }
  async initialize(): Promise<void> {
    if (this.directory) await mkdir(join(this.directory, 'assets', 'avatars'), { recursive: true, mode: 0o700 });
  }
  async importImage(input: Uint8Array): Promise<StoredImage> {
    const info = inspectImage(input), assetId = createHash('sha256').update(input).digest('hex');
    const result = { ...info, assetId, byteLength: input.byteLength };
    if (!this.directory&&this.metadata.has(assetId)) return result;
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
    this.metadata.set(assetId, result); return result;
  }
  async get(assetId: string): Promise<{ info: StoredImage; bytes: Uint8Array }> {
    if (typeof assetId !== 'string' || !validId(assetId)) throw new Error('ASSET_NOT_FOUND');
    const bytes = this.directory ? await readBounded(join(this.directory, 'assets', 'avatars', assetId), MAX_IMAGE_BYTES) : this.memory.get(assetId);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== assetId) throw new Error('ASSET_NOT_FOUND');
    const info = { ...inspectImage(bytes), assetId, byteLength: bytes.byteLength };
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
    if(p.back){const b=await this.get(p.back.assetId).catch(()=>{throw new Error('ASSET_NOT_FOUND');});back={...p.back,image:{width:b.info.width,height:b.info.height,mime:b.info.mime}};}
    return validateProfile({ ...p, ...(back?{back}:{}), image: { width: info.width, height: info.height, mime: info.mime } });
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
    const clean = profiles.map(validateProfile);
    if (new Set(clean.map(p => p.userId)).size !== clean.length) throw new Error('INVALID_AVATAR_PROFILE');
    await this.validateGaussianBudget(clean);
    for(const profile of clean)if(isGaussianProfile(profile))await this.gaussian.validateProfileAssets(profile);
    for(const id of new Set(clean.filter(isMeshProfile).map(profile=>profile.assetId)))await this.validateMeshAssets(id,studios);
    return clean;
  }
}
