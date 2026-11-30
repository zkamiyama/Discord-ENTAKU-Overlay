import {expect,test} from 'bun:test';
import {MISSKEY_REJECTION_LOG_LIMIT,MISSKEY_REJECTION_PREVIEW_UNITS,parseMisskeyRejectionLog,type MisskeyRejectReason,type MisskeySettings} from '../../src/contracts/misskey.ts';
import {MisskeyFeed} from '../../src/misskey/feed.ts';
import {rawMisskeyRejection} from '../../src/misskey/rejections.ts';
import {DEFAULT_MISSKEY_SETTINGS} from '../../src/misskey/settings.ts';

function fixture(patch:Partial<MisskeySettings>={}){
 let now=1_800_000_000_000;
 const settings={...DEFAULT_MISSKEY_SETTINGS,enabled:true,...patch},feed=new MisskeyFeed(settings,()=>now);
 const note=(id:string,userId='author'+id,text=`場面${id}の感想です #音朝生`)=>({id,user:{id:userId,username:'guest',name:'投稿者'+id,host:null},visibility:'public',text,cw:null,files:[],createdAt:new Date(now).toISOString()});
 return {feed,settings,note,get now(){return now;},advance(ms:number){now+=ms;feed.tick();}};
}

test('each moderation rejection reaches the independent audit with its existing reason and safe identity',()=>{
 const f=fixture({blockedWords:['excluded'],blockedUsers:['blocked']});
 const cases:Array<[MisskeyRejectReason,unknown]>=[
  ['invalid',null],
  ['not-public',{...f.note('private'),visibility:'followers'}],
  ['remote',{...f.note('remote'),user:{...f.note('remote').user,host:'another.example'}}],
  ['wrong-tag',f.note('tag','tag-author','別のタグ #Other')],
  ['sensitive',{...f.note('cw'),cw:'内容の注意'}],
  ['empty',{...f.note('empty'),text:null}],
  ['blocked-word',f.note('word','word-author','excluded が含まれる投稿 #音朝生')],
  ['blocked-user',f.note('user','blocked')],
  ['repetition',f.note('repeat','repeat-author','つぎの演目楽しみ！'.repeat(6)+' #音朝生')],
  ['too-old',{...f.note('old'),createdAt:new Date(f.now-120_001).toISOString()}],
 ];
 for(const [reason,raw] of cases){
  expect(f.feed.ingest(raw,'recovery')).toBe(false);
  expect(f.feed.rejections().entries[0]).toMatchObject({reason,at:f.now});
  expect(f.feed.snapshot().rejected[reason]).toBe(1);
 }
 const log=f.feed.rejections();expect(log.entries).toHaveLength(cases.length);
 expect(log.entries.find(entry=>entry.noteId==='word')).toMatchObject({
  userId:'word-author',username:'guest',authorName:'投稿者word',url:'https://otomad.site/notes/word',preview:'excluded が含まれる投稿 #音朝生',truncated:false,
 });
 expect(log.entries.find(entry=>entry.noteId==='repeat')?.preview).toContain('つぎの演目楽しみ');
 expect(parseMisskeyRejectionLog(JSON.parse(JSON.stringify(log)))).toEqual(log);
 expect(f.feed.snapshot().cards).toEqual([]);expect(JSON.stringify(f.feed.snapshot())).not.toContain('excluded が含まれる投稿');
});

test('duplicate, cooldown and queue limits audit rejected notes while author rotation audits only old pending content',()=>{
 const f=fixture({maxCards:1,maxPerUser:2,lifetimeMs:1_000_000});
 f.feed.ingest(f.note('first','same'));
 f.feed.ingest(f.note('cooldown','same'));f.advance(10_000);
 f.feed.ingest(f.note('queued','same'));f.advance(10_000);
 f.feed.ingest(f.note('queued-newer','same'));f.advance(10_000);
 expect(f.feed.ingest(f.note('newest','same'))).toBe(true);
 f.feed.ingest(f.note('first','different'));f.feed.ingest(f.note('body-copy','different',f.note('first','same').text));
 for(let index=0;index<58;index++)expect(f.feed.ingest(f.note('queue'+index),'recovery')).toBe(true);
 expect(f.feed.snapshot().queued).toBe(60);
 expect(f.feed.ingest(f.note('overflow'),'recovery')).toBe(false);
 const reasons=new Map(f.feed.rejections().entries.map(entry=>[entry.noteId,entry.reason]));
 expect(reasons.get('cooldown')).toBe('rate-limit');expect(reasons.get('queued')).toBe('user-limit');
 expect(reasons.has('newest')).toBe(false);expect(f.feed.snapshot().rejected['user-limit']).toBeUndefined();
 expect(reasons.get('first')).toBe('duplicate');expect(reasons.get('body-copy')).toBe('duplicate');expect(reasons.get('overflow')).toBe('queue-full');
 const g=fixture();for(let index=0;index<40;index++)g.feed.ingest(null);
 g.feed.ingest(g.note('burst'));
 expect(g.feed.rejections().entries[0]).toMatchObject({noteId:'burst',reason:'rate-limit',preview:g.note('burst').text});
});

test('privacy masking is independent of earlier rejection branches and malformed privacy fields fail closed',()=>{
 const f=fixture({blockedUsers:['blocked']}),secret='PRIVATE_BODY_MARKER',cw='PRIVATE_CW_MARKER';
 const base={...f.note('masked','blocked',secret+' #音朝生'),url:'javascript:RAW_URL_SECRET',uri:'https://untrusted.example/RAW_URI_SECRET'};
 const patches:Record<string,unknown>[]=[
  {visibility:'followers'},{visibility:'specified'},{visibility:undefined},{isHidden:true},{hidden:true},
  {visibleUserIds:['viewer']},{visibleUserIds:null},{cw},{cw:''},{isSensitive:true},{sensitive:true},
  {isHidden:'false'},{sensitive:0},{channel:{isSensitive:true}},{channel:{isSensitive:'false'}},{channel:'invalid'},
  {files:[{isSensitive:true,url:'https://untrusted.example/ATTACHMENT_SECRET'}]},
  {files:[{isSensitive:'false'}]},{files:[null]},{files:null},{files:Array(65).fill({})},
  {user:{...base.user,requireSigninToViewContents:true}},{user:{...base.user,requireSigninToViewContents:null}},
  {user:{...base.user,isSuspended:true}},
 ];
 for(const [index,patch] of patches.entries()){
  expect(f.feed.ingest({...base,id:'mask'+index,...patch},'recovery')).toBe(false);
  expect(f.feed.rejections().entries[0]?.preview).toBeUndefined();
 }
 const duplicate=fixture();duplicate.feed.ingest(duplicate.note('same'));
 duplicate.feed.ingest({...duplicate.note('same','other',secret),visibility:'followers'});
 expect(duplicate.feed.rejections().entries[0]).toMatchObject({reason:'duplicate',noteId:'same'});
 duplicate.feed.ingest({...duplicate.note('same','other',secret),cw});
 const remote=fixture();remote.feed.ingest({...remote.note('remote','remote-author',secret),user:{...base.user,id:'remote-author',host:'elsewhere.example'},isSensitive:true});
 expect(remote.feed.rejections().entries[0]?.reason).toBe('remote');
 const burst=fixture();for(let index=0;index<40;index++)burst.feed.ingest(null);
 burst.feed.ingest({...burst.note('limited','limited-author',secret),cw});
 expect(burst.feed.rejections().entries[0]?.reason).toBe('rate-limit');
 for(const feed of [f.feed,duplicate.feed,remote.feed,burst.feed]){
  const json=JSON.stringify(feed.rejections());
  for(const hidden of [secret,cw,'RAW_URL_SECRET','RAW_URI_SECRET','ATTACHMENT_SECRET'])expect(json).not.toContain(hidden);
  expect(parseMisskeyRejectionLog(JSON.parse(json))).not.toBeNull();
 }
});

test('bounded literal previews strip controls, preserve emoji and cannot retain raw URLs or malformed objects',()=>{
 const f=fixture({blockedWords:['excluded']}),emoji='👨‍👩‍👦‍👦';
 const raw={...f.note('safe','safe-author',`excluded\u0000\u202e ${emoji} <img src=x onerror=alert(1)> $[spin **literal**] `+'あ'.repeat(1200)),
  url:'javascript:RAW_URL_SECRET',uri:'https://untrusted.example/RAW_URI_SECRET',extra:{secret:'RAW_OBJECT_SECRET'},
  user:{id:'safe-author',username:'guest',name:'名前\u202e'+'長'.repeat(200),avatarUrl:'https://untrusted.example/AVATAR_SECRET'},files:[{url:'https://untrusted.example/FILE_SECRET'}]};
 for(let index=0;index<125;index++){f.feed.ingest({...raw,id:'note'+index},'recovery');f.advance(1);}
 const log=f.feed.rejections();expect(log.entries).toHaveLength(MISSKEY_REJECTION_LOG_LIMIT);
 expect(log.entries[0]?.noteId).toBe('note124');expect(log.entries.at(-1)?.noteId).toBe('note25');
 const entry=log.entries[0]!;expect(entry.preview).toContain(emoji);expect(entry.preview).toContain('<img');expect(entry.preview).toContain('$[spin');
 expect(entry.preview).not.toMatch(/[\u0000\u202e]/u);expect(entry.authorName).not.toContain('\u202e');
 expect(entry.preview!.length).toBeLessThanOrEqual(MISSKEY_REJECTION_PREVIEW_UNITS);
 expect([...new Intl.Segmenter('ja',{granularity:'grapheme'}).segment(entry.preview!)]).toHaveLength(200);
 expect(entry.authorName!.length).toBeLessThanOrEqual(256);expect(entry.truncated).toBe(true);
 for(const marker of ['RAW_URL_SECRET','RAW_URI_SECRET','RAW_OBJECT_SECRET','AVATAR_SECRET','FILE_SECRET'])expect(JSON.stringify(log)).not.toContain(marker);
 entry.preview='mutated';log.entries.length=0;expect(f.feed.rejections().entries).toHaveLength(100);expect(f.feed.rejections().entries[0]?.preview).not.toBe('mutated');

 for(const invalid of [null,[],false,{text:{secret:'object'}},{...raw,id:'../../bad'},{...raw,text:'x'.repeat(16001)},{...raw,text:'$['.repeat(10_000)}]){
  expect(()=>f.feed.ingest(invalid,'recovery')).not.toThrow();
  expect(parseMisskeyRejectionLog(f.feed.rejections())).not.toBeNull();
 }
 expect(rawMisskeyRejection({...raw,id:'../../bad'},f.settings.instanceUrl).url).toBeUndefined();
});

test('queue expiry and initial-history skips are audited without changing historical counter semantics',()=>{
 const f=fixture({maxCards:1,lifetimeMs:1_000_000});
 f.feed.ingest(f.note('visible'));f.feed.ingest(f.note('expired'));f.advance(120_001);
 expect(f.feed.rejections().entries[0]).toMatchObject({noteId:'expired',reason:'too-old',preview:f.note('expired').text});
 expect(f.feed.snapshot().rejected['too-old']).toBe(1);expect(f.feed.snapshot().cards[0]?.id).toBe('visible');
 const g=fixture({maxCards:8,maxPerUser:1,blockedWords:['excluded']});g.feed.ingest(g.note('live','author'));
 g.feed.seedLatest([g.note('filtered','other','excluded #音朝生'),g.note('live','author'),g.note('author-limit','author')],g.feed.historyGeneration);
 expect(new Map(g.feed.rejections().entries.map(entry=>[entry.noteId,entry.reason]))).toEqual(new Map([
  ['author-limit','user-limit'],['live','duplicate'],['filtered','blocked-word'],
 ]));
 expect(g.feed.snapshot().rejected).toEqual({'blocked-word':1});
 const old=g.note('before-resume'),audit=g.feed.rejections();g.feed.setPaused(true);g.advance(1);g.feed.setPaused(false);
 g.feed.seedLatest([old],g.feed.historyGeneration);
 expect(g.feed.snapshot().cards.map(card=>card.id)).toEqual(['before-resume']);
 expect(g.feed.rejections()).toEqual(audit);
 expect(g.feed.snapshot().rejected).toEqual({'blocked-word':1});
});

test('policy saves audit removed cards and queued notes while display changes keep history and counters intact',()=>{
 const f=fixture({localOnly:false,includeHome:true,maxCharacters:8});
 const word=f.note('word','word-author','先頭の短いプレビューより後ろにある excluded #音朝生');
 f.feed.ingest(word);
 f.feed.seedLatest([{...f.note('home'),visibility:'home'},{...f.note('remote'),user:{...f.note('remote').user,host:'another.example'}}],f.feed.historyGeneration);
 f.feed.ingest(f.note('queued','queued-author','待機している excluded #音朝生'));
 expect(f.feed.snapshot().queued).toBe(1);
 const revision=f.feed.snapshot().revision,published:number[]=[];f.feed.observe(state=>published.push(state.revision));
 f.feed.configure({...f.settings,localOnly:true,includeHome:false,blockedWords:['excluded']});
 const entries=f.feed.rejections().entries;
 expect(Object.fromEntries(entries.map(entry=>[entry.noteId,entry.reason]))).toEqual({queued:'blocked-word',home:'not-public',remote:'remote',word:'blocked-word'});
 expect(entries.find(entry=>entry.noteId==='word')?.preview).toBe(word.text);
 expect(f.feed.snapshot().rejected).toEqual({});expect(f.feed.snapshot().cards).toEqual([]);expect(f.feed.snapshot().queued).toBe(0);
 expect(published.at(-1)).toBeGreaterThan(revision);
 const log=f.feed.rejections();f.feed.configure({...f.feed.settings,maxCharacters:1200});expect(f.feed.rejections()).toEqual(log);
});

test('audit survives on-air controls and disabling, but source switches and disposal clear it',()=>{
 const f=fixture({blockedWords:['excluded']});f.feed.ingest(f.note('rejected','author','excluded #音朝生'));
 const log=f.feed.rejections(),counts=f.feed.snapshot().rejected;
 f.feed.clear();f.feed.setPaused(true);f.feed.setConnection('reconnecting');f.feed.setPaused(false);
 f.feed.configure({...f.settings,enabled:false});f.feed.configure(f.settings);
 expect(f.feed.rejections()).toEqual(log);expect(f.feed.snapshot().rejected).toEqual(counts);
 f.feed.configure({...f.settings,hashtag:'Next'});
 expect(f.feed.rejections()).toMatchObject({instanceUrl:f.settings.instanceUrl,hashtag:'Next',entries:[]});
 expect(f.feed.rejections().revision).toBeGreaterThan(log.revision);
 f.feed.ingest({...f.note('next','next-author','excluded #Next')});
 f.feed.configure({...f.feed.settings,instanceUrl:'https://new.example'});expect(f.feed.rejections().entries).toEqual([]);
 f.feed.ingest({...f.note('last','last-author','excluded #Next')});expect(f.feed.rejections().entries).toHaveLength(1);
 f.feed.dispose();expect(f.feed.rejections().entries).toEqual([]);
 expect(new MisskeyFeed(f.settings).rejections()).toMatchObject({revision:0,entries:[]});
});

test('the Dock rejection contract rejects unsafe links, unbounded data and malformed entry metadata',()=>{
 const f=fixture();f.feed.ingest({...f.note('home'),visibility:'home'});const good=f.feed.rejections(),entry=good.entries[0]!;
 expect(parseMisskeyRejectionLog(good)).toEqual(good);
 for(const bad of [
  {...good,raw:{secret:true}},{...good,revision:-1},{...good,instanceUrl:'http://otomad.site'},
  {...good,entries:Array(101).fill(entry)},{...good,entries:[entry,entry]},
  ...[{sequence:0},{sequence:good.revision+1},{at:Infinity},{reason:'unknown'},{noteId:'../escape'},
   {url:'javascript:alert(1)'},{url:'https://other.example/notes/home'},{username:'<img>'},
   {authorName:'x'.repeat(257)},{preview:'x'.repeat(801)},{preview:undefined,truncated:true},{raw:{secret:true}}]
   .map(change=>({...good,entries:[{...entry,...change}]})),
 ])expect(parseMisskeyRejectionLog(bad)).toBeNull();
 expect(parseMisskeyRejectionLog({...good,entries:[{sequence:entry.sequence,at:entry.at,reason:'invalid'}]})).not.toBeNull();
});
