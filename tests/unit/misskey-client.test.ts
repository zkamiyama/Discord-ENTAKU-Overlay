import {expect,test} from 'bun:test';
import {emptyMisskeyState,parseMisskeyState,MISSKEY_MAX_TEXT_UNITS,type MisskeyState,type MisskeyRejectionLog} from '../../src/contracts/misskey.ts';
import {StudioClient} from '../../src/web/shared/client.ts';
class Socket {
 readyState=1;onmessage:WebSocket['onmessage']=null;onclose:WebSocket['onclose']=null;onerror:WebSocket['onerror']=null;sent:string[]=[];
 send(value:string){this.sent.push(value);}close(){this.readyState=3;}
 receive(value:unknown){this.onmessage?.call(this as unknown as WebSocket,{data:JSON.stringify(value)} as MessageEvent);}
}
const state=():MisskeyState=>({...emptyMisskeyState(),status:'live',revision:1,cards:[{id:'note1',userId:'user1',username:'guest',authorName:'Guest',text:'Synthetic #音朝生',url:'https://otomad.site/notes/note1',createdAt:new Date(1_000_000).toISOString(),shownAt:1_000_000,expiresAt:1_045_000,slot:0,truncated:false}]});
test('wire validation rejects duplicate slots, foreign links and non-finite lifetimes',()=>{
 const good=state();expect(parseMisskeyState(good)).toEqual(good);
 for(const bad of [{...good,cards:Array(31).fill(good.cards[0])},{...good,cards:[...good.cards,...good.cards]},
  {...good,cards:[{...good.cards[0],url:'https://other.example/notes/note1'}]},
  {...good,cards:[{...good.cards[0],expiresAt:Infinity}]},{...good,queued:61},{...good,rejected:{unknown:1}}])expect(parseMisskeyState(bad)).toBeNull();
});
test('wire validation retains cards, text and durations beyond the old slider maxima',()=>{
 const good=state(),card=good.cards[0]!;
 good.cards=Array.from({length:65},(_,index)=>({...card,id:`note${index}`,slot:index,
  text:'あ'.repeat(4000),url:`https://otomad.site/notes/note${index}`,expiresAt:card.shownAt+3600000}));
 expect(parseMisskeyState(JSON.parse(JSON.stringify(good)))).toEqual(good);
 for(const change of [{slot:Number.MAX_SAFE_INTEGER+1},{slot:-1},{text:'x'.repeat(MISSKEY_MAX_TEXT_UNITS+1)}])
  expect(parseMisskeyState({...state(),cards:[{...card,...change}]})).toBeNull();
});
test('replacement reconnects resubscribe, stale social frames stay inert, and malformed data clears visible state',()=>{
 const sockets:Socket[]=[],client=new StudioClient(()=>{const s=new Socket();sockets.push(s);return s as unknown as WebSocket;},()=> 'ws://localhost/ws');
 try{
  client.watchMisskey();client.connect();const first=sockets[0]!;first.receive({type:'hello'});
  expect(first.sent.filter(x=>x.includes('misskey-subscribe'))).toHaveLength(1);
  first.receive({type:'misskey',state:state()});expect(client.misskey?.cards).toHaveLength(1);const late=first.onmessage!;
  client.connect();expect(client.misskey).toBeNull();sockets[1]!.receive({type:'hello'});
  expect(sockets[1]!.sent.filter(x=>x.includes('misskey-subscribe'))).toHaveLength(1);
  late.call(first as unknown as WebSocket,{data:JSON.stringify({type:'misskey',state:state()})} as MessageEvent);expect(client.misskey).toBeNull();
  sockets[1]!.receive({type:'misskey',state:state()});expect(client.misskey?.cards).toHaveLength(1);
  sockets[1]!.receive({type:'misskey',state:{cards:[]}});expect(client.misskey).toBeNull();
 }finally{client.disconnect();}
});
test('old settings GET response cannot populate a replacement connection even if a fetch ignores AbortSignal',async()=>{
 const client=new StudioClient(()=>new Socket() as unknown as WebSocket,()=> 'ws://localhost/ws');const original=globalThis.fetch;
 let resolve!:(r:Response)=>void;globalThis.fetch=(()=>new Promise<Response>(done=>{resolve=done;})) as unknown as typeof fetch;
 try{
  client.connect();const result=client.misskeySettings();client.connect();resolve(Response.json({generation:9,settings:{}}));
  await expect(result).rejects.toThrow('接続が切り替わりました');
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('only an explicit null means indefinite on the wire; invalid finite or absent deadlines fail closed',()=>{
 const good=state(),card=good.cards[0]!;
 expect(parseMisskeyState({...good,cards:[{...card,expiresAt:null}]})).not.toBeNull();
 for(const expiresAt of [undefined,NaN,Infinity,-1,0,card.shownAt,Number.MAX_SAFE_INTEGER+1,'null'])
   expect(parseMisskeyState({...good,cards:[{...card,expiresAt}]})).toBeNull();
});

const rejectionLog=():MisskeyRejectionLog=>({revision:1,instanceUrl:state().instanceUrl,hashtag:state().hashtag,
 entries:[{sequence:1,at:1_000_000,reason:'blocked-word',noteId:'excluded1',username:'viewer',
  url:'https://otomad.site/notes/excluded1',preview:'Excluded synthetic note',truncated:false}]});
function rejectionClient(){
 const socket=new Socket(),client=new StudioClient(()=>socket as unknown as WebSocket,()=> 'ws://localhost/ws');
 client.watchMisskey();client.connect();socket.receive({type:'hello'});socket.receive({type:'misskey',state:state()});
 return {client,socket};
}

test('Dock rejection GET validates the dedicated response without adding excluded content to shared social state',async()=>{
 const {client}=rejectionClient(),original=globalThis.fetch,before=structuredClone(client.misskey);
 let response=Response.json(rejectionLog());
 globalThis.fetch=(async(url,init)=>{expect(url).toBe('/api/misskey/rejections');expect(init?.method??'GET').toBe('GET');return response;}) as typeof fetch;
 try{
  expect(await client.misskeyRejections()).toEqual(rejectionLog());expect(client.misskey).toEqual(before);
  response=Response.json({...rejectionLog(),entries:[{...rejectionLog().entries[0],url:'javascript:alert(1)'}]});
  await expect(client.misskeyRejections()).rejects.toThrow('MISSKEY_REJECTIONS_INVALID');
  response=Response.json({...rejectionLog(),hashtag:'AnotherTag',entries:[]});
  await expect(client.misskeyRejections()).rejects.toThrow('MISSKEY_REJECTIONS_CONTEXT_CHANGED');
  response=Response.json({error:'HISTORY_UNAVAILABLE'},{status:503});
  await expect(client.misskeyRejections()).rejects.toThrow('HISTORY_UNAVAILABLE');
  expect(client.misskey).toEqual(before);
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('a rejection GET from an earlier source cannot be returned after a same-socket hashtag change',async()=>{
 const {client,socket}=rejectionClient(),original=globalThis.fetch;let resolve!:(response:Response)=>void;
 globalThis.fetch=(()=>new Promise<Response>(done=>{resolve=done;})) as unknown as typeof fetch;
 try{
  const result=client.misskeyRejections();socket.receive({type:'misskey',state:{...state(),revision:2,hashtag:'NewTag'}});
  resolve(Response.json(rejectionLog()));await expect(result).rejects.toThrow('MISSKEY_REJECTIONS_CONTEXT_CHANGED');
 }finally{globalThis.fetch=original;client.disconnect();}
});

test('an old rejection GET cannot populate a replacement connection when fetch ignores cancellation',async()=>{
 const {client}=rejectionClient(),original=globalThis.fetch;let resolve!:(response:Response)=>void;
 globalThis.fetch=(()=>new Promise<Response>(done=>{resolve=done;})) as unknown as typeof fetch;
 try{
  const result=client.misskeyRejections();client.connect();resolve(Response.json(rejectionLog()));
  await expect(result).rejects.toThrow('接続が切り替わりました');
 }finally{globalThis.fetch=original;client.disconnect();}
});
