import {expect,test} from 'bun:test';
import {MembershipState} from '../../src/domain/membership-state.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoParticipant} from '../../src/replay/demo.ts';

const person=(id:string)=>({...demoParticipant(id),channelId:'200'});

test('a returning or stale participant retains START received before current metadata',()=>{
  for(const state of ['absent','stale'] as const){
    const membership=new MembershipState();membership.upsert(person('1'),0);
    if(state==='absent')membership.leave('1',100);else membership.clearSpeech(true);
    membership.speak('1','active',200);
    expect(membership.participants.get('1')).toMatchObject({presence:state,speaking:'unknown'});
    membership.upsert(person('1'),300);
    expect(membership.participants.get('1')).toMatchObject({presence:'present',speaking:'active'});
    expect(membership.tracker.stats('1',2300).qualified).toBe(true);
  }
});

test('a full pending-speaker buffer still accepts STOP for an admitted user',()=>{
  const membership=new MembershipState();
  for(let id=1;id<=1024;id++)membership.speak(String(id),'active',0);
  membership.speak('1','inactive',100);
  membership.speak('1025','active',100);
  membership.upsert(person('1'),200);membership.upsert(person('1025'),200);
  expect(membership.participants.get('1')?.speaking).toBe('inactive');
  expect(membership.participants.get('1025')?.speaking).toBe('unknown');
});

test('departure, expiry and connection replacement discard pending speech before metadata arrives',()=>{
  for(const reset of ['leave','expire','disconnect'] as const){
    const membership=new MembershipState();membership.upsert(person('1'),0);membership.leave('1',100);
    membership.speak('1','active',200);
    if(reset==='leave')membership.leave('1',300);
    else if(reset==='disconnect')membership.clearSpeech(true);
    else membership.expire(5201);
    membership.upsert(person('1'),reset==='expire'?5300:400);
    expect(membership.participants.get('1')?.speaking).toBe('unknown');
  }
  const engine=new AppEngine({source:'ipc',serverEpoch:'pending-generation'});
  const snapshot={type:'snapshot' as const,channel:{channelId:'200',name:'VC',kind:'guild-voice' as const},participants:[person('1')]};
  engine.apply({...snapshot,sourceGeneration:1,receivedAtMs:0});
  engine.apply({type:'participant-left',userId:'1',sourceGeneration:1,receivedAtMs:100});
  engine.apply({type:'speaking',userId:'1',state:'active',sourceGeneration:1,receivedAtMs:200});
  engine.apply({type:'connection',status:'discovering',sourceGeneration:2,receivedAtMs:300});
  expect(engine.apply({type:'speaking',userId:'1',state:'active',sourceGeneration:1,receivedAtMs:400})).toBe(false);
  engine.apply({...snapshot,sourceGeneration:2,receivedAtMs:500});
  expect(engine.participant('1')?.speaking).toBe('unknown');
});
