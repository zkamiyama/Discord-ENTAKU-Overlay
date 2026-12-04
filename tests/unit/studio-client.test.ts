import {expect,test} from 'bun:test';
import {StatePublisher} from '../../src/contracts/state-stream.ts';
import type {NoteIntroductionSettings,NoteIntroductionState} from '../../src/contracts/note-introduction.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {StudioClient} from '../../src/web/shared/client.ts';

class FakeSocket {
  readyState=1;
  onmessage: WebSocket['onmessage']=null;
  onclose: WebSocket['onclose']=null;
  onerror:WebSocket['onerror']=null;
  sent:string[]=[];
  constructor(private readonly closes=true){}
  close():void {this.readyState=3;if(this.closes)this.end(1000);}
  send(value:string):void {this.sent.push(value);}
  receive(value:unknown):void {this.onmessage?.call(this as unknown as WebSocket,{data:JSON.stringify(value)} as MessageEvent);}
  end(code=1006):void {this.onclose?.call(this as unknown as WebSocket,{code} as CloseEvent);}
}
function fixture(staleMs=10_000,closes=true,requestTimeoutMs=15_000,transferTimeoutMs=120_000,webBuild:string|null=null){
  const sockets:FakeSocket[]=[];
  const client=new StudioClient(()=>{const s=new FakeSocket(closes);sockets.push(s);return s as unknown as WebSocket;},()=> 'ws://127.0.0.1/test',5,staleMs,requestTimeoutMs,transferTimeoutMs,webBuild);
  return {client,sockets};
}
function synchronize(socket:FakeSocket):void{
 socket.receive({type:'hello'});
 socket.receive(JSON.parse(new StatePublisher().publish(new AppEngine({source:'demo',serverEpoch:'test'}).snapshot()).full()));
}
const noteIntroductionSettings:NoteIntroductionSettings={schemaVersion:1,enabled:true,instances:['https://example.org'],includeHome:false};
function introducedNote(revision:number,id='note1'):NoteIntroductionState {
 return {revision,status:'showing',pendingUrl:null,errorCode:null,retryAt:null,card:{
  presentationId:revision,id,url:`https://example.org/notes/${id}`,instanceUrl:'https://example.org',
  userId:'user1',username:'listener',authorName:'視聴者',userHost:null,text:'紹介するノート',
  createdAt:'2026-11-28T00:00:00.000Z',attachmentCount:0,sourceMessageId:'100',sourceChannelId:'200',introducedBy:'出演者',
 }};
}
const emptyIntroduction=(revision:number):NoteIntroductionState=>({revision,status:'idle',pendingUrl:null,errorCode:null,retryAt:null,card:null});
test('asset changes are reported on the first hello while a same-build server restart remains connected',()=>{
 const loaded='a'.repeat(64),updated='b'.repeat(64),{client,sockets}=fixture(10_000,true,15_000,120_000,loaded),changes:(string|null)[]=[];
 client.onWebUpdate=build=>changes.push(build);
 try{
  client.connect();sockets[0]!.receive({type:'hello',webBuild:loaded});synchronize(sockets[0]!);
  expect(client.connected).toBe(true);expect(changes).toEqual([null]);
  client.connect();sockets[1]!.receive({type:'hello',webBuild:loaded});synchronize(sockets[1]!);
  expect(client.connected).toBe(true);expect(changes).toEqual([null,null]);
  client.connect();sockets[2]!.receive({type:'hello',webBuild:updated});synchronize(sockets[2]!);
  expect(changes).toEqual([null,null,updated]);expect(client.connected).toBe(true);
  // A Dock can keep editing without an automatic navigation or disconnect.
  expect(sockets[2]!.readyState).toBe(1);
 }finally{client.disconnect();}
});
test('a stale page detects changed assets immediately and an update-triggered disconnect owns subsequent work',()=>{
 const loaded='a'.repeat(64),updated='b'.repeat(64),{client,sockets}=fixture(10_000,true,15_000,120_000,loaded),changes:string[]=[];
 client.onWebUpdate=build=>{if(build){changes.push(build);client.disconnect();}};
 try{
  client.watchMisskey();client.connect();const first=sockets[0]!,delayed=first.onmessage!;
  first.receive({type:'hello',webBuild:updated});
  expect(changes).toEqual([updated]);expect(client.connected).toBe(false);expect(first.sent).toHaveLength(0);
  delayed.call(first as unknown as WebSocket,{data:JSON.stringify({type:'hello',webBuild:'c'.repeat(64)})} as MessageEvent);
  expect(changes).toEqual([updated]);expect(first.sent).toHaveLength(0);
 }finally{client.disconnect();}
});
test('retired sockets, missing identities and malformed hello metadata cannot prompt an update',()=>{
 const loaded='a'.repeat(64),updated='b'.repeat(64),{client,sockets}=fixture(10_000,true,15_000,120_000,loaded),changes:(string|null)[]=[];
 client.onWebUpdate=build=>changes.push(build);
 try{
  client.connect();const first=sockets[0]!,delayed=first.onmessage!;client.connect();
  delayed.call(first as unknown as WebSocket,{data:JSON.stringify({type:'hello',webBuild:updated})} as MessageEvent);
  sockets[1]!.receive({type:'hello',webBuild:'invalid'});expect(changes).toHaveLength(0);
  client.connect();sockets[2]!.receive({type:'hello'});expect(changes).toHaveLength(0);
  client.disconnect();const current=sockets[2]!;current.receive({type:'hello',webBuild:updated});expect(changes).toHaveLength(0);
 }finally{client.disconnect();}
 const unmarked=fixture();unmarked.client.onWebUpdate=build=>changes.push(build);
 try{unmarked.client.connect();unmarked.sockets[0]!.receive({type:'hello',webBuild:updated});expect(changes).toHaveLength(0);}
 finally{unmarked.client.disconnect();}
});
test('preview connections detect an asset update without enabling live subscriptions or writes',async()=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'location');
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('http://127.0.0.1/overlay?environment=preview')});
 const loaded='a'.repeat(64),updated='b'.repeat(64),{client,sockets}=fixture(10_000,true,15_000,120_000,loaded),changes:(string|null)[]=[];
 try{
  client.onWebUpdate=build=>changes.push(build);client.watchMisskey();client.watchChat();client.connect();
  sockets[0]!.receive({type:'hello',webBuild:updated});synchronize(sockets[0]!);
  expect(changes).toEqual([updated]);expect(client.environmentPreview).toBe(true);
  expect(sockets[0]!.sent.some(message=>message.includes('subscribe'))).toBe(false);
  await expect(client.command({type:'wide'})).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
 }finally{client.disconnect();if(original)Object.defineProperty(globalThis,'location',original);else Reflect.deleteProperty(globalThis,'location');}
});
test('late events from a replaced WebSocket cannot reset state or create reconnects',async()=>{
  const {client,sockets}=fixture();
  try{
    client.connect();const first=sockets[0]!;synchronize(first);expect(client.connected).toBe(true);
    const delayedClose=first.onclose!,delayedMessage=first.onmessage!;
    client.connect();const second=sockets[1]!;synchronize(second);const expected=client.state;
    delayedClose.call(first as unknown as WebSocket,{code:1006} as CloseEvent);
    delayedMessage.call(first as unknown as WebSocket,{data:JSON.stringify({type:'snapshot',state:{protocolVersion:1,serverEpoch:'old'}})} as MessageEvent);
    await Bun.sleep(20);expect(client.connected).toBe(true);expect(client.state).toBe(expected);expect(sockets).toHaveLength(2);
  }finally{client.disconnect();}
});

test('a timed-out command releases its caller, requests resync, and never resends an uncertain mutation',async()=>{
 const {client,sockets}=fixture(10_000,true,10),original=globalThis.fetch;
 let signal:AbortSignal|undefined,complete!:(value:Response)=>void,calls=0,result='pending';
 globalThis.fetch=((_url:unknown,init?:RequestInit)=>{calls++;signal=init?.signal??undefined;return new Promise<Response>(resolve=>{complete=resolve;});}) as unknown as typeof fetch;
 try{
  client.connect();synchronize(sockets[0]!);
  const operation=client.command({type:'wide'}).then(()=>{result='success';},error=>{result=error.message;});
  await Bun.sleep(40);
  expect(result).toContain('タイムアウト');expect(signal?.aborted).toBe(true);
  expect(client.connected).toBe(false);expect(sockets[0]!.sent.filter(value=>value.includes('"type":"resync"'))).toHaveLength(1);
  complete(Response.json({ok:true}));await operation;await Promise.resolve();
  expect(result).toContain('操作結果');expect(calls).toBe(1);
  synchronize(sockets[0]!);globalThis.fetch=(async()=>{calls++;return Response.json({ok:true});}) as unknown as typeof fetch;
  await expect(client.command({type:'wide'})).resolves.toBeUndefined();expect(calls).toBe(2);
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('request deadlines cover an incomplete response body while environment transfers remain cancellable',async()=>{
 const {client,sockets}=fixture(10_000,true,10,20),original=globalThis.fetch;
 let cancelled=false;
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new TextEncoder().encode('{'));},cancel(){cancelled=true;}});
 let result='pending';globalThis.fetch=(async()=>new Response(body,{headers:{'Content-Type':'application/json'}})) as unknown as typeof fetch;
 try{
  client.connect();synchronize(sockets[0]!);
  const settings=client.misskeySettings().then(()=>{result='success';},error=>{result=error.message;});
  await Bun.sleep(40);expect(result).toContain('タイムアウト');await settings;
  expect(cancelled).toBe(true);expect(body.locked).toBe(false);
  expect(client.connected).toBe(true);
  let complete!:(response:Response)=>void;globalThis.fetch=(()=>new Promise<Response>(resolve=>{complete=resolve;})) as unknown as typeof fetch;
  let transfer='pending';const imported=client.inspectEnvironment(new File(['zip'],'environment.zip')).then(()=>{transfer='done';});
  await Bun.sleep(45);expect(transfer).toBe('pending');complete(Response.json({summary:{},revision:1,generation:1}));await imported;
  expect(transfer).toBe('done');
 }finally{globalThis.fetch=original;client.disconnect();}
});
test('disconnect cancels scheduled reconnect and fresh connection restores chat subscription',async()=>{
  const {client,sockets}=fixture();
  try{
    client.watchChat();client.connect();sockets[0]!.receive({type:'hello'});expect(sockets[0]!.sent.some(x=>x.includes('vc-chat-subscribe'))).toBe(true);
    sockets[0]!.end();client.disconnect();await Bun.sleep(20);expect(sockets).toHaveLength(1);expect(client.connected).toBe(false);
    client.connect();sockets[1]!.receive({type:'hello'});expect(sockets[1]!.sent.some(x=>x.includes('vc-chat-subscribe'))).toBe(true);
  }finally{client.disconnect();}
});
test('a current connection retries once and policy closes never reconnect',async()=>{
  const {client,sockets}=fixture();
  try{
    client.connect();const first=sockets[0]!;first.end();first.end();
    for(let i=0;i<40&&sockets.length<2;i++)await Bun.sleep(5);
    expect(sockets).toHaveLength(2);sockets[1]!.end(1008);await Bun.sleep(20);expect(sockets).toHaveLength(2);
  }finally{client.disconnect();}
});

test('a socket without hello times out and reconnects, then accepts a new hello',async()=>{
  const {client,sockets}=fixture(25);
  try{
    client.connect();
    // Non-hello messages cannot keep the handshake alive forever.
    sockets[0]!.receive({type:'pong',clientTime:0,serverTime:0});
    for(let i=0;i<100&&sockets.length<2;i++)await Bun.sleep(5);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    synchronize(sockets.at(-1)!);
    expect(client.connected).toBe(true);
  }finally{client.disconnect();}
});
test('an established socket also reconnects after becoming silent',async()=>{
  const {client,sockets}=fixture(25);
  try{
    client.connect();synchronize(sockets[0]!);
    expect(client.connected).toBe(true);
    for(let i=0;i<100&&sockets.length<2;i++)await Bun.sleep(5);
    expect(sockets.length).toBeGreaterThanOrEqual(2);expect(client.connected).toBe(false);
  }finally{client.disconnect();}
});

test('a delta gap disables commands, requests one full resync and recovers',async()=>{
 const {client,sockets}=fixture();
 const sender=new StatePublisher(),state=new AppEngine({source:'demo',serverEpoch:'test'}).snapshot();
 try{
  client.connect();const socket=sockets[0]!;socket.receive({type:'hello'});
  socket.receive(JSON.parse(sender.publish(state).full()));
  sender.publish({...state,serverNowMs:100});
  const later=sender.publish({...state,serverNowMs:200});
  socket.receive(JSON.parse(later.delta!));socket.receive(JSON.parse(later.delta!));
  expect(client.connected).toBe(false);
  await expect(client.command({type:'wide'})).rejects.toThrow('サーバーとの接続を確認してください');
  expect(client.state?.serverNowMs).toBe(state.serverNowMs);
  expect(socket.sent.filter(s=>s.includes('"type":"resync"'))).toHaveLength(1);
  socket.receive(JSON.parse(later.full()));expect(client.state?.serverNowMs).toBe(200);expect(client.connected).toBe(true);
  const newest=sender.publish({...state,serverNowMs:300});socket.receive(JSON.parse(newest.delta!));
  expect(client.state?.serverNowMs).toBe(300);
 }finally{client.disconnect();}
});

test('hello alone and snapshots arriving before hello cannot enable commands',async()=>{
 const {client,sockets}=fixture();
 const packet=JSON.parse(new StatePublisher().publish(new AppEngine({source:'demo',serverEpoch:'test'}).snapshot()).full());
 try{
  client.connect();const socket=sockets[0]!;
  socket.receive(packet);expect(client.state).toBeNull();expect(client.connected).toBe(false);
  socket.receive({type:'hello'});expect(client.connected).toBe(false);
  await expect(client.command({type:'wide'})).rejects.toThrow('サーバーとの接続を確認してください');
  socket.receive(packet);expect(client.connected).toBe(true);
 }finally{client.disconnect();}
});

test('watchdog reconnects even when an unresponsive socket never emits close',async()=>{
 const {client,sockets}=fixture(20,false);
 try{
  client.connect();synchronize(sockets[0]!);
  const old=sockets[0]!,delayed=old.onclose!;
  for(let i=0;i<100&&sockets.length<2;i++)await Bun.sleep(5);
  expect(sockets).toHaveLength(2);expect(client.connected).toBe(false);
  synchronize(sockets[1]!);delayed.call(old as unknown as WebSocket,{code:1008} as CloseEvent);
  expect(client.connected).toBe(true);expect(old.onmessage).toBeNull();expect(old.onclose).toBeNull();
 }finally{client.disconnect();}
});

test('duplicate full snapshots preserve scene identity and playback clock origin',async()=>{
 const {client,sockets}=fixture();let updates=0;
 const sender=new StatePublisher(),state=new AppEngine({source:'replay',serverEpoch:'test'}).snapshot();
 const packet=JSON.parse(sender.publish({...state,serverNowMs:500,clockRate:1}).full());
 try{
  client.onState=()=>updates++;client.connect();const socket=sockets[0]!;socket.receive({type:'hello'});socket.receive(packet);
  const before=client.state;await Bun.sleep(15);const clock=client.now();
  client.resync();expect(client.connected).toBe(false);socket.receive(packet);
  expect(client.connected).toBe(true);expect(client.state).toBe(before);expect(updates).toBe(1);expect(client.now()).toBeGreaterThanOrEqual(clock);
 }finally{client.disconnect();}
});

test('a command reply from a replaced connection cannot be reported as success',async()=>{
 const {client,sockets}=fixture(),original=globalThis.fetch;
 let resolve!:(value:Response)=>void,signal:AbortSignal|undefined;
 globalThis.fetch=((_input:unknown,init?:RequestInit)=>{signal=init?.signal??undefined;return new Promise<Response>(r=>{resolve=r;});}) as typeof fetch;
 try{
  client.connect();synchronize(sockets[0]!);const result=client.command({type:'wide'});
  client.connect();synchronize(sockets[1]!);expect(signal?.aborted).toBe(true);
  resolve(Response.json({ok:true}));await expect(result).rejects.toThrow('操作結果は再同期後の状態で確認してください');
  expect(sockets[1]!.sent.filter(value=>value.includes('resync'))).toHaveLength(0);
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('malformed and unmatched pongs cannot corrupt the renderer clock',()=>{
 const {client,sockets}=fixture();
 try{
  client.connect();synchronize(sockets[0]!);const socket=sockets[0]!,before=client.now();
  socket.receive({type:'pong',clientTime:0,serverTime:'not-a-time'});
  socket.receive({type:'pong',clientTime:0,serverTime:-1e100});
  expect(Number.isFinite(client.now())).toBe(true);expect(client.now()).toBeGreaterThanOrEqual(before);
 }finally{client.disconnect();}
});

test('cancelling image decoding closes a late bitmap instead of publishing it',async()=>{
 const {client}=fixture(),originalFetch=globalThis.fetch,originalDecode=globalThis.createImageBitmap,abort=new AbortController();
 let resolve!:(bitmap:ImageBitmap)=>void,fetchSignal:AbortSignal|undefined,closed=0;
 globalThis.fetch=(async(_input:unknown,init?:RequestInit)=>{fetchSignal=init?.signal??undefined;return new Response(new Uint8Array([1]),{headers:{'Content-Type':'image/png'}});}) as typeof fetch;
 globalThis.createImageBitmap=(()=>new Promise<ImageBitmap>(done=>{resolve=done;})) as typeof createImageBitmap;
 try{
  const result=client.customImage('asset',abort.signal).catch(error=>error as Error);
  for(let i=0;i<10&&!resolve;i++)await Bun.sleep(1);
  expect(fetchSignal?.aborted).toBe(false);expect(resolve).toBeFunction();
  abort.abort(Error('superseded'));expect(fetchSignal?.aborted).toBe(true);resolve({close(){closed++;}} as ImageBitmap);
  expect(await result).toEqual(Error('superseded'));expect(closed).toBe(1);
 }finally{globalThis.fetch=originalFetch;globalThis.createImageBitmap=originalDecode;client.disconnect();}
});

test('stalled avatar image bodies time out and release the editor or overlay caller',async()=>{
 const {client}=fixture(10000,true,10),original=globalThis.fetch;
 try{
  for(const load of [()=>client.customImage('asset'),()=>client.avatar('person')]){
   let cancelled=false,outcome='pending';
   const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array([1]));},cancel(){cancelled=true;}});
   globalThis.fetch=(async()=>new Response(body)) as unknown as typeof fetch;
   const done=load().then(()=>{outcome='success';},error=>{outcome=error.message;});
   await Bun.sleep(40);expect(outcome).toBe('REQUEST_TIMEOUT');await done;
   expect(cancelled).toBe(true);expect(body.locked).toBe(false);
  }
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('image decode deadlines ignore late success and close the unpublished bitmap once',async()=>{
 const {client}=fixture(10000,true,10),originalFetch=globalThis.fetch,originalDecode=globalThis.createImageBitmap;
 let complete!:(image:ImageBitmap)=>void,closed=0,outcome='pending';
 globalThis.fetch=(async()=>new Response(new Uint8Array([1]))) as unknown as typeof fetch;
 globalThis.createImageBitmap=(()=>new Promise<ImageBitmap>(resolve=>{complete=resolve;})) as typeof createImageBitmap;
 try{
  const done=client.customImage('asset').then(()=>{outcome='published';},error=>{outcome=error.message;});
  await Bun.sleep(40);expect(complete).toBeFunction();expect(outcome).toBe('REQUEST_TIMEOUT');await done;
  complete({close(){closed++;}} as ImageBitmap);await Bun.sleep(0);
  expect(outcome).toBe('REQUEST_TIMEOUT');expect(closed).toBe(1);
 }finally{globalThis.fetch=originalFetch;globalThis.createImageBitmap=originalDecode;client.disconnect();}
});

test('an image HTTP error preserves its error code and cancels an unread response body',async()=>{
 const {client}=fixture(10000,true,10),original=globalThis.fetch;let cancelled=false;
 const body=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array([1]));},cancel(){cancelled=true;}});
 globalThis.fetch=(async()=>new Response(body,{status:404})) as unknown as typeof fetch;
 try{
  await expect(client.customImage('missing')).rejects.toThrow('ASSET_NOT_FOUND');
  await Bun.sleep(20);expect(cancelled).toBe(true);expect(body.locked).toBe(false);
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('saved environment preview connects to its own stream and never sends commands or chat subscriptions',async()=>{
 const originalLocation=Object.getOwnPropertyDescriptor(globalThis,'location'),originalFetch=globalThis.fetch;
 Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('https://127.0.0.1/overlay?environment=preview')});
 const socket=new FakeSocket();let url='',fetches=0;
 const client=new StudioClient(value=>{url=value;return socket as unknown as WebSocket;});
 globalThis.fetch=(async()=>{fetches++;throw new Error('UNEXPECTED_FETCH');}) as unknown as typeof fetch;
 try{
  client.watchChat();client.watchMisskey();client.watchNoteIntroduction();client.connect();synchronize(socket);
  expect(url).toBe('wss://127.0.0.1/ws?environment=preview');expect(client.connected).toBe(true);
  expect(socket.sent.some(message=>/vc-chat-subscribe|misskey-subscribe|note-introduction-subscribe/.test(message))).toBe(false);
  await expect(client.command({type:'wide'})).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
  await expect(client.controlMisskey('clear')).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
  await expect(client.dismissNoteIntroduction(1)).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
  await expect(client.setNoteIntroductionSettings(noteIntroductionSettings,1)).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
  await expect(client.importImage(new Blob())).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
  await expect(client.prepareEnvironmentDownload({theme:'dark',expectedRevision:0,expectedGeneration:0})).rejects.toThrow('ENVIRONMENT_PREVIEW_READ_ONLY');
  expect(fetches).toBe(0);
 }finally{
  globalThis.fetch=originalFetch;client.disconnect();
  if(originalLocation)Object.defineProperty(globalThis,'location',originalLocation);else Reflect.deleteProperty(globalThis,'location');
 }
});

test('failed export streams abort the chosen file without committing partial bytes',async()=>{
 const {client,sockets}=fixture(),originalFetch=globalThis.fetch;
 let opened=0,closed=0,aborted=0;
 const output=new WritableStream<Uint8Array>({close(){closed++;},abort(){aborted++;}});
 const handle={createWritable:async()=>{opened++;return output;}} as unknown as FileSystemFileHandle;
 const input={theme:'dark' as const,expectedRevision:0,expectedGeneration:0},signal=new AbortController().signal;
 try{
  client.connect();synchronize(sockets[0]!);
  globalThis.fetch=(async()=>Response.json({error:'ENVIRONMENT_BUSY'},{status:503})) as unknown as typeof fetch;
  await expect(client.exportEnvironmentToFile(input,handle,signal)).rejects.toThrow('ENVIRONMENT_BUSY');
  expect(opened).toBe(0);
  globalThis.fetch=(async()=>new Response(new ReadableStream<Uint8Array>({
   start(controller){controller.enqueue(new Uint8Array([80,75]));},
   pull(controller){controller.error(new Error('connection lost'));}
  }))) as unknown as typeof fetch;
  await expect(client.exportEnvironmentToFile(input,handle,signal)).rejects.toThrow('connection lost');
  expect(opened).toBe(1);expect(closed).toBe(0);expect(aborted).toBe(1);
 }finally{globalThis.fetch=originalFetch;client.disconnect();}
});

test('environment replies cannot outlive their connection or the selected archive',async()=>{
 const {client,sockets}=fixture(),originalFetch=globalThis.fetch;
 let resolve!:(response:Response)=>void,signal:AbortSignal|undefined;
 globalThis.fetch=((_url:unknown,init?:RequestInit)=>{signal=init?.signal??undefined;return new Promise<Response>(done=>{resolve=done;});}) as typeof fetch;
 try{
  const file=new File(['archive'],'environment.zip');client.connect();synchronize(sockets[0]!);
  const oldConnection=client.inspectEnvironment(file);client.connect();synchronize(sockets[1]!);expect(signal?.aborted).toBe(true);
  resolve(Response.json({summary:{},revision:0,generation:0}));await expect(oldConnection).rejects.toThrow('操作結果は再同期後の状態で確認してください');
  const selection=new AbortController(),oldSelection=client.inspectEnvironment(file,selection.signal);
  selection.abort(new Error('ARCHIVE_SELECTION_CHANGED'));expect(signal?.aborted).toBe(true);
  resolve(Response.json({summary:{},revision:0,generation:0}));await expect(oldSelection).rejects.toThrow('ARCHIVE_SELECTION_CHANGED');
 }finally{globalThis.fetch=originalFetch;client.disconnect();}
});

test('saved standard icons use local assets and retain the Discord icon texture orientation',async()=>{
 const {client}=fixture(),originalFetch=globalThis.fetch,originalDecode=globalThis.createImageBitmap;
 const urls:string[]=[],orientations:(ImageOrientation|undefined)[]=[];
 globalThis.fetch=(async(input:unknown)=>{urls.push(String(input));return new Response(new Uint8Array([1]));}) as typeof fetch;
 globalThis.createImageBitmap=(async(_blob:ImageBitmapSource,options?:ImageBitmapOptions)=>{orientations.push(options?.imageOrientation);return {close(){}} as ImageBitmap;}) as typeof createImageBitmap;
 try{
  await client.avatar('100',undefined,'a'.repeat(64));await client.avatar('100');
  expect(urls).toEqual(['/api/assets/'+'a'.repeat(64),'/api/avatars/100']);expect(orientations).toEqual(['flipY','flipY']);
 }finally{globalThis.fetch=originalFetch;globalThis.createImageBitmap=originalDecode;client.disconnect();}
});

test('note introductions subscribe independently, reject malformed data and reset with their socket owner',()=>{
 const {client,sockets}=fixture(),updates:(NoteIntroductionState|null)[]=[];
 client.onNoteIntroduction=state=>updates.push(state);
 try{
  client.connect();const first=sockets[0]!;synchronize(first);
  expect(first.sent.some(message=>message.includes('note-introduction-subscribe'))).toBe(false);
  first.receive({type:'note-introduction',state:introducedNote(5)});expect(client.noteIntroduction).toBeNull();
  client.watchNoteIntroduction();expect(first.sent.filter(message=>message.includes('note-introduction-subscribe'))).toHaveLength(1);
  first.receive({type:'note-introduction',state:introducedNote(5)});expect(client.noteIntroduction).toEqual(introducedNote(5));
  const count=updates.length;
  first.receive({type:'note-introduction',state:emptyIntroduction(4)});expect(updates).toHaveLength(count);expect(client.noteIntroduction?.card?.id).toBe('note1');
  const malformed=introducedNote(6);malformed.card!.url='javascript:alert(1)';
  first.receive({type:'note-introduction',state:malformed});expect(client.noteIntroduction).toBeNull();expect(updates.at(-1)).toBeNull();
  first.receive({type:'note-introduction',state:introducedNote(7)});
  const delayed=first.onmessage!;client.connect();expect(client.noteIntroduction).toBeNull();expect(updates.at(-1)).toBeNull();
  const second=sockets[1]!;synchronize(second);expect(second.sent.filter(message=>message.includes('note-introduction-subscribe'))).toHaveLength(1);
  // A restarted feed may begin a fresh revision sequence on the new connection.
  second.receive({type:'note-introduction',state:introducedNote(1,'current')});
  delayed.call(first as unknown as WebSocket,{data:JSON.stringify({type:'note-introduction',state:introducedNote(100,'old')})} as MessageEvent);
  expect(client.noteIntroduction?.card?.id).toBe('current');
  client.disconnect();expect(client.noteIntroduction).toBeNull();expect(updates.at(-1)).toBeNull();
 }finally{client.disconnect();}
});

test('dismiss uses the displayed revision, preserves newer notes and refreshes after a conflict',async()=>{
 const {client,sockets}=fixture(),originalFetch=globalThis.fetch;
 let resolve!:(response:Response)=>void,requestUrl='',requestBody:unknown;
 globalThis.fetch=((url:unknown,init?:RequestInit)=>{
  requestUrl=String(url);requestBody=JSON.parse(String(init?.body));return new Promise<Response>(done=>{resolve=done;});
 }) as typeof fetch;
 try{
  client.watchNoteIntroduction();client.connect();const socket=sockets[0]!;synchronize(socket);
  socket.receive({type:'note-introduction',state:introducedNote(5)});
  const pending=client.dismissNoteIntroduction(client.noteIntroduction!.revision);
  expect(requestUrl).toBe('/api/note-introduction/control');expect(requestBody).toEqual({action:'dismiss',revision:5});
  expect(client.noteIntroduction?.card?.id).toBe('note1');
  socket.receive({type:'note-introduction',state:introducedNote(7,'newer')});
  resolve(Response.json({ok:true,state:emptyIntroduction(6)}));await pending;
  expect(client.noteIntroduction?.card?.id).toBe('newer');
  const subscriptions=socket.sent.filter(message=>message.includes('note-introduction-subscribe')).length;
  globalThis.fetch=(async()=>Response.json({error:'NOTE_INTRODUCTION_CONFLICT'},{status:409})) as unknown as typeof fetch;
  await expect(client.dismissNoteIntroduction(6)).rejects.toThrow('NOTE_INTRODUCTION_CONFLICT');
  expect(socket.sent.filter(message=>message.includes('note-introduction-subscribe'))).toHaveLength(subscriptions+1);
  expect(client.noteIntroduction?.card?.id).toBe('newer');
 }finally{globalThis.fetch=originalFetch;client.disconnect();}
});

test('a note control reply cannot affect a replacement connection',async()=>{
 const {client,sockets}=fixture(),originalFetch=globalThis.fetch;
 let resolve!:(response:Response)=>void,signal:AbortSignal|undefined;
 globalThis.fetch=((_url:unknown,init?:RequestInit)=>{signal=init?.signal??undefined;return new Promise<Response>(done=>{resolve=done;});}) as typeof fetch;
 try{
  client.watchNoteIntroduction();client.connect();synchronize(sockets[0]!);
  sockets[0]!.receive({type:'note-introduction',state:introducedNote(50)});const pending=client.dismissNoteIntroduction(50);
  client.connect();synchronize(sockets[1]!);expect(signal?.aborted).toBe(true);
  sockets[1]!.receive({type:'note-introduction',state:introducedNote(1,'fresh')});
  resolve(Response.json({ok:true,state:emptyIntroduction(51)}));await expect(pending).rejects.toThrow('操作結果は再同期後の状態で確認してください');
  expect(client.noteIntroduction?.card?.id).toBe('fresh');
 }finally{globalThis.fetch=originalFetch;client.disconnect();}
});

test('note settings carry the settings generation and validate server responses',async()=>{
 const {client,sockets}=fixture(),originalFetch=globalThis.fetch,calls:{url:string;init?:RequestInit}[]=[];
 let response:unknown={generation:12,settings:noteIntroductionSettings};
 globalThis.fetch=(async(url:unknown,init?:RequestInit)=>{calls.push({url:String(url),init});return Response.json(response);}) as typeof fetch;
 try{
  await expect(client.noteIntroductionSettings()).rejects.toThrow('サーバーとの接続を確認してください');expect(calls).toHaveLength(0);
  client.connect();synchronize(sockets[0]!);
  expect(await client.noteIntroductionSettings()).toEqual({generation:12,settings:noteIntroductionSettings});expect(calls[0]!.url).toBe('/api/note-introduction/settings');
  const next={...noteIntroductionSettings,enabled:false};response={generation:13,settings:next};
  expect(await client.setNoteIntroductionSettings(next,12)).toEqual({generation:13,settings:next});
  expect(calls[1]!.init?.method).toBe('POST');expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({settings:next,generation:12});
  response={generation:1.5,settings:next};await expect(client.noteIntroductionSettings()).rejects.toThrow('NOTE_INTRODUCTION_SETTINGS_INVALID');
  response={generation:14,settings:{...next,instances:['javascript:alert(1)']}};
  await expect(client.noteIntroductionSettings()).rejects.toThrow('NOTE_INTRODUCTION_SETTINGS_INVALID');
 }finally{globalThis.fetch=originalFetch;client.disconnect();}
});
