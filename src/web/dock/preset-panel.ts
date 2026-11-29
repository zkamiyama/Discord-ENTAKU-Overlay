import {SETTINGS_ERROR_MESSAGES} from './settings-errors.ts';
import {pollVisible} from './visible-poll.ts';
import {capturePreset,type Theme} from '../../presets/schema.ts';
import type {StudioClient} from '../shared/client.ts';
import type {AppSnapshot} from '../../contracts/domain.ts';
import type {PresetEntry} from '../../presets/store.ts';
const get=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
const messages:Record<string,string>={...SETTINGS_ERROR_MESSAGES,PRESET_EXISTS:'同名のファイルがあります。別の名前にしてください。',PRESET_NAME_INVALID:'ファイル名に使用できない文字があります。',PRESET_INVALID:'JSONの形式または設定値が正しくありません。',PRESET_WRITE_FAILED:'プリセットを保存できませんでした。',REVISION_CONFLICT:'別の操作で設定が変わりました。もう一度操作してください。',STUDIO_BUNDLE_NOT_FOUND:'プリセットのスタジオ素材が見つかりません。',ASSET_NOT_FOUND:'プリセットの人物画像が見つかりません。'};
type ListState={phase:'waiting-connection'}|{phase:'idle'}|{phase:'loading';abort:AbortController}|{phase:'disposed'};
export class PresetPanel {
 private busy=false;private list:ListState={phase:'waiting-connection'};private feedbackOwner:'none'|'list'|'operation'='none';private name='';private signature='';private listKey='';private stateKey='';private dirtyKey='';private dirty=false;
 private select=get<HTMLSelectElement>('preset-select');private dialog=get<HTMLDialogElement>('preset-dialog');
 constructor(private client:StudioClient){
  try{const saved=JSON.parse(localStorage.getItem('entaku-active-preset')??'null');if(saved&&typeof saved.name==='string'&&saved.name.length<=100){this.name=saved.name;this.signature=typeof saved.signature==='string'?saved.signature:'';}}catch{}
  this.select.onchange=()=>{const name=this.select.value;if(name==='__new__')this.open();else if(name)void this.apply(name);};
  get('preset-refresh').onclick=()=>void this.refresh('manual');
  get('preset-cancel').onclick=()=>this.dialog.close();
  get<HTMLFormElement>('preset-form').onsubmit=e=>{e.preventDefault();void this.save();};
  this.dialog.addEventListener('cancel',e=>{if(this.busy)e.preventDefault();});
  this.dialog.addEventListener('close',()=>{this.stateKey='';if(this.client.state)this.update(this.client.state);this.select.focus();});
  get('theme').addEventListener('change',()=>{if(this.client.state)this.update(this.client.state);});
  window.addEventListener('focus',()=>void this.refresh());
  pollVisible(async()=>{if(document.activeElement!==this.select)await this.refresh();},5000);
  window.addEventListener('pagehide',()=>{this.retireList();this.list={phase:'disposed'};},{once:true});
 }
 update(state:AppSnapshot):void {
  if(this.list.phase==='waiting-connection')void this.refresh();
  const theme=get<HTMLSelectElement>('theme').value as Theme;
  const dirtyKey=[state.serverEpoch,state.revision,state.session.sessionId,state.session.revision,state.studio.revision,state.mode,theme].join('|');
  if(dirtyKey!==this.dirtyKey){this.dirtyKey=dirtyKey;this.dirty=JSON.stringify(capturePreset(state,theme))!==this.signature;}
  const dirty=this.dirty;
  this.select.title=this.name?this.name+(dirty?'（保存後に変更あり）':''):'data/presets のJSONを選択';
  const current=this.select.options[0];if(current)current.textContent=this.name&&dirty?`${this.name} *（変更中）`:'現在の設定';
  // Native select does not emit change for reselecting its existing value. A
  // modified preset uses a separate placeholder so selecting its file restores it.
  const key=this.name+'|'+dirty;
  if(!this.busy&&this.stateKey!==key){this.stateKey=key;this.select.value=this.name&&!dirty?this.name:'';}
 }
 private remember(signature:string):void {this.dirtyKey='';this.signature=signature;try{localStorage.setItem('entaku-active-preset',JSON.stringify({name:this.name,signature}));}catch{}}
 resetActive():void {
  this.retireList();
  this.name='';this.signature='';this.stateKey='';this.dirtyKey='';this.select.value='';
  try{localStorage.removeItem('entaku-active-preset');}catch{}
  this.feedback('環境パッケージの設定を適用しました。','operation');
  if(this.client.state)this.update(this.client.state);
 }
 private feedback(message:string,owner:'none'|'list'|'operation'):void {this.feedbackOwner=owner;get('preset-feedback').textContent=message;}
 private retireList():void {
  const previous=this.list;if(previous.phase==='disposed')return;
  this.list={phase:'idle'};if(previous.phase==='loading')previous.abort.abort();
 }
 private async refresh(reason:'poll'|'manual'|'save'='poll'):Promise<void>{
  // The constructor's visible poll runs before client.connect(). A read started
  // there would immediately lose its connection owner and create a false alarm.
  if(!this.client.connected||this.list.phase==='loading'||this.list.phase==='disposed'||(this.busy&&reason!=='save'))return;
  const pending:ListState={phase:'loading',abort:new AbortController()};this.list=pending;
  if(reason==='manual')this.feedback('プリセット一覧を読み込んでいます…','list');
  try{
   const {items}=await this.client.localJson<{items:PresetEntry[]}>('/api/presets',{signal:pending.abort.signal});
   if(this.list!==pending||!this.client.connected)return;
   // A successful poll resolves only an error owned by list reading. It must
   // not erase save/apply results, including when the index itself is unchanged.
   if(this.feedbackOwner==='list')this.feedback('','none');
   const key=JSON.stringify(items);
   if(key===this.listKey)return;this.listKey=key;
   const placeholder=new Option('現在の設定', '');this.select.replaceChildren(placeholder);
   const group=document.createElement('optgroup');group.label='プリセット';
   for(const p of items){const option=new Option(p.name+(p.valid?'':'（読み込み不可）'),p.name);option.disabled=!p.valid;option.title=p.error??p.name;group.append(option);}this.select.append(group);
   const action=document.createElement('optgroup');action.label='────────';action.append(new Option('現在の状態を新規プリセットに…','__new__'));this.select.append(action);
   if(!items.some(p=>p.name===this.name))this.name='';this.select.value=this.name;this.stateKey='';if(this.client.state)this.update(this.client.state);
  }catch(e){if(this.list===pending&&this.client.connected&&this.feedbackOwner!=='operation')this.feedback(e instanceof Error?e.message:'一覧を取得できません','list');}
  finally{if(this.list===pending)this.list={phase:'idle'};}
 }
 private open(){this.select.value=this.name;get('preset-error').textContent='';get<HTMLInputElement>('preset-name').value='';this.dialog.showModal();get<HTMLInputElement>('preset-name').focus();}
 private lock(value:boolean){if(value)this.retireList();this.busy=value;this.select.disabled=value;for(const id of ['preset-name','preset-save','preset-cancel'])(get(id) as HTMLInputElement).disabled=value;}
 private async send(type:'preset-save'|'preset-apply',name:string){
  const result=await this.client.requestCommand(type==='preset-save'?{type,name,theme:get<HTMLSelectElement>('theme').value as Theme}:{type,name});
  if(typeof result.presetName!=='string'||typeof result.presetSignature!=='string'||(type==='preset-apply'&&!['system','light','dark'].includes(String(result.theme))))throw new Error('PRESET_RESPONSE_INVALID');
  return {presetName:result.presetName,presetSignature:result.presetSignature,theme:result.theme as Theme};
 }
 private report(e:unknown,id:string){const code=e instanceof Error?e.message:'PRESET_FAILED',message=messages[code]??code;if(id==='preset-feedback')this.feedback(message,'operation');else get(id).textContent=message;}
 private async save(){if(this.busy)return;this.lock(true);this.feedback('プリセットを保存中…','operation');try{
   const r=await this.send('preset-save',get<HTMLInputElement>('preset-name').value);this.name=r.presetName;this.remember(r.presetSignature);
   await this.refresh('save');this.select.value=this.name;this.dialog.close();this.feedback(`保存: ${this.name}`,'operation');
  }catch(e){this.report(e,'preset-error');this.report(e,'preset-feedback');}finally{this.lock(false);}}
 private async apply(name:string){if(this.busy)return;this.lock(true);this.feedback('プリセットを適用中…','operation');try{
   const r=await this.send('preset-apply',name);this.name=r.presetName;this.select.value=this.name;
   get<HTMLSelectElement>('theme').value=r.theme;get('theme').dispatchEvent(new Event('change'));this.remember(r.presetSignature);this.feedback(`適用: ${this.name}`,'operation');
  }catch(e){this.select.value=this.name;this.report(e,'preset-feedback');}finally{this.lock(false);}}
}
