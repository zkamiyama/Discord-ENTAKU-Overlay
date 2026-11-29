import type {KnownSeatMember,SeatMemberIdentity} from './domain.ts';

/** A past observation does not assert current membership or channel permission. */
export type SeatMember = KnownSeatMember;
/** Null means not observed locally; it does not assert whether the account exists. */
export interface SeatMemberLookup {
  channelId:string;sessionId:string;source:'history'|'demo';
  userId:string;member:SeatMember|null;reserved:boolean;
}
export interface SeatMemberPage {
  channelId:string;
  sessionId:string;
  source:'history'|'demo';
  members:SeatMember[];
  nextAfter:string|null;
  /** The bounded local history is full; older unreserved entries may be absent. */
  limited:boolean;
}
export const MAX_KNOWN_SEAT_MEMBERS=512;
export const MAX_SEAT_MEMBER_NAME=128;
export const SEAT_MEMBER_PAGE_SIZE=100;
const id=(value:unknown):value is string=>typeof value==='string'&&/^\d{1,20}$/.test(value);
const name=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=MAX_SEAT_MEMBER_NAME;
/** Keep snowflakes as strings, including values beyond Number.MAX_SAFE_INTEGER. */
export function parseSeatUserId(value:unknown):string {
  if(typeof value!=='string'||value.length>128)throw new Error('INVALID_DISCORD_USER_ID');
  const text=value.trim();
  const candidate=/^<@!?(\d+)>$/.exec(text)?.[1]??/^https:\/\/discord\.com\/users\/(\d+)\/?$/.exec(text)?.[1]??text;
  if(!/^[1-9]\d{0,19}$/.test(candidate)||BigInt(candidate)>18446744073709551615n)throw new Error('INVALID_DISCORD_USER_ID');
  return candidate;
}
export function parseSeatLabel(value:unknown):string|undefined {
  if(value===undefined)return undefined;
  if(typeof value!=='string'||value.length>MAX_SEAT_MEMBER_NAME||/[\x00-\x1f\x7f]/.test(value))throw new Error('INVALID_SEAT_LABEL');
  return value.trim()||undefined;
}
/** Only an observed avatar for this exact account can become a cached identity. */
export function validSeatAvatarUrl(value:unknown,userId:string):value is string {
  return typeof value==='string'&&/^https:\/\/cdn\.discordapp\.com\/avatars\/(\d{1,20})\/[a-zA-Z0-9_]{1,128}\.png\?size=256$/.exec(value)?.[1]===userId;
}
export function parseSeatMemberIdentity(value:unknown,userId:string):SeatMemberIdentity {
  const member=value as SeatMemberIdentity;
  if(!member||typeof member!=='object'||Array.isArray(member)||!name(member.username)||!name(member.displayName)||
    (member.avatarUrl!==undefined&&!validSeatAvatarUrl(member.avatarUrl,userId)))throw new Error('INVALID_SEAT_MEMBER_IDENTITY');
  return {username:member.username,displayName:member.displayName,...(member.avatarUrl?{avatarUrl:member.avatarUrl}:{})};
}
export function parseSeatMemberLookup(value:unknown):SeatMemberLookup {
  const result=value as SeatMemberLookup;
  if(!result||typeof result!=='object'||Array.isArray(result)||!id(result.channelId)||typeof result.sessionId!=='string'||!result.sessionId||result.sessionId.length>128||
    (result.source!=='history'&&result.source!=='demo')||typeof result.reserved!=='boolean')throw new Error('INVALID_SEAT_MEMBER_LOOKUP');
  try{
    if(parseSeatUserId(result.userId)!==result.userId)throw new Error('INVALID_SEAT_MEMBER_LOOKUP');
    const member=result.member===null?null:{userId:result.userId,...parseSeatMemberIdentity(result.member,result.userId)};
    if(result.member!==null&&result.member.userId!==result.userId)throw new Error('INVALID_SEAT_MEMBER_LOOKUP');
    return {channelId:result.channelId,sessionId:result.sessionId,source:result.source,userId:result.userId,member,reserved:result.reserved};
  }catch{throw new Error('INVALID_SEAT_MEMBER_LOOKUP');}
}
export function parseSeatMemberPage(value:unknown):SeatMemberPage {
  const page=value as SeatMemberPage;
  if(!page||typeof page!=='object'||Array.isArray(page)||!id(page.channelId)||typeof page.sessionId!=='string'||!page.sessionId||page.sessionId.length>128||
    (page.source!=='history'&&page.source!=='demo')||typeof page.limited!=='boolean'||(page.nextAfter!==null&&!id(page.nextAfter))||
    !Array.isArray(page.members)||page.members.length>SEAT_MEMBER_PAGE_SIZE)throw new Error('INVALID_SEAT_MEMBER_PAGE');
  const seen=new Set<string>();
  const members=page.members.map(member=>{
    if(!member||typeof member!=='object'||Array.isArray(member)||!id(member.userId)||seen.has(member.userId)||!name(member.username)||!name(member.displayName))throw new Error('INVALID_SEAT_MEMBER_PAGE');
    seen.add(member.userId);
    // Only observed identity fields used by this picker cross the boundary.
    try{return {userId:member.userId,...parseSeatMemberIdentity(member,member.userId)};}
    catch{throw new Error('INVALID_SEAT_MEMBER_PAGE');}
  });
  if(page.nextAfter!==null&&(members.length!==SEAT_MEMBER_PAGE_SIZE||page.nextAfter!==members.at(-1)?.userId))throw new Error('INVALID_SEAT_MEMBER_PAGE');
  return {channelId:page.channelId,sessionId:page.sessionId,source:page.source,members,nextAfter:page.nextAfter,limited:page.limited};
}
