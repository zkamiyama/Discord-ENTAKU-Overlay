import {expect,test} from 'bun:test';
import type {AppSnapshot,CameraPlan} from '../../src/contracts/domain.ts';
import {MotionBlurFrameTracker} from '../../src/web/overlay/motion-blur-frame.ts';

const pose={position:[0,2,5] as const,target:[0,1,0] as const,fov:45};
function plan(id:number,transition:'CUT'|'MOVE'='CUT'):CameraPlan {
 return {id,transition,shot:{kind:'WIDE',userIds:[]},reason:'TEST',from:pose,to:pose,startMs:id*1000,durationMs:transition==='MOVE'?1000:0};
}
function snapshot(camera=plan(1)):Pick<AppSnapshot,'serverEpoch'|'channel'|'connection'|'camera'> {
 return {serverEpoch:'epoch',channel:{channelId:'voice',name:'Test',kind:'guild-voice'},connection:'ready',camera};
}
const scene={generation:1,connected:true,readyForCamera:true,visible:true};

test('motion frames preserve history through repeated snapshots and continuous move plans',()=>{
 const tracker=new MotionBlurFrameTracker(),state=snapshot();
 const first=tracker.sample(state,1000,scene);
 expect(tracker.sample(structuredClone(state),1016,scene)).toEqual({timeMs:1016,resetKey:first.resetKey});
 const move=snapshot(plan(2,'MOVE'));
 expect(tracker.sample(move,1032,scene).resetKey).toBe(first.resetKey);
 for(let id=3;id<=5;id++){
  const wide=snapshot({...plan(id,'MOVE'),reason:'AUTO_WIDE_MOTION'});
  expect(tracker.sample(wide,1000+id*16,scene).resetKey).toBe(first.resetKey);
 }
});

test('motion frames reset once for each actual cut and each angular or zoom entrance',()=>{
 const tracker=new MotionBlurFrameTracker();let last=tracker.sample(snapshot(),1000,scene).resetKey;
 for(const [index,style]of ['CUT','LEFT_IN','RIGHT_IN','ZOOM_IN'].entries()){
  const camera={...plan(index+2,style==='CUT'?'CUT':'MOVE'),switchStyle:style as CameraPlan['switchStyle']};
  const state=snapshot(camera),first=tracker.sample(state,2000+index*1000,scene);
  expect(first.resetKey).not.toBe(last);
  expect(tracker.sample(state,2016+index*1000,scene).resetKey).toBe(first.resetKey);
  last=first.resetKey;
 }
 const cut=snapshot(plan(6));expect(tracker.sample(cut,7000,scene).resetKey).not.toBe(last);
});

test('motion frames reset after missing state and connection or committed scene changes',()=>{
 const tracker=new MotionBlurFrameTracker(),state=snapshot(plan(1,'MOVE'));
 let key=tracker.sample(state,1000,scene).resetKey;
 const change=(next:ReturnType<typeof snapshot>|null,presentation=scene)=>{
  const nextKey=tracker.sample(next,1016,presentation).resetKey;expect(nextKey).not.toBe(key);key=nextKey;
  expect(tracker.sample(next,1032,presentation).resetKey).toBe(key);
 };
 change(null);change(state);
 change(state,{...scene,connected:false});change(state);
 change(state,{...scene,readyForCamera:false});change(state);
 change(state,{...scene,visible:false});change(state);
 change(state,{...scene,generation:2});change(state);
 change({...state,serverEpoch:'new-epoch'});change(state);
 change({...state,channel:{...state.channel!,channelId:'other-voice'}});change(state);
 change({...state,connection:'degraded'});change(state);
 change({...state,camera:{...state.camera,studioHidden:true}});change(state);
 change({...state,camera:{...state.camera,safetyReason:'STUDIO_SHOT_BLOCKED'}});
});
