import type {NoteIntroductionSettings,NoteIntroductionState} from '../../contracts/note-introduction.ts';
import {validateNoteIntroductionSettings} from '../../note-introduction/settings.ts';
import {normalizeMisskeyInstance} from '../../misskey/settings.ts';
import type {StudioClient} from '../shared/client.ts';

const get=<T extends HTMLElement>(id:string)=>document.getElementById('note-introduction-'+id) as T;
type Settings={generation:number;settings:NoteIntroductionSettings};
const labels:Record<NoteIntroductionState['status'],string>={disabled:'無効',idle:'URL待ち',loading:'取得中',showing:'紹介中',error:'取得できませんでした'};
const errors:Record<string,string>={
  SETTINGS_CONFLICT:'設定が別の操作で変更されました。現在の設定を読み直しました。変更を確認して、もう一度保存してください。',
  SETTINGS_WRITE_FAILED:'設定を保存できませんでした。以前の設定を維持しています。',
  NOTE_INTRODUCTION_SETTINGS_INVALID:'許可インスタンスは重複なしで最大8件です。自動紹介を有効にするときは1件以上指定してください。',
  NOTE_INTRODUCTION_INSTANCE_INVALID:'許可インスタンスは公開ホスト名か https:// で始まるURLを1行に1つ入力してください。ポート・認証情報・パスは指定できません。',
  NOTE_INTRODUCTION_STATE_INVALID:'表示状態を確認できませんでした。接続を確認してください。',
  NOTE_INTRODUCTION_NOT_FOUND:'ノートが見つかりません。削除されている場合もあります。',
  NOTE_INTRODUCTION_NOT_PUBLIC:'設定で許可されている公開範囲のノートではありません。',
  NOTE_INTRODUCTION_SENSITIVE:'CW・センシティブ指定のノートは紹介しません。',
  NOTE_INTRODUCTION_INVALID_NOTE:'紹介できる形式のノートではありません。',
  NOTE_INTRODUCTION_EMPTY:'表示できる本文がありません。',
  NOTE_INTRODUCTION_TIMEOUT:'取得が時間切れになりました。',
  NOTE_INTRODUCTION_RATE_LIMITED:'インスタンスの取得制限に達しました。時間を置いてお試しください。',
  NOTE_INTRODUCTION_RESPONSE_TOO_LARGE:'ノートのデータ量が上限を超えています。',
  NOTE_INTRODUCTION_UNAVAILABLE:'インスタンスからノートを取得できませんでした。',
  NOTE_INTRODUCTION_REQUEST_FAILED:'操作を完了できませんでした。接続を確認してください。',
};
const changed='紹介対象が更新されました。現在の表示を確認してから、もう一度取り下げてください。';

export class NoteIntroductionPanel {
  private current:Settings|null=null;
  private state:NoteIntroductionState|null=null;
  private loading=false;private busy=false;private dismissing=false;
  private refreshPending=false;private dirty=false;
  private request=0;private dismissRequest=0;private stopped=false;
  constructor(private readonly client:StudioClient){
    client.onNoteIntroduction=state=>{
      // Configuration changes reset the feed, including when another Dock
      // saves them. Coalesce refreshes without replacing an unsaved form or active save.
      if(state&&state.revision!==this.state?.revision&&(state.status==='idle'||state.status==='disabled'))this.refreshPending=true;
      this.state=state;this.render();
      if(state&&(!this.current||this.refreshPending))void this.load();
    };
    client.watchNoteIntroduction();
    get<HTMLFormElement>('form').onsubmit=event=>{event.preventDefault();void this.save();};
    get<HTMLFormElement>('form').oninput=()=>{this.dirty=true;};
    get('dismiss').onclick=()=>void this.dismiss();
    get<HTMLDetailsElement>('panel').addEventListener('toggle',()=>{if(!this.current)void this.load();});
    window.addEventListener('pagehide',()=>{this.stopped=true;this.request++;this.dismissRequest++;},{once:true});
    this.renderSettings();this.render();
  }
  connectionChanged():void {
    if(!this.client.connected){
      this.request++;this.dismissRequest++;this.loading=false;this.busy=false;this.dismissing=false;this.refreshPending=false;
      // Keep a draft and its baseline across reconnects; save checks the latest
      // settings before writing, including changes made while disconnected.
      if(!this.dirty){this.current=null;this.renderSettings();}
    }else if(!this.current)void this.load();
    this.controls();
  }
  reloadSettings():void {
    this.request++;this.loading=false;this.busy=false;this.refreshPending=false;this.current=null;this.renderSettings();this.controls();void this.load();
  }
  private active(request:number):boolean{return !this.stopped&&request===this.request;}
  private feedback(message:string,error=false):void {
    const output=get('feedback');output.textContent=message;output.dataset.error=String(error);
  }
  private report(error:unknown):void {
    const code=error instanceof Error?error.message:'';
    this.feedback(errors[code]??(/CONFLICT$/.test(code)?changed:code&&!/^[A-Z_0-9]+$/.test(code)?code:'操作を完了できませんでした。接続と設定を確認してください。'),true);
  }
  private controls():void {
    const ready=this.client.connected&&!!this.current&&!this.busy&&!this.loading;
    get<HTMLButtonElement>('save').disabled=!ready;
    get<HTMLInputElement>('enabled').disabled=!ready;get<HTMLInputElement>('home').disabled=!ready;get<HTMLTextAreaElement>('instances').disabled=!ready;
    get<HTMLButtonElement>('dismiss').disabled=!this.client.connected||this.dismissing||!(this.state?.card||this.state?.pendingUrl);
    get('settings').setAttribute('aria-busy',String(this.loading||this.busy));
  }
  private renderSettings():void {
    const settings=this.current?.settings;
    get<HTMLInputElement>('enabled').checked=settings?.enabled??false;
    get<HTMLInputElement>('home').checked=settings?.includeHome??false;
    get<HTMLTextAreaElement>('instances').value=settings?.instances.join('\n')??'';
    this.dirty=false;
  }
  private readSettings():NoteIntroductionSettings {
    const lines=get<HTMLTextAreaElement>('instances').value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
    let instances:string[];
    try{instances=lines.map(value=>normalizeMisskeyInstance(/^[a-z][a-z0-9+.-]*:/i.test(value)?value:`https://${value}`));}
    catch{throw new Error('NOTE_INTRODUCTION_INSTANCE_INVALID');}
    return validateNoteIntroductionSettings({schemaVersion:1,enabled:get<HTMLInputElement>('enabled').checked,
      instances,includeHome:get<HTMLInputElement>('home').checked});
  }
  private render():void {
    const state=this.state,card=state?.card;
    get('badge').textContent=state?labels[state.status]:'接続待ち';
    const status=get('status');status.dataset.status=state?.status??'disconnected';
    const descriptions:Record<NoteIntroductionState['status'],string>={
      disabled:'自動紹介は無効になっています。紹介の設定で有効にできます。',idle:'VCチャットのノートURLを待っています。',
      loading:card?'次のノートを取得しています。':'ノートを取得しています。',showing:'映像に表示しています。',error:'ノートを取得できませんでした。',
    };
    status.textContent=state?(state.errorCode?errors[state.errorCode]??descriptions[state.status]:descriptions[state.status]):'ENTAKUとの接続待ちです。';
    if(state?.retryAt)status.textContent+=` ${new Date(state.retryAt).toLocaleTimeString('ja-JP')}以降にお試しください。`;
    get('current').hidden=!card;
    const link=get<HTMLAnchorElement>('link');
    link.textContent=card?`${card.authorName||card.username} @${card.username}`:'';
    if(card)link.href=card.url;else link.removeAttribute('href');
    get('body').textContent=card?.text??'';
    get('source').textContent=card?[new URL(card.instanceUrl).host,card.introducedBy?`${card.introducedBy} からの紹介`:'',card.attachmentCount?`添付 ${card.attachmentCount}件`:''].filter(Boolean).join(' · '):'';
    get('pending').hidden=!state?.pendingUrl;
    const pending=get<HTMLAnchorElement>('pending-link');pending.textContent=state?.pendingUrl??'';
    if(state?.pendingUrl)pending.href=state.pendingUrl;else pending.removeAttribute('href');
    this.controls();
  }
  private async load():Promise<void> {
    if(this.stopped||this.loading||this.busy||this.current&&this.dirty||!this.client.connected)return;
    this.loading=true;this.refreshPending=false;const request=++this.request;this.controls();
    try{const value=await this.client.noteIntroductionSettings();if(this.active(request)){this.current=value;this.renderSettings();}}
    catch(error){if(this.active(request))this.report(error);}
    finally{if(this.active(request)){this.loading=false;this.controls();if(this.refreshPending)void this.load();}}
  }
  private async save():Promise<void> {
    if(this.stopped||this.busy||this.loading||!this.current||!this.client.connected)return;
    let settings:NoteIntroductionSettings;
    try{settings=this.readSettings();}catch(error){this.report(error);return;}
    const baseline=this.current,request=++this.request;this.busy=true;this.controls();
    this.feedback('設定を保存しています…');
    try{
      const latest=await this.client.noteIntroductionSettings();
      if(!this.active(request))return;
      // The generation also changes for unrelated stage edits. Rebase only
      // when this feature's settings still match what the operator saw.
      if(JSON.stringify(latest.settings)!==JSON.stringify(baseline.settings)){
        this.current=latest;this.renderSettings();throw new Error('SETTINGS_CONFLICT');
      }
      const saved=await this.client.setNoteIntroductionSettings(settings,latest.generation);
      if(!this.active(request))return;
      this.current=saved;this.renderSettings();
      this.feedback(saved.settings.enabled?'設定を保存し、反映しました。':'設定を保存し、自動紹介を無効にしました。');
    }catch(error){
      if(!this.active(request))return;
      if(error instanceof Error&&error.message==='SETTINGS_CONFLICT'){
        try{const latest=await this.client.noteIntroductionSettings();if(this.active(request)){this.current=latest;this.renderSettings();}}catch{/* Keep the original conflict visible. */}
      }
      if(this.active(request))this.report(error);
    }finally{if(this.active(request)){this.busy=false;this.controls();if(this.refreshPending)void this.load();}}
  }
  private async dismiss():Promise<void> {
    if(this.dismissing||!this.client.connected||!this.state||!(this.state.card||this.state.pendingUrl))return;
    const revision=this.state.revision,request=++this.dismissRequest;this.dismissing=true;this.controls();
    try{
      await this.client.dismissNoteIntroduction(revision);
      if(!this.stopped&&request===this.dismissRequest)this.feedback('紹介を取り下げました。次のノートURLから再開します。');
    }catch(error){if(!this.stopped&&request===this.dismissRequest)this.report(error);}
    finally{if(!this.stopped&&request===this.dismissRequest){this.dismissing=false;this.controls();}}
  }
}
