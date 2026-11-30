import {expect,test} from 'bun:test';
import {ProviderRecording} from '../../src/diagnostics/recording.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {demoEvents} from '../../src/replay/demo.ts';
import {parseReplay,ReplayPlayer} from '../../src/replay/player.ts';
import {newSession,SeatAllocator} from '../../src/domain/seat-allocator.ts';
import {demoParticipant} from '../../src/replay/demo.ts';
test('provider recordings redact identities and replay without authentication or network data',async()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'private-epoch'});for(const e of demoEvents())engine.apply(e);
 const hostIds=engine.snapshot().participants.slice(0,2).map(p=>p.userId);
 engine.control({type:'moderators',userIds:hostIds},engine.snapshot().revision,100);
 const recording=new ProviderRecording();recording.start(engine.snapshot(100));
 const user=engine.snapshot().participants[0]!;
 recording.append({type:'speaking',userId:user.userId,state:'active',sourceGeneration:42,receivedAtMs:500},500);
 recording.append({type:'speaking',userId:user.userId,state:'inactive',sourceGeneration:42,receivedAtMs:2000},2000);
 recording.stop(3000);const text=recording.export(3000);
 expect(text).not.toContain(user.displayName);expect(text).not.toContain('avatarUrl');expect(text).not.toContain('private-epoch');
 const header=JSON.parse(text.split('\n')[0]!);expect(header.session.moderatorIds).toHaveLength(2);for(const id of hostIds)expect(text).not.toContain(id);
 const replay=parseReplay(text),replayEngine=new AppEngine({source:'replay',serverEpoch:'play',sessions:replay.session?[replay.session]:[]});
 const player=new ReplayPlayer(replay,replayEngine);player.advanceTo(replay.durationMs);
 const end=replayEngine.snapshot().session.reservations;
 const epoch=replayEngine.snapshot().serverEpoch;await player.seekTo(1000);expect(player.elapsedMs).toBe(1000);expect(replayEngine.snapshot().serverEpoch).not.toBe(epoch);
 await player.seekTo(replay.durationMs);expect(replayEngine.snapshot().session.reservations).toEqual(end);
 expect(()=>engine.rewindReplay([])).toThrow('REPLAY_ONLY');
});
test('recording projects only replay geometry, omitting absent reservation names and complete local history',()=>{
 const channelId='912345678901234567',absentId='812345678901234567',historicalId='712345678901234567',presentId='612345678901234567';
 const seat=new SeatAllocator(newSession(channelId,'PRIVATE_SESSION'));
 seat.remember([{userId:absentId,username:'PRIVATE_ABSENT_USER',displayName:'PRIVATE_ABSENT_NAME'},
  {userId:historicalId,username:'PRIVATE_HISTORY_USER',displayName:'PRIVATE_HISTORY_NAME'}]);
 seat.reserve([absentId],'2026-11-29T00:00:00.000Z');
 const engine=new AppEngine({source:'ipc',serverEpoch:'PRIVATE_EPOCH',sessions:[seat.snapshot()]});
 const person={...demoParticipant(presentId),channelId,username:'PRIVATE_PRESENT_USER',displayName:'PRIVATE_PRESENT_NAME'};
 engine.apply({type:'snapshot',channel:{channelId,name:'PRIVATE_CHANNEL',kind:'guild-voice'},participants:[person],sourceGeneration:1,receivedAtMs:0});
 engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:0});
 const state=engine.snapshot();
 // Exercise even a caller accidentally supplying the complete persisted session.
 state.session=engine.sessions()[0]!;
 Object.assign(state.session,{futurePrivateField:'PRIVATE_FUTURE_SESSION'});
 Object.assign(state.session.reservations[0]!,{seatId:'PRIVATE_SEAT_ID',futurePrivateField:'PRIVATE_FUTURE_RESERVATION'});
 const recording=new ProviderRecording();recording.start(state);recording.stop(100);
 const text=recording.export(100),replay=parseReplay(text);
 for(const secret of [channelId,absentId,historicalId,presentId,'PRIVATE_','knownMembers','"member":'])expect(text).not.toContain(secret);
 expect(replay.session?.knownMembers).toBeUndefined();
 expect(replay.session?.reservations).toHaveLength(2);
 expect(replay.session?.reservations.every(reservation=>reservation.member===undefined&&reservation.seatId===`seat-${reservation.slotIndex}`)).toBe(true);
 const first=replay.events[0]!.event;
 expect(first.type).toBe('snapshot');
 if(first.type!=='snapshot')throw new Error('SNAPSHOT_EXPECTED');
 expect(first.participants).toHaveLength(1);
 expect(replay.session?.reservations.some(reservation=>reservation.userId===first.participants[0]!.userId)).toBe(true);
});

test('recording anonymizes hidden IDs and replay retains their initial visibility',async()=>{
 const channelId='912345678901234567',hiddenId='812345678901234567',visibleId='712345678901234567';
 const engine=new AppEngine({source:'ipc',serverEpoch:'PRIVATE_EPOCH'});
 const participants=[hiddenId,visibleId].map(userId=>({...demoParticipant(userId),channelId,
  username:`PRIVATE_USER_${userId}`,displayName:`PRIVATE_NAME_${userId}`}));
 engine.apply({type:'snapshot',channel:{channelId,name:'PRIVATE_CHANNEL',kind:'guild-voice'},participants,sourceGeneration:1,receivedAtMs:0});
 engine.apply({type:'connection',status:'ready',sourceGeneration:1,receivedAtMs:1});
 engine.setSeatVisibility(channelId,engine.snapshot().session.sessionId,hiddenId,false,engine.currentRevision,100);
 const recording=new ProviderRecording();recording.start(engine.snapshot(100));
 recording.append({type:'speaking',userId:hiddenId,state:'active',sourceGeneration:1,receivedAtMs:200},200);
 recording.stop(1000);
 const text=recording.export(1000),replay=parseReplay(text),hiddenAlias=replay.session?.hiddenUserIds?.[0];
 expect(hiddenAlias).toBeDefined();
 for(const privateValue of [channelId,hiddenId,visibleId,'PRIVATE_','knownMembers'])expect(text).not.toContain(privateValue);
 const first=replay.events[0]!.event;
 expect(first.type).toBe('snapshot');
 if(first.type!=='snapshot')throw new Error('SNAPSHOT_EXPECTED');
 expect(first.participants.some(person=>person.userId===hiddenAlias&&person.presence==='present')).toBe(true);
 const restored=new AppEngine({source:'replay',serverEpoch:'replay',sessions:[replay.session!]});
 const player=new ReplayPlayer(replay,restored);player.advanceTo(replay.durationMs);
 expect(restored.snapshot().session.hiddenUserIds).toEqual([hiddenAlias!]);
 expect(restored.snapshot().session.reservations.map(reservation=>reservation.userId)).not.toContain(hiddenAlias!);
 await player.seekTo(0);
 expect(restored.snapshot().session.hiddenUserIds).toEqual([hiddenAlias!]);
 expect(restored.snapshot().session.reservations.map(reservation=>reservation.userId)).not.toContain(hiddenAlias!);
});
