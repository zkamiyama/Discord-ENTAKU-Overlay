import {expect,test} from 'bun:test';
import {DEFAULT_MISSKEY_SETTINGS,normalizeMisskeyInstance,validateMisskeySettings} from '../../src/misskey/settings.ts';

test('Misskey defaults use the selected display values; input normalization retains hashtag case',()=>{
  expect(validateMisskeySettings(DEFAULT_MISSKEY_SETTINGS)).toMatchObject({
    enabled:false,instanceUrl:'https://otomad.site',hashtag:'音朝生',localOnly:true,includeHome:false,
    maxCards:50,maxPerUser:5,lifetimeMs:0,maxCharacters:400,
  });
  const value=validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,instanceUrl:' HTTPS://OTOMAD.SITE/ ',hashtag:' #音朝生 ',blockedWords:['禁止','禁止'],blockedUsers:['user-1','user-1']});
  expect(value.instanceUrl).toBe('https://otomad.site');expect(value.hashtag).toBe('音朝生');
  expect(value.blockedWords).toEqual(['禁止']);expect(value.blockedUsers).toEqual(['user-1']);
});

test('Misskey instance rejects credentials, explicit ports, paths, local addresses and ambiguous URL spelling',()=>{
  const bad=[
    'http://otomad.site','https://user:secret@otomad.site','https://otomad.site:443','https://otomad.site:8443',
    'https://otomad.site/path','https://otomad.site/a/..','https://otomad.site?x=1','https://otomad.site#tag',
    'https://127.0.0.1','https://10.1.2.3','https://192.168.0.1','https://[::1]','https://2130706433',
    'https://0x7f000001','https://localhost','https://x.localhost','https://x.local','https://x.internal',
    'https://home.arpa','https://x.home.arpa','https://example.test','https://otomad.site.','https://-bad.example',
    'https://otomad.site\\@127.0.0.1','https://%6ftomad.site',
  ];
  for(const url of bad)expect(()=>normalizeMisskeyInstance(url)).toThrow('MISSKEY_SETTINGS_INVALID');
  expect(normalizeMisskeyInstance('https://misskey.example.com')).toBe('https://misskey.example.com');
});

test('Misskey settings reject missing fields, unknown keys, wrong types, and invalid numeric domains',()=>{
  for(const patch of [
    {enabled:1},{localOnly:'true'},{includeHome:undefined},{extra:true},{maxCards:0},{maxCards:-1},
    {maxPerUser:0},{maxPerUser:1.5},{lifetimeMs:-1},{lifetimeMs:1.5},{maxCharacters:0},{maxCharacters:1.5},
    {maxCards:Number.MAX_SAFE_INTEGER+1},{maxPerUser:Infinity},{maxCharacters:NaN},{lifetimeMs:Number.MAX_SAFE_INTEGER+1},
    {maxCards:1.5},{maxCards:NaN},{hashtag:''},{hashtag:'two tags'},{hashtag:'x\u200by'},{hashtag:'a'.repeat(129)},
    {blockedWords:['']},{blockedWords:['a'.repeat(65)]},{blockedWords:Array(129).fill('x')},{blockedWords:['x\ny']},
    {blockedUsers:['@someone']},{blockedUsers:Array(257).fill('1')},{blockedUsers:['a'.repeat(129)]},
  ])expect(()=>validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,...patch})).toThrow('MISSKEY_SETTINGS_INVALID');
  for(const value of [null,[],{},false])expect(()=>validateMisskeySettings(value)).toThrow('MISSKEY_SETTINGS_INVALID');
});

test('validated lists are independent from caller mutations',()=>{
  const input={...DEFAULT_MISSKEY_SETTINGS,blockedWords:['禁止'],blockedUsers:['user1']};
  const output=validateMisskeySettings(input);input.blockedWords.push('あとから');input.blockedUsers.length=0;
  expect(output.blockedWords).toEqual(['禁止']);expect(output.blockedUsers).toEqual(['user1']);
});

test('all nonnegative millisecond durations are accepted independently of slider bounds',()=>{
  for(const lifetimeMs of [0,1,1000,4999,5000,45000,120000,120001,3600000,Number.MAX_SAFE_INTEGER])
    expect(validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,lifetimeMs}).lifetimeMs).toBe(lifetimeMs);
  for(const lifetimeMs of [-1,0.5,NaN,Infinity,null,'0',Number.MAX_SAFE_INTEGER+1])
    expect(()=>validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,lifetimeMs})).toThrow('MISSKEY_SETTINGS_INVALID');
});

test('saved numeric values can exceed slider bounds or use positive text limits below the slider range',()=>{
  for(const values of [
    {maxCards:100,maxPerUser:10,maxCharacters:4000},
    {maxCards:1,maxPerUser:1,maxCharacters:1},
    {maxCards:Number.MAX_SAFE_INTEGER,maxPerUser:Number.MAX_SAFE_INTEGER,maxCharacters:Number.MAX_SAFE_INTEGER},
  ])expect(validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,...values})).toMatchObject(values);
  // Updating defaults never rewrites settings the operator already saved.
  expect(validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,maxPerUser:1,maxCharacters:180}))
    .toMatchObject({maxPerUser:1,maxCharacters:180});
});
test('Japanese default and explicitly saved old hashtag remain independent',()=>{
 expect(DEFAULT_MISSKEY_SETTINGS.hashtag).toBe('音朝生');
 expect(validateMisskeySettings({...DEFAULT_MISSKEY_SETTINGS,hashtag:'＃NicoMiss'}).hashtag).toBe('NicoMiss');
});
