import {expect,test} from 'bun:test';
import {NoteIntroductionPanel} from '../../src/web/dock/note-introduction-panel.ts';
import {DEFAULT_NOTE_INTRODUCTION_SETTINGS} from '../../src/note-introduction/settings.ts';
import {emptyNoteIntroduction,type NoteIntroductionSettings,type NoteIntroductionState} from '../../src/contracts/note-introduction.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';

class Element {
 value='';checked=false;disabled=false;hidden=false;textContent='';href='';dataset:Record<string,string>={};
 onclick=()=>{};oninput=()=>{};onsubmit=(_event:{preventDefault:()=>void})=>{};
 attributes=new Map<string,string>();
 addEventListener(){}
 setAttribute(key:string,value:string){this.attributes.set(key,value);}
 removeAttribute(key:string){this.attributes.delete(key);}
}
type Settings={generation:number;settings:NoteIntroductionSettings};
const settle=async()=>{for(let i=0;i<25;i++)await Promise.resolve();};
async function setupPanel(initial:NoteIntroductionSettings=structuredClone(DEFAULT_NOTE_INTRODUCTION_SETTINGS)){
 const originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),originalWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const elements=new Map<string,Element>(),get=(id:string)=>{let element=elements.get(id);if(!element){element=new Element();elements.set(id,element);}return element;};
 const listeners=new Map<string,()=>void>();
 Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:(id:string)=>get(id.replace(/^note-introduction-/,''))}});
 Object.defineProperty(globalThis,'window',{configurable:true,value:{addEventListener:(name:string,listener:()=>void)=>listeners.set(name,listener)}});
 let saved:Settings={generation:0,settings:structuredClone(initial)},reads=0;
 const writes:Array<Settings>=[],dismisses:number[]=[];
 const client={connected:true,watchNoteIntroduction:()=>{},onNoteIntroduction:(_state:NoteIntroductionState|null)=>{},
  noteIntroductionSettings:async()=>{reads++;return structuredClone(saved);},
  setNoteIntroductionSettings:async(settings:NoteIntroductionSettings,generation:number)=>{
   expect(generation).toBe(saved.generation);writes.push({settings:structuredClone(settings),generation});
   saved={generation:generation+1,settings:structuredClone(settings)};return structuredClone(saved);
  },
  dismissNoteIntroduction:async(revision:number)=>{dismisses.push(revision);},
 };
 const restore=()=>{
  if(originalDocument)Object.defineProperty(globalThis,'document',originalDocument);else Reflect.deleteProperty(globalThis,'document');
  if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else Reflect.deleteProperty(globalThis,'window');
 };
 try{
  const panel=new NoteIntroductionPanel(client as unknown as StudioClient);
  client.onNoteIntroduction(emptyNoteIntroduction(initial.enabled));await settle();
  return {get,client,panel,writes,dismisses,snapshot:()=>structuredClone(saved),reads:()=>reads,
   replace:(value:Settings)=>{saved=structuredClone(value);},edit:()=>get('form').oninput(),
   submit:()=>get('form').onsubmit({preventDefault(){}}),hide:()=>listeners.get('pagehide')?.(),restore};
 }catch(error){restore();throw error;}
}

test('introduction form loads saved values and normalizes hostnames before saving',async()=>{
 const f=await setupPanel({schemaVersion:1,enabled:false,instances:['https://saved.example.org'],includeHome:true});
 try{
  expect(f.get('enabled').checked).toBe(false);expect(f.get('home').checked).toBe(true);
  expect(f.get('instances').value).toBe('https://saved.example.org');expect(f.get('save').disabled).toBe(false);
  f.get('enabled').checked=true;f.get('home').checked=false;
  f.get('instances').value=' stage.example.org \n\n HTTPS://SECOND.EXAMPLE.ORG/ ';f.edit();f.submit();await settle();
  expect(f.writes).toHaveLength(1);
  expect(f.snapshot().settings).toEqual({schemaVersion:1,enabled:true,instances:['https://stage.example.org','https://second.example.org'],includeHome:false});
  expect(f.get('instances').value).toBe('https://stage.example.org\nhttps://second.example.org');
  expect(f.get('feedback').textContent).toContain('設定を保存し、反映しました');expect(f.get('feedback').dataset.error).toBe('false');
 }finally{f.restore();}
});

test('introduction form rejects invalid and duplicate origins, an empty enabled list, and too many origins without writing',async()=>{
 const f=await setupPanel(),before=f.snapshot();
 try{
  for(const value of ['', 'http://stage.example.org','https://user:secret@stage.example.org','https://stage.example.org:8443',
    'https://stage.example.org/notes/123','127.0.0.1','localhost','stage.example.org\nhttps://stage.example.org',
    Array.from({length:9},(_,i)=>`stage${i}.example.org`).join('\n')]){
   f.get('instances').value=value;f.edit();f.submit();await settle();
   expect(f.writes).toHaveLength(0);expect(f.snapshot()).toEqual(before);
   expect(f.get('feedback').textContent).toContain('許可インスタンス');expect(f.get('feedback').dataset.error).toBe('true');
   expect(f.get('instances').value).toBe(value);expect(f.get('save').disabled).toBe(false);
  }
  f.get('enabled').checked=false;f.get('instances').value='';f.edit();f.submit();await settle();
  expect(f.snapshot().settings).toMatchObject({enabled:false,instances:[]});
  expect(f.get('feedback').textContent).toContain('自動紹介を無効にしました');
 }finally{f.restore();}
});

test('unrelated settings generations rebase a local form without losing its values',async()=>{
 const f=await setupPanel();
 try{
  f.get('instances').value='local.example.org';f.edit();
  f.replace({...f.snapshot(),generation:8});f.submit();await settle();
  expect(f.writes).toHaveLength(1);expect(f.writes[0]?.generation).toBe(8);
  expect(f.snapshot().settings.instances).toEqual(['https://local.example.org']);
 }finally{f.restore();}
});

test('reconnecting keeps a draft, cancels an old save preflight, and saves against the latest generation',async()=>{
 const f=await setupPanel(),before=f.snapshot();let release!:(settings:Settings)=>void;
 const pending=new Promise<Settings>(resolve=>{release=resolve;}),getSettings=f.client.noteIntroductionSettings;
 let held=false;f.client.noteIntroductionSettings=async()=>{if(!held){held=true;return pending;}return getSettings();};
 try{
  f.get('instances').value='local.example.org';f.get('enabled').checked=false;f.get('home').checked=true;f.edit();f.submit();await settle();
  f.client.connected=false;f.panel.connectionChanged();f.client.onNoteIntroduction(null);await settle();
  expect(f.get('instances').value).toBe('local.example.org');expect(f.get('enabled').checked).toBe(false);expect(f.get('home').checked).toBe(true);
  for(const id of ['save','instances','enabled','home'])expect(f.get(id).disabled).toBe(true);
  f.replace({...before,generation:8});release(before);await settle();f.submit();await settle();expect(f.writes).toHaveLength(0);
  f.client.connected=true;f.panel.connectionChanged();f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:1});await settle();
  expect(f.get('instances').value).toBe('local.example.org');expect(f.get('enabled').checked).toBe(false);expect(f.get('home').checked).toBe(true);
  for(const id of ['save','instances','enabled','home'])expect(f.get(id).disabled).toBe(false);
  f.submit();await settle();
  expect(f.writes).toHaveLength(1);expect(f.writes[0]?.generation).toBe(8);
  expect(f.snapshot().settings).toMatchObject({enabled:false,instances:['https://local.example.org'],includeHome:true});
 }finally{release(before);await settle();f.restore();}
});

test('a preserved draft detects settings changed by another Dock while disconnected',async()=>{
 const f=await setupPanel();
 try{
  f.get('instances').value='local.example.org';f.get('home').checked=true;f.edit();
  f.client.connected=false;f.panel.connectionChanged();
  const remote:Settings={generation:3,settings:{...f.snapshot().settings,instances:['https://remote.example.org']}};
  f.replace(remote);f.client.connected=true;f.panel.connectionChanged();
  f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:3});await settle();
  expect(f.get('instances').value).toBe('local.example.org');expect(f.get('home').checked).toBe(true);expect(f.get('save').disabled).toBe(false);
  f.submit();await settle();
  expect(f.writes).toHaveLength(0);expect(f.snapshot()).toEqual(remote);
  expect(f.get('instances').value).toBe('https://remote.example.org');expect(f.get('home').checked).toBe(false);
  expect(f.get('feedback').textContent).toContain('設定が別の操作で変更されました');
 }finally{f.restore();}
});

test('reconnecting refreshes a clean form from the latest saved settings',async()=>{
 const f=await setupPanel();
 try{
  f.client.connected=false;f.panel.connectionChanged();
  f.replace({generation:2,settings:{...f.snapshot().settings,instances:['https://remote.example.org'],includeHome:true}});
  f.client.connected=true;f.panel.connectionChanged();await settle();
  expect(f.get('instances').value).toBe('https://remote.example.org');expect(f.get('home').checked).toBe(true);
  expect(f.get('save').disabled).toBe(false);expect(f.writes).toHaveLength(0);
 }finally{f.restore();}
});

test('an incoming settings refresh preserves a dirty draft and saving surfaces a cross-Dock conflict',async()=>{
 const f=await setupPanel();
 try{
  f.get('instances').value='local.example.org';f.get('home').checked=true;f.edit();
  const remote:Settings={generation:1,settings:{...f.snapshot().settings,instances:['https://remote.example.org']}};
  f.replace(remote);const reads=f.reads();f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:1});await settle();
  expect(f.get('instances').value).toBe('local.example.org');expect(f.get('home').checked).toBe(true);expect(f.reads()).toBe(reads);
  f.submit();await settle();
  expect(f.writes).toHaveLength(0);expect(f.snapshot()).toEqual(remote);
  expect(f.get('instances').value).toBe('https://remote.example.org');expect(f.get('home').checked).toBe(false);
  expect(f.get('feedback').textContent).toContain('設定が別の操作で変更されました');expect(f.get('save').disabled).toBe(false);
 }finally{f.restore();}
});

test('clean forms follow multiple cross-Dock changes while an earlier refresh is in flight',async()=>{
 const f=await setupPanel();let release!:(settings:Settings)=>void;
 const pending=new Promise<Settings>(resolve=>{release=resolve;}),getSettings=f.client.noteIntroductionSettings;
 let held=false;f.client.noteIntroductionSettings=async()=>{if(!held){held=true;return pending;}return getSettings();};
 try{
  const middle:Settings={generation:1,settings:{...f.snapshot().settings,instances:['https://middle.example.org']}};
  f.replace(middle);f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:1});await settle();expect(held).toBe(true);
  const latest:Settings={generation:2,settings:{...middle.settings,instances:['https://latest.example.org'],includeHome:true}};
  f.replace(latest);f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:2});await settle();
  release(middle);await settle();
  expect(f.get('instances').value).toBe('https://latest.example.org');expect(f.get('home').checked).toBe(true);
  expect(f.get('save').disabled).toBe(false);expect(f.writes).toHaveLength(0);
 }finally{release(f.snapshot());await settle();f.restore();}
});

test('a failed settings write preserves the local draft and the previous saved configuration',async()=>{
 const f=await setupPanel(),before=f.snapshot();
 f.client.setNoteIntroductionSettings=async()=>{throw new Error('SETTINGS_WRITE_FAILED');};
 try{
  f.get('instances').value='local.example.org';f.get('home').checked=true;f.edit();f.submit();await settle();
  expect(f.snapshot()).toEqual(before);expect(f.get('instances').value).toBe('local.example.org');expect(f.get('home').checked).toBe(true);
  expect(f.get('feedback').textContent).toContain('設定を保存できませんでした');expect(f.get('save').disabled).toBe(false);
  f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:1});await settle();
  expect(f.get('instances').value).toBe('local.example.org');
 }finally{f.restore();}
});

test('an old save preflight after pagehide cannot write or replace feedback',async()=>{
 const f=await setupPanel();let release!:(settings:Settings)=>void;
 const pending=new Promise<Settings>(resolve=>{release=resolve;});f.client.noteIntroductionSettings=()=>pending;
 try{
  f.get('instances').value='local.example.org';f.edit();f.submit();await settle();
  f.hide();f.get('feedback').textContent='終了後';release(f.snapshot());await settle();
  expect(f.writes).toHaveLength(0);expect(f.get('feedback').textContent).toBe('終了後');
 }finally{release(f.snapshot());await settle();f.restore();}
});

test('dismiss remains available while a durable settings save is pending',async()=>{
 const f=await setupPanel();let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;}),save=f.client.setNoteIntroductionSettings;
 f.client.setNoteIntroductionSettings=async(settings,generation)=>{await pending;return save(settings,generation);};
 try{
  f.client.onNoteIntroduction({...emptyNoteIntroduction(true),revision:4,status:'loading',pendingUrl:'https://otomad.site/notes/pending'});await settle();
  f.get('home').checked=true;f.edit();f.submit();await settle();
  expect(f.get('save').disabled).toBe(true);expect(f.get('dismiss').disabled).toBe(false);
  f.get('dismiss').onclick();await settle();expect(f.dismisses).toEqual([4]);
  release();await settle();expect(f.writes).toHaveLength(1);expect(f.get('save').disabled).toBe(false);
 }finally{release();await settle();f.restore();}
});
