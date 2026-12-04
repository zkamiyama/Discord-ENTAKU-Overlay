import type {EnvironmentInspection,EnvironmentPackageSummary,EnvironmentPeople} from '../../environment/types.ts';
import type {Theme} from '../../presets/schema.ts';
import type {StudioClient} from '../shared/client.ts';
import {SETTINGS_ERROR_MESSAGES} from './settings-errors.ts';
const get=<T extends HTMLElement>(id:string)=>document.getElementById('environment-package-'+id) as T;
const environmentFilename='entaku-environment.entaku.zip';
type SavePickerWindow=Window & {showSaveFilePicker?:(options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<FileSystemFileHandle>};
const pickerWindow=window as SavePickerWindow;
const errors:Record<string,string>={
 ...SETTINGS_ERROR_MESSAGES,
 SETTINGS_CONFLICT:'確認後に保存内容が変更されました。現在の設定を確認して、もう一度操作してください。',
 REVISION_CONFLICT:'確認後に設定が変更されました。ZIPを選び直し、内容を確認してから適用してください。',
 ENVIRONMENT_CONTEXT_CHANGED:'確認後に環境が変わりました。ZIPを選び直し、内容を確認してから適用してください。',
 ENVIRONMENT_INSPECTION_REQUIRED:'ZIPを選び直し、内容を確認してから適用してください。',
 ENVIRONMENT_READ_FAILED:'ZIPを最後まで読み込めませんでした。ディスクの状態を確認して、もう一度お試しください。',
 ENVIRONMENT_BUSY:'別の環境パッケージを処理しています。完了してからもう一度お試しください。',
 ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE:'保存ダイアログを開けません。「ブラウザーの設定でダウンロード」から保存できます。',
 ENVIRONMENT_SAVE_PATH_REJECTED:'保存先を選び直し、拡張子が .zip のファイル名を指定してください。',
 ENVIRONMENT_SAVE_DESTINATION_CHANGED:'選んだ保存先が変更されました。ファイル名と保存先を確認して選び直してください。',
 ENVIRONMENT_STORAGE_UNAVAILABLE:'一時フォルダーと保存先の空き容量や書き込み権限を確認してください。',
 ENVIRONMENT_DISK_FULL:'一時フォルダーまたは保存先の空き容量が不足しています。空き容量を増やすか、別のドライブを選んでください。',
 ENVIRONMENT_WRITE_FAILED:'保存先の空き容量と書き込み権限を確認してください。',
 ENVIRONMENT_ARCHIVE_INVALID:'ENTAKUの環境パッケージとして読み込めないZIPです。書き出し元で作り直してください。',
 ENVIRONMENT_ARCHIVE_CORRUPT:'ZIPが破損しています。ファイルをコピーし直してください。',
 ENVIRONMENT_BLOB_CORRUPT:'素材ファイルが破損しています。書き出し元でパッケージを作り直してください。',
 ENVIRONMENT_MANIFEST_MISSING:'環境設定が含まれていません。ENTAKUから書き出したZIPを選んでください。',
 ENVIRONMENT_MANIFEST_INVALID:'環境設定を読み込めません。ENTAKUのバージョンと書き出し元の設定を確認してください。',
 ENVIRONMENT_PACKAGE_CHANGED:'確認時からファイルが変わりました。ZIPを選び直してください。',
 ENVIRONMENT_FILE_LIMIT:'パッケージに含まれる素材の数が上限を超えています。',
 ENVIRONMENT_FILE_TOO_LARGE:'1つの素材ファイルの容量が上限を超えています。',
 ENVIRONMENT_EXPANSION_LIMIT:'展開した素材の容量がZIPに記録された値を超えています。書き出し元でZIPを作り直してください。',
 ENVIRONMENT_ICON_UNAVAILABLE:'Discordの標準アイコンを取得できませんでした。接続を確認してから書き出してください。',
 ENVIRONMENT_HASH_MISMATCH:'ファイルの内容を確認できませんでした。ZIPをコピーし直してください。',
 ENVIRONMENT_SCHEMA_UNSUPPORTED:'このパッケージの形式に対応していません。ENTAKUのバージョンを確認してください。',
 ENVIRONMENT_DEPENDENCY_MISSING:'必要な素材が不足しています。書き出し元で素材を確認してください。',
 STUDIO_DEPENDENCY_MISSING:'スタジオのモデルやテクスチャが不足しています。',
 STUDIO_BUNDLE_NOT_FOUND:'スタジオ素材が見つかりません。',
 GAUSSIAN_ASSET_NOT_FOUND:'3DGS素材が見つかりません。',
 ASSET_NOT_FOUND:'人物画像が見つかりません。',
 AVATAR_UNAVAILABLE:'Discordの標準アイコンを取得できませんでした。接続を確認してから書き出してください。',
 IMAGE_TOO_LARGE:'画像の容量が上限を超えています。',
 IMAGE_DIMENSIONS_REJECTED:'画像の大きさが上限を超えています。',
 STUDIO_STORE_FULL:'スタジオ・Meshモデルの保存枠（合計1 GiB・32件）を超えます。使うモデルを減らすか、読み込み先に既存モデルが多い場合は新しいデータフォルダーを指定してください。',
 GAUSSIAN_STORE_FULL:'3DGS素材の保存枠（合計1 GiB・128件）を超えます。使う3DGS素材を減らすか、読み込み先に既存素材が多い場合は新しいデータフォルダーを指定してください。',
 ASSET_STORE_FULL:'人物画像と保存時アイコンの保存枠を超えます。画像の数や容量を減らすか、読み込み先に既存画像が多い場合は新しいデータフォルダーを指定してください。',
 STUDIO_ARCHIVE_TOO_LARGE:'スタジオ・Meshモデルは、モデル本体と付属ファイルの合計が1モデルあたり640 MiBまでです。対象モデルのテクスチャやバッファを小さくして取り込み直してください。',
 GAUSSIAN_ARCHIVE_TOO_LARGE:'3DGS素材は、SPZ・PLYと付属ファイルの合計が1素材あたり640 MiBまでです。対象素材の点数や代理メッシュを減らして取り込み直してください。',
 ENVIRONMENT_PATH_REJECTED:'別のPCで扱えない素材名が含まれています。素材の名前を確認してください。',
 ENVIRONMENT_DUPLICATE_PATH:'大文字小文字や文字の表記を含め、同じ保存先になる素材があります。',
 ENVIRONMENT_REFERENCE_MISMATCH:'環境設定とZIP内の素材が一致していません。ENTAKUから書き出し直してください。',
 ASSET_FILENAME_REJECTED:'画像の名前または拡張子を確認してください。',
 ASSET_FILE_REJECTED:'素材の実ファイルを確認できません。編集した場合はENTAKUを再起動してから操作してください。',
 STUDIO_FILE_CORRUPT:'モデル素材が変更されたか、破損しています。編集を完了してENTAKUを再起動するか、元の素材を取り込み直してください。',
 GAUSSIAN_FILE_CORRUPT:'3DGS素材が変更されたか、破損しています。編集を完了してENTAKUを再起動するか、元の素材を取り込み直してください。',
 GAUSSIAN_OFFLINE_EDIT_PENDING:'3DGS素材に未反映の編集があります。ENTAKUを再起動してから環境を読み込んでください。',
};
type Operation='inspect'|'export'|'import';
const size=(bytes:number)=>{const unit=bytes>=1024*1024?'MiB':bytes>=1024?'KiB':'B',divisor=unit==='MiB'?1024*1024:unit==='KiB'?1024:1;return `${(bytes/divisor).toLocaleString('ja-JP',{maximumFractionDigits:1})} ${unit}`;};

export class EnvironmentPackagePanel {
 private readonly dialog=get<HTMLDialogElement>('dialog');
 private readonly input=get<HTMLInputElement>('file');
 private file:File|null=null;
 private inspection:EnvironmentInspection|null=null;
 private operation:Operation|null=null;
 private request=0;private stopped=false;
 private controller?:AbortController;
 private statusController?:AbortController;
 private nativeSaveAvailable:boolean|undefined;
 private statusVersion='';
 constructor(private readonly client:StudioClient,private readonly onApplied:()=>void,private readonly onPeople?:(people:EnvironmentPeople|null)=>void){
  get('open').onclick=()=>this.open();
  get('close').onclick=()=>this.dialog.close();
  get('export').onclick=()=>void this.export(false);
  get('download').onclick=()=>void this.export(true);
  get('cancel').onclick=()=>{
   const operation=this.operation;
   if(operation!=='inspect'&&operation!=='export')return;
   this.invalidate();if(operation==='inspect')this.clearSelection();
   if(this.nativeSaveAvailable===undefined)void this.refreshStatus();
   this.feedback(operation==='inspect'?'内容の確認を中止しました。':'書き出しの中止を要求しました。');
  };
  get('apply').onclick=()=>void this.apply();
  this.input.onchange=()=>void this.inspect(this.input.files?.[0]??null);
  this.dialog.addEventListener('cancel',event=>{if(this.operation==='export'||this.operation==='import')event.preventDefault();});
  this.dialog.addEventListener('close',()=>{this.invalidate();this.clearSelection();get('open').focus();});
  window.addEventListener('pagehide',()=>{this.stopped=true;this.invalidate();},{once:true});
  this.controls();
 }
 connectionChanged():void {
  this.controls();
  if(this.client.connected){void this.refreshStatus();return;}
  const interrupted=this.operation!==null;
  this.invalidate();this.nativeSaveAvailable=undefined;this.clearSelection();this.statusVersion='';this.onPeople?.(null);
  if(interrupted&&this.dialog.open)this.feedback('接続が切れました。再接続後に内容を確認してください。',true);
 }
 snapshotChanged():void {
  const state=this.client.state;if(!state||!this.client.connected)return;
  const version=`${state.serverEpoch}:${state.revision}`;
  if(version===this.statusVersion)return;
  this.statusVersion=version;void this.refreshStatus();
 }
 private open():void {
  if(this.dialog.open||this.stopped)return;
  this.feedback('');this.dialog.showModal();this.controls();void this.refreshStatus();
 }
 private async refreshStatus():Promise<void> {
  this.statusController?.abort();const controller=new AbortController();this.statusController=controller;
  try{
   const status=await this.client.environmentStatus(controller.signal);
   if(this.stopped||controller!==this.statusController||controller.signal.aborted)return;
   this.nativeSaveAvailable=status.nativeSaveAvailable===true;
   this.controls();this.preview(status.previewAvailable);
   this.onPeople?.(status.people??null);
  }catch(error){
   if(this.stopped||controller!==this.statusController||controller.signal.aborted||!this.dialog.open)return;
   this.nativeSaveAvailable??=false;this.controls();
   if(!this.operation&&!get('feedback').textContent)this.report(error,'環境情報を取得できませんでした。');
  }
 }
 private invalidate():void {
  this.request++;this.controller?.abort();this.controller=undefined;
  this.statusController?.abort();this.statusController=undefined;this.operation=null;this.controls();
 }
 private clearSelection():void {
  this.file=null;this.inspection=null;this.input.value='';get('review').hidden=true;
  get('filename').textContent='';get('summary').replaceChildren();this.controls();
 }
 private begin(operation:Operation):{request:number;controller:AbortController} {
  if(operation!=='inspect'){this.statusController?.abort();this.statusController=undefined;}
  this.controller?.abort();const controller=new AbortController();this.controller=controller;
  const request=++this.request;this.operation=operation;this.controls();return {request,controller};
 }
 private current(request:number,controller:AbortController):boolean {
  return !this.stopped&&this.dialog.open&&request===this.request&&controller===this.controller&&!controller.signal.aborted;
 }
 private finish(request:number,controller:AbortController):void {
  if(!this.current(request,controller))return;this.operation=null;this.controller=undefined;this.controls();
 }
 private controls():void {
  const committed=this.operation==='export'||this.operation==='import';
  const canChoose=this.nativeSaveAvailable||typeof pickerWindow.showSaveFilePicker==='function';
  const exportButton=get<HTMLButtonElement>('export');
  exportButton.hidden=this.nativeSaveAvailable!==undefined&&!canChoose;
  exportButton.disabled=!!this.operation||!this.client.connected||this.nativeSaveAvailable===undefined;
  get('save-hint').hidden=this.nativeSaveAvailable===undefined||!!canChoose;
  get<HTMLButtonElement>('download').disabled=!!this.operation||!this.client.connected;
  get<HTMLButtonElement>('apply').disabled=!!this.operation||!this.inspection||!this.file||!this.client.connected;
  get('cancel').hidden=this.operation!=='inspect'&&this.operation!=='export';
  this.input.disabled=committed;get<HTMLButtonElement>('close').disabled=committed;
  this.dialog.setAttribute('aria-busy',String(!!this.operation));
 }
 private feedback(message:string,error=false):void {const element=get('feedback');element.textContent=message;element.dataset.error=String(error);}
 private report(error:unknown,action:string):void {
  const code=error instanceof DOMException&&error.name==='QuotaExceededError'?'ENVIRONMENT_DISK_FULL':
   error instanceof DOMException&&['NotAllowedError','NoModificationAllowedError'].includes(error.name)?'ENVIRONMENT_WRITE_FAILED':
   error instanceof Error?error.message:'ENVIRONMENT_REQUEST_FAILED';
  this.feedback(action+(errors[code]??(/^[A-Z][A-Z_]+$/.test(code)?`ファイルと保存先を確認してください。（${code}）`:code)),true);
 }
 private preview(available:boolean):void {get('preview').hidden=!available;}
 private summary(summary:EnvironmentPackageSummary):void {
  const date=new Date(summary.createdAt),counts=summary.counts;
  const rows:[string,string][]=[['作成したENTAKU',summary.appVersion],['作成日時',Number.isFinite(date.getTime())?date.toLocaleString('ja-JP'):summary.createdAt],['画面テーマ',{system:'端末の設定',light:'ライト',dark:'ダーク'}[summary.theme]],
   ['保存した出演者',`${counts.people}人`],['スタジオモデル',`${counts.studioBundles}件`],['人物画像・標準アイコン',`${counts.images}件`],
   ['3DGS素材',`${counts.gaussians}件`],['ZIP内のファイル',`${counts.files}件`],['ZIP / 展開後',`${size(summary.archiveBytes)} / ${size(summary.unpackedBytes)}`]];
  get('summary').replaceChildren(...rows.map(([label,value])=>{const row=document.createElement('div'),term=document.createElement('dt'),detail=document.createElement('dd');term.textContent=label;detail.textContent=value;row.append(term,detail);return row;}));
 }
 private async inspect(file:File|null):Promise<void> {
  if(this.operation==='export'||this.operation==='import')return;
  const {request,controller}=this.begin('inspect');this.file=file;this.inspection=null;get('review').hidden=true;get('summary').replaceChildren();
  if(!file){this.feedback('');this.finish(request,controller);return;}
  this.feedback('パッケージの内容と素材を確認しています…');
  try{
   const inspection=await this.client.inspectEnvironment(file,controller.signal);
   if(!this.current(request,controller)||this.file!==file)return;
   this.inspection=inspection;get('filename').textContent=file.name;this.summary(inspection.summary);get('review').hidden=false;
   this.feedback('内容を確認しました。「この環境を適用」で反映できます。');
  }catch(error){if(this.current(request,controller)){this.clearSelection();this.report(error,'読み込めませんでした。');}}
  finally{this.finish(request,controller);}
 }
 private async export(download:boolean):Promise<void> {
  if(this.operation)return;
  const {request,controller}=this.begin('export');
  try{
   let file:FileSystemFileHandle|undefined;
   const native=!download&&this.nativeSaveAvailable===true;
   if(!download&&!native){
    this.feedback('ZIPの保存先を選んでください。');
    // Browsers require a live user gesture, so open the picker before requesting status.
    try{
     if(!pickerWindow.showSaveFilePicker)throw new Error('ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE');
     file=await pickerWindow.showSaveFilePicker({suggestedName:environmentFilename,types:[{description:'環境パッケージ（ZIP）',accept:{'application/zip':['.zip']}}]});
    }catch(error){
     if(error instanceof DOMException&&error.name==='AbortError'){
      if(this.current(request,controller))this.feedback('書き出しをキャンセルしました。');
      return;
     }
     throw new Error('ENVIRONMENT_SAVE_DIALOG_UNAVAILABLE');
    }
    if(!this.current(request,controller))return;
   }
   this.feedback(native?'保存先を選ぶと、ZIPの書き出しを開始します。':'設定と必要な素材をまとめています…');
   const status=await this.client.environmentStatus(controller.signal);
   if(!this.current(request,controller)||!this.client.state)return;
   this.nativeSaveAvailable=status.nativeSaveAvailable===true;
   this.controls();this.preview(status.previewAvailable);
   const input={theme:(document.getElementById('theme') as HTMLSelectElement).value as Theme,
    expectedRevision:this.client.state.revision,expectedGeneration:status.generation};
   if(native){
    const {saved}=await this.client.saveEnvironment(input,controller.signal);
    if(this.current(request,controller))this.feedback(saved?'選んだ保存先に環境パッケージを書き出しました。':'書き出しをキャンセルしました。');
   }else if(file){
    await this.client.exportEnvironmentToFile(input,file,controller.signal);
    if(this.current(request,controller))this.feedback(`${file.name} に環境パッケージを書き出しました。`);
   }else{
    const url=await this.client.prepareEnvironmentDownload(input,controller.signal);
    if(!this.current(request,controller))return;
    const link=document.createElement('a');link.href=url;link.download=environmentFilename;document.body.append(link);link.click();link.remove();
    this.feedback('ブラウザーでダウンロードを開始しました。');
   }
  }catch(error){if(this.current(request,controller))this.report(error,'書き出せませんでした。');}
  finally{this.finish(request,controller);}
 }
 private async apply():Promise<void> {
  if(this.operation||!this.file||!this.inspection)return;
  const file=this.file,inspection=this.inspection,{request,controller}=this.begin('import');this.feedback('素材を読み込み、環境を適用しています…');
  try{
   const result=await this.client.importEnvironment(file,{sha256:inspection.summary.sha256,expectedRevision:inspection.revision,expectedGeneration:inspection.generation},controller.signal);
   if(!this.current(request,controller)||this.file!==file||this.inspection!==inspection)return;
   const theme=document.getElementById('theme') as HTMLSelectElement;theme.value=result.theme;theme.dispatchEvent(new Event('change'));
   this.onApplied();this.clearSelection();this.preview(result.previewAvailable);
   void this.refreshStatus();
   this.feedback(result.previewAvailable?'環境を適用しました。保存時の出演者はプレビューで確認できます。':'環境を適用しました。');
  }catch(error){if(this.current(request,controller)){this.clearSelection();this.report(error,'適用できませんでした。');}}
  finally{this.finish(request,controller);}
 }
}
