import {expect,test} from 'bun:test';
import {IpcVoiceProvider} from '../../src/discord/ipc-voice-provider.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {DiscordError} from '../../src/discord/errors.ts';
import type {RpcClient} from '../../src/discord/rpc-client.ts';
import type {ProviderEvent} from '../../src/contracts/domain.ts';

type Packet=Record<string,unknown>;
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const member=(id:string,nick:string)=>({user:{id,username:`user${id}`},nick,voice_state:{}});

test('voice events received during a refresh win over its older GET_CHANNEL snapshot',async()=>{
  const channel={id:'200',type:2,name:'VC',voice_states:[member('100','leaving'),member('101','old name')]};
  const events:ProviderEvent[]=[],listeners=new Set<(packet:Packet)=>void>();
  let close!:(reason:DiscordError)=>void,complete!:(raw:unknown)=>void,reads=0,closed=false;
  const whenClosed=new Promise<DiscordError>(resolve=>{close=resolve;});
  const rpc={
    get isClosed(){return closed;},whenClosed,
    close(reason=new DiscordError('IPC_DISCONNECTED')){closed=true;listeners.clear();close(reason);},
    onEvent(listener:(packet:Packet)=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    async request(command:string,_args?:Packet,event?:string):Promise<unknown>{
      if(command==='SUBSCRIBE')return {evt:event};
      if(command==='GET_CHANNEL'&&++reads===2)return await new Promise(resolve=>{complete=resolve;});
      return structuredClone(channel);
    },
  };
  const engine=new AppEngine({source:'ipc',serverEpoch:'refresh-ordering'});
  const provider=new IpcVoiceProvider({clientId:'123',authenticate:async()=>{},clear(){}},event=>{events.push(event);engine.apply(event);});
  // Exercise the production session in isolation from OS IPC discovery/auth;
  // native framing and reconnection are covered by the integration suite.
  const session=(provider as unknown as {session(client:RpcClient,ready:()=>void):Promise<void>}).session(rpc as unknown as RpcClient,()=>{});
  try{
    await flush();expect(reads).toBe(2);
    const dispatch=(evt:string,data:unknown)=>{for(const listener of listeners)listener({cmd:'DISPATCH',evt,data});};
    dispatch('VOICE_STATE_DELETE',{channel_id:'200',user:{id:'100'}});
    dispatch('VOICE_STATE_UPDATE',{channel_id:'200',...member('101','intermediate name')});
    dispatch('VOICE_STATE_UPDATE',{channel_id:'200',...member('101','new name')});
    dispatch('VOICE_STATE_CREATE',{channel_id:'200',...member('102','joined')});
    dispatch('SPEAKING_START',{channel_id:'200',user_id:'102'});
    dispatch('VOICE_STATE_CREATE',{channel_id:'200',...member('103','briefly joined')});
    dispatch('VOICE_STATE_DELETE',{channel_id:'200',user:{id:'103'}});
    dispatch('VOICE_STATE_DELETE',{channel_id:'999',user:{id:'102'}});
    expect(engine.participant('100')?.presence).toBe('absent');
    expect(engine.participant('102')).toMatchObject({presence:'present',speaking:'active'});
    complete(structuredClone(channel));await flush();
    const snapshots=events.filter((event):event is Extract<ProviderEvent,{type:'snapshot'}>=>event.type==='snapshot');
    expect(snapshots).toHaveLength(2);
    expect(snapshots.at(-1)!.participants.map(person=>[person.userId,person.displayName])).toEqual([['101','new name'],['102','joined']]);
    expect(events.find(event=>event.type==='speaking')).toMatchObject({userId:'102',state:'active'});
    expect(engine.participant('100')?.presence).toBe('absent');
    expect(engine.participant('102')).toMatchObject({presence:'present',speaking:'active'});
  }finally{rpc.close();await session;}
  expect(listeners.size).toBe(0);
});
