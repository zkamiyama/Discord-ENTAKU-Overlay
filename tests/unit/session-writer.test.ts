import {expect,test} from 'bun:test';
import {SessionWriter} from '../../src/storage/session-writer.ts';
import {newSession} from '../../src/domain/seat-allocator.ts';
import type {SeatSession} from '../../src/contracts/domain.ts';

const session=(revision:number,channelId='200'):SeatSession=>({...newSession(channelId,'session-'+channelId),revision});
const checkpoint=({channelId,sessionId,revision}:SeatSession)=>({channelId,sessionId,revision});
function deferred(){let resolve!:()=>void;const ready=new Promise<void>(done=>{resolve=done;});return {ready,resolve};}

test('slow storage retains one latest snapshot per channel and flush writes the final revision',async()=>{
 const gate=deferred(),entered=deferred(),writes:number[]=[];let active=0,maximum=0;
 const writer=new SessionWriter(async value=>{
  active++;maximum=Math.max(maximum,active);writes.push(value.revision);
  if(value.revision===1){entered.resolve();await gate.ready;}
  active--;return true;
 });
 writer.offer([session(1)],0);await entered.ready;
 for(let revision=2;revision<=1000;revision++)writer.offer([session(revision)],0);
 expect(writer.pendingCount).toBe(1);expect(writes).toEqual([1]);
 gate.resolve();await writer.flush();
 expect(writes).toEqual([1,1000]);expect(maximum).toBe(1);expect(writer.pendingCount).toBe(0);
 writer.offer([session(1000)],0);await writer.flush();expect(writes).toEqual([1,1000]);
});

test('a failed write stays dirty and retry records success only after the store accepts it',async()=>{
 let fail=true,errors=0;const writes:number[]=[];
 const writer=new SessionWriter(async value=>{writes.push(value.revision);if(fail)throw Error('disk unavailable');return true;},{sessions:[],generation:0},()=>{errors++;});
 writer.offer([session(1)],0);
 await expect(writer.flush()).rejects.toThrow('SESSION_WRITE_FAILED');
 expect(writer.pendingCount).toBe(1);expect(errors).toBe(2);
 fail=false;writer.offer([session(1)],0);await writer.flush();
 expect(writes).toEqual([1,1,1]);expect(writer.pendingCount).toBe(0);
 writer.offer([session(1)],0);await writer.flush();expect(writes).toEqual([1,1,1]);
});

test('a failed channel does not block other channels or replace its newest queued snapshot',async()=>{
 const gate=deferred(),entered=deferred(),writes:string[]=[];let fail=true;
 const writer=new SessionWriter(async value=>{
  writes.push(`${value.channelId}:${value.revision}`);
  if(value.channelId==='200'&&value.revision===1){entered.resolve();await gate.ready;throw Error('old write failed');}
  if(value.channelId==='200'&&fail)throw Error('disk unavailable');
  return true;
 });
 writer.offer([session(1),session(1,'201')],0);await entered.ready;
 const latest=session(9);writer.offer([latest],0);latest.revision=999;
 gate.resolve();await expect(writer.flush()).rejects.toThrow('SESSION_WRITE_FAILED');
 expect(writes).toEqual(['200:1','201:1','200:9']);expect(writer.pendingCount).toBe(1);
 fail=false;await writer.flush();expect(writes.at(-1)).toBe('200:9');expect(writer.pendingCount).toBe(0);
});

test('restored sessions are already durable and reverting an in-flight write still persists the final value',async()=>{
 const initial=session(4),gate=deferred(),entered=deferred(),writes:number[]=[];
 const writer=new SessionWriter(async value=>{writes.push(value.revision);if(value.revision===5){entered.resolve();await gate.ready;}return true;},{sessions:[initial],generation:0});
 writer.offer([initial],0);await writer.flush();expect(writes).toEqual([]);
 writer.offer([session(5)],0);await entered.ready;writer.offer([initial],0);gate.resolve();await writer.flush();
 expect(writes).toEqual([5,4]);expect(writer.pendingCount).toBe(0);
});

test('a preset fences pending older generations without discarding an identical new-generation snapshot',async()=>{
 const gate=deferred(),entered=deferred(),saved:string[]=[],attempted:string[]=[];let generation=0;
 const writer=new SessionWriter(async(value,offeredGeneration)=>{
  attempted.push(`${offeredGeneration}:${value.revision}`);
  if(offeredGeneration===0){entered.resolve();await gate.ready;}
  if(offeredGeneration<generation)return false;
  saved.push(`${offeredGeneration}:${value.revision}`);return true;
 });
 writer.offer([session(1)],0);await entered.ready;
 generation=1;writer.offer([session(1)],1);
 writer.offer([session(999)],0); // A late producer cannot replace the new generation.
 gate.resolve();await writer.flush();
 expect(attempted).toEqual(['0:1','1:1']);expect(saved).toEqual(['1:1']);expect(writer.pendingCount).toBe(0);
 writer.offer([session(1)],1);await writer.flush();expect(attempted).toEqual(['0:1','1:1']);
});

test('retired writes do not become durable and a dirty snapshot can retry in the latest generation',async()=>{
 const initial=session(4),attempted:number[]=[];
 const writer=new SessionWriter((_value,generation)=>{attempted.push(generation);return generation===9;},{sessions:[initial],generation:7});
 writer.offer([initial],7);await writer.flush();expect(attempted).toEqual([]);
 writer.offer([session(5)],8);await writer.flush();expect(attempted).toEqual([8]);expect(writer.pendingCount).toBe(0);
 writer.offer([session(5)],9);await writer.flush();expect(attempted).toEqual([8,9]);
 writer.offer([session(5)],9);await writer.flush();expect(attempted).toEqual([8,9]);
});

test('settings generation changes do not rewrite a thousand already durable channel sessions',async()=>{
 const sessions=Array.from({length:1000},(_,i)=>session(4,String(i+1))),saved:string[]=[];
 const writer=new SessionWriter((value,generation)=>{saved.push(`${value.channelId}:${generation}`);return true;},{sessions,generation:10});
 writer.offer(sessions,11);await writer.flush();expect(saved).toEqual([]);
 const updated=sessions.map((value,i)=>i===0?{...value,sessionId:'preset-replacement',revision:0}:value);
 writer.offer(updated,12);await writer.flush();expect(saved).toEqual(['1:12']);
 writer.offer(updated,13);await writer.flush();expect(saved).toEqual(['1:12']);expect(writer.pendingCount).toBe(0);
});

test('frequent unchanged checkpoints never materialize histories and only the changed channel is copied',async()=>{
 const sessions=new Map(Array.from({length:1000},(_,i)=>{const value=session(4,String(i+1));return [value.channelId,value] as const;}));
 const saved:string[]=[],reads:string[]=[];
 const writer=new SessionWriter(value=>{saved.push(value.channelId);return true;},{sessions:[...sessions.values()],generation:10});
 const snapshot=(id:string)=>{reads.push(id);return sessions.get(id);};
 const checkpoints=()=>[...sessions.values()].map(checkpoint);
 for(let event=0;event<20;event++)writer.offerLazy(checkpoints(),snapshot,11);
 await writer.flush();expect(reads).toEqual([]);expect(saved).toEqual([]);
 sessions.set('2',{...sessions.get('2')!,revision:5,knownMembers:[{userId:'101',username:'alice',displayName:'Alice'}]});
 writer.offerLazy(checkpoints(),snapshot,11);await writer.flush();
 expect(reads).toEqual(['2']);expect(saved).toEqual(['2']);
 writer.offerLazy(checkpoints(),snapshot,12);await writer.flush();
 expect(reads).toEqual(['2']);expect(saved).toEqual(['2']);
});

test('a dirty lazy snapshot is owned once and can advance its generation without reloading history',async()=>{
 const gate=deferred(),entered=deferred(),saved:SeatSession[]=[];let generation=0,reads=0;
 const value={...session(1),knownMembers:[{userId:'101',username:'alice',displayName:'Alice'}]};
 const version=checkpoint(value),snapshot=()=>{reads++;return value;};
 const writer=new SessionWriter(async(current,fence)=>{
  if(fence===0){entered.resolve();await gate.ready;}
  if(fence<generation)return false;
  saved.push(current);return true;
 });
 writer.offerLazy([version],snapshot,0);await entered.ready;
 value.knownMembers[0]!.displayName='Mutated outside the writer';
 generation=1;writer.offerLazy([version],snapshot,1);
 writer.offerLazy([{...version,revision:999}],snapshot,0);
 expect(reads).toBe(1);
 gate.resolve();await writer.flush();
 expect(saved).toHaveLength(1);expect(saved[0]!.knownMembers![0]!.displayName).toBe('Alice');
 writer.offerLazy([version],snapshot,1);await writer.flush();expect(reads).toBe(1);
});

test('lazy retries retain the failed history and cannot label a different snapshot as the checkpoint',async()=>{
 let fail=true,reads=0;const value=session(1),writes:number[]=[];
 const writer=new SessionWriter(current=>{writes.push(current.revision);if(fail)throw Error('disk unavailable');return true;});
 const snapshot=()=>{reads++;return value;};
 writer.offerLazy([checkpoint(value)],snapshot,0);
 await expect(writer.flush()).rejects.toThrow('SESSION_WRITE_FAILED');expect(reads).toBe(1);
 fail=false;writer.offerLazy([checkpoint(value)],snapshot,0);await writer.flush();
 expect(reads).toBe(1);expect(writes).toEqual([1,1,1]);
 expect(()=>writer.offerLazy([{...checkpoint(value),revision:2}],snapshot,0)).toThrow('SESSION_CHECKPOINT_CHANGED');
 expect(writer.pendingCount).toBe(0);expect(writes).toEqual([1,1,1]);
});
