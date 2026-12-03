import type {StudioBundle} from '../../studio/store.ts';
import {defaultMeshProfile,meshBounds,validateMeshProfile,type MeshAvatarProfile} from '../../assets/mesh-profile.ts';
import type {StudioClient} from '../shared/client.ts';
import {MeshPreview} from './mesh-preview.ts';
import {installNumericControls,syncNumericControls} from './numeric-controls.ts';
import {SETTINGS_ERROR_MESSAGES} from './settings-errors.ts';

const element=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const input=(id:string)=>element<HTMLInputElement>('mesh-'+id);
export const MESH_ERROR_MESSAGES:Record<string,string>={
  ...SETTINGS_ERROR_MESSAGES,
  INVALID_AVATAR_PROFILE:'アバターの設定が正しくありません。素材を選び直してください。',
  MESH_TRANSFORM_INVALID:'倍率は0より大きい数値、位置と向きは有限の数値で入力してください。',
  MESH_BOUNDS_INVALID:'高さのある3Dメッシュを選んでください。モデルの座標を確認してください。',
  MESH_GEOMETRY_MISSING:'表示できる3Dメッシュがありません。人物のメッシュを含むglTFを選んでください。',
  MESH_SPEECH_GEOMETRY_MISSING:'表示できる3Dメッシュがありません。人物のメッシュを含むglTFを選んでください。',
  MESH_SPEECH_BOUNDS_INVALID:'モデルの大きさを取得できません。座標と頂点データを確認してください。',
  MESH_ASSET_NOT_FOUND:'保存済みのモデルを読み込めません。必要なファイルをまとめて取り込み直してください。',
  AVATAR_TOO_WIDE:'顔の位置を基準にした身体の幅が2.8mを超えています。倍率・向き・顔の位置を調整してください。',
  AVATAR_TOO_TALL:'身体の高さが4mを超えています。倍率を小さくしてください。',
  STUDIO_ENTRY_REQUIRED:'読み込むGLB／glTFが複数ある場合は、下の「モデルのパス」に1つ指定してください。',
  STUDIO_ENTRY_NOT_FOUND:'指定したモデルがありません。ZIPやフォルダー内の相対パスを確認してください。',
  STUDIO_DEPENDENCY_MISSING:'モデルが参照する画像またはバッファがありません。付属ファイルも選ぶか、フォルダーやZIPごと取り込んでください。',
  STUDIO_PATH_REJECTED:'使えないファイルパスが含まれています。取り込み範囲の外へ出るパスや外部URLを除き、相対パスで書き出してください。',
  STUDIO_RESOURCE_REJECTED:'モデルが外部のファイルを参照しています。画像とバッファをモデルに含めてください。',
  STUDIO_BUNDLE_NOT_FOUND:'保存済みのモデルを読み込めません。必要なファイルをまとめて取り込み直してください。',
  STUDIO_FILE_NOT_FOUND:'モデルの付属ファイルを読み込めません。必要なファイルをまとめて取り込み直してください。',
  STUDIO_FILE_CORRUPT:'モデルが変更されたか、破損しています。編集を完了してENTAKUを再起動するか、元の素材を取り込み直してください。',
  STUDIO_TEXTURE_LOAD_FAILED:'テクスチャを読み込めません。画像の形式と参照先を確認してください。',
  STUDIO_GLTF_INVALID:'glTF 2.0として読み込めません。モデルを書き出し直してください。',
  STUDIO_GLTF_VERSION_UNSUPPORTED:'glTF 2.0形式でモデルを書き出してください。',
  STUDIO_GEOMETRY_INVALID:'モデルに使用できない頂点データがあります。モデルを書き出し直してください。',
  STUDIO_GEOMETRY_LIMIT:'モデルが大きすぎます。メッシュ数やポリゴン数を減らしてください。',
  STUDIO_FILE_LIMIT:'モデルと付属ファイルは合計256個以下にしてください。',
  STUDIO_FILE_TOO_LARGE:'1ファイルを512MiB以下にしてください。',
  STUDIO_ARCHIVE_TOO_LARGE:'ZIPは641MiB以下、展開後のモデルと付属ファイルの合計は640MiB以下にしてください。',
  STUDIO_ARCHIVE_INVALID:'ZIPを読み込めません。素材をまとめ直してください。',
  STUDIO_STORE_FULL:'モデルの保存上限に達しました。保存済みの素材を再利用してください。',
  STUDIO_DUPLICATE_PATH:'同名の付属ファイルが重複しています。フォルダーやZIPで元の構成を保持してください。',
};

function numeric(container:HTMLElement,key:string,label:string,min:number,max:number,step:number):void{
  const row=document.createElement('label');row.textContent=label;
  const field=document.createElement('input');field.type='number';field.id='mesh-'+key;field.step='any';field.value='0';
  field.dataset.sliderMin=String(min);field.dataset.sliderMax=String(max);field.dataset.sliderStep=String(step);
  row.append(field);container.append(row);
}

/** Owns an unsaved mesh selection and calibration. Only AvatarEditor commits it. */
export class MeshAvatarEditor {
  private base:MeshAvatarProfile|null=null;
  private preview:MeshPreview|null=null;
  private selectedId='';
  private userId='';
  private active=false;
  private closed=false;
  private verified=false;
  private io=false;
  private previewPending=false;
  private previewFailed=false;
  private generation=0;
  private load?:AbortController;
  private list?:AbortController;
  private readonly listeners=new AbortController();
  get pending():boolean{return this.io||this.previewPending;}
  get valid():boolean{try{this.draft();return this.verified&&!!this.preview&&!this.previewFailed;}catch{return false;}}

  constructor(private readonly client:StudioClient,private readonly changed:()=>void){
    const placement=element('mesh-placement');placement.replaceChildren();
    numeric(placement,'scale','倍率（元モデルの単位からmへ）',.01,3,.01);
    numeric(placement,'yaw','向き（度）',-180,180,1);
    numeric(placement,'offset-x','横位置（m）',-2,2,.01);
    numeric(placement,'offset-y','縦位置（m）',-2,2,.01);
    numeric(placement,'offset-z','前後位置（m）',-2,2,.01);
    const anchor=element('mesh-face-anchor');anchor.replaceChildren();
    for(const axis of ['x','y','z'])numeric(anchor,'face-'+axis,'顔の'+axis.toUpperCase()+'（元モデルの座標）',-2,2,.01);
    const options={signal:this.listeners.signal};
    element('mesh-import').addEventListener('click',()=>void this.import(),options);
    element('mesh-assets').addEventListener('change',()=>{
      const id=element<HTMLSelectElement>('mesh-assets').value;
      if(id)void this.select(id);else this.clear();
    },options);
    for(const source of ['files','folder'])input(source).addEventListener('change',()=>{
      input(source==='files'?'folder':'files').value='';
      const entries=[...(input(source).files??[])].filter(file=>/\.(?:glb|gltf)$/i.test(file.name));
      input('entry').value=entries.length===1?(entries[0]!.webkitRelativePath||entries[0]!.name):'';
    },options);
    for(const field of element('avatar-mesh-fields').querySelectorAll('input[type=number]'))field.addEventListener('input',()=>this.updatePreview(),options);
    installNumericControls();
  }

  async open(userId:string,profile?:MeshAvatarProfile):Promise<void>{
    this.userId=userId;input('files').value='';input('folder').value='';input('entry').value='';
    this.base=profile?structuredClone(profile):null;this.selectedId=profile?.assetId??'';this.verified=false;
    if(profile)this.writeFields(profile);
    if(this.active&&profile)void this.select(profile.assetId,profile);
    else this.status('モデルを選ぶか、GLB／glTFを取り込んでください。','empty');
    await this.refreshList();
  }

  setActive(active:boolean):void{
    if(this.closed||this.active===active)return;
    this.active=active;
    if(!active){
      this.cancel();this.list?.abort();this.list=undefined;
      this.preview?.dispose();this.preview=null;this.previewPending=false;return;
    }
    void this.refreshList();
    if(this.selectedId&&!this.verified)void this.select(this.selectedId,this.base??undefined);
    else this.updatePreview();
  }

  private status(message:string,phase:string,code=''):void{
    if(this.closed)return;
    const target=element('mesh-status');target.textContent=message;target.dataset.phase=phase;target.dataset.errorCode=code;
    this.changed();
  }
  private report(error:unknown):void{
    const code=error instanceof Error?error.message:'MESH_LOAD_FAILED';
    this.status(MESH_ERROR_MESSAGES[code]??'モデルを読み込み・表示できません。素材と設定を確認してください。','error',code);
  }
  private value(key:string):number{
    const value=input(key).value;if(value==='')throw new Error('MESH_TRANSFORM_INVALID');return Number(value);
  }
  private writeFields(profile:MeshAvatarProfile):void{
    for(const [key,value] of Object.entries({scale:profile.scale,yaw:profile.yawRad*180/Math.PI,'offset-x':profile.offsetX,'offset-y':profile.offsetY,'offset-z':profile.offsetZ,
      'face-x':profile.faceAnchor[0],'face-y':profile.faceAnchor[1],'face-z':profile.faceAnchor[2]}))input(key).value=String(value);
    syncNumericControls();
  }
  draft():MeshAvatarProfile{
    if(!this.base)throw new Error('MESH_ASSET_NOT_FOUND');
    return validateMeshProfile({...this.base,userId:this.userId,scale:this.value('scale'),yawRad:this.value('yaw')*Math.PI/180,
      offsetX:this.value('offset-x'),offsetY:this.value('offset-y'),offsetZ:this.value('offset-z'),
      faceAnchor:[this.value('face-x'),this.value('face-y'),this.value('face-z')]});
  }
  private ensurePreview():MeshPreview{
    if(!this.preview){
      let preview:MeshPreview|undefined;
      preview=new MeshPreview(element<HTMLCanvasElement>('mesh-3d-preview'),this.client,status=>{
        if(this.closed||!this.active||!preview||this.preview!==preview)return;
        // Inspection can finish before the selected profile is calibrated.
        // A previous visual's late completion cannot bless this new selection.
        if(status.phase==='ready'&&!this.verified){this.previewPending=false;this.changed();return;}
        this.previewPending=status.phase==='loading';this.previewFailed=status.phase==='error';
        if(status.phase==='error')this.report(new Error(status.code??'MESH_LOAD_FAILED'));
        else if(status.phase==='loading')this.status('モデルとPBRマテリアルを読み込んでいます。','loading');
        else if(status.phase==='ready')this.status('利用可能です。「適用」で本番の映像へ反映します。','ready');
        else this.changed();
      });
      this.preview=preview;
    }
    return this.preview;
  }
  private updatePreview():void{
    if(this.closed||!this.active)return;
    if(!this.base||!this.verified){this.changed();return;}
    try{
      const profile=this.draft(),b=meshBounds(profile);
      element('mesh-size').textContent=`幅 ${(b.right-b.left).toFixed(2)}m × 高さ ${(b.top-b.bottom).toFixed(2)}m × 奥行き ${(b.front-b.back).toFixed(2)}m`;
      this.ensurePreview().update(profile);
      if(!this.previewPending&&!this.previewFailed)this.status('利用可能です。「適用」で本番の映像へ反映します。','ready');
    }catch(error){this.report(error);}
    this.changed();syncNumericControls();
  }
  private cancel():void{
    this.generation++;this.load?.abort();this.load=undefined;this.io=false;
    element<HTMLButtonElement>('mesh-import').disabled=false;
  }
  private clear():void{
    this.cancel();this.base=null;this.selectedId='';this.verified=false;this.previewPending=false;this.previewFailed=false;
    this.preview?.dispose();this.preview=null;element('mesh-size').textContent='';
    this.status('モデルを選ぶか、GLB／glTFを取り込んでください。','empty');
  }
  private remember(bundle:StudioBundle):void{
    const select=element<HTMLSelectElement>('mesh-assets');
    if(![...select.options].some(option=>option.value===bundle.bundleId))select.add(new Option(bundle.entry,bundle.bundleId));
    select.value=this.selectedId;
  }
  private async refreshList():Promise<void>{
    this.list?.abort();const controller=new AbortController();this.list=controller;
    try{
      const bundles=await this.client.localJson<StudioBundle[]>('/api/studio/bundles',{signal:controller.signal});
      if(this.closed||controller.signal.aborted||this.list!==controller)return;
      const select=element<HTMLSelectElement>('mesh-assets');select.replaceChildren(new Option('モデルを選択',''));
      for(const bundle of bundles)select.add(new Option(bundle.entry,bundle.bundleId));select.value=this.selectedId;
    }catch(error){if(!this.closed&&!controller.signal.aborted&&!this.base&&!this.io)this.report(error);}
    finally{if(this.list===controller)this.list=undefined;}
  }
  private async select(assetId:string,profile?:MeshAvatarProfile,known?:StudioBundle):Promise<void>{
    this.cancel();const generation=this.generation,controller=new AbortController();this.load=controller;
    this.selectedId=assetId;this.verified=false;this.base=profile?structuredClone(profile):null;this.io=true;this.previewFailed=false;
    element<HTMLButtonElement>('mesh-import').disabled=true;
    element<HTMLSelectElement>('mesh-assets').value=assetId;this.status('モデルとPBRマテリアルを確認しています。','loading');
    try{
      const bundle=known??await this.client.localJson<StudioBundle>('/api/studio/bundles/'+assetId,{signal:controller.signal});
      if(this.closed||!this.active||generation!==this.generation)return;
      const bounds=await this.ensurePreview().inspect(assetId,controller.signal);
      if(this.closed||!this.active||generation!==this.generation)return;
      this.base=profile?validateMeshProfile({...profile,userId:this.userId,assetId,bounds}):defaultMeshProfile(this.userId,assetId,bounds);
      this.verified=true;this.writeFields(this.base);this.remember(bundle);this.updatePreview();
    }catch(error){if(!this.closed&&!controller.signal.aborted&&generation===this.generation){this.previewFailed=true;this.previewPending=false;this.report(error);}}
    finally{if(!this.closed&&generation===this.generation){this.io=false;this.load=undefined;element<HTMLButtonElement>('mesh-import').disabled=false;this.changed();}}
  }
  private async import():Promise<void>{
    if(this.io||this.closed||!this.active)return;
    const files=[...(input('files').files??[]),...(input('folder').files??[])];
    if(!files.length){this.status('GLB／glTFと付属ファイル、またはZIPやフォルダーを選んでください。','empty');return;}
    this.cancel();const generation=this.generation,controller=new AbortController();this.load=controller;this.io=true;
    element<HTMLButtonElement>('mesh-import').disabled=true;this.status('素材を検証して取り込んでいます。','loading');
    try{
      const bundle=await this.client.importStudio(files,input('entry').value.trim()||undefined,controller.signal);
      if(this.closed||!this.active||generation!==this.generation)return;
      await this.select(bundle.bundleId,undefined,bundle);if(!this.closed&&this.active)void this.refreshList();
    }catch(error){if(!this.closed&&!controller.signal.aborted&&generation===this.generation)this.report(error);}
    finally{if(!this.closed&&generation===this.generation){this.io=false;this.load=undefined;element<HTMLButtonElement>('mesh-import').disabled=false;this.changed();}}
  }
  dispose():void{
    if(this.closed)return;this.closed=true;this.active=false;
    this.generation++;this.load?.abort();this.list?.abort();this.listeners.abort();this.preview?.dispose();this.preview=null;
  }
}
