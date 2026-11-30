import {expect,test} from 'bun:test';
import {MisskeyPanel} from '../../src/web/dock/misskey-panel.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';
import {emptyMisskeyState,type MisskeySettings,type MisskeyRejectionLog} from '../../src/contracts/misskey.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';

class Element {
 value='';checked=false;disabled=false;open=false;textContent='';href='';rel='';target='';className='';dateTime='';dataset:Record<string,string>={};children:Element[]=[];
 attributes=new Map<string,string>();listeners=new Map<string,()=>void>();
 constructor(readonly tagName=''){}
 onclick=()=>{};onsubmit=(_event:{preventDefault:()=>void})=>{};
 get valueAsNumber(){return Number(this.value);}
 set innerHTML(_value:string){throw new Error('HTML must never be used for received note content');}
 addEventListener(event:string,listener:()=>void){this.listeners.set(event,listener);}
 dispatch(event:string){this.listeners.get(event)?.();}
 setAttribute(key:string,value:string){this.attributes.set(key,value);}
 append(...elements:Element[]){this.children.push(...elements);}
 replaceChildren(){this.children=[];}
}
const settle=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
const rejectionLog=():MisskeyRejectionLog=>({revision:1,instanceUrl:'https://otomad.site',hashtag:DEFAULT_MISSKEY_SETTINGS.hashtag,
 entries:[{sequence:1,at:1_000_000,reason:'blocked-word',noteId:'rejected1',username:'viewer',authorName:'Viewer',
  url:'https://otomad.site/notes/rejected1',preview:'Excluded synthetic note',truncated:false}]});

test('blocking a poster preserves the displayed settings baseline and cannot silently overwrite another Dock',async()=>{
 const originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),originalWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const elements=new Map<string,Element>(),get=(id:string)=>{let element=elements.get(id);if(!element){element=new Element();elements.set(id,element);}return element;};
 Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:get,createElement:()=>new Element()}});
 Object.defineProperty(globalThis,'window',{configurable:true,value:{addEventListener:()=>{}}});
 let saved={generation:0,settings:structuredClone(DEFAULT_MISSKEY_SETTINGS)},writes=0;
 const client={watchMisskey:()=>{},onMisskey:(_state:unknown)=>{},misskeySettings:async()=>structuredClone(saved),
  setMisskeySettings:async(settings:MisskeySettings,generation:number)=>{expect(generation).toBe(saved.generation);writes++;saved={generation:generation+1,settings:structuredClone(settings)};return structuredClone(saved);},
 } as unknown as StudioClient;
 try{
  new MisskeyPanel(client);
  const feed={...emptyMisskeyState(),status:'live' as const,cards:[{id:'note1',userId:'poster1',username:'viewer',authorName:'Viewer',text:'text',url:'https://otomad.site/notes/note1',createdAt:new Date(0).toISOString(),shownAt:0,expiresAt:1000,slot:0,truncated:false}]};
  client.onMisskey(feed);await settle();
  expect(get('misskey-max').value).toBe(String(DEFAULT_MISSKEY_SETTINGS.maxCards));
  saved={generation:1,settings:{...saved.settings,maxCards:12}}; // A different Dock saves.
  get('misskey-notes').children[0]!.children[3]!.onclick();await settle();
  expect(saved.settings.blockedUsers).toEqual(['poster1']);expect(saved.settings.maxCards).toBe(12);
  // The local form still shows its old values. Saving must surface a conflict.
  get('misskey-form').onsubmit({preventDefault(){}});await settle();
  expect(writes).toBe(1);expect(saved.settings.maxCards).toBe(12);
  expect(get('misskey-feedback').textContent).toContain('設定が別の操作で更新されました');
  expect(get('misskey-max').value).toBe('12');
 }finally{
  if(originalDocument)Object.defineProperty(globalThis,'document',originalDocument);else Reflect.deleteProperty(globalThis,'document');
  if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else Reflect.deleteProperty(globalThis,'window');
 }
});

async function setupPanel(initial:Partial<MisskeySettings>={}){
 const originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),originalWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const elements=new Map<string,Element>(),get=(id:string)=>{let element=elements.get('misskey-'+id);if(!element){element=new Element();elements.set('misskey-'+id,element);}return element;};
 const listeners=new Map<string,()=>void>();
 Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:(id:string)=>get(id.replace(/^misskey-/,'')),createElement:(tag:string)=>new Element(tag)}});
 Object.defineProperty(globalThis,'window',{configurable:true,value:{addEventListener:(name:string,callback:()=>void)=>listeners.set(name,callback)}});
 let saved={generation:0,settings:{...structuredClone(DEFAULT_MISSKEY_SETTINGS),enabled:true,...initial}};
 let rejections:MisskeyRejectionLog={...rejectionLog(),revision:0,entries:[]},rejectionReads=0;
 const writes:Array<{settings:MisskeySettings;generation:number}>=[],controls:Array<{action:'clear'|'pause';paused?:boolean}>=[];
 const client={watchMisskey:()=>{},onMisskey:(_state:ReturnType<typeof emptyMisskeyState>|null)=>{},misskeySettings:async()=>structuredClone(saved),
  misskeyRejections:async(_signal?:AbortSignal)=>{rejectionReads++;return structuredClone(rejections);},
  setMisskeySettings:async(settings:MisskeySettings,generation:number)=>{
   writes.push({settings:structuredClone(settings),generation});expect(generation).toBe(saved.generation);
   saved={generation:generation+1,settings:structuredClone(settings)};return structuredClone(saved);
  },
  controlMisskey:async(action:'clear'|'pause',paused?:boolean)=>{controls.push({action,paused});},
 };
 const restore=()=>{
  if(originalDocument)Object.defineProperty(globalThis,'document',originalDocument);else Reflect.deleteProperty(globalThis,'document');
  if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else Reflect.deleteProperty(globalThis,'window');
 };
 try{
  get('panel').open=true;const panel=new MisskeyPanel(client as unknown as StudioClient);
  client.onMisskey({...emptyMisskeyState(),status:'live'});await settle();
  return {get,client,panel,writes,controls,snapshot:()=>structuredClone(saved),hide:()=>listeners.get('pagehide')?.(),restore,
   rejectionReads:()=>rejectionReads,setRejections:(log:MisskeyRejectionLog)=>{rejections=structuredClone(log);},
   toggleRejections:(open:boolean)=>{get('rejections-panel').open=open;get('rejections-panel').dispatch('toggle');}};
 }catch(error){restore();throw error;}
}

for(const input of [
 {instance:' misskey.example.com ',tag:'＃配信タグ',expectedTag:'配信タグ'},
 {instance:' HTTPS://MiSSKey.Example.COM/ ',tag:' #NextTag ',expectedTag:'NextTag'},
])test(`Dock normalizes the subscription source before saving ${input.instance.trim()} and ${input.tag.trim()}`,async()=>{
 const f=await setupPanel();
 try{
  f.get('enabled').checked=true;f.get('instance').value=input.instance;f.get('tag').value=input.tag;
  f.get('form').onsubmit({preventDefault(){}});await settle();
  expect(f.writes).toHaveLength(1);
  expect(f.writes[0]).toMatchObject({generation:0,settings:{enabled:true,instanceUrl:'https://misskey.example.com',hashtag:input.expectedTag}});
  expect(f.get('instance').value).toBe('https://misskey.example.com');expect(f.get('tag').value).toBe(input.expectedTag);
  expect(f.get('feedback').dataset.error).toBe('false');expect(f.get('save').disabled).toBe(false);
 }finally{f.restore();}
});

test('Dock rejects invalid instance input before writing settings and explains the field in Japanese',async()=>{
 const f=await setupPanel();
 try{
  for(const value of ['', 'http://misskey.example.com','https://user:secret@misskey.example.com','https://misskey.example.com:8443',
   'https://misskey.example.com/notes/123','misskey.example.com?tag=Next','localhost','127.0.0.1']){
   f.get('instance').value=value;f.get('feedback').textContent='検証前';
   f.get('form').onsubmit({preventDefault(){}});await settle();
   expect(f.writes).toHaveLength(0);expect(f.get('feedback').dataset.error).toBe('true');
   expect(f.get('feedback').textContent).toContain('インスタンス');expect(f.get('feedback').textContent).not.toContain('MISSKEY_INSTANCE_INVALID');
   expect(f.get('save').disabled).toBe(false);
  }
 }finally{f.restore();}
});

test('Dock rejects invalid hashtag input before writing settings and explains the field in Japanese',async()=>{
 const f=await setupPanel();
 try{
  for(const value of ['', '＃','two tags','#one #two','tag\u200bhidden','x'.repeat(129)]){
   f.get('tag').value=value;f.get('feedback').textContent='検証前';
   f.get('form').onsubmit({preventDefault(){}});await settle();
   expect(f.writes).toHaveLength(0);expect(f.get('feedback').dataset.error).toBe('true');
   expect(f.get('feedback').textContent).toContain('タグ');expect(f.get('feedback').textContent).not.toContain('MISSKEY_TAG_INVALID');
   expect(f.get('save').disabled).toBe(false);
  }
 }finally{f.restore();}
});

test('Dock pause and clear are sent while a subscription settings save remains pending',async()=>{
 const f=await setupPanel();let release!:()=>void,entered=false;
 const pending=new Promise<void>(resolve=>{release=resolve;}),commit=f.client.setMisskeySettings;
 f.client.setMisskeySettings=async(settings,generation)=>{entered=true;await pending;return commit(settings,generation);};
 try{
  f.get('tag').value='NextTag';f.get('form').onsubmit({preventDefault(){}});await settle();
  expect(entered).toBe(true);expect(f.writes).toHaveLength(0);expect(f.get('save').disabled).toBe(true);
  f.get('pause').onclick();f.get('clear').onclick();await settle();
  expect(f.controls).toEqual([{action:'pause',paused:true},{action:'clear',paused:undefined}]);
  expect(f.writes).toHaveLength(0);
  release();await settle();expect(f.writes).toHaveLength(1);expect(f.snapshot().settings.hashtag).toBe('NextTag');
 }finally{release();await settle();f.restore();}
});

test('a late Dock control completion cannot replace feedback after pagehide',async()=>{
 const f=await setupPanel();let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;}),control=f.client.controlMisskey;
 f.client.controlMisskey=async(action,paused)=>{await control(action,paused);await pending;};
 try{
  f.get('clear').onclick();await settle();expect(f.controls).toEqual([{action:'clear',paused:undefined}]);
  f.hide();f.get('feedback').textContent='画面終了後';f.get('feedback').dataset.error='unchanged';
  release();await settle();
  expect(f.get('feedback').textContent).toBe('画面終了後');expect(f.get('feedback').dataset.error).toBe('unchanged');
 }finally{release();await settle();f.restore();}
});

for(const outcome of ['success','failure'] as const)test(`a late ${outcome} from an older Dock control does not replace the newest control feedback`,async()=>{
 const f=await setupPanel();let release!:()=>void,reject!:(error:Error)=>void;
 const pending=new Promise<void>((resolve,fail)=>{release=resolve;reject=fail;}),control=f.client.controlMisskey;
 f.client.controlMisskey=async(action,paused)=>{await control(action,paused);if(action==='pause')await pending;};
 try{
  f.get('pause').onclick();await settle();f.get('clear').onclick();await settle();
  expect(f.controls).toEqual([{action:'pause',paused:true},{action:'clear',paused:undefined}]);
  const feedback=f.get('feedback').textContent;expect(feedback).toContain('消去しました');expect(f.get('feedback').dataset.error).toBe('false');
  if(outcome==='success')release();else reject(new Error('OLD_CONTROL_FAILED'));
  await settle();
  expect(f.get('feedback').textContent).toBe(feedback);expect(f.get('feedback').dataset.error).toBe('false');
 }finally{release();await settle();f.restore();}
});

test('Dock saves direct numeric values beyond slider bounds without clamping',async()=>{
 const f=await setupPanel();
 try{
  f.get('max').value='100';f.get('per-user').value='12';f.get('lifetime').value='3600';f.get('characters').value='4000';
  f.get('form').onsubmit({preventDefault(){}});await settle();
  expect(f.writes).toHaveLength(1);
  expect(f.snapshot().settings).toMatchObject({maxCards:100,maxPerUser:12,lifetimeMs:3600000,maxCharacters:4000});
  expect(f.get('max').value).toBe('100');expect(f.get('per-user').value).toBe('12');
  expect(f.get('lifetime').value).toBe('3600');expect(f.get('characters').value).toBe('4000');
 }finally{f.restore();}
});

test('Dock accepts zero and short durations and rejects invalid durations without a request',async()=>{
 const f=await setupPanel();
 try{
  for(const value of ['-1','NaN','Infinity','0.0001','1.0000000000000000001','1e-20','9007199254740.992','1e999']){
   f.get('lifetime').value=value;f.get('form').onsubmit({preventDefault(){}});await settle();
   expect(f.writes).toHaveLength(0);expect(f.get('feedback').textContent).toContain('表示時間');
  }
  for(const [value,milliseconds,display] of [['0',0,'0'],['0.001',1,'0.001'],['1',1000,'1'],['4',4000,'4'],
   ['1.001',1001,'1.001'],['2.007',2007,'2.007'],['1e-3',1,'0.001']] as const){
   f.get('lifetime').value=value;f.get('form').onsubmit({preventDefault(){}});await settle();
   expect(f.snapshot().settings.lifetimeMs).toBe(milliseconds);
   expect(f.get('lifetime').value).toBe(display);
  }
  expect(f.writes).toHaveLength(7);
 }finally{f.restore();}
});

for(const [milliseconds,display] of [[1001,'1.001'],[Number.MAX_SAFE_INTEGER,'9007199254740.991']] as const)
test(`saving an unrelated field preserves the loaded ${milliseconds} millisecond lifetime exactly`,async()=>{
 const f=await setupPanel({lifetimeMs:milliseconds});
 try{
  expect(f.get('lifetime').value).toBe(display);
  f.get('characters').value='800';f.get('form').onsubmit({preventDefault(){}});await settle();
  expect(f.writes).toHaveLength(1);expect(f.snapshot().settings.lifetimeMs).toBe(milliseconds);
  expect(f.get('lifetime').value).toBe(display);
 }finally{f.restore();}
});

test('Dock rejects invalid count domains before writing',async()=>{
 const f=await setupPanel();
 try{
  for(const id of ['max','per-user','characters']){
   const before=f.get(id).value;
   for(const value of ['0','-1','1.5','NaN','Infinity']){
    f.get(id).value=value;f.get('form').onsubmit({preventDefault(){}});await settle();
    expect(f.writes).toHaveLength(0);expect(f.get('feedback').dataset.error).toBe('true');
   }
   f.get(id).value=before;
  }
 }finally{f.restore();}
});

test('rejection history loads only while expanded and renders reasons, masked bodies and hostile text as text',async()=>{
 const f=await setupPanel(),markup='<img src=x onerror=alert(1)><script>bad()</script>';
 try{
  f.client.onMisskey({...emptyMisskeyState(),status:'live',revision:1,rejected:{'blocked-word':1}});await settle();
  expect(f.rejectionReads()).toBe(0);
  const log=rejectionLog();log.revision=2;log.entries[0]!.authorName=markup;log.entries[0]!.preview=markup;
  log.entries.unshift({sequence:2,at:1_000_001,reason:'blocked-user',userId:'hiddenUser'});f.setRejections(log);
  f.toggleRejections(true);expect(f.get('rejections-status').textContent).toContain('読み込んでいます');await settle();
  expect(f.rejectionReads()).toBe(1);expect(f.get('notes').children).toHaveLength(0);
  const [masked,visible]=f.get('rejections-list').children;
  expect(masked?.dataset.reason).toBe('blocked-user');expect(masked?.children[0]?.textContent).toContain('除外する投稿者');
  expect(masked?.children[1]?.textContent).toContain('hiddenUser');expect(masked?.children[3]?.textContent).toBe('本文は表示しません。');
  expect(visible?.dataset.reason).toBe('blocked-word');expect(visible?.className).toBe('misskey-rejection');
  expect(visible?.children[1]?.textContent).toBe(markup+' @viewer');expect(visible?.children[3]?.textContent).toBe(markup);
  expect(visible?.children[2]?.dateTime).toBe(new Date(1_000_000).toISOString());
  expect(visible?.children[4]?.href).toBe('https://otomad.site/notes/rejected1');expect(visible?.children[4]?.rel).toBe('noopener noreferrer');
  expect(visible?.children.map(child=>child.tagName)).toEqual(['p','p','time','p','a']);
  expect(f.get('rejections').textContent).toContain('除外語句 1件');
  f.toggleRejections(false);f.client.onMisskey({...emptyMisskeyState(),status:'live',revision:2});await settle();expect(f.rejectionReads()).toBe(1);
  f.setRejections({...log,revision:3,entries:[]});f.toggleRejections(true);await settle();
  expect(f.rejectionReads()).toBe(2);expect(f.get('rejections-list').children).toHaveLength(0);
  expect(f.get('rejections-status').textContent).toBe('除外されたノートはありません。');
 }finally{f.restore();}
});

test('rejection history shows fetch failure and retries when reopened',async()=>{
 const f=await setupPanel(),read=f.client.misskeyRejections;
 f.client.misskeyRejections=async()=>{throw new Error('REQUEST_FAILED');};
 try{
  f.toggleRejections(true);await settle();
  expect(f.get('rejections-status').textContent).toContain('取得できませんでした');expect(f.get('rejections-status').dataset.error).toBe('true');
  expect(f.get('rejections-list').children).toHaveLength(0);expect(f.get('rejections-panel').attributes.get('aria-busy')).toBe('false');
  f.client.misskeyRejections=read;f.toggleRejections(false);f.toggleRejections(true);await settle();
  expect(f.get('rejections-status').textContent).toBe('除外されたノートはありません。');expect(f.get('rejections-status').dataset.error).toBe('false');
 }finally{f.restore();}
});

test('rejection history coalesces incoming changes without overlapping GET requests',async()=>{
 const f=await setupPanel();let release!:(log:MisskeyRejectionLog)=>void,reads=0,active=0,maxActive=0;
 const pending=new Promise<MisskeyRejectionLog>(resolve=>{release=resolve;}),latest=rejectionLog();
 latest.revision=3;latest.entries[0]!.sequence=3;latest.entries[0]!.preview='Latest excluded note';
 f.client.misskeyRejections=async()=>{reads++;maxActive=Math.max(maxActive,++active);try{return reads===1?await pending:latest;}finally{active--;}};
 try{
  f.toggleRejections(true);
  const next={...emptyMisskeyState(),status:'live' as const,revision:1,rejected:{'blocked-word':1}};
  f.client.onMisskey(next);f.client.onMisskey({...next,revision:2,rejected:{'blocked-word':3}});await settle();
  expect(reads).toBe(1);release(rejectionLog());await settle();
  expect(reads).toBe(2);expect(maxActive).toBe(1);expect(f.get('rejections-list').children[0]?.children[3]?.textContent).toBe('Latest excluded note');
  f.client.onMisskey({...next,revision:2,rejected:{'blocked-word':3}});await settle();expect(reads).toBe(2);
  expect(f.get('rejections-panel').attributes.get('aria-busy')).toBe('false');
 }finally{release(rejectionLog());await settle();f.restore();}
});

test('a pending rejection response cannot survive source A to B to A, even when cancellation is ignored',async()=>{
 const f=await setupPanel();let releaseOld!:(log:MisskeyRejectionLog)=>void,releaseLatest!:(log:MisskeyRejectionLog)=>void;
 const old=new Promise<MisskeyRejectionLog>(resolve=>{releaseOld=resolve;}),latest=new Promise<MisskeyRejectionLog>(resolve=>{releaseLatest=resolve;});
 const signals:AbortSignal[]=[];let reads=0;
 try{
  f.setRejections(rejectionLog());f.toggleRejections(true);await settle();expect(f.get('rejections-list').children).toHaveLength(1);
  f.client.misskeyRejections=async(signal)=>{signals.push(signal!);return ++reads===1?old:latest;};
  f.client.onMisskey({...emptyMisskeyState(),status:'live',revision:1});await settle();
  f.client.onMisskey({...emptyMisskeyState(),status:'live',revision:2,hashtag:'OtherTag'});
  expect(f.get('rejections-list').children).toHaveLength(0);
  f.client.onMisskey({...emptyMisskeyState(),status:'live',revision:3});expect(signals[0]?.aborted).toBe(true);
  releaseOld(rejectionLog());await settle();
  expect(reads).toBe(2);expect(f.get('rejections-list').children).toHaveLength(0);
  releaseLatest({...rejectionLog(),revision:4,entries:[]});await settle();
  expect(f.get('rejections-list').children).toHaveLength(0);expect(f.get('rejections-status').textContent).toBe('除外されたノートはありません。');
 }finally{releaseOld(rejectionLog());releaseLatest({...rejectionLog(),entries:[]});await settle();f.restore();}
});

test('a late rejection success cannot restore rows after disconnect',async()=>{
 const f=await setupPanel();let release!:(log:MisskeyRejectionLog)=>void;
 const pending=new Promise<MisskeyRejectionLog>(resolve=>{release=resolve;});f.client.misskeyRejections=async()=>pending;
 try{
  f.toggleRejections(true);f.client.onMisskey(null);release(rejectionLog());await settle();
  expect(f.get('rejections-list').children).toHaveLength(0);expect(f.get('rejections-status').textContent).toBe('ENTAKUとの接続待ちです。');
 }finally{release(rejectionLog());await settle();f.restore();}
});

test('a late rejection failure cannot replace feedback after pagehide',async()=>{
 const f=await setupPanel();let fail!:(error:Error)=>void;
 const pending=new Promise<MisskeyRejectionLog>((_resolve,reject)=>{fail=reject;});f.client.misskeyRejections=async()=>pending;
 try{
  f.toggleRejections(true);f.hide();f.get('rejections-status').textContent='画面終了後';fail(new Error('OLD_REQUEST_FAILED'));await settle();
  expect(f.get('rejections-list').children).toHaveLength(0);expect(f.get('rejections-status').textContent).toBe('画面終了後');
 }finally{fail(new Error('OLD_REQUEST_FAILED'));await settle();f.restore();}
});

test('settings reload invalidates a pending rejection failure and obtains the current log',async()=>{
 const f=await setupPanel();let fail!:(error:Error)=>void,reads=0;
 const pending=new Promise<MisskeyRejectionLog>((_resolve,reject)=>{fail=reject;});
 f.client.misskeyRejections=async()=>++reads===1?pending:{...rejectionLog(),entries:[]};
 try{
  f.toggleRejections(true);f.panel.reloadSettings();fail(new Error('OLD_REQUEST_FAILED'));await settle();
  expect(reads).toBe(2);expect(f.get('rejections-status').textContent).toBe('除外されたノートはありません。');
  expect(f.get('rejections-status').dataset.error).toBe('false');expect(f.get('rejections-list').children).toHaveLength(0);
 }finally{fail(new Error('OLD_REQUEST_FAILED'));await settle();f.restore();}
});
