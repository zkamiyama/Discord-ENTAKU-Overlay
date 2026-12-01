import {test,expect,spyOn} from 'bun:test';
import {CameraContext} from '../../src/domain/camera-context.ts';
import {makeLayout} from '../../src/geometry/capsule.ts';
import {SeatAllocator,newSession} from '../../src/domain/seat-allocator.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
import {SpeakerTracker} from '../../src/domain/speaker-tracker.ts';
import {DEFAULT_DIRECTION} from '../../src/studio/direction.ts';
import {withDecisionPhase} from '../../src/domain/decision-phase.ts';

test('camera context memoizes geometry and pair feasibility until invalidated',()=>{
 const c=new CameraContext(),layout=makeLayout(4),session=newSession('1','test');let reads=0,pairs=0;
 const read=()=>{reads++;return session;},members=new Map(),profiles=new Map();
 const a=c.geometry(read,layout,members,profiles);expect(c.geometry(read,layout,members,profiles)).toBe(a);expect(reads).toBe(1);
 expect(c.pair('1','2',()=>{pairs++;return true;})).toBe(true);expect(c.pair('2','1',()=>false)).toBe(true);expect(pairs).toBe(1);
 c.invalidate();expect(c.geometry(read,layout,members,profiles)).not.toBe(a);expect(c.pair('1','2',()=>false)).toBe(false);
});
function cameraEngine(){
 const engine=new AppEngine({source:'demo',serverEpoch:'cache'}),participants=['1','2'].map(id=>demoParticipant(id)),channelId=participants[0]!.channelId;
 engine.apply({type:'snapshot',channel:{channelId,name:'cache',kind:'guild-voice'},participants,receivedAtMs:0,sourceGeneration:1});
 engine.apply({type:'connection',status:'ready',receivedAtMs:0,sourceGeneration:1});engine.tick(3000);
 return {engine,participants};
}
test('clock and speech updates reuse seats without copying unchanged reservation metadata',()=>{
 const {engine}=cameraEngine(),read=spyOn(SeatAllocator.prototype,'snapshot');
 try{
  engine.apply({type:'speaking',userId:'1',state:'active',receivedAtMs:3000,sourceGeneration:1});
  for(let now=3000;now<10000;now+=50)engine.tick(now);
  expect(read).not.toHaveBeenCalled();
 }finally{read.mockRestore();}
});
test('cached director membership follows physical seat moves, departures and returns',()=>{
 const {engine,participants}=cameraEngine();
 for(const userId of ['1','2'])engine.apply({type:'speaking',userId,state:'active',receivedAtMs:3000,sourceGeneration:1});
 engine.tick(4500);engine.tick(10000);
 expect(engine.snapshot().decision.dialogue?.pair).toEqual(['1','2']);
 engine.control({type:'seat-move',userId:'1',slotIndex:1},engine.currentRevision,10001);
 engine.tick(11001);engine.tick(12501);engine.tick(18000);
 expect(engine.snapshot().camera.shot).toEqual({kind:'SPLIT',userIds:['2','1']});
 engine.apply({type:'participant-left',userId:'1',receivedAtMs:18001,sourceGeneration:1});engine.tick(24000);engine.tick(28000);
 expect(engine.snapshot().camera.shot).toEqual({kind:'SINGLE',userIds:['2']});
 engine.apply({type:'participant-upsert',participant:participants[0]!,receivedAtMs:28001,sourceGeneration:1});
 engine.apply({type:'speaking',userId:'1',state:'active',receivedAtMs:28001,sourceGeneration:1});
 engine.tick(29501);engine.tick(35000);engine.tick(40000);
 expect(engine.snapshot().camera.shot).toEqual({kind:'SPLIT',userIds:['2','1']});
});
test('speech caches are invalidated by events and window settings at the same clock',()=>{
 const t=new SpeakerTracker({...DEFAULT_DIRECTION,leadershipWindowSeconds:10});t.update('1','active',0);
 const a=t.stats('1',10000);a.windowMs=-1;expect(t.stats('1',10000).windowMs).toBe(10000);
 t.configure({...DEFAULT_DIRECTION,leadershipWindowSeconds:3});expect(t.stats('1',10000).windowMs).toBe(3000);
 const intervals=t.intervals('1',10000);intervals[0]!.start=0;expect(t.intervals('1',10000)[0]!.start).toBe(7000);
 t.update('1','inactive',10000);expect(t.stats('1',10000).state).toBe('inactive');
 t.clear();expect(t.stats('1',10000).state).toBe('unknown');
});
test('decision phase represents countdown intent without clients interpreting reason text',()=>{
 for(const [reason,phase] of [['SPEECH_START_GRACE','START_PENDING'],['THIRD_SPEAKER_END_CONFIRM','END_CONFIRMING'],['THIRD_SPEAKER_END_GRACE','END_GRACE'],['MANUAL_OVERRIDE','MANUAL'],['SOURCE_LOST','UNAVAILABLE'],['BALANCED_DIALOGUE','STABLE']] as const){
  expect(withDecisionPhase({shot:{kind:'WIDE',userIds:[]},changed:false,reason:reason!,holdRemainingMs:10}).phase).toBe(phase);
 }
});
