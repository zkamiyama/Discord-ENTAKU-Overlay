import {expect,test} from 'bun:test';
import {MisskeyPanel} from '../../src/web/dock/misskey-panel.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';
import {emptyMisskeyState,type MisskeySettings} from '../../src/contracts/misskey.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';

class Element {
 value='';checked=false;disabled=false;textContent='';dataset:Record<string,string>={};children:Element[]=[];
 onclick=()=>{};onsubmit=(_event:{preventDefault:()=>void})=>{};
 get valueAsNumber(){return Number(this.value);}
 addEventListener(){}
 append(...elements:Element[]){this.children.push(...elements);}
 replaceChildren(){this.children=[];}
}
const settle=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};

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
 Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:(id:string)=>get(id.replace(/^misskey-/,'')),createElement:()=>new Element()}});
 Object.defineProperty(globalThis,'window',{configurable:true,value:{addEventListener:(name:string,callback:()=>void)=>listeners.set(name,callback)}});
 let saved={generation:0,settings:{...structuredClone(DEFAULT_MISSKEY_SETTINGS),enabled:true,...initial}};
 const writes:Array<{settings:MisskeySettings;generation:number}>=[],controls:Array<{action:'clear'|'pause';paused?:boolean}>=[];
 const client={watchMisskey:()=>{},onMisskey:(_state:ReturnType<typeof emptyMisskeyState>|null)=>{},misskeySettings:async()=>structuredClone(saved),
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
  new MisskeyPanel(client as unknown as StudioClient);
  client.onMisskey({...emptyMisskeyState(),status:'live'});await settle();
  return {get,client,writes,controls,snapshot:()=>structuredClone(saved),hide:()=>listeners.get('pagehide')?.(),restore};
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
