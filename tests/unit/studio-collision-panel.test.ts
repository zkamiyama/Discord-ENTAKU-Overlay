import {expect,test} from 'bun:test';
import {StudioPanel} from '../../src/web/dock/studio-panel.ts';
import type {StudioClient} from '../../src/web/shared/client.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import type {Command} from '../../src/contracts/commands.ts';
import {MAX_MODEL_COLLISION_BOXES,STUDIO_COLLISION_VERSION,type StudioCollisionBox,type StudioScene} from '../../src/studio/manifest.ts';

class Element {
 value='';textContent='';disabled=false;checked=false;hidden=false;children:Element[]=[];files:File[]=[];
 onclick=()=>{};onchange=()=>{};
 replaceChildren(...children:Element[]){this.children=children;}
 append(...children:Element[]){this.children.push(...children);}
 click(){this.onclick();}
}
function deferred<T>(){let resolve!:(value:T)=>void,reject!:(reason:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const settle=async()=>{for(let i=0;i<25;i++)await Promise.resolve();};
const oldBoxes:StudioCollisionBox[]=[{min:[-6,0,-6],max:[6,6,6]}];
const generatedBoxes:StudioCollisionBox[]=[{min:[-6,0,-6],max:[-5.9,6,6]}];
const model=(overrides:Partial<Extract<StudioScene['objects'][number],{kind:'model'}>>={}):Extract<StudioScene['objects'][number],{kind:'model'}>=>({
 id:'studio',kind:'model',bundleId:'a'.repeat(64),transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]},collisionBoxes:structuredClone(oldBoxes),...overrides,
});
function fixture(objects:StudioScene['objects']=[model()]){
 const originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),originalWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 const elements=new Map<string,Element>(),get=(id:string)=>{let element=elements.get(id);if(!element){element=new Element();elements.set(id,element);}return element;};
 const window=new EventTarget();
 Object.defineProperty(globalThis,'document',{configurable:true,value:{getElementById:get,createElement:()=>new Element()}});
 Object.defineProperty(globalThis,'window',{configurable:true,value:window});
 const snapshot=new AppEngine({source:'demo',serverEpoch:'collision-panel'}).snapshot();
 const builds:Array<ReturnType<typeof deferred<StudioCollisionBox[]>>&{bundleId:string;limit:number;signal:AbortSignal}>=[];
 const validations:Array<{bundleId:string;signal:AbortSignal}>=[];
 const writes:Array<{scene:StudioScene;expectedRevision:number|undefined}>=[];
 let connection=new AbortController(),panel!:StudioPanel;
 const client={connected:true,environmentPreview:false,state:{...snapshot,studio:{...snapshot.studio,objects}},connectionSignal:connection.signal,
  localJson:async()=>({entry:'studio.glb'}),
  importStudio:async()=>({bundleId:'b'.repeat(64)}),
  command:async(command:Command,expectedRevision?:number)=>{
   if(command.type!=='studio-set')throw new Error('UNEXPECTED_COMMAND');
   const scene=structuredClone(command.scene) as StudioScene;writes.push({scene,expectedRevision});
   if(expectedRevision!==client.state.revision)throw new Error('REVISION_CONFLICT');
   client.state={...client.state,revision:client.state.revision+1,studio:scene};panel.update(client.state);
  },
 };
 panel=new StudioPanel(client as unknown as StudioClient,(bundleId,limit,signal,generate)=>{
  if(!generate){validations.push({bundleId,signal});return Promise.resolve([]);}
  const build={...deferred<StudioCollisionBox[]>(),bundleId,limit,signal};builds.push(build);return build.promise;
 });
 const restore=()=>{
  window.dispatchEvent(new Event('pagehide'));
  if(originalDocument)Object.defineProperty(globalThis,'document',originalDocument);else Reflect.deleteProperty(globalThis,'document');
  if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else Reflect.deleteProperty(globalThis,'window');
 };
 return {get,client,panel,builds,validations,writes,update:()=>panel.update(client.state),hide:()=>window.dispatchEvent(new Event('pagehide')),
  reconnect:()=>{connection.abort();connection=new AbortController();client.connectionSignal=connection.signal;client.connected=true;panel.update(client.state);},restore};
}

test('legacy collision boxes upgrade once after synchronization and save their generation version atomically',async()=>{
 const f=fixture();
 try{
  f.client.connected=false;f.update();expect(f.builds).toHaveLength(0);
  f.client.connected=true;f.update();expect(f.builds).toHaveLength(1);expect(f.writes).toHaveLength(0);
  expect(f.get('studio-collision-status').textContent).toContain('古い判定は使用しません');
  expect(f.client.state.studio.objects[0]).toEqual(model());
  f.builds[0]!.resolve(generatedBoxes);await settle();
  expect(f.writes).toHaveLength(1);expect(f.writes[0]!.expectedRevision).toBe(0);
  expect(f.client.state.studio.objects[0]).toMatchObject({collisionVersion:STUDIO_COLLISION_VERSION,collisionBoxes:generatedBoxes});
  expect(f.client.state.studio.tableAnchor).toEqual({position:[0,0,0],yawDeg:0});
  f.update();f.update();expect(f.builds).toHaveLength(1);
  expect(f.get('studio-collision-build').disabled).toBe(false);
 }finally{f.restore();}
});

test('missing collision data is generated while current empty data and preview sessions are left alone',async()=>{
 const f=fixture([model({collisionBoxes:undefined})]);
 try{
  f.client.environmentPreview=true;f.update();expect(f.builds).toHaveLength(0);
  f.client.environmentPreview=false;f.update();expect(f.builds).toHaveLength(1);
  f.builds[0]!.resolve([]);await settle();
  expect(f.client.state.studio.objects[0]).toMatchObject({collisionVersion:STUDIO_COLLISION_VERSION,collisionBoxes:[]});
  f.update();expect(f.builds).toHaveLength(1);expect(f.get('studio-collision-status').textContent).toBe('0個のモデル判定箱');
 }finally{f.restore();}
});

test('an expensive or invalid generation keeps prior data, reports the reason, and retries only manually',async()=>{
 const f=fixture();
 try{
  f.update();f.builds[0]!.reject(new Error('STUDIO_COLLISION_COMPLEXITY_LIMIT'));await settle();
  expect(f.writes).toHaveLength(0);expect(f.client.state.studio.objects[0]).toEqual(model());
  expect(f.get('studio-feedback').textContent).toContain('形状が複雑');expect(f.get('studio-feedback').textContent).toContain('COLLIDER_');
  f.update();f.client.state={...f.client.state,seq:f.client.state.seq+1};f.update();expect(f.builds).toHaveLength(1);
  f.get('studio-collision-build').onclick();expect(f.builds).toHaveLength(2);
  f.builds[1]!.resolve(generatedBoxes);await settle();expect(f.writes).toHaveLength(1);
 }finally{f.restore();}
});

test('a later model failure cannot persist a partially upgraded scene',async()=>{
 const objects=[model(),model({id:'other',bundleId:'b'.repeat(64)})],f=fixture(objects);
 try{
  f.update();f.builds[0]!.resolve(generatedBoxes);await settle();expect(f.builds).toHaveLength(2);expect(f.writes).toHaveLength(0);
  f.builds[1]!.reject(new Error('STUDIO_COLLISION_BOUNDS_INVALID'));await settle();
  expect(f.writes).toHaveLength(0);expect(f.client.state.studio.objects).toEqual(objects);
  f.update();expect(f.builds).toHaveLength(2);expect(f.get('studio-feedback').textContent).toContain('モデルの単位・座標');
 }finally{f.restore();}
});

test('another settings edit retires delayed generated data instead of overwriting the newer studio',async()=>{
 const f=fixture();
 try{
  f.update();
  f.client.state={...f.client.state,revision:f.client.state.revision+1,studio:{...f.client.state.studio,tableAnchor:{position:[2,0,0],yawDeg:0}}};f.update();
  expect(f.builds[0]!.signal.aborted).toBe(true);
  // A non-cooperative generator may still return a successful old result.
  f.builds[0]!.resolve(generatedBoxes);await settle();
  expect(f.writes).toHaveLength(0);expect(f.client.state.studio.tableAnchor.position).toEqual([2,0,0]);
  expect(f.get('studio-feedback').textContent).toContain('結果を破棄');
  f.update();expect(f.builds).toHaveLength(1);
  f.get('studio-collision-build').onclick();f.builds[1]!.resolve(generatedBoxes);await settle();
  expect(f.writes[0]!.expectedRevision).toBe(1);expect(f.writes[0]!.scene.tableAnchor.position).toEqual([2,0,0]);
 }finally{f.restore();}
});

test('reconnecting to the same epoch and revision cannot publish the previous connection result',async()=>{
 const f=fixture();
 try{
  f.update();f.reconnect();expect(f.builds[0]!.signal.aborted).toBe(true);
  f.builds[0]!.resolve(generatedBoxes);await settle();
  expect(f.writes).toHaveLength(0);expect(f.builds).toHaveLength(1);
  f.get('studio-collision-build').onclick();expect(f.builds).toHaveLength(2);expect(f.builds[1]!.signal.aborted).toBe(false);
  f.builds[1]!.resolve(generatedBoxes);await settle();expect(f.writes).toHaveLength(1);
 }finally{f.restore();}
});

test('replacing the model discards the old generation and upgrades the new model separately',async()=>{
 const f=fixture();
 try{
  f.update();f.client.state={...f.client.state,revision:1,studio:{...f.client.state.studio,objects:[model({bundleId:'c'.repeat(64)})]}};f.update();
  f.builds[0]!.resolve(generatedBoxes);await settle();expect(f.writes).toHaveLength(0);expect(f.builds).toHaveLength(2);
  expect(f.builds[1]!.bundleId).toBe('c'.repeat(64));f.builds[1]!.resolve(generatedBoxes);await settle();
  expect(f.writes).toHaveLength(1);expect(f.writes[0]!.scene.objects[0]).toMatchObject({bundleId:'c'.repeat(64),collisionVersion:STUDIO_COLLISION_VERSION});
 }finally{f.restore();}
});

test('a revision conflict from another Dock is not retried against a newer lease automatically',async()=>{
 const f=fixture();let attempts=0;
 f.client.command=async()=>{attempts++;throw new Error('REVISION_CONFLICT');};
 try{
  f.update();f.builds[0]!.resolve(generatedBoxes);await settle();
  expect(attempts).toBe(1);expect(f.client.state.studio.objects[0]).toEqual(model());
  expect(f.get('studio-feedback').textContent).toContain('生成結果を保存しませんでした');
  f.update();f.update();await settle();expect(attempts).toBe(1);expect(f.builds).toHaveLength(1);
 }finally{f.restore();}
});

test('new model imports save current collision metadata and stale imports cannot replace the scene',async()=>{
 const f=fixture([]);
 try{
  f.update();f.get('studio-files').files=[new File(['model'],'studio.glb')];f.get('studio-files').onchange();await settle();
  expect(f.builds).toHaveLength(1);expect(f.builds[0]!.bundleId).toBe('b'.repeat(64));expect(f.builds[0]!.limit).toBe(MAX_MODEL_COLLISION_BOXES);
  f.builds[0]!.resolve(generatedBoxes);await settle();
  expect(f.writes).toHaveLength(1);expect(f.writes[0]!.scene.objects[0]).toMatchObject({bundleId:'b'.repeat(64),collisionVersion:STUDIO_COLLISION_VERSION,collisionBoxes:generatedBoxes});
  f.get('studio-files').files=[new File(['other'],'other.glb')];f.get('studio-files').onchange();await settle();
  f.client.state={...f.client.state,revision:f.client.state.revision+1,studio:{...f.client.state.studio,cardCollisionEnabled:false}};f.update();
  f.builds[1]!.resolve([]);await settle();expect(f.writes).toHaveLength(1);expect(f.client.state.studio.cardCollisionEnabled).toBe(false);
 }finally{f.restore();}
});

test('an imported visual model remains usable when collision generation exceeds its budget',async()=>{
 const f=fixture([]);
 try{
  f.update();f.get('studio-files').files=[new File(['complex model'],'room.glb')];f.get('studio-files').onchange();await settle();
  f.builds[0]!.reject(new Error('STUDIO_COLLISION_COMPLEXITY_LIMIT'));await settle();
  expect(f.writes).toHaveLength(1);expect(f.client.state.studio.objects[0]).toMatchObject({kind:'model',bundleId:'b'.repeat(64)});
  const applied=f.client.state.studio.objects[0]!;expect(applied.kind).toBe('model');
  if(applied.kind==='model'){expect(applied.collisionBoxes).toBeUndefined();expect(applied.collisionVersion).toBeUndefined();}
  expect(f.get('studio-feedback').textContent).toContain('モデルを適用しました');expect(f.get('studio-feedback').textContent).toContain('未生成');
  expect(f.get('studio-feedback').textContent).toContain('COLLIDER_');f.update();f.update();expect(f.builds).toHaveLength(1);
  f.get('studio-collision-build').onclick();expect(f.builds).toHaveLength(2);
  f.builds[1]!.resolve(generatedBoxes);await settle();expect(f.writes).toHaveLength(2);
 }finally{f.restore();}
});

test('disabled card collision skips import generation and turning it on generates missing data',async()=>{
 const f=fixture([]);
 try{
  f.client.state.studio={...f.client.state.studio,cardCollisionEnabled:false};f.update();
  f.get('studio-files').files=[new File(['model'],'room.glb')];f.get('studio-files').onchange();await settle();
  expect(f.writes).toHaveLength(1);expect(f.builds).toHaveLength(0);f.update();expect(f.builds).toHaveLength(0);
  expect(f.validations).toHaveLength(1);expect(f.validations[0]!.bundleId).toBe('b'.repeat(64));
  expect(f.client.state.studio.objects[0]).toMatchObject({kind:'model',bundleId:'b'.repeat(64)});
  f.get('studio-collision-enabled').checked=true;f.get('studio-collision-enabled').onchange();await settle();expect(f.builds).toHaveLength(1);
  f.builds[0]!.resolve(generatedBoxes);await settle();
  expect(f.client.state.studio.objects[0]).toMatchObject({collisionBoxes:generatedBoxes,collisionVersion:STUDIO_COLLISION_VERSION});
 }finally{f.restore();}
});

test('a malformed imported collision geometry still leaves the previous studio unchanged',async()=>{
 const f=fixture([]);
 try{
  f.update();const previous=structuredClone(f.client.state.studio);
  f.get('studio-files').files=[new File(['invalid geometry'],'room.glb')];f.get('studio-files').onchange();await settle();
  f.builds[0]!.reject(new Error('STUDIO_COLLISION_BOUNDS_INVALID'));await settle();
  expect(f.writes).toHaveLength(0);expect(f.client.state.studio).toEqual(previous);expect(f.get('studio-feedback').textContent).toContain('モデルの単位・座標');
 }finally{f.restore();}
});

test('closing the Dock prevents late generations from writing or replacing feedback',async()=>{
 const f=fixture();
 try{
  f.update();f.hide();expect(f.builds[0]!.signal.aborted).toBe(true);f.get('studio-feedback').textContent='終了後';
  f.builds[0]!.resolve(generatedBoxes);await settle();expect(f.writes).toHaveLength(0);expect(f.get('studio-feedback').textContent).toBe('終了後');
 }finally{f.restore();}
});

test('the collision checkbox edits only the Misskey card setting',async()=>{
 const f=fixture([model({collisionVersion:STUDIO_COLLISION_VERSION,collisionBoxes:generatedBoxes})]);
 try{
  f.client.state.studio={...f.client.state.studio,avatarCollisionEnabled:true};f.update();expect(f.builds).toHaveLength(0);
  f.get('studio-collision-enabled').checked=false;f.get('studio-collision-enabled').onchange();await settle();
  expect(f.writes).toHaveLength(1);expect(f.client.state.studio.cardCollisionEnabled).toBe(false);expect(f.client.state.studio.avatarCollisionEnabled).toBe(true);
  expect(f.get('studio-feedback').textContent).toBe('カードの衝突回避を無効にしました。');
 }finally{f.restore();}
});
