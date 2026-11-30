import {validMisskeyAvatarKey} from './misskey-avatar.ts';
/** Public social notes have an independent lifetime from voice state and recordings. */
export const DEFAULT_MISSKEY_HASHTAG = '音朝生';
/** Minimum rotating slot pool, not an upper bound for saved display counts. */
export const MISSKEY_CARD_LIMIT = 30;
export const MISSKEY_QUEUE_LIMIT = 60;
/** Maximum expansion of a valid, moderated input note; not a display setting. */
export const MISSKEY_MAX_TEXT_UNITS = 17_024;
/** Dock-only, in-memory moderation history; never part of MisskeyState. */
export const MISSKEY_REJECTION_LOG_LIMIT = 100;
export const MISSKEY_REJECTION_PREVIEW_UNITS = 800;
export interface MisskeySettings {
  enabled:boolean;
  instanceUrl:string;
  hashtag:string;
  localOnly:boolean;
  includeHome:boolean;
  maxCards:number;
  maxPerUser:number;
  /** Zero retains cards until replaced or explicitly removed. */
  lifetimeMs:number;
  maxCharacters:number;
  blockedWords:string[];
  blockedUsers:string[];
}
export type MisskeyStatus='disabled'|'connecting'|'live'|'reconnecting'|'error';
export type MisskeyRejectReason='invalid'|'not-public'|'remote'|'wrong-tag'|'sensitive'|'empty'|'blocked-word'|'blocked-user'|'repetition'|'duplicate'|'user-limit'|'queue-full'|'too-old'|'rate-limit';
export interface MisskeyRejectionEntry {
  sequence:number;at:number;reason:MisskeyRejectReason;
  noteId?:string;userId?:string;username?:string;authorName?:string;url?:string;
  /** Plain text only. Omitted for private, sensitive or unrecognizable input. */
  preview?:string;truncated?:boolean;
}
export interface MisskeyRejectionLog {
  revision:number;instanceUrl:string;hashtag:string;entries:MisskeyRejectionEntry[];
}
export interface MisskeyCard {
  id:string;userId:string;username:string;authorName:string;text:string;url:string;
  avatarKey?:string;
  /** null is an explicit indefinite lifetime, never a non-finite timestamp. */
  createdAt:string;shownAt:number;expiresAt:number|null;slot:number;truncated:boolean;
}
export interface MisskeyState {
  revision:number;status:MisskeyStatus;errorCode:string|null;
  instanceUrl:string;hashtag:string;localOnly:boolean;includeHome:boolean;
  /** Oldest first; history is prepended and newly displayed live notes append.
   * This stable order also defines visual recency when timestamps are tied. */
  cards:MisskeyCard[];queued:number;received:number;accepted:number;
  rejected:Partial<Record<MisskeyRejectReason,number>>;
  reconnects:number;lastEventAt:number|null;retryAt:number|null;
  recoveryTruncated:boolean;paused:boolean;
}
export function emptyMisskeyState():MisskeyState {
  return {revision:0,status:'disabled',errorCode:null,instanceUrl:'https://otomad.site',hashtag:DEFAULT_MISSKEY_HASHTAG,localOnly:true,includeHome:false,cards:[],queued:0,received:0,accepted:0,rejected:{},reconnects:0,lastEventAt:null,retryAt:null,recoveryTruncated:false,paused:false};
}
const reasons=new Set<MisskeyRejectReason>(['invalid','not-public','remote','wrong-tag','sensitive','empty','blocked-word','blocked-user','repetition','duplicate','user-limit','queue-full','too-old','rate-limit']);
const integer=(v:unknown,max=Number.MAX_SAFE_INTEGER):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const short=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length<=max;
export function parseMisskeyRejectionLog(value:unknown):MisskeyRejectionLog|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as MisskeyRejectionLog;
  if(Object.keys(v).some(key=>!['revision','instanceUrl','hashtag','entries'].includes(key))||
    !integer(v.revision)||!short(v.instanceUrl,255)||!short(v.hashtag,128)||!v.hashtag||
    !Array.isArray(v.entries)||v.entries.length>MISSKEY_REJECTION_LOG_LIMIT)return null;
  let origin:string;
  try{const u=new URL(v.instanceUrl);if(u.protocol!=='https:'||u.origin!==v.instanceUrl||u.username||u.password)return null;origin=u.origin;}catch{return null;}
  const id=(v:unknown)=>short(v,128)&&/^[A-Za-z0-9_-]+$/.test(v);
  let previous=Number.POSITIVE_INFINITY;
  for(const entry of v.entries){
    if(!entry||typeof entry!=='object'||Array.isArray(entry)||
      Object.keys(entry).some(key=>!['sequence','at','reason','noteId','userId','username','authorName','url','preview','truncated'].includes(key))||
      !integer(entry.sequence)||entry.sequence<1||entry.sequence>v.revision||entry.sequence>=previous||!integer(entry.at)||!reasons.has(entry.reason)||
      !(entry.noteId===undefined||id(entry.noteId))||!(entry.userId===undefined||id(entry.userId))||
      !(entry.username===undefined||short(entry.username,128)&&/^[A-Za-z0-9_]+$/.test(entry.username))||
      !(entry.authorName===undefined||short(entry.authorName,256))||
      !(entry.url===undefined||entry.noteId!==undefined&&entry.url===`${origin}/notes/${entry.noteId}`)||
      !(entry.preview===undefined?entry.truncated===undefined:short(entry.preview,MISSKEY_REJECTION_PREVIEW_UNITS)&&typeof entry.truncated==='boolean'))return null;
    previous=entry.sequence;
  }
  return v;
}
export function parseMisskeyState(value:unknown):MisskeyState|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as MisskeyState;
  if(!integer(v.revision)||!['disabled','connecting','live','reconnecting','error'].includes(v.status)||
    !(v.errorCode===null||short(v.errorCode,96))||!short(v.instanceUrl,255)||!short(v.hashtag,128)||typeof v.localOnly!=='boolean'||typeof v.includeHome!=='boolean'||
    !Array.isArray(v.cards)||!integer(v.queued,MISSKEY_QUEUE_LIMIT)||
    !integer(v.received)||!integer(v.accepted)||!integer(v.reconnects)||!(v.lastEventAt===null||integer(v.lastEventAt))||
    !(v.retryAt===null||integer(v.retryAt))||typeof v.recoveryTruncated!=='boolean'||typeof v.paused!=='boolean'||
    !v.rejected||typeof v.rejected!=='object'||Array.isArray(v.rejected)||
    Object.entries(v.rejected).some(([key,n])=>!reasons.has(key as MisskeyRejectReason)||!integer(n)))return null;
  let origin:string;
  try{const u=new URL(v.instanceUrl);if(u.protocol!=='https:'||u.origin!==v.instanceUrl||u.username||u.password)return null;origin=u.origin;}catch{return null;}
  const ids=new Set<string>(),slots=new Set<number>();
  for(const card of v.cards){
    if(!card||typeof card!=='object'||!short(card.id,128)||!card.id||!/^[A-Za-z0-9_-]+$/.test(card.id)||
      !(card.avatarKey===undefined||validMisskeyAvatarKey(card.avatarKey))||!short(card.userId,128)||!card.userId||!short(card.username,128)||!short(card.authorName,256)||!short(card.text,MISSKEY_MAX_TEXT_UNITS)||
      !short(card.createdAt,40)||!Number.isFinite(Date.parse(card.createdAt))||
      !integer(card.shownAt)||!(card.expiresAt===null||(integer(card.expiresAt)&&card.expiresAt>card.shownAt))||
      !integer(card.slot)||typeof card.truncated!=='boolean'||
      card.url!==`${origin}/notes/${card.id}`||ids.has(card.id)||slots.has(card.slot))return null;
    ids.add(card.id);slots.add(card.slot);
  }
  return v;
}
