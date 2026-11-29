import type {AppSnapshot} from '../../contracts/domain.ts';
import type {SeatMember,SeatMemberPage} from '../../contracts/seat-members.ts';
import {TABLE} from '../../domain/defaults.ts';
import type {StudioClient} from '../shared/client.ts';

const get=<T extends HTMLElement>(id:string)=>document.getElementById('seat-reservations-'+id) as T;
type Scope={channelId:string;sessionId:string};
type Selection={scope:Scope;query:string;page:SeatMemberPage|null;selected:Map<string,SeatMember>};
type PickerState=
 | {phase:'closed'}
 | {phase:'disposed'}
 | {phase:'blocked';message:string}
 | (Selection&{phase:'loading';abort:AbortController;after?:string})
 | (Selection&{phase:'ready'})
 | (Selection&{phase:'submitting'})
 | (Selection&{phase:'error';message:string});
const matches=(a:Scope,b:Scope)=>a.channelId===b.channelId&&a.sessionId===b.sessionId;
const errors:Record<string,string>={
 MEMBER_LIST_UNAVAILABLE:'メンバーを取得できませんでした。接続を確認して、一覧を再取得してください。',
 NO_CHANNEL:'対象のVCに接続してから、メンバーを選んでください。',
 MEMBERSHIP_UNCONFIRMED:'VCの参加状況を確認できません。接続が戻ってから一覧を再取得してください。',
 INVALID_MEMBER_QUERY:'検索する名前を確認してください。',
 RESERVATION_MEMBER_UNKNOWN:'選んだメンバーの情報が変わりました。一覧を再取得して選び直してください。',
 RESERVATION_EXISTS:'すでに席を予約したメンバーがいます。一覧を再取得して選び直してください。',
 SEAT_CONTEXT_CHANGED:'VCやセッションが変わりました。一覧を再取得して選び直してください。',
 INVALID_SEAT_MEMBER_PAGE:'メンバー一覧を確認できませんでした。一覧を再取得してください。',
 SETTINGS_WRITE_FAILED:'保存に失敗しました。席予約は変更していません。保存先を確認してから、もう一度お試しください。',
};

/** The open state owns its request. Closing, searching or changing VC/session
 * replaces that owner, so an older read or write cannot update the new picker. */
export class SeatReservationPanel {
 private readonly dialog=get<HTMLDialogElement>('dialog');
 private readonly search=get<HTMLInputElement>('search');
 private readonly trigger=get<HTMLButtonElement>('open');
 private state:PickerState={phase:'closed'};
 private delay?:ReturnType<typeof setTimeout>;
 constructor(private readonly client:StudioClient){
  this.trigger.onclick=()=>this.open();
  get<HTMLButtonElement>('close').onclick=()=>this.close();
  this.dialog.addEventListener('cancel',event=>{event.preventDefault();this.close();});
  // close is queued by the browser; an earlier close must not retire a dialog
  // that has already been opened again before that event is delivered.
  this.dialog.addEventListener('close',()=>{if(!this.dialog.open)this.closed();});
  get<HTMLFormElement>('form').onsubmit=event=>{event.preventDefault();void this.submit();};
  this.search.oninput=()=>this.load(this.search.value,false,250);
  this.search.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();this.load(this.search.value);}};
  get<HTMLButtonElement>('more').onclick=()=>{if(this.state.phase==='ready')this.load(this.state.query,true);};
  get<HTMLButtonElement>('retry').onclick=()=>this.load(this.search.value);
  window.addEventListener('pagehide',()=>{this.transition({phase:'disposed'});},{once:true});
  this.update();
 }
 private scope():Scope|null {
  const s=this.client.state;
  return this.client.connected&&s&&s.source!=='replay'&&s.connection==='ready'&&s.channel?.kind==='guild-voice'&&s.channel.channelId===s.session.channelId
   ?{channelId:s.channel.channelId,sessionId:s.session.sessionId}:null;
 }
 private transition(next:PickerState):void {
  if(this.delay!==undefined){clearTimeout(this.delay);this.delay=undefined;}
  if(this.state.phase==='loading')this.state.abort.abort();
  this.state=next;
 }
 private open():void {
  if(this.state.phase==='disposed'||this.dialog.open||!this.scope())return;
  get('result').textContent='';this.search.value='';
  this.dialog.showModal();this.trigger.setAttribute('aria-expanded','true');this.load('');this.search.focus();
 }
 private close():void {if(this.dialog.open)this.dialog.close();this.closed();}
 private closed():void {
  if(this.state.phase==='disposed'||this.state.phase==='closed')return;
  this.transition({phase:'closed'});this.trigger.setAttribute('aria-expanded','false');this.trigger.focus();
 }
 connectionChanged():void {this.update();}
 update(_snapshot?:AppSnapshot):void {
  const scope=this.scope();this.trigger.disabled=!scope;
  if(this.state.phase==='closed'||this.state.phase==='disposed')return;
  if(!scope){
   if(this.state.phase!=='blocked'){
    this.search.value='';this.transition({phase:'blocked',message:'接続が変わりました。予約の反映を確認してから、もう一度選んでください。'});this.render();
   }
  }else if(this.state.phase==='blocked'||!matches(scope,this.state.scope)){
   this.search.value='';this.load('');
  }else this.controls();
 }
 private load(query:string,more=false,delay=0):void {
  if(this.state.phase==='disposed'||!this.dialog.open)return;
  const scope=this.scope();
  if(!scope){this.transition({phase:'blocked',message:'対象のVCに接続してから、メンバーを選んでください。'});this.render();return;}
  const previous='scope' in this.state&&matches(scope,this.state.scope)?this.state:null;
  if(previous?.phase==='submitting')return;
  const page=more?previous?.page??null:null,after=more?page?.nextAfter??undefined:undefined;
  if(more&&!after)return;
  const pending:PickerState&{phase:'loading'}={phase:'loading',scope,query:query.trim(),page,selected:new Map(previous?.selected),abort:new AbortController(),...(after?{after}:{})};
  this.transition(pending);this.render();
  if(delay)this.delay=setTimeout(()=>{this.delay=undefined;void this.fetch(pending);},delay);
  else void this.fetch(pending);
 }
 private async fetch(pending:PickerState&{phase:'loading'}):Promise<void> {
  if(this.state!==pending)return;
  try{
   const page=await this.client.seatMembers(pending.query,pending.after,pending.abort.signal);
   if(this.state!==pending)return;
   if(!matches(pending.scope,page))throw new Error('INVALID_SEAT_MEMBER_PAGE');
   const members=new Map((pending.page?.members??[]).map(member=>[member.userId,member]));
   for(const member of page.members)members.set(member.userId,member);
   if(pending.after&&page.nextAfter===pending.after)throw new Error('INVALID_SEAT_MEMBER_PAGE');
   this.transition({phase:'ready',scope:pending.scope,query:pending.query,page:{...page,members:[...members.values()]},selected:pending.selected});
  }catch(error){
   if(this.state!==pending)return;
   this.transition({phase:'error',scope:pending.scope,query:pending.query,page:pending.page,selected:pending.selected,message:this.message(error)});
  }
  this.render();
 }
 private message(error:unknown):string {
  const code=error instanceof Error?error.message:'';
  if(errors[code])return errors[code]!;
  if(/CONFLICT|REVISION|SESSION|CHANNEL_CHANGED/.test(code))return 'VCや席の状態が変わりました。一覧を再取得して選び直してください。';
  if(/CAPACITY|SEAT_LIMIT|SEATS_FULL/.test(code))return '予約できる席が足りません。選ぶ人数や現在の席予約を確認してください。';
  return '操作を完了できませんでした。現在の席予約を確認してから、一覧を再取得してください。';
 }
 private reserved():Set<string> {return new Set(this.client.state?.session.reservations.map(item=>item.userId));}
 private controls():void {
  const state=this.state,open='scope' in state,submitting=state.phase==='submitting',reserved=this.reserved();
  const available=Math.max(0,TABLE.maxSeats-reserved.size);
  if(open&&!submitting)for(const id of state.selected.keys())if(reserved.has(id))state.selected.delete(id);
  const count=open?state.selected.size:0;
  this.search.disabled=!open||submitting;
  for(const label of get('members').querySelectorAll<HTMLElement>('.seat-member')){
   const id=label.dataset.userId!,checkbox=label.querySelector<HTMLInputElement>('input')!,taken=reserved.has(id),selected=open&&state.selected.has(id);
   label.dataset.reserved=String(taken);checkbox.checked=selected;
   checkbox.disabled=state.phase!=='ready'||taken||(!selected&&count>=available);
   const badge=label.querySelector<HTMLElement>('.seat-member-badge')!;badge.textContent=taken?'予約済み':'';
  }
  get<HTMLButtonElement>('more').disabled=state.phase!=='ready';
  get<HTMLButtonElement>('submit').disabled=state.phase!=='ready'||!count||count>available||!this.scope();
  get('submit').textContent=submitting?'席を予約しています…':count?`選んだ${count}人の席を予約`:'選んだメンバーの席を予約';
  get('count').textContent=open?`${count}人を選択 · あと${available}席予約できます`:'';
  // Keep already rendered checkboxes stable during live speaking updates.
  const selection=get('selection'),key=open?[...state.selected.keys()].join('|'):'',phase=submitting?'submitting':'editable';
  if(selection.dataset.selection!==key||selection.dataset.phase!==phase){
   selection.dataset.selection=key;selection.dataset.phase=phase;selection.replaceChildren();
   if(open)for(const member of state.selected.values()){
    const button=document.createElement('button');button.type='button';button.disabled=submitting;button.setAttribute('aria-label',`${member.displayName}の選択を解除`);
    const name=document.createElement('span'),remove=document.createElement('span');name.textContent=member.displayName;remove.textContent='×';remove.setAttribute('aria-hidden','true');button.append(name,remove);
    button.onclick=()=>{if('selected' in this.state&&this.state.phase!=='submitting'){this.state.selected.delete(member.userId);this.controls();this.search.focus();}};
    selection.append(button);
   }
  }
 }
 private render():void {
  const state=this.state;if(state.phase==='closed'||state.phase==='disposed')return;
  const page='page' in state?state.page:null;
  this.dialog.dataset.phase=state.phase;get('channel').textContent=this.client.state?.channel?.name??'VC未選択';
  get('source').textContent=page?.source==='demo'?'デモ入力で取得したメンバーです。実際のDiscordのメンバーではありません。':'このVCで取得したメンバー。現在の入室権限は未確認です。';
  const members=get('members');members.replaceChildren();members.setAttribute('aria-busy',String(state.phase==='loading'));
  for(const member of page?.members??[]){
   const label=document.createElement('label');label.className='seat-member';label.dataset.userId=member.userId;
   const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.value=member.userId;checkbox.setAttribute('aria-label',`${member.displayName} (@${member.username})`);
   checkbox.onchange=()=>{
    if(this.state.phase!=='ready')return;
    if(checkbox.checked)this.state.selected.set(member.userId,member);else this.state.selected.delete(member.userId);this.controls();
   };
   const initial=document.createElement('span');initial.className='seat-member-initial';initial.textContent=Array.from(member.displayName.trim())[0]??'?';initial.setAttribute('aria-hidden','true');
   const name=document.createElement('span');name.className='seat-member-name';
   const display=document.createElement('strong'),username=document.createElement('span');display.textContent=member.displayName;username.textContent='@'+member.username;name.append(display,username);name.title=`${member.displayName} (@${member.username})`;
   const badge=document.createElement('span');badge.className='seat-member-badge';label.append(checkbox,initial,name,badge);members.append(label);
  }
  let message='';
  if(state.phase==='blocked'||state.phase==='error')message=state.message;
  else if(state.phase==='loading')message=state.after?'次のメンバーを読み込んでいます…':'メンバーを読み込んでいます…';
  else if(state.phase==='submitting')message='席予約を保存しています。';
  else if(!page?.members.length)message=state.query?'該当するメンバーがいません。':'このVCで取得したメンバーはまだいません。';
  else message=page.limited?'履歴の上限に達しています。古い未予約のメンバーは表示されない場合があります。':`${page.members.length}人を表示しています。未入室のメンバーも選べます。`;
  get('feedback').textContent=message;get('feedback').dataset.error=String(state.phase==='error');
  get('retry').hidden=state.phase!=='error';get('more').hidden=!page?.nextAfter;
  this.controls();
 }
 private async submit():Promise<void> {
  const state=this.state,scope=this.scope();
  if(state.phase!=='ready'||!scope||!matches(scope,state.scope))return;
  this.controls();const userIds=[...state.selected.keys()];
  if(!userIds.length||userIds.length>TABLE.maxSeats-this.reserved().size)return;
  const pending:PickerState&{phase:'submitting'}={phase:'submitting',scope:state.scope,query:state.query,page:state.page,selected:new Map(state.selected)};
  this.transition(pending);this.render();
  try{
   await this.client.command({type:'seat-reserve',...scope,userIds});
   if(this.state!==pending)return;
   get('result').textContent=`${userIds.length}人の席を予約しました。入室すると予約した席を使います。`;this.close();
  }catch(error){
   if(this.state!==pending)return;
   this.transition({phase:'error',scope:pending.scope,query:pending.query,page:pending.page,selected:pending.selected,message:this.message(error)});this.render();
  }
 }
}
