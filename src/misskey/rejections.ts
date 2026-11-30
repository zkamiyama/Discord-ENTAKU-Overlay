import {MISSKEY_REJECTION_PREVIEW_UNITS,type MisskeyRejectionEntry} from '../contracts/misskey.ts';
import {truncateGraphemes,validMisskeyId,type MisskeyCandidate,type MisskeyRetainedContent} from './moderation.ts';

export type MisskeyRejectionDetails=Omit<MisskeyRejectionEntry,'sequence'|'at'|'reason'>;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const absentOrFalse=(value:unknown)=>value===undefined||value===false;

/** The rejection reason may precede moderation (duplicate, rate limit, blocked
 * author). Check every privacy flag independently before reading any body. */
function previewAllowed(raw:Record<string,unknown>,user:Record<string,unknown>):boolean {
  if(raw.visibility!=='public'&&raw.visibility!=='home'||raw.cw!=null||
    ![raw.isHidden,raw.hidden,raw.isSensitive,raw.sensitive,user.requireSigninToViewContents,user.isSuspended].every(absentOrFalse)||
    !(raw.visibleUserIds===undefined||Array.isArray(raw.visibleUserIds)&&raw.visibleUserIds.length===0))return false;
  if(raw.channel!=null&&(!record(raw.channel)||!absentOrFalse(raw.channel.isSensitive)))return false;
  return raw.files===undefined||Array.isArray(raw.files)&&raw.files.length<=64&&raw.files.every(file=>record(file)&&absentOrFalse(file.isSensitive));
}

/** Keep raw excerpts literal so rate-limited traffic never reaches the MFM
 * parser. Cut before cleanup/segmentation to preserve the ingestion CPU bound.
 * The Dock renders these strings with textContent, with no links or media. */
function literal(input:string,limit:number,maxUnits:number) {
  const cut=input.slice(0,1024);
  const clean=cut.replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'')
    .replace(/\t/g,' ').replace(/\n{3,}/g,'\n\n').trim();
  const value=truncateGraphemes(clean,limit,maxUnits);
  return {...value,truncated:value.truncated||input.length>cut.length};
}

/** Construct only allowed strings; no raw object, CW, file or avatar survives. */
export function rawMisskeyRejection(raw:unknown,instanceUrl:string):MisskeyRejectionDetails {
  if(!record(raw))return {};
  const details:MisskeyRejectionDetails={};
  if(validMisskeyId(raw.id)){details.noteId=raw.id;details.url=`${instanceUrl}/notes/${raw.id}`;}
  if(!record(raw.user))return details;
  const user=raw.user;
  if(validMisskeyId(user.id))details.userId=user.id;
  if(typeof user.username==='string'&&/^[A-Za-z0-9_]{1,128}$/.test(user.username))details.username=user.username;
  const name=typeof user.name==='string'&&user.name?user.name:details.username;
  if(name){const value=literal(name,64,256).text;if(value)details.authorName=value;}
  if(previewAllowed(raw,user)&&typeof raw.text==='string'){
    const value=literal(raw.text,200,MISSKEY_REJECTION_PREVIEW_UNITS);
    if(value.text){details.preview=value.text;details.truncated=value.truncated;}
  }
  return details;
}

/** Already-admitted notes have full sanitized text available for policy edits
 * and queue expiry. Preserve that text's formatting without reparsing it. */
export function retainedMisskeyRejection(note:MisskeyCandidate,content:MisskeyRetainedContent):MisskeyRejectionDetails {
  const value=truncateGraphemes(content.text,200,MISSKEY_REJECTION_PREVIEW_UNITS);
  return {noteId:note.id,userId:note.userId,username:note.username,authorName:note.authorName,url:note.url,
    ...(value.text?{preview:value.text,truncated:value.truncated}:{})};
}
