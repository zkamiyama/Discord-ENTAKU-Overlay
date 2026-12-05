import {expect,test} from 'bun:test';
import {StatePublisher,StateReceiver,STATE_PROTOCOL} from '../../src/contracts/state-stream.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {withCameraSwitch,CAMERA_SWITCH_STYLES} from '../../src/domain/camera-switch.ts';
const make=()=>new AppEngine({source:'demo',serverEpoch:'stream-test'}).snapshot();
const json=(value:unknown)=>JSON.parse(JSON.stringify(value));
test('full and delta reconstruct the identical JSON state and retain unchanged sections',()=>{
 const sender=new StatePublisher(),reader=new StateReceiver(),first=make();
 expect(first.protocolVersion).toBe(STATE_PROTOCOL);
 const full=sender.publish(first),received=reader.accept(JSON.parse(full.full()))!;
 expect(received).toEqual(json(first));expect(Object.isFrozen(received.studio)).toBe(true);
 const second={...first,serverNowMs:100,errorCode:'TEST'};
 const packet=sender.publish(second);
 const message=JSON.parse(packet.delta!);expect(message.changes).toEqual({serverNowMs:100,errorCode:'TEST'});
 const updated=reader.accept(message)!;
 expect(updated).toEqual(json(second));expect(updated.studio).toBe(received.studio);
 const third=sender.publish({...first,serverNowMs:200});
 expect(JSON.parse(third.delta!).removed).toEqual(['errorCode']);
 expect(reader.accept(JSON.parse(third.delta!))).toEqual(json({...first,serverNowMs:200}));
});
test('missed frames and epoch changes require a full snapshot without corrupting baseline',()=>{
 const sender=new StatePublisher(),receiver=new StateReceiver(),first=make();
 const a=sender.publish(first);receiver.accept(JSON.parse(a.full()));
 sender.publish({...first,serverNowMs:100});
 const c=sender.publish({...first,serverNowMs:200});
 expect(receiver.accept(JSON.parse(c.delta!))).toBeNull();
 expect(receiver.accept(JSON.parse(c.full()))?.serverNowMs).toBe(200);
 const d=sender.publish({...first,serverEpoch:'new-epoch',serverNowMs:0});
 expect(d.delta).toBeUndefined();expect(receiver.accept(JSON.parse(d.full()))?.serverEpoch).toBe('new-epoch');
 expect(receiver.accept(JSON.parse(c.full()))).toBeNull();
});

test('manual overview selection reaches connected and reconnecting clients',()=>{
 const sender=new StatePublisher(),receiver=new StateReceiver(),state=make();
 receiver.accept(JSON.parse(sender.publish(state).full()));
 const selected={...state,mode:'HOLD' as const,decision:{...state.decision,manualOverview:true}};
 const frame=sender.publish(selected),delta=JSON.parse(frame.delta!);
 expect(receiver.accept({...delta,changes:{decision:{...selected.decision,manualOverview:'true'}}})).toBeNull();
 expect(receiver.accept(delta)?.decision.manualOverview).toBe(true);
 expect(new StateReceiver().accept(JSON.parse(frame.full()))?.decision.manualOverview).toBe(true);
 expect(receiver.accept(JSON.parse(sender.publish(state).delta!))).toEqual(json(state));
});
test('configuration is sent only after revision changes; invalid field changes are rejected',()=>{
 const sender=new StatePublisher(),receiver=new StateReceiver(),state=make();
 receiver.accept(JSON.parse(sender.publish(state).full()));
 const next={...state,revision:1,studio:{...state.studio,revision:1,gaussian:{lodSplatCount:1000}}};
 const packet=sender.publish(next),delta=JSON.parse(packet.delta!);
 expect(delta.changes.studio.gaussian.lodSplatCount).toBe(1000);
 expect(receiver.accept({...delta,changes:{unknown:true}})).toBeNull();
 expect(receiver.accept({...delta,removed:['studio']})).toBeNull();
 expect(receiver.accept(delta)).toEqual(json(next));
 sender.reset();expect(sender.publish(next).delta).toBeUndefined();
});

test('repeated full frames preserve immutable identity and cannot replace a known frame',()=>{
 const sender=new StatePublisher(),receiver=new StateReceiver(),state=make();
 const packet=JSON.parse(sender.publish(state).full()),first=receiver.accept(packet);
 expect(receiver.accept(json(packet))).toBe(first);
 expect(receiver.accept({...packet,state:{...packet.state,mode:'HOLD'}})).toBe(first);
 expect(receiver.accept({...packet,state:{...packet.state,serverEpoch:'other'}})).toBeNull();
});

test('malformed nested sections and regressed revisions leave the baseline usable',()=>{
 const sender=new StatePublisher(),receiver=new StateReceiver(),state={...make(),seq:10,revision:10};
 const first=receiver.accept(JSON.parse(sender.publish(state).full()));
 const delta=JSON.parse(sender.publish({...state,serverNowMs:100}).delta!);
 const bad:Record<string,unknown>[]=[
  {seq:9},{revision:9},{mode:'invalid'},{source:'old'},{straightLength:null},
  {studio:{}},{session:{}},{camera:{}},{decision:{}},{seats:[{}]},
  {participants:[{userId:'1'}]},{speech:[{userId:'1'}]},{avatarProfiles:[{kind:'unsupported'}]},
  {layoutMotion:{fromSeats:[]}},{camera:{...state.camera,to:{...state.camera.to,position:[0,0,null]}}},
 ];
 for(const changes of bad)expect(receiver.accept({...delta,changes})).toBeNull();
 expect(receiver.ready).toBe(true);
 const last=receiver.accept(delta)!;expect(last.serverNowMs).toBe(100);expect(last.studio).toBe(first!.studio);
 expect(receiver.accept({type:'snapshot',frame:3,state:{...state,seq:0}})).toBeNull();
});

test('camera entrances survive full snapshots and deltas while malformed styles are rejected',()=>{
 for(const style of CAMERA_SWITCH_STYLES){
  const sender=new StatePublisher(),receiver=new StateReceiver(),state=make();
  const camera={...withCameraSwitch(state.camera,'stream-test'),switchStyle:style,
   transition:style==='CUT'?'CUT' as const:'MOVE' as const,durationMs:style==='CUT'?0:500};
  const initial={...state,camera};
  expect(receiver.accept(JSON.parse(sender.publish(initial).full()))?.camera).toEqual(json(camera));
  const next={...initial,seq:1,serverNowMs:50,camera:{...camera,id:camera.id+1,startMs:50}};
  const delta=JSON.parse(sender.publish(next).delta!);
  for(const invalid of [
   {...next.camera,switchStyle:'ROLL'}, {...next.camera,switchStyle:12},
   {...next.camera,durationMs:1001}, {...next.camera,durationMs:333},
   ...[.49,1.51,0,null,'1',NaN,Infinity].map(switchAmplitude=>({...next.camera,switchAmplitude})),
   {...next.camera,transition:style==='CUT'?'MOVE':'CUT'},
  ])expect(receiver.accept({...delta,changes:{...delta.changes,camera:invalid}})).toBeNull();
  expect(receiver.accept(delta)?.camera).toEqual(json(next.camera));
 }
});

test('variable entrance strength and speed retain their exact values across full frames and deltas',()=>{
 for(const style of ['LEFT_IN','RIGHT_IN','ZOOM_IN'] as const){
  const sender=new StatePublisher(),receiver=new StateReceiver(),state=make();
  let seq=state.seq;
  for(const [amplitude,speed] of [[.5,.5],[1.5,1.5],[.8,1.17]] as const){
   const camera={...state.camera,id:++seq,switchStyle:style,switchAmplitude:amplitude,
    transition:'MOVE' as const,durationMs:500/speed};
   const packet=sender.publish({...state,seq,camera});
   expect(receiver.accept(JSON.parse(packet.delta??packet.full()))?.camera).toEqual(json(camera));
  }
 }
});

test('reaction cuts retain their speaker and frozen clock across full frames and deltas',()=>{
 const sender=new StatePublisher(),receiver=new StateReceiver(),state=make();
 const camera={...state.camera,shot:{kind:'SINGLE' as const,userIds:['2'] as [string]},startMs:1000,
  reaction:{speakerUserId:'1',kind:'CLOSE' as const,endMs:6000}};
 expect(receiver.accept(JSON.parse(sender.publish({...state,camera}).full()))?.camera.reaction).toEqual(camera.reaction);
 const frozen={...camera,reaction:{...camera.reaction,frozenAtMs:2500}};
 const delta=JSON.parse(sender.publish({...state,seq:1,serverNowMs:3000,camera:frozen}).delta!);
 for(const reaction of [
  {...frozen.reaction,kind:'SPLIT'}, {...frozen.reaction,speakerUserId:'not-an-id'},
  {...frozen.reaction,speakerUserId:'2'}, {...frozen.reaction,endMs:1000},
  {...frozen.reaction,endMs:Infinity}, {...frozen.reaction,frozenAtMs:999},
  {...frozen.reaction,frozenAtMs:6001}, {...frozen.reaction,kind:'WIDE'},
  {...frozen.reaction,slideTo:[.6,1,4]},
 ])expect(receiver.accept({...delta,changes:{...delta.changes,camera:{...frozen,reaction}}})).toBeNull();
 expect(receiver.accept(delta)?.camera.reaction).toEqual(frozen.reaction);
 const wide={...camera,shot:{kind:'TWO_SHOT' as const,userIds:['1','2'] as [string,string]},reaction:{...camera.reaction,kind:'WIDE' as const,slideTo:[.6,1,4] as const}};
 const wideDelta=JSON.parse(sender.publish({...state,seq:2,serverNowMs:4000,camera:wide}).delta!);
 for(const invalid of [
  {...wide,shot:{kind:'TWO_SHOT',userIds:['2','3']}},
  {...wide,transition:'MOVE',durationMs:5000},
  ...[[1,2],[1,NaN,3],[1,2,'3'],null].map(slideTo=>({...wide,reaction:{...wide.reaction,slideTo}})),
 ])expect(receiver.accept({...wideDelta,changes:{...wideDelta.changes,camera:invalid}})).toBeNull();
 expect(receiver.accept(wideDelta)?.camera).toEqual(json(wide));
 const returned={...state.camera,id:3,startMs:6500};
 expect(receiver.accept(JSON.parse(sender.publish({...state,seq:3,serverNowMs:6500,camera:returned}).delta!))?.camera.reaction).toBeUndefined();
});
