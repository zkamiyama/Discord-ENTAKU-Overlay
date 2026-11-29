import {expect,test} from 'bun:test';
import {AppEngine} from '../../src/domain/engine.ts';
import {startServer} from '../../src/server/app.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {png} from '../helpers/png.ts';

test('ID lookup does not query Discord, and a remembered icon can load after departure without reviving a removed icon',async()=>{
 const userId='1234567890123456789',icon=`https://cdn.discordapp.com/avatars/${userId}/a_abcdef.png?size=256`;
 const engine=new AppEngine({source:'ipc',serverEpoch:'test'});
 engine.apply({type:'snapshot',channel:{channelId:'200',guildId:'300',name:'VC',kind:'guild-voice'},participants:[{...demoParticipant(userId),avatarUrl:icon}],sourceGeneration:1,receivedAtMs:0});
 engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});
 engine.apply({type:'participant-left',userId,sourceGeneration:1,receivedAtMs:2});engine.tick(1000);
 engine.control({type:'release',userId},engine.currentRevision,1001);
 const saved=engine.sessions();
 const restored=new AppEngine({source:'ipc',serverEpoch:'restored',sessions:saved});
 restored.apply({type:'snapshot',channel:{channelId:'200',guildId:'300',name:'VC',kind:'guild-voice'},participants:[],sourceGeneration:1,receivedAtMs:0});
 restored.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});
 const app=startServer({engine:restored,assets:{},port:0,now:()=>2000,misskeyStream:null});
 const origin=`http://127.0.0.1:${app.server.port}`,original=globalThis.fetch,requests:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=String(input);if(url.startsWith(origin))return original(input,init);
  requests.push(url);if(url!==icon)throw new Error('UNEXPECTED_NETWORK_REQUEST');
  return new Response(new Uint8Array(png(64,64)),{headers:{'Content-Type':'image/png'}});
 }) as typeof fetch;
 try{
  const result=await (await original(`${origin}/api/seat-members/${userId}`)).json();
  expect(result.member).toMatchObject({userId,avatarUrl:icon});
  const unknown=await (await original(`${origin}/api/seat-members/987654321098765432`)).json();
  expect(unknown.member).toBeNull();expect(requests).toEqual([]);
  expect((await original(`${origin}/api/avatars/${userId}`)).status).toBe(200);expect(requests).toEqual([icon]);
  restored.apply({type:'participant-upsert',participant:demoParticipant(userId),sourceGeneration:1,receivedAtMs:2001});
  expect((await original(`${origin}/api/avatars/${userId}`)).status).toBe(404);
  expect(restored.seatMember(userId).member?.avatarUrl).toBeUndefined();
  restored.apply({type:'snapshot',channel:{channelId:'201',name:'別VC',kind:'guild-voice'},participants:[],sourceGeneration:1,receivedAtMs:2100});
  expect((await original(`${origin}/api/avatars/${userId}`)).status).toBe(404);
  expect(requests).toEqual([icon]);
 }finally{globalThis.fetch=original;await app.stop();}
});
