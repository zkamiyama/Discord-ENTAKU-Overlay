import {MISSKEY_REJECTION_LOG_LIMIT,type MisskeySettings,type MisskeyState,type MisskeyRejectReason,type MisskeyRejectionLog} from '../../contracts/misskey.ts';
import {normalizeMisskeyInstance,normalizeMisskeyTag,validateMisskeyLifetime,validateMisskeySettings} from '../../misskey/settings.ts';
import {StudioClient} from '../shared/client.ts';
const get=<T extends HTMLElement>(id:string)=>document.getElementById('misskey-'+id) as T;
const labels:Record<string,string>={disabled:'停止中',connecting:'購読を接続中',live:'受信中',reconnecting:'再接続を待機中',error:'接続を確認してください'};
const reasons:Record<MisskeyRejectReason,string>={'invalid':'不正なデータ','not-public':'公開範囲','remote':'別インスタンス','wrong-tag':'対象外タグ','sensitive':'CW・センシティブ','empty':'本文なし','blocked-word':'除外語句','blocked-user':'除外投稿者','repetition':'反復','duplicate':'重複','user-limit':'投稿者の上限','queue-full':'待機上限','too-old':'期限外','rate-limit':'短時間の大量投稿'};
const rejectionDescriptions:Record<MisskeyRejectReason,string>={
 'invalid':'ノートの形式を確認できませんでした','not-public':'設定で許可していない公開範囲です','remote':'指定インスタンス以外の投稿者です',
 'wrong-tag':'対象のハッシュタグがありません','sensitive':'CWまたはセンシティブ指定があります','empty':'表示できる本文がありません',
 'blocked-word':'除外語句に一致しました','blocked-user':'除外する投稿者に登録されています','repetition':'同じ表現の反復を検出しました',
 'duplicate':'すでに受信した内容と重複しています','user-limit':'同じ投稿者の新しいノートを優先し、上限を超えた古いノートを除外しました','queue-full':'待機中のノートが上限に達しています',
 'too-old':'取得対象の時間範囲外です','rate-limit':'短時間の投稿数が上限に達しています',
};
const errors:Record<string,string>={SETTINGS_CONFLICT:'設定が別の操作で更新されました。現在の値を読み直しました。変更を確認してもう一度保存してください。',MISSKEY_INSTANCE_INVALID:'インスタンスは公開ホスト名か https:// で始まるURLを入力してください。ポート・認証情報・パスは指定できません。',MISSKEY_TAG_INVALID:'ハッシュタグは1つ入力してください。先頭の # は省略できます。空白や途中の # は使えません。',MISSKEY_LIFETIME_INVALID:'表示時間は0秒以上で指定してください。0秒は時間制限なしです。',MISSKEY_SETTINGS_INVALID:'接続先・タグ・表示上限・除外リストを確認してください。',SETTINGS_WRITE_FAILED:'設定を保存できませんでした。以前の設定を維持しています。'};
/** Keep integer milliseconds exact when editing decimal seconds. Binary
 * multiplication would reject values such as 1.001 and lose large saved values. */
function lifetimeMilliseconds(seconds:string):number {
 const match=/^([+-]?)(\d*\.?\d+)(?:e([+-]?\d+))?$/i.exec(seconds);
 if(!match)throw new Error('MISSKEY_LIFETIME_INVALID');
 const [whole,fraction='']=match[2]!.split('.'),digits=(whole!+fraction).replace(/^0+/,'');
 if(!digits)return 0;
 const shift=3+Number(match[3]??0)-fraction.length,length=digits.length+shift;
 if(match[1]==='-'||!Number.isSafeInteger(shift)||length<1||length>16||shift<0&&!/^0+$/.test(digits.slice(shift)))throw new Error('MISSKEY_LIFETIME_INVALID');
 const milliseconds=shift<0?digits.slice(0,shift):digits+'0'.repeat(shift);
 return validateMisskeyLifetime(Number(milliseconds));
}
function lifetimeSeconds(milliseconds:number):string {
 const value=BigInt(milliseconds),fraction=(value%1000n).toString().padStart(3,'0').replace(/0+$/,'');
 return String(value/1000n)+(fraction?'.'+fraction:'');
}
export class MisskeyPanel {
 private current:{generation:number;settings:MisskeySettings}|null=null;
 private loading=false;private busy=false;private request=0;private controlRequest=0;private stopped=false;
 private lastState:MisskeyState|null=null;
 private rejectionsLoading=false;private rejectionsPending=false;private rejectionsRequest=0;
 private rejectionsAbort:AbortController|null=null;
 constructor(private client:StudioClient){
  client.onMisskey=state=>{
   const previous=this.lastState,sourceChanged=!state||!previous||state.instanceUrl!==previous.instanceUrl||state.hashtag!==previous.hashtag;
   this.lastState=state;this.render(state);
   if(sourceChanged)this.resetRejections();
   if(state&&(sourceChanged||state.revision!==previous?.revision||JSON.stringify(state.rejected)!==JSON.stringify(previous?.rejected)))this.refreshRejections();
   if(state&&!this.current)void this.load();
  };
  client.watchMisskey();
  get<HTMLFormElement>('form').onsubmit=e=>{e.preventDefault();void this.save();};
  get<HTMLButtonElement>('clear').onclick=()=>void this.control('clear');
  get<HTMLButtonElement>('pause').onclick=()=>void this.control('pause',!this.lastState?.paused);
  get<HTMLDetailsElement>('panel').addEventListener('toggle',()=>{if(!this.current&&!this.loading)void this.load();this.rejectionsToggled();});
  get<HTMLDetailsElement>('rejections-panel').addEventListener('toggle',()=>this.rejectionsToggled());
  window.addEventListener('pagehide',()=>{this.stopped=true;this.request++;this.resetRejections();},{once:true});
 }
 reloadSettings():void {
  this.request++;this.loading=false;this.current=null;this.resetRejections();this.refreshRejections();
  void this.load();
 }
 private rejectionsExpanded():boolean{return get<HTMLDetailsElement>('panel').open&&get<HTMLDetailsElement>('rejections-panel').open;}
 private rejectionsToggled():void {
  if(this.rejectionsExpanded())this.refreshRejections();else this.resetRejections();
 }
 private rejectionsStatus(message:string,error=false):void {
  const status=get('rejections-status');status.textContent=message;status.dataset.error=String(error);
 }
 private resetRejections():void {
  this.rejectionsRequest++;this.rejectionsPending=false;this.rejectionsAbort?.abort();
  get('rejections-list').replaceChildren();get('rejections-panel').setAttribute('aria-busy','false');
  this.rejectionsStatus(this.lastState?`開くと直近${MISSKEY_REJECTION_LOG_LIMIT}件までの除外履歴を確認できます。`:'ENTAKUとの接続待ちです。');
 }
 private refreshRejections():void {
  if(this.stopped||!this.lastState||!this.rejectionsExpanded())return;
  this.rejectionsPending=true;void this.loadRejections();
 }
 private async loadRejections():Promise<void> {
  if(this.rejectionsLoading||!this.rejectionsPending||this.stopped||!this.lastState||!this.rejectionsExpanded())return;
  this.rejectionsLoading=true;this.rejectionsPending=false;
  const request=this.rejectionsRequest,abort=new AbortController();this.rejectionsAbort=abort;
  get('rejections-panel').setAttribute('aria-busy','true');this.rejectionsStatus('除外されたノートを読み込んでいます…');
  try{
   const log=await this.client.misskeyRejections(abort.signal);
   if(this.stopped||request!==this.rejectionsRequest||!this.rejectionsExpanded())return;
   if(log.instanceUrl!==this.lastState?.instanceUrl||log.hashtag!==this.lastState.hashtag)throw new Error('MISSKEY_REJECTIONS_CONTEXT_CHANGED');
   this.renderRejections(log);
  }catch{
   if(!this.stopped&&request===this.rejectionsRequest&&this.rejectionsExpanded()){
    get('rejections-list').replaceChildren();this.rejectionsStatus('除外されたノートを取得できませんでした。接続を確認し、閉じて開き直してください。',true);
   }
  }finally{
   this.rejectionsLoading=false;if(this.rejectionsAbort===abort)this.rejectionsAbort=null;
   if(request===this.rejectionsRequest)get('rejections-panel').setAttribute('aria-busy','false');
   if(this.rejectionsPending)void this.loadRejections();
  }
 }
 private renderRejections(log:MisskeyRejectionLog):void {
  const list=get('rejections-list');list.replaceChildren();
  for(const entry of log.entries){
   const item=document.createElement('li');item.className='misskey-rejection';item.dataset.reason=entry.reason;item.dataset.sequence=String(entry.sequence);
   const reason=document.createElement('p');reason.className='misskey-rejection-reason';reason.textContent=rejectionDescriptions[entry.reason];
   const author=document.createElement('p');author.className='misskey-rejection-author';
   author.textContent=entry.username?`${entry.authorName?entry.authorName+' ':''}@${entry.username}`:entry.authorName??(entry.userId?'投稿者ID: '+entry.userId:'投稿者不明');
   const date=new Date(entry.at),time=document.createElement('time');
   if(Number.isNaN(date.getTime()))time.textContent='時刻不明';else{time.dateTime=date.toISOString();time.textContent=date.toLocaleString('ja-JP');}
   const body=document.createElement('p');body.className='misskey-rejection-preview';body.textContent=entry.preview??'本文は表示しません。';
   item.append(reason,author,time,body);
   if(entry.truncated){const truncated=document.createElement('small');truncated.textContent='本文は一部を省略しています。';item.append(truncated);}
   if(entry.url){const link=document.createElement('a');link.href=entry.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='元のノートを開く';item.append(link);}
   list.append(item);
  }
  this.rejectionsStatus(log.entries.length?`直近${log.entries.length}件を表示しています。`:'除外されたノートはありません。');
 }
 private fill(settings:MisskeySettings):void{
  get<HTMLInputElement>('enabled').checked=settings.enabled;get<HTMLInputElement>('instance').value=settings.instanceUrl;
  get<HTMLInputElement>('tag').value=settings.hashtag;get<HTMLInputElement>('local').checked=settings.localOnly;get<HTMLInputElement>('home').checked=settings.includeHome;
  get<HTMLInputElement>('max').value=String(settings.maxCards);get<HTMLInputElement>('per-user').value=String(settings.maxPerUser);
  get<HTMLInputElement>('lifetime').value=lifetimeSeconds(settings.lifetimeMs);get<HTMLInputElement>('characters').value=String(settings.maxCharacters);
  get<HTMLTextAreaElement>('words').value=settings.blockedWords.join('\n');get<HTMLTextAreaElement>('users').value=settings.blockedUsers.join('\n');
 }
 private read():MisskeySettings{
  const lines=(id:string)=>get<HTMLTextAreaElement>(id).value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const instance=get<HTMLInputElement>('instance').value.trim();let instanceUrl:string,hashtag:string;
  // Accept a hostname in the Dock, then use the same strict source validators
  // as the server. An explicit unsupported scheme is never silently rewritten.
  try{instanceUrl=normalizeMisskeyInstance(/^[a-z][a-z0-9+.-]*:/i.test(instance)?instance:`https://${instance}`);}
  catch{throw new Error('MISSKEY_INSTANCE_INVALID');}
  try{hashtag=normalizeMisskeyTag(get<HTMLInputElement>('tag').value);}
  catch{throw new Error('MISSKEY_TAG_INVALID');}
  let lifetimeMs:number;
  try{lifetimeMs=lifetimeMilliseconds(get<HTMLInputElement>('lifetime').value);}
  catch{throw new Error('MISSKEY_LIFETIME_INVALID');}
  return validateMisskeySettings({enabled:get<HTMLInputElement>('enabled').checked,instanceUrl,hashtag,
   localOnly:get<HTMLInputElement>('local').checked,includeHome:get<HTMLInputElement>('home').checked,maxCards:get<HTMLInputElement>('max').valueAsNumber,maxPerUser:get<HTMLInputElement>('per-user').valueAsNumber,
   lifetimeMs,maxCharacters:get<HTMLInputElement>('characters').valueAsNumber,blockedWords:lines('words'),blockedUsers:lines('users')});
 }
 private async load():Promise<void>{
  if(this.loading||this.stopped)return;this.loading=true;const request=++this.request;
  try{const value=await this.client.misskeySettings();if(this.stopped||request!==this.request)return;this.current=value;this.fill(value.settings);}
  catch(error){if(!this.stopped&&request===this.request)this.feedback(error);}
  finally{if(request===this.request){this.loading=false;get<HTMLButtonElement>('save').disabled=!this.current||this.busy;}}
 }
 private feedback(error:unknown):void{const code=error instanceof Error?error.message:String(error);get('feedback').textContent=errors[code]??code;get('feedback').dataset.error='true';}
 private async save():Promise<void>{
  if(!this.current||this.busy||this.loading||this.stopped)return;
  let draft:MisskeySettings;try{draft=this.read();}catch(error){this.feedback(error);return;}
  const baseline=this.current;this.busy=true;get<HTMLButtonElement>('save').disabled=true;
  try{
   // The generation covers all settings. An unrelated camera or studio edit
   // must not invalidate this draft; another Misskey edit still needs review.
   const current=await this.client.misskeySettings();if(this.stopped||this.current!==baseline)return;
   if(JSON.stringify(current.settings)!==JSON.stringify(baseline.settings))throw new Error('SETTINGS_CONFLICT');
   const next=await this.client.setMisskeySettings(draft,current.generation);if(this.stopped||this.current!==baseline)return;
   this.current=next;this.fill(next.settings);get('feedback').textContent=next.settings.enabled?'保存しました。接続状況は上に表示します。':'保存しました。受信と表示を停止しました。';get('feedback').dataset.error='false';
  }
  catch(error){if(this.stopped||this.current!==baseline)return;if(error instanceof Error&&error.message==='SETTINGS_CONFLICT')await this.load();this.feedback(error);}
  finally{this.busy=false;get<HTMLButtonElement>('save').disabled=!this.current;}
 }
 private async control(action:'clear'|'pause',paused?:boolean):Promise<void>{
  // Takedowns remain available while settings validation or saving is pending.
  if(this.stopped)return;const request=++this.controlRequest;
  try{
   await this.client.controlMisskey(action,paused);if(this.stopped||request!==this.controlRequest)return;
   get('feedback').textContent=action==='clear'?'表示と待機中のノートを消去しました。':paused?'表示を一時停止しました。':'表示を再開しました。最新のノートを取得し直します。';get('feedback').dataset.error='false';
  }catch(error){if(!this.stopped&&request===this.controlRequest)this.feedback(error);}
 }
 private async blockUser(userId:string):Promise<void>{
  if(this.busy||this.loading||!this.current)return;
  const baseline=this.current;this.busy=true;get<HTMLButtonElement>('save').disabled=true;
  try{
   const current=await this.client.misskeySettings();
   if(this.stopped||this.current!==baseline)return;
   const next=await this.client.setMisskeySettings({...current.settings,blockedUsers:[...new Set([...current.settings.blockedUsers,userId])]},current.generation);
   if(this.stopped||this.current!==baseline)return;
   // Only this explicitly requested block becomes part of the form's baseline.
   // Other settings read from another Dock were never shown in this form; using
   // them as its baseline would silently approve overwriting them on Save.
   this.current={generation:next.generation,settings:{...baseline.settings,blockedUsers:[...new Set([...baseline.settings.blockedUsers,userId])]}};
   const draft=get<HTMLTextAreaElement>('users');draft.value=[...new Set([...draft.value.split(/\r?\n/).filter(Boolean),userId])].join('\n');
   get('feedback').textContent='この投稿者の表示中・待機中のノートを取り下げ、以後の投稿も除外します。';get('feedback').dataset.error='false';
  }catch(error){if(!this.stopped&&this.current===baseline)this.feedback(error);}
  finally{this.busy=false;get<HTMLButtonElement>('save').disabled=!this.current;}
 }
 private render(state:MisskeyState|null):void{
  const status=state?.paused?'表示を一時停止中':state?labels[state.status]:'ENTAKUに接続中';
  get('badge').textContent=status??'';get('status').dataset.status=state?.status??'disconnected';
  const retry=state?.retryAt?` · 次回 ${new Date(state.retryAt).toLocaleTimeString('ja-JP')}`:'';
  get('status').textContent=state?`${status} · ${new URL(state.instanceUrl).host} / #${state.hashtag}${retry}${state.errorCode?' · '+state.errorCode:''}`:status??'';
  get<HTMLButtonElement>('pause').textContent=state?.paused?'表示を再開':'表示を一時停止';
  get<HTMLButtonElement>('pause').disabled=!state||state.status==='disabled';get<HTMLButtonElement>('clear').disabled=!state;
  get('stats').textContent=state?`表示 ${state.cards.length}件 · 待機 ${state.queued}件 · 受信 ${state.received}件 · 採用 ${state.accepted}件`:'表示 0件';
  const list=get('notes');list.replaceChildren();
  for(const card of state?.cards??[]){
   const item=document.createElement('article');item.className='misskey-note';item.dataset.noteId=card.id;
   const author=document.createElement('a');author.href=card.url;author.target='_blank';author.rel='noopener noreferrer';author.textContent=card.authorName+' @'+card.username;
   const body=document.createElement('p');body.textContent=card.text;
   const id=document.createElement('small');id.textContent='投稿者ID: '+card.userId;
   const block=document.createElement('button');block.type='button';block.className='misskey-block';block.textContent='この投稿者を除外';block.onclick=()=>void this.blockUser(card.userId);
   item.append(author,body,id,block);list.append(item);
  }
  const rejected=state?Object.entries(state.rejected).filter(([,n])=>n).map(([k,n])=>`${reasons[k as MisskeyRejectReason]} ${n}件`).join(' / '):'';
  get('rejections').textContent=(rejected?`除外: ${rejected}`:'除外されたノートはありません。')+(state?.recoveryTruncated?' · 補完できていないノートがある可能性があります。':'');
 }
}
