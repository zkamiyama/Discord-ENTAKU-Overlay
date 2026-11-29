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
