import {expect,test} from 'bun:test';
import {parseCommand} from '../../src/contracts/commands.ts';
import {parseSeatUserId,parseSeatMemberLookup,parseSeatMemberPage,parseSeatLabel,validSeatAvatarUrl} from '../../src/contracts/seat-members.ts';
import {AppEngine} from '../../src/domain/engine.ts';
import {capturePreset,seatingSession} from '../../src/presets/schema.ts';
import {ProviderRecording} from '../../src/diagnostics/recording.ts';
import {demoEvents} from '../../src/replay/demo.ts';

const userId='1234567890123456789';
const avatarUrl=`https://cdn.discordapp.com/avatars/${userId}/a_abcdef.png?size=256`;
test('ID paste forms retain the exact snowflake and reject ambiguous or overflowing values',()=>{
 for(const value of [userId,` ${userId} `,`<@${userId}>`,`<@!${userId}>`,`https://discord.com/users/${userId}`,`https://discord.com/users/${userId}/`])expect(parseSeatUserId(value)).toBe(userId);
 expect(parseSeatUserId('18446744073709551615')).toBe('18446744073709551615');
 for(const value of [Number(userId),'0','00123','18446744073709551616','123.0','1e18','-123','１２３',`https://discord.com.evil.example/users/${userId}`,`https://discord.com/users/${userId}?redirect=x`,'<@&123>'])expect(()=>parseSeatUserId(value)).toThrow('INVALID_DISCORD_USER_ID');
 const command={type:'seat-reserve-id',channelId:'200',sessionId:'s',requestId:'id',expectedRevision:0,userId};
 expect(parseCommand(command)).toMatchObject({userId});
 for(const value of [`<@${userId}>`,Number(userId),` ${userId}`])expect(()=>parseCommand({...command,userId:value})).toThrow('INVALID_COMMAND');
});

test('lookup validates the exact account and only its observed static CDN avatar',()=>{
 const member={userId,username:'guest',displayName:'出演者',avatarUrl};
 const lookup={channelId:'200',sessionId:'s',source:'history',userId,member,reserved:false};
 expect(parseSeatMemberLookup(lookup).member).toEqual(member);
 expect(parseSeatMemberLookup({...lookup,member:null}).member).toBeNull();
 expect(validSeatAvatarUrl(avatarUrl,userId)).toBe(true);
 for(const url of [avatarUrl.replace(userId,'999'),avatarUrl.replace('cdn.discordapp.com','example.org'),avatarUrl.replace('.png','.gif'),avatarUrl+'&x=1','javascript:alert(1)']){
  expect(validSeatAvatarUrl(url,userId)).toBe(false);
  expect(()=>parseSeatMemberLookup({...lookup,member:{...member,avatarUrl:url}})).toThrow('INVALID_SEAT_MEMBER_LOOKUP');
 }
 expect(()=>parseSeatMemberLookup({...lookup,member:{...member,userId:'999'}})).toThrow('INVALID_SEAT_MEMBER_LOOKUP');
 const page={channelId:'200',sessionId:'s',source:'history',members:[member],nextAfter:null,limited:false};
 expect(parseSeatMemberPage(page).members).toEqual([member]);
});

test('local labels survive preset round trips without becoming Discord identities or diagnostic metadata',()=>{
 const engine=new AppEngine({source:'demo',serverEpoch:'test'});for(const event of demoEvents())engine.apply(event);
 const state=engine.snapshot();
 engine.reserveMemberId(state.session.channelId,state.session.sessionId,userId,'  初参加ゲスト  ',engine.currentRevision,3000);
 const preset=capturePreset(engine.snapshot(),'system');
 const restored=seatingSession(preset.seating,'200','restored');
 expect(restored.reservations.find(r=>r.userId===userId)).toMatchObject({label:'初参加ゲスト'});
 expect(restored.reservations.find(r=>r.userId===userId)?.member).toBeUndefined();
 expect(restored.knownMembers).toBeUndefined();
 const recording=new ProviderRecording();recording.start(engine.snapshot());recording.stop(3001);
 const text=recording.export(3001);expect(text).not.toContain(userId);expect(text).not.toContain('初参加ゲスト');
 expect(parseSeatLabel('  ')).toBeUndefined();
 for(const label of ['x'.repeat(129),'line\nbreak','tab\tname',123])expect(()=>parseSeatLabel(label)).toThrow('INVALID_SEAT_LABEL');
});
