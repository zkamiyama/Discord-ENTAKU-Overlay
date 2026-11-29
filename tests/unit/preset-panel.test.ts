import {expect,test} from 'bun:test';
import {PresetPanel} from '../../src/web/dock/preset-panel.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';
import type {PresetEntry} from '../../src/presets/store.ts';

class Element extends EventTarget {
 value='';textContent='';disabled=false;title='';label='';children:Element[]=[];open=false;
 onclick=()=>{};onchange=()=>{};onsubmit=(_event:{preventDefault:()=>void})=>{};
 constructor(readonly tag='div'){super();}
 append(...elements:Element[]){this.children.push(...elements);}
 replaceChildren(...elements:Element[]){this.children=[...elements];}
 get options():Element[]{return this.children.flatMap(element=>element.tag==='option'?[element]:element.options);}
 focus(){}
 showModal(){this.open=true;}
 close(){this.open=false;this.dispatchEvent(new Event('close'));}
}
class Option extends Element {constructor(text='',value=''){super('option');this.textContent=text;this.value=value;}}
function deferred<T>(){let resolve!:(value:T)=>void,reject!:(reason:unknown)=>void;const promise=new Promise<T>((ok,fail)=>{resolve=ok;reject=fail;});return {promise,resolve,reject};}
const settle=async()=>{for(let i=0;i<15;i++)await Promise.resolve();};
function fixture(connected=false){
 const originals=new Map(['document','window','localStorage','Option'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 const elements=new Map<string,Element>(),get=(id:string)=>{let element=elements.get(id);if(!element){element=new Element();elements.set(id,element);}return element;};
 const document=Object.assign(new EventTarget(),{hidden:false,activeElement:null,getElementById:get,createElement:(tag:string)=>new Element(tag)}),window=new EventTarget(),storage=new Map<string,string>();
 for(const [key,value] of Object.entries({document,window,Option,localStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)}}))Object.defineProperty(globalThis,key,{configurable:true,value});
 const reads:Array<ReturnType<typeof deferred<{items:PresetEntry[]}>>&{signal:AbortSignal|null|undefined}>=[],writes:Array<ReturnType<typeof deferred<Record<string,unknown>>>>=[];
 const client={connected,state:null,localJson:(_url:string,init:RequestInit={})=>{const read={...deferred<{items:PresetEntry[]}>(),signal:init.signal};reads.push(read);return read.promise;},
  requestCommand:()=>{const write=deferred<Record<string,unknown>>();writes.push(write);return write.promise;},
 };
 get('theme').value='dark';
 const restore=()=>{
  window.dispatchEvent(new Event('pagehide'));
  for(const [key,original] of originals)if(original)Object.defineProperty(globalThis,key,original);else Reflect.deleteProperty(globalThis,key);
 };
 try{new PresetPanel(client as unknown as StudioClient);}catch(error){restore();throw error;}
 return {get,client,reads,writes,focus:()=>window.dispatchEvent(new Event('focus')),hide:()=>window.dispatchEvent(new Event('pagehide')),restore};
}

test('the initial visible poll cannot start a preset read before connection synchronization',async()=>{
 const f=fixture();
 try{
  await settle();f.focus();expect(f.reads).toHaveLength(0);expect(f.get('preset-feedback').textContent).toBe('');
  f.client.connected=true;f.focus();expect(f.reads).toHaveLength(1);f.reads[0]!.resolve({items:[]});await settle();
  expect(f.get('preset-feedback').textContent).toBe('');expect(f.get('preset-select').options.map(option=>option.value)).toEqual(['','__new__']);
 }finally{f.restore();}
});

test('a recovered preset poll clears its read error even when the index has not changed',async()=>{
 const f=fixture(true);
 try{
  f.reads[0]!.resolve({items:[]});await settle();f.focus();f.reads[1]!.reject(new Error('PRESET_INDEX_UNAVAILABLE'));await settle();
  expect(f.get('preset-feedback').textContent).toBe('PRESET_INDEX_UNAVAILABLE');
  f.focus();f.reads[2]!.resolve({items:[]});await settle();expect(f.get('preset-feedback').textContent).toBe('');
 }finally{f.restore();}
});

for(const late of ['success','failure'] as const)test(`a retired ${late} cannot clear a saved preset or release the newer list owner`,async()=>{
 const f=fixture(true);
 try{
  f.get('preset-name').value='saved';f.get('preset-form').onsubmit({preventDefault(){}});await settle();
  expect(f.reads[0]!.signal?.aborted).toBe(true);expect(f.writes).toHaveLength(1);
  f.focus();expect(f.reads).toHaveLength(1); // A poll does not race the mutation.
  f.writes[0]!.resolve({presetName:'saved.json',presetSignature:'saved-signature'});await settle();expect(f.reads).toHaveLength(2);
  // Model a transport that ignores abort and completes the pre-save response
  // while the new, authoritative post-save listing is still in flight.
  if(late==='success')f.reads[0]!.resolve({items:[]});else f.reads[0]!.reject(new Error('OLD_READ_FAILED'));
  await settle();f.reads[1]!.resolve({items:[{name:'saved.json',valid:true}]});await settle();
  expect(f.get('preset-select').value).toBe('saved.json');expect(f.get('preset-select').options.map(option=>option.value)).toContain('saved.json');
  expect(f.get('preset-feedback').textContent).toBe('保存: saved.json');
  f.focus();f.reads[2]!.resolve({items:[{name:'saved.json',valid:true}]});await settle();
  expect(f.get('preset-feedback').textContent).toBe('保存: saved.json');
 }finally{f.restore();}
});

test('preset polling preserves apply success and a later operation error',async()=>{
 const f=fixture(true),items=[{name:'saved.json',valid:true}];
 try{
  f.reads[0]!.resolve({items});await settle();f.get('preset-select').value='saved.json';f.get('preset-select').onchange();
  f.writes[0]!.resolve({presetName:'saved.json',presetSignature:'signature',theme:'dark'});await settle();
  expect(f.get('preset-feedback').textContent).toBe('適用: saved.json');f.focus();f.reads[1]!.resolve({items});await settle();
  expect(f.get('preset-feedback').textContent).toBe('適用: saved.json');
  f.get('preset-select').onchange();f.writes[1]!.reject(new Error('PRESET_INVALID'));await settle();
  const error=f.get('preset-feedback').textContent;expect(error).toContain('JSONの形式');
  f.focus();f.reads[2]!.resolve({items});await settle();expect(f.get('preset-feedback').textContent).toBe(error);
 }finally{f.restore();}
});

test('a failed save remains visible after an unrelated list poll recovers',async()=>{
 const f=fixture(true);
 try{
  f.reads[0]!.resolve({items:[]});await settle();f.get('preset-name').value='duplicate';f.get('preset-form').onsubmit({preventDefault(){}});
  f.writes[0]!.reject(new Error('PRESET_EXISTS'));await settle();const error=f.get('preset-error').textContent;
  expect(error).toContain('同名');expect(f.get('preset-feedback').textContent).toBe(error);
  f.focus();f.reads[1]!.resolve({items:[]});await settle();expect(f.get('preset-feedback').textContent).toBe(error);
 }finally{f.restore();}
});

test('closing the page retires a pending preset list without rendering its late error',async()=>{
 const f=fixture(true);
 try{
  f.hide();expect(f.reads[0]!.signal?.aborted).toBe(true);f.get('preset-feedback').textContent='画面終了後';
  f.reads[0]!.reject(new Error('LATE_READ_FAILED'));await settle();expect(f.get('preset-feedback').textContent).toBe('画面終了後');
  f.focus();expect(f.reads).toHaveLength(1);
 }finally{f.restore();}
});
