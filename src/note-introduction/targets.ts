export interface NoteTarget {id:string;url:string;instanceUrl:string}
/** Extract syntactically valid note URLs; no network I/O or implicit trust. */
export function noteTargets(content:string):NoteTarget[] {
  if(typeof content!=='string'||content.length>4000)return [];
  const found:NoteTarget[]=[];
  for(const match of content.matchAll(/https:\/\/[^\s<>"'`]+/giu)){
    const raw=match[0].replace(/[.,!?;:、。！，？；：)\]}>）］｝」』】〉》|]+$/gu,'');
    // URL normalisation must not turn userinfo, a port, backslashes or encoded
    // authorities into an apparently allowlisted origin.
    const authority=/^https:\/\/([^/]+)/i.exec(raw)?.[1];
    if(!authority||/[:@%\\]/.test(authority)||/[\\\p{Cc}\p{Cf}]/u.test(raw))continue;
    try{
      const url=new URL(raw),note=/^\/notes\/([A-Za-z0-9_-]{1,128})$/.exec(raw.slice(8+authority.length));
      if(url.protocol!=='https:'||url.username||url.password||url.port||url.search||url.hash||!note)continue;
      found.push({id:note[1]!,instanceUrl:url.origin,url:`${url.origin}/notes/${note[1]}`});
    }catch{/* Unrelated or malformed text is not a request. */}
  }
  return found;
}

/** Select only configured origins. Discord-provided URLs are not themselves fetched. */
export function lastNoteTarget(content:string,instances:readonly string[]):NoteTarget|null {
  const targets=noteTargets(content);
  for(let i=targets.length-1;i>=0;i--)if(instances.includes(targets[i]!.instanceUrl))return targets[i]!;
  return null;
}
