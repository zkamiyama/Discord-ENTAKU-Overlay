import {test,expect} from 'bun:test';
import {parseCommand} from '../../src/contracts/commands.ts';
test('command parser rejects malformed envelopes and keeps asset validation at domain boundary',()=>{
 const envelope={requestId:'test',expectedRevision:0};
 expect(parseCommand({...envelope,type:'single',userId:'12'})).toMatchObject({type:'single',userId:'12'});
 expect(parseCommand({...envelope,type:'studio-set',scene:{}}).type).toBe('studio-set');
 for(const extra of [{type:'surprise'},{type:'release',userId:'12'},{type:'single',userId:'bad'},{type:'mode',mode:'bad'},{type:'replay-control',action:'rate',value:Infinity},{type:'moderators',userIds:[false]}])expect(()=>parseCommand({...envelope,...extra})).toThrow('INVALID_COMMAND');
 expect(()=>parseCommand({type:'wide',requestId:'a'})).toThrow('INVALID_COMMAND');
});
test('seat reservation commands bind a bounded unique selection to its channel and session',()=>{
 const command={type:'seat-reserve' as const,channelId:'200',sessionId:'current-session',userIds:['11','22'],requestId:'reserve',expectedRevision:0};
 expect(parseCommand(command)).toEqual(command);
 for(const extra of [{channelId:'bad'},{sessionId:''},{sessionId:'x'.repeat(129)},{userIds:[]},{userIds:['11','11']},{userIds:['11',false]},{userIds:Array.from({length:33},(_,i)=>String(i+1))}]){
  expect(()=>parseCommand({...command,...extra})).toThrow('INVALID_COMMAND');
 }
});
test('seat visibility commands require an explicit boolean and the current channel/session scope',()=>{
 const command={type:'seat-visibility' as const,channelId:'200',sessionId:'current-session',userId:'11',visible:false,requestId:'hide',expectedRevision:0};
 expect(parseCommand(command)).toEqual(command);
 expect(parseCommand({...command,visible:true})).toMatchObject({visible:true});
 for(const extra of [{channelId:'bad'},{sessionId:''},{sessionId:'x'.repeat(129)},{userId:'bad'},{userId:11},{visible:undefined},{visible:'false'},{visible:0}]){
  expect(()=>parseCommand({...command,...extra})).toThrow('INVALID_COMMAND');
 }
});
