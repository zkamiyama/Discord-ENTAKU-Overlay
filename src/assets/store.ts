import type {ImportInput} from './import-batch.ts';
import {type ImageInfo} from './image.ts';
import {GaussianStore} from './gaussian-store.ts';
import {GAUSSIAN_LIMITS,type GaussianAvatarProfile} from './gaussian-profile.ts';
import { validateProfile, isGaussianProfile, isMeshProfile, isImageProfile, type ImageAvatarProfile, type MeshAvatarProfile, type AvatarProfile } from './avatar-profile.ts';
import type {StudioStore} from '../studio/store.ts';
import {EditableImageStore,type ImageImport,type StoredImage} from './image-store.ts';
export {imageContentId,validateImageFilename,type ImageImport,type StoredImage} from './image-store.ts';
/** null directory is the safe-mode / test memory store, never a disk fallback. */
export class AvatarStore {
  private images:EditableImageStore;
  readonly gaussian:GaussianStore;
  constructor(directory:string|null=null){this.images=new EditableImageStore(directory);this.gaussian=new GaussianStore(directory);}
  async initialize():Promise<void>{await this.images.initialize();await this.gaussian.initialize();}
  async importImage(input:Uint8Array,filename?:string):Promise<StoredImage>{return (await this.images.importImages([{bytes:input,...(filename===undefined?{}:{filename})}]))[0]!;}
  async importImages(input:readonly ImportInput<ImageImport>[]):Promise<StoredImage[]>{return this.images.importImages(input);}
  async get(assetId:string):Promise<{info:StoredImage;bytes:Uint8Array}>{return this.images.get(assetId);}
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
      try{
        hydrated.push(validateProfile({...profile,...(front?{image:this.profileImage(front.info)}:{}),
          ...(profile.back&&back?{back:{...profile.back,image:this.profileImage(back.info)}}:{})}));
      }catch{
        // A changed image may need its face crop calibrated again. Preserve the
        // saved assignment while allowing unrelated participants to start.
        console.warn('ASSET_PROFILE_RECALIBRATION_REQUIRED: '+profile.userId);
        hydrated.push(profile);
      }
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
