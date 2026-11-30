import {expect,test} from 'bun:test';
import type {AppSnapshot} from '../../src/contracts/domain.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {newSession} from '../../src/domain/seat-allocator.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {dockPeople} from '../../src/web/dock/people.ts';

function state():AppSnapshot {
 const snapshot=new AppEngine({source:'demo',serverEpoch:'dock-visibility'}).snapshot();
 snapshot.connection='ready';snapshot.channel={channelId:'200',name:'VC',kind:'guild-voice'};
 snapshot.session={...newSession('200','current'),hiddenUserIds:['105'],reservations:[
  {userId:'100',seatId:'seat-0',slotIndex:0,reservedAtUtc:'2026-12-01T00:00:00Z'},
 ]};
 snapshot.participants=[demoParticipant('100','司会'),{...demoParticipant('105','非表示の人'),speaking:'active'}];
 return snapshot;
}

test('hiding a present member keeps the actual identity and voice status available for restore',()=>{
 const snapshot=state(),before=structuredClone(snapshot.participants),people=dockPeople(snapshot);
 expect(people.map(person=>person.userId)).toEqual(['100','105']);
 expect(people[0]).toMatchObject({hidden:false,slotIndex:0,canChangeVisibility:true});
 expect(people[1]).toMatchObject({userId:'105',name:'非表示の人',hidden:true,presence:'present',speaking:'active',canChangeVisibility:true,canRelease:false,identityUnverified:false});
 expect(people[1]!.slotIndex).toBeUndefined();
 expect(people[1]!.participant).toBe(snapshot.participants[1]);
 expect(snapshot.participants).toEqual(before);
});

test('a hidden departed or restored ID remains manageable without inventing Discord identity',()=>{
 const snapshot=state();
 snapshot.participants=[demoParticipant('100'),{...demoParticipant('105','退出した人'),presence:'absent'},{...demoParticipant('106'),presence:'absent'}];
 let people=dockPeople(snapshot);
 expect(people.map(person=>person.userId)).toEqual(['100','105']);
 expect(people[1]).toMatchObject({name:'退出した人',presence:'absent',hidden:true,canChangeVisibility:true,canRelease:false});
 snapshot.participants=snapshot.participants.filter(person=>person.userId!=='105');
 people=dockPeople(snapshot);
 expect(people[1]).toMatchObject({userId:'105',name:'ID 105（名前未取得）',presence:'absent',hidden:true,canChangeVisibility:true,identityUnverified:true});
 expect(people[1]!.participant).toBeUndefined();
 expect(people[1]!.slotIndex).toBeUndefined();
 snapshot.session.hiddenUserIds=[];
 expect(dockPeople(snapshot).map(person=>person.userId)).toEqual(['100']);
});

test('visibility controls require confirmed editable membership while allowing absent hidden restoration',()=>{
 const snapshot=state();
 for(const next of [
  {...snapshot,connection:'syncing' as const},
  {...snapshot,source:'replay' as const},
  {...snapshot,channel:{...snapshot.channel!,channelId:'201'}},
  {...snapshot,channel:{...snapshot.channel!,kind:'unsupported' as const}},
 ])expect(dockPeople(next).every(person=>!person.canChangeVisibility)).toBe(true);
 snapshot.participants[1]={...snapshot.participants[1]!,presence:'stale'};
 expect(dockPeople(snapshot).find(person=>person.userId==='105')!.canChangeVisibility).toBe(false);
 snapshot.participants=[];snapshot.connection='disconnected';
 expect(dockPeople(snapshot).find(person=>person.userId==='105')).toMatchObject({presence:'unverified',hidden:true,canChangeVisibility:false});
 snapshot.connection='ready';
 expect(dockPeople(snapshot).find(person=>person.userId==='105')!.canChangeVisibility).toBe(true);
 expect(dockPeople(snapshot).find(person=>person.userId==='100')).toMatchObject({presence:'absent',hidden:false,canChangeVisibility:false,canRelease:true});
});
