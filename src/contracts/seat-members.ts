import type {KnownSeatMember} from './domain.ts';

/** A past observation does not assert current membership or channel permission. */
export interface SeatMember extends KnownSeatMember { avatarUrl?:string }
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
export function parseSeatMemberPage(value:unknown):SeatMemberPage {
  const page=value as SeatMemberPage;
  if(!page||typeof page!=='object'||Array.isArray(page)||!id(page.channelId)||typeof page.sessionId!=='string'||!page.sessionId||page.sessionId.length>128||
    (page.source!=='history'&&page.source!=='demo')||typeof page.limited!=='boolean'||(page.nextAfter!==null&&!id(page.nextAfter))||
    !Array.isArray(page.members)||page.members.length>SEAT_MEMBER_PAGE_SIZE)throw new Error('INVALID_SEAT_MEMBER_PAGE');
  const seen=new Set<string>();
  const members=page.members.map(member=>{
    if(!member||typeof member!=='object'||Array.isArray(member)||!id(member.userId)||seen.has(member.userId)||!name(member.username)||!name(member.displayName))throw new Error('INVALID_SEAT_MEMBER_PAGE');
    seen.add(member.userId);
    // Only identity fields used by this picker cross the boundary.
    return {userId:member.userId,username:member.username,displayName:member.displayName};
  });
  if(page.nextAfter!==null&&(members.length!==SEAT_MEMBER_PAGE_SIZE||page.nextAfter!==members.at(-1)?.userId))throw new Error('INVALID_SEAT_MEMBER_PAGE');
  return {channelId:page.channelId,sessionId:page.sessionId,source:page.source,members,nextAfter:page.nextAfter,limited:page.limited};
}
