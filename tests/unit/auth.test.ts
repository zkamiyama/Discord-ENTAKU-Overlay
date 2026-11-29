import {DiscordError} from '../../src/discord/errors.ts';
import {expect,test} from 'bun:test';
import {StreamKitCompatAuth} from '../../src/discord/auth-provider.ts';
import type {RpcClient} from '../../src/discord/rpc-client.ts';
test('compatibility authentication is inert without explicit consent',async()=>{
 let calls=0;const rpc:Pick<RpcClient,'request'>={request:async()=>{calls++;return {};}};
 await expect(new StreamKitCompatAuth(false).authenticate(rpc,true)).rejects.toThrow('COMPAT_CONSENT_REQUIRED');expect(calls).toBe(0);
});
test('only read scopes are requested; token is reused in memory and expiry requires explicit consent',async()=>{
 const calls:{cmd:string;args:unknown}[]=[];let now=0,exchanges=0;
 const rpc:Pick<RpcClient,'request'>={request:async(cmd,args)=>{calls.push({cmd,args});return cmd==='AUTHORIZE'?{code:'CODE'}:{};}};
 const auth=new StreamKitCompatAuth(true,async(url,options)=>{exchanges++;expect(url).toBe('https://streamkit.discord.com/overlay/token');expect(options.redirect).toBe('error');return Response.json({access_token:'SECRET',expires_in:1});},()=>now);
 await auth.authenticate(rpc,true);await auth.authenticate(rpc,false);
 expect(calls[0]?.args).toEqual({client_id:auth.clientId,scopes:['rpc','rpc.voice.read']});expect(exchanges).toBe(1);
 now=1001;await expect(auth.authenticate(rpc,false)).rejects.toThrow('AUTH_REQUIRED');expect(exchanges).toBe(1);
});
test('upstream exchange error never exposes a token or raw response',async()=>{
 const rpc:Pick<RpcClient,'request'>={request:async()=>({code:'CODE'})};
 const auth=new StreamKitCompatAuth(true,async()=>{throw new Error('SECRET');});
 try{await auth.authenticate(rpc,true);throw new Error('unexpected success');}catch(e){expect(String(e)).toContain('AUTH_EXCHANGE_FAILED');expect(String(e)).not.toContain('SECRET');}
});

test('authorization preserves transport failures instead of claiming the user declined',async()=>{
 for(const code of ['RPC_PEER_CLOSED','RPC_HEARTBEAT_TIMEOUT','IPC_DISCONNECTED']){
  const failure=new DiscordError(code,4002);const rpc={request:async()=>{throw failure;}};
  await expect(new StreamKitCompatAuth(true).authenticate(rpc,true)).rejects.toBe(failure);
 }
});

test('temporary AUTHENTICATE transport loss preserves a valid token for unattended reconnection',async()=>{
 for(const code of ['IPC_DISCONNECTED','RPC_PEER_CLOSED','RPC_HEARTBEAT_TIMEOUT','RPC_TIMEOUT']){
  let exchanges=0,authorizations=0,authenticateCalls=0;
  const failure=new DiscordError(code);
  const auth=new StreamKitCompatAuth(true,async()=>{exchanges++;return Response.json({access_token:'SYNTHETIC_TOKEN',expires_in:3600});},()=>1000);
  const rpc:Pick<RpcClient,'request'>={request:async command=>{
   if(command==='AUTHORIZE'){authorizations++;return {code:'SYNTHETIC_CODE'};}
   if(++authenticateCalls===2)throw failure;
   return {scopes:['rpc','rpc.voice.read']};
  }};
  await auth.authenticate(rpc,true);
  await expect(auth.authenticate(rpc,false)).rejects.toBe(failure);
  await auth.authenticate(rpc,false);
  expect(authorizations).toBe(1);expect(exchanges).toBe(1);expect(authenticateCalls).toBe(3);
 }
});

test('a rejected AUTHENTICATE invalidates the cached token and never re-prompts on reconnect',async()=>{
 let exchanges=0,requests=0;
 const auth=new StreamKitCompatAuth(true,async()=>{exchanges++;return Response.json({access_token:'SYNTHETIC_TOKEN'});});
 await auth.authenticate({request:async command=>command==='AUTHORIZE'?{code:'SYNTHETIC_CODE'}:{}},true);
 await expect(auth.authenticate({request:async()=>{requests++;throw new DiscordError('RPC_REJECTED',4004);}},false)).rejects.toThrow('AUTH_REQUIRED');
 await expect(auth.authenticate({request:async()=>{requests++;return {};}},false)).rejects.toThrow('AUTH_REQUIRED');
 expect(requests).toBe(1);expect(exchanges).toBe(1);
});
