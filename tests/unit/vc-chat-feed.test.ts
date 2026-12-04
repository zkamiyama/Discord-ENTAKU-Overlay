import {expect,test} from 'bun:test';
import {VcChatFeed} from '../../src/chat/vc-chat-feed.ts';
import {CHAT_BYTE_LIMIT,type ChatChange} from '../../src/contracts/vc-chat.ts';
import {DiscordError} from '../../src/discord/errors.ts';
import {NoteIntroductionFeed} from '../../src/note-introduction/feed.ts';
const selected={id:'200',name:'Test VC',type:2};
const message=(id='1',content='synthetic',channel_id='200')=>({id,channel_id,author:{id:'42',username:'Synthetic author'},content,timestamp:new Date(1700000000000+Number(id)).toISOString()});
function setup(fail?:string){
 const feed=new VcChatFeed('connecting',1700000000000),listeners=new Set<(p:Record<string,unknown>)=>void>(),requests:string[]=[];
 const rpc={onEvent:(fn:(p:Record<string,unknown>)=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},request:async(_cmd:string,_args:unknown,evt?:string)=>{requests.push(evt!);if(evt===fail)throw new DiscordError('RPC_REJECTED',5001);return {evt};}};
 const send=(evt:string,msg:unknown,channel_id='200')=>{for(const fn of listeners)fn({cmd:'DISPATCH',evt,data:{channel_id,message:msg}});};
 return {feed,rpc,send,listeners,requests};
}
const settle=()=>Bun.sleep(5);
test('chat starts without environment flags, hydrates history and subscribes to create/update/delete',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected,{...selected,messages:[message('2'),message('1')]});await settle();
 expect(f.requests).toEqual(['MESSAGE_CREATE','MESSAGE_UPDATE','MESSAGE_DELETE']);
 expect(f.feed.snapshot()).toMatchObject({status:'live',channelId:'200',channelName:'Test VC',updates:true,deletions:true});
 expect(f.feed.snapshot().messages.map(m=>m.id)).toEqual(['1','2']);
 f.send('MESSAGE_CREATE',message('3','new'));f.send('MESSAGE_CREATE',message('3','new'));expect(f.feed.snapshot().messages).toHaveLength(3);
 f.send('MESSAGE_UPDATE',{id:'3',content:'edited',edited_timestamp:new Date().toISOString()});
 f.feed.mergeHistory({...selected,messages:[message('3','old snapshot')]});expect(f.feed.snapshot().messages.at(-1)?.content).toBe('edited');
 f.send('MESSAGE_DELETE',{id:'3'});f.send('MESSAGE_CREATE',message('3','late duplicate'));f.feed.mergeHistory({...selected,messages:[message('3','stale deleted')]});expect(f.feed.snapshot().messages).toHaveLength(2);
});
test('wrong channels, malformed data and blocked messages are ignored; nested channel is accepted',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected);
 f.send('MESSAGE_CREATE',message('1','OTHER','201'),'201');f.send('MESSAGE_CREATE',message('2','CONFLICT','201'));
 f.send('MESSAGE_CREATE',{...message('3'),blocked:true});f.send('MESSAGE_CREATE',null);f.send('MESSAGE_CREATE',{id:'4',author:{id:'42'},content:'INVALID'});
 expect(f.feed.snapshot().messages).toEqual([]);
 f.send('MESSAGE_CREATE',message('5'),'');expect(f.feed.snapshot().messages).toEqual([]);
 for(const fn of f.listeners)fn({cmd:'DISPATCH',evt:'MESSAGE_CREATE',data:{message:message('5')}});
 expect(f.feed.snapshot().messages).toHaveLength(1);
 f.send('MESSAGE_UPDATE',{id:'5',blocked:true});expect(f.feed.snapshot().messages).toEqual([]);
});
test('a pending ACK and old event handlers cannot restore the previous VC after a move',async()=>{
 const f=setup();let resolve!:(value:unknown)=>void;
 const delayed={...f.rpc,request:()=>new Promise(r=>{resolve=r;})};f.feed.start(delayed,selected);const old=[...f.listeners][0]!;
 await f.feed.start(f.rpc,{...selected,id:'201'});old({cmd:'DISPATCH',evt:'MESSAGE_CREATE',data:{channel_id:'200',message:message()}});resolve({evt:'MESSAGE_CREATE'});await settle();
 expect(f.feed.snapshot()).toMatchObject({channelId:'201',status:'live',messages:[]});expect(f.listeners.size).toBe(1);
 f.feed.disconnect();expect(f.listeners.size).toBe(0);expect(f.feed.snapshot().messages).toEqual([]);
});
test('primary failure is visible; optional failure does not disable new messages',async()=>{
 const f=setup('MESSAGE_CREATE');await f.feed.start(f.rpc,selected)?.catch(()=>{});await settle();
 expect(f.feed.snapshot()).toMatchObject({status:'error',errorCode:'RPC_REJECTED',rpcCode:5001});expect(f.listeners.size).toBe(0);
 const partial=setup('MESSAGE_UPDATE');await partial.feed.start(partial.rpc,selected);await settle();partial.send('MESSAGE_CREATE',message());
 expect(partial.feed.snapshot()).toMatchObject({status:'live',updates:false,deletions:true});expect(partial.feed.snapshot().messages).toHaveLength(1);
});
for(const phase of ['pending','showing'] as const)test(`a failed primary chat subscription withdraws ${phase} introductions and invalidates late events`,async()=>{
 const f=setup();let reject!:(error:unknown)=>void,reply!:(response:Response)=>void,calls=0;
 const introduction=new NoteIntroductionFeed({schemaVersion:1,enabled:true,instances:['https://otomad.site'],includeHome:false},{
  fetch:(async()=>{calls++;return await new Promise<Response>(resolve=>{reply=resolve;});}) as unknown as typeof fetch,
 });
 f.feed.observeChanges(change=>introduction.accept(change));
 const subscribed=f.feed.start({...f.rpc,request:()=>new Promise((_resolve,rejectRequest)=>{reject=rejectRequest;})},selected)!;
 const failed=subscribed.catch(()=>{}),old=[...f.listeners][0]!;
 const response=()=>Response.json({id:'note1',createdAt:new Date().toISOString(),visibility:'public',text:'Synthetic introduced note',user:{id:'u1',username:'synthetic'},files:[]});
 try{
  f.send('MESSAGE_CREATE',message('1','https://otomad.site/notes/note1'));
  expect(calls).toBe(1);
  if(phase==='showing'){reply(response());await settle();expect(introduction.snapshot().card?.id).toBe('note1');}
  reject(new DiscordError('RPC_TIMEOUT'));await failed;await settle();
  expect(f.feed.snapshot()).toMatchObject({status:'error',errorCode:'RPC_TIMEOUT'});expect(f.listeners.size).toBe(0);
  expect(introduction.snapshot()).toMatchObject({status:'idle',card:null,pendingUrl:null});
  old({cmd:'DISPATCH',evt:'MESSAGE_CREATE',data:{channel_id:'200',message:message('2','https://otomad.site/notes/note2')}});
  if(phase==='pending')reply(response());await settle();
  expect(introduction.snapshot()).toMatchObject({status:'idle',card:null,pendingUrl:null});expect(calls).toBe(1);
 }finally{introduction.dispose();f.feed.disconnect();}
});
test('messages, text and byte count are bounded, including arbitrary history order',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected,{...selected,messages:Array.from({length:150},(_,i)=>message(String(150-i)))});
 expect(f.feed.snapshot().messages).toHaveLength(100);expect(f.feed.snapshot().messages[0]?.id).toBe('51');
 for(let i=151;i<280;i++)f.send('MESSAGE_CREATE',message(String(i),'日本語'.repeat(3000)));
 const list=f.feed.snapshot().messages;expect(list.length).toBeLessThanOrEqual(100);expect(list.at(-1)?.truncated).toBe(true);
 expect(list.every(m=>m.content.length<=4000)).toBe(true);expect(Buffer.byteLength(JSON.stringify(list))).toBeLessThan(CHAT_BYTE_LIMIT+1024);
});
test('only server VC is eligible and new history cannot alter another channel',async()=>{
 const f=setup();f.feed.start(f.rpc,null);expect(f.feed.snapshot().status).toBe('no-channel');
 f.feed.start(f.rpc,{...selected,type:3});expect(f.feed.snapshot().status).toBe('unsupported');expect(f.requests).toEqual([]);
 await f.feed.start(f.rpc,selected);f.feed.mergeHistory({...selected,id:'201',messages:[message()]});expect(f.feed.snapshot().messages).toEqual([]);
});
test('observer exceptions and raw peer errors cannot escape or disclose credentials',async()=>{
 const f=setup();f.feed.observe(()=>{throw Error('SECRET_CALLBACK');});await f.feed.start(f.rpc,selected);expect(()=>f.send('MESSAGE_CREATE',message())).not.toThrow();
 const bad={...f.rpc,request:async()=>{throw Error('SECRET_TOKEN');}};await f.feed.start(bad,selected)?.catch(()=>{});await settle();
 expect(JSON.stringify(f.feed.snapshot())).not.toContain('SECRET');expect(f.feed.snapshot().errorCode).toBe('CHAT_SUBSCRIBE_FAILED');
});
test('raw HTML remains inert text; attachment-only posts and Unicode names are retained',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected);f.send('MESSAGE_CREATE',{...message('1','<img src=x onerror=alert(1)>\n2行目'),author:{id:'42',username:'ascii',global_name:'テスト名'}});
 f.send('MESSAGE_CREATE',{...message('2',''),attachments:[{url:'https://private.invalid/secret',filename:'private.png'}]});
 expect(f.feed.snapshot().messages[0]?.authorName).toBe('テスト名');expect(f.feed.snapshot().messages[0]?.content).toContain('<img');
 expect(f.feed.snapshot().messages[1]?.attachmentCount).toBe(1);expect(JSON.stringify(f.feed.snapshot())).not.toContain('private.invalid');
});

test('startup cutoff rejects earlier history and edits, remains fixed across reconnect and VC changes',async()=>{
 const f=setup(),feed=new VcChatFeed('connecting',1700000000010);
 await feed.start(f.rpc,selected,{...selected,messages:[message('9','before'),message('10','at boot'),message('11','after')]});
 expect(feed.snapshot().messages.map(m=>m.id)).toEqual(['10','11']);
 f.send('MESSAGE_CREATE',message('8','old dispatch'));f.send('MESSAGE_UPDATE',{...message('7','old edit'),edited_timestamp:new Date().toISOString()});
 expect(feed.snapshot().messages.map(m=>m.id)).toEqual(['10','11']);
 feed.disconnect();await feed.start(f.rpc,selected,{...selected,messages:[message('9'),message('11')]});expect(feed.snapshot().messages.map(m=>m.id)).toEqual(['11']);
 await feed.start(f.rpc,{...selected,id:'201'},{...selected,id:'201',messages:[message('9','old','201'),message('12','new VC','201')]});expect(feed.snapshot().messages.map(m=>m.id)).toEqual(['12']);
 feed.disconnect();
});

test('change observers receive live normalized create/update/delete/reset only, with detached previous values',async()=>{
 const f=setup(),changes:ChatChange[]=[];f.feed.observeChanges(()=>{throw Error('listener failure');});
 f.feed.observeChanges(change=>{if(change.type==='create')change.message.content='listener mutation';});
 const off=f.feed.observeChanges(change=>changes.push(change));
 await f.feed.start(f.rpc,selected,{...selected,messages:[message('1','history URL')]});
 expect(changes).toEqual([{type:'reset'}]);f.feed.mergeHistory({...selected,messages:[message('2','another history URL')]});expect(changes).toHaveLength(1);
 f.send('MESSAGE_CREATE',message('3','live URL'));f.send('MESSAGE_CREATE',message('3','duplicate'));f.send('MESSAGE_UPDATE',{id:'3',content:'live URL'});
 expect(changes).toHaveLength(2);expect(changes[1]).toMatchObject({type:'create',message:{id:'3',content:'live URL'}});
 f.send('MESSAGE_UPDATE',{id:'3',content:'edited URL'});expect(changes.at(-1)).toMatchObject({type:'update',message:{id:'3',content:'edited URL'},previous:{id:'3',content:'live URL'}});
 expect(f.feed.snapshot().messages.at(-1)?.content).toBe('edited URL');
 f.send('MESSAGE_DELETE',{id:'3'});expect(changes.at(-1)).toEqual({type:'delete',messageId:'3',channelId:'200'});
 f.feed.disconnect();expect(changes.at(-1)).toEqual({type:'reset'});const count=changes.length;off();f.feed.disconnect();expect(changes).toHaveLength(count);
});

test('delete and blocked dispatches invalidate source IDs even after their chat rows have been evicted',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected);const changes:ChatChange[]=[];f.feed.observeChanges(change=>changes.push(change));
 for(let i=1;i<=102;i++)f.send('MESSAGE_CREATE',message(String(i)));
 expect(f.feed.snapshot().messages.some(m=>m.id==='1')).toBe(false);
 f.send('MESSAGE_DELETE',{id:'1'});expect(changes.at(-1)).toEqual({type:'delete',messageId:'1',channelId:'200'});
 f.send('MESSAGE_UPDATE',{id:'2',blocked:true});expect(changes.at(-1)).toEqual({type:'delete',messageId:'2',channelId:'200'});
 f.send('MESSAGE_DELETE',{id:'999'});expect(changes.at(-1)).toEqual({type:'delete',messageId:'999',channelId:'200'});
 const count=changes.length;f.send('MESSAGE_UPDATE',message('1','late URL'));f.send('MESSAGE_DELETE',{id:'999'});expect(changes).toHaveLength(count);f.feed.disconnect();
});

test('partial unretained content edits emit only invalidation and prevent stale history from reinstalling their old text',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected);const changes:ChatChange[]=[];f.feed.observeChanges(change=>changes.push(change));
 f.send('MESSAGE_UPDATE',{id:'3',content:'new\u202e URL'});expect(changes).toEqual([{type:'invalidate',messageId:'3',channelId:'200',content:'new URL'}]);
 expect(f.feed.snapshot().messages).toHaveLength(0);f.feed.mergeHistory({...selected,messages:[message('3','old URL')]});expect(f.feed.snapshot().messages).toHaveLength(0);
 f.send('MESSAGE_UPDATE',{id:'4',content:null});expect(changes.at(-1)).toEqual({type:'invalidate',messageId:'4',channelId:'200'});
 const count=changes.length;f.send('MESSAGE_UPDATE',{id:'5',edited_timestamp:new Date().toISOString()});f.send('MESSAGE_UPDATE',{id:'3',content:'wrong channel'},'201');
 expect(changes).toHaveLength(count);f.feed.disconnect();
});

test('stale history cannot restore deleted or blocked messages after the touched history is evicted',async()=>{
 for(const blocked of [false,true]){
  const f=setup();await f.feed.start(f.rpc,selected);f.send('MESSAGE_CREATE',message('1'));
  f.send(blocked?'MESSAGE_UPDATE':'MESSAGE_DELETE',{id:'1',...(blocked?{blocked:true}:{})});
  for(let i=2;i<=1003;i++)f.send('MESSAGE_UPDATE',{id:String(i),content:'unretained edit'});
  expect(f.feed.snapshot().messages).toEqual([]);
  f.feed.mergeHistory({...selected,messages:[message('1','stale deleted text')]});
  expect(f.feed.snapshot().messages).toEqual([]);f.feed.disconnect();
 }
});

const forwardMessage=(messageId:string,content:string)=>({...message(messageId,''),flags:1<<14,
 message_reference:{type:1,message_id:'990',channel_id:'201',guild_id:'300'},
 message_snapshots:[{message:{content,timestamp:'2020-01-01T00:00:00.000Z',type:0}}]});

test('forwarded note uses the snapshot URL and the VC sharer; metadata updates and duplicate creates do not refetch',async()=>{
 const f=setup();let calls=0;
 const introduction=new NoteIntroductionFeed({schemaVersion:1,enabled:true,instances:['https://otomad.site'],includeHome:false},{
  fetch:(async()=>{calls++;return Response.json({id:'note1',createdAt:new Date().toISOString(),visibility:'public',text:'Forwarded note',user:{id:'u1',username:'synthetic'},files:[]});}) as unknown as typeof fetch,
 });
 f.feed.observeChanges(change=>introduction.accept(change));
 try{
  await f.feed.start(f.rpc,selected);
  const forwarded=forwardMessage('1','https://otomad.site/notes/note1');
  f.send('MESSAGE_CREATE',forwarded);f.send('MESSAGE_CREATE',forwarded);
  await settle();
  expect(f.feed.snapshot().messages[0]).toMatchObject({id:'1',channelId:'200',authorId:'42',authorName:'Synthetic author',forwarded:true,content:'https://otomad.site/notes/note1'});
  expect(introduction.snapshot()).toMatchObject({status:'showing',card:{id:'note1',sourceMessageId:'1',sourceChannelId:'200',introducedBy:'Synthetic author'}});
  f.send('MESSAGE_UPDATE',{id:'1',content:'',edited_timestamp:new Date().toISOString()});
  await settle();expect(introduction.snapshot().card?.id).toBe('note1');expect(calls).toBe(1);
  for(let i=2;i<=102;i++)f.send('MESSAGE_CREATE',message(String(i),'ordinary chat'));
  expect(f.feed.snapshot().messages.some(m=>m.id==='1')).toBe(false);
  f.send('MESSAGE_UPDATE',{id:'1',content:''});expect(introduction.snapshot().card?.id).toBe('note1');
  f.send('MESSAGE_DELETE',{id:'1'});expect(introduction.snapshot()).toMatchObject({status:'idle',card:null});
  expect(f.requests.every(evt=>['MESSAGE_CREATE','MESSAGE_UPDATE','MESSAGE_DELETE'].includes(evt))).toBe(true);
 }finally{introduction.dispose();f.feed.disconnect();}
});

test('forward recognition uses reference type or flag; reply references and malformed snapshots are not followed',async()=>{
 const f=setup();await f.feed.start(f.rpc,selected);
 const snapshot=forwardMessage('1','https://otomad.site/notes/note1').message_snapshots;
 f.send('MESSAGE_CREATE',{...message('1',''),message_reference:{type:1},message_snapshots:snapshot});
 f.send('MESSAGE_CREATE',{...message('2',''),flags:1<<14,message_snapshots:snapshot});
 f.send('MESSAGE_CREATE',{...message('3',''),message_snapshots:snapshot});
 f.send('MESSAGE_CREATE',{...message('4','a reply'),message_reference:{type:0},referenced_message:{content:'https://otomad.site/notes/private'}});
 f.send('MESSAGE_CREATE',{...message('5',''),flags:1<<14,message_snapshots:[null,{message:{content:'ignored'}}]});
 f.send('MESSAGE_CREATE',{...message('6',''),message_reference:{type:1},message_snapshots:[{message:{blocked:true,content:'hidden'}}]});
 expect(f.feed.snapshot().messages.map(m=>m.content)).toEqual(['https://otomad.site/notes/note1','https://otomad.site/notes/note1','https://otomad.site/notes/note1','a reply','','']);
 expect(f.feed.snapshot().messages[3]?.forwarded).toBeUndefined();
 expect(f.feed.snapshot().messages[4]?.forwarded).toBe(true);
 f.feed.disconnect();
});

test('forwarded history is normalized without replaying introductions; nested snapshots and bounds are respected',async()=>{
 const f=setup(),changes:ChatChange[]=[];f.feed.observeChanges(change=>changes.push(change));
 await f.feed.start(f.rpc,selected,{...selected,messages:[forwardMessage('1','historical note')]});
 expect(changes).toEqual([{type:'reset'}]);expect(f.feed.snapshot().messages[0]?.content).toBe('historical note');
 const nested=forwardMessage('2','');nested.message_snapshots=[{message:{...nested.message_snapshots[0]!.message,
  ...{flags:1<<14,message_snapshots:[{message:{content:'nested URL'}}]}}}];
 f.send('MESSAGE_CREATE',nested);expect(f.feed.snapshot().messages.at(-1)?.content).toBe('nested URL');
 f.send('MESSAGE_CREATE',forwardMessage('3','x'.repeat(5000)));
 expect(f.feed.snapshot().messages.at(-1)).toMatchObject({content:'x'.repeat(4000),truncated:true});
 f.send('MESSAGE_UPDATE',{id:'3',content:''});expect(f.feed.snapshot().messages.at(-1)?.truncated).toBe(true);
 f.feed.disconnect();
});

const forwardedReference=(messageId='1',channelId='201',sourceId='990')=>({
 ...message(messageId,''),flags:16384,message_reference:{type:1,channel_id:channelId,message_id:sourceId,guild_id:'300'}
});
const original=(id='990',content='prefix https://otomad.site/notes/note1 suffix',channel_id='201')=>({
 id,content,channel_id,guild_id:'300',timestamp:'2020-01-01T00:00:00.000Z',edited_timestamp:null,blocked:false
});
function lookupSetup(reply:(channelId:string)=>unknown|Promise<unknown>){
 const f=setup(),lookups:string[]=[],diagnostics:string[]=[];
 const rpc={...f.rpc,request:async(cmd:string,args:unknown,evt?:string)=>{
  if(cmd!=='GET_CHANNEL')return f.rpc.request(cmd,args,evt);
  const channelId=(args as {channel_id:string}).channel_id;lookups.push(channelId);return await reply(channelId);
 }};
 const start=()=>f.feed.start(rpc,selected,undefined,result=>diagnostics.push(result.status));
 return {...f,rpc,lookups,diagnostics,start};
}
test('real IPC forward shape follows exact channel and message IDs and introduces only note URLs',async()=>{
 const f=lookupSetup(channelId=>({id:channelId,guild_id:'300',type:0,messages:[
  original('989','https://otomad.site/notes/wrong'),original()
 ]}));let calls=0;
 const introduction=new NoteIntroductionFeed({schemaVersion:1,enabled:true,instances:['https://otomad.site'],includeHome:false},{
  fetch:(async()=>{calls++;return Response.json({id:'note1',createdAt:new Date().toISOString(),visibility:'public',text:'Forwarded note',user:{id:'u1',username:'synthetic'},files:[]});}) as unknown as typeof fetch,
 });
 f.feed.observeChanges(change=>introduction.accept(change));
 try{
  await f.start();f.send('MESSAGE_CREATE',forwardedReference());f.send('MESSAGE_CREATE',forwardedReference());
  await settle();
  expect(f.lookups).toEqual(['201']);expect(f.diagnostics).toEqual(['resolved']);
  expect(f.feed.snapshot().messages[0]).toMatchObject({id:'1',channelId:'200',authorId:'42',forwarded:true,content:'https://otomad.site/notes/note1'});
  expect(JSON.stringify(f.feed.snapshot())).not.toContain('prefix');
  expect(introduction.snapshot().card).toMatchObject({id:'note1',sourceMessageId:'1',sourceChannelId:'200',introducedBy:'Synthetic author'});expect(calls).toBe(1);
  f.send('MESSAGE_UPDATE',{id:'1',content:''});await settle();expect(calls).toBe(1);
  f.send('MESSAGE_DELETE',{id:'1'});expect(introduction.snapshot().card).toBeNull();
 }finally{introduction.dispose();f.feed.disconnect();}
});
test('forward lookup follows nested references, but never replies, startup history or an included snapshot',async()=>{
 const f=lookupSetup(channelId=>({id:channelId,guild_id:'300',messages:channelId==='201'?
  [{...original(),flags:16384,message_reference:{type:1,channel_id:'202',message_id:'991',guild_id:'300'},content:''}]:
  [original('991','https://otomad.site/notes/note1','202')]}));
 await f.feed.start(f.rpc,selected,{...selected,messages:[forwardedReference()]});
 f.send('MESSAGE_CREATE',{...message('2',''),message_reference:{type:0,channel_id:'201',message_id:'990'}});
 f.send('MESSAGE_CREATE',forwardMessage('3','https://otomad.site/notes/snapshot'));
 expect(f.lookups).toEqual([]);
 f.send('MESSAGE_CREATE',forwardedReference('4'));await settle();
 expect(f.lookups).toEqual(['201','202']);expect(f.feed.snapshot().messages.at(-1)?.content).toBe('https://otomad.site/notes/note1');
 f.feed.disconnect();
});
test('forward fallback refuses wrong, blocked, edited, missing or cyclic sources and reports RPC errors without text',async()=>{
 const cases:[string,(channelId:string)=>unknown][]=[
  ['invalid-response',()=>({id:'999',messages:[original()]})],
  ['not-found',channelId=>({id:channelId,messages:[original('989')]})],
  ['blocked',channelId=>({id:channelId,messages:[{...original(),blocked:true}]})],
  ['edited-after-forward',channelId=>({id:channelId,messages:[{...original(),edited_timestamp:'2025-01-01T00:00:00.000Z'}]})],
  ['cycle',channelId=>({id:channelId,messages:[{...original(),flags:16384,message_reference:{type:1,channel_id:'201',message_id:'990'}}]})],
  ['rpc-error',()=>{throw new DiscordError('RPC_REJECTED',5001);}],
 ];
 for(const [status,response] of cases){
  const f=lookupSetup(response);await f.start();f.send('MESSAGE_CREATE',forwardedReference());await settle();
  expect(f.diagnostics).toEqual([status]);expect(f.feed.snapshot().messages[0]?.content).toBe('');
  f.feed.disconnect();
 }
});
test('pending lookup cannot restore a deleted forward or cross a VC session; newer direct URL wins',async()=>{
 for(const stop of ['delete','move','dismiss','newer'] as const){
  let complete!:(value:unknown)=>void;
  const f=lookupSetup(()=>new Promise(resolve=>{complete=resolve;}));let calls=0;
  const introduction=new NoteIntroductionFeed({schemaVersion:1,enabled:true,instances:['https://otomad.site'],includeHome:false},{
   fetch:(async(_url:string|URL|Request,opts?:RequestInit)=>{calls++;const id=JSON.parse(opts!.body as string).noteId;
    return Response.json({id,createdAt:new Date().toISOString(),visibility:'public',text:'Synthetic',user:{id:'u1',username:'synthetic'},files:[]});}) as unknown as typeof fetch,
  });
  f.feed.observeChanges(change=>introduction.accept(change));
  try{
   await f.start();f.send('MESSAGE_CREATE',forwardedReference());
   if(stop==='delete')f.send('MESSAGE_DELETE',{id:'1'});
   if(stop==='move')await f.feed.start(f.rpc,{...selected,id:'202'});
   if(stop==='dismiss')introduction.dismiss();
   if(stop==='newer')f.send('MESSAGE_CREATE',message('2','https://otomad.site/notes/newer'));
   complete({id:'201',messages:[original()]});await settle();
   expect(introduction.snapshot().card?.id??null).toBe(stop==='newer'?'newer':null);
   expect(calls).toBe(stop==='newer'?1:0);
   if(stop==='dismiss'||stop==='newer'){
    f.send('MESSAGE_UPDATE',{id:'1',content:'',edited_timestamp:'2023-11-14T22:13:30.000Z'});await settle();
    expect(calls).toBe(stop==='newer'?1:0);
    expect(introduction.snapshot().card?.id??null).toBe(stop==='newer'?'newer':null);
   }
   if(stop==='delete'||stop==='move')expect(f.feed.snapshot().messages.some(m=>m.id==='1')).toBe(false);
  }finally{introduction.dispose();f.feed.disconnect();}
 }
});
