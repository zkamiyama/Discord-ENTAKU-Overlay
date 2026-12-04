export class RequestTimeoutError extends Error {
 constructor(){super('REQUEST_TIMEOUT');this.name='RequestTimeoutError';}
}

/** A deadline releases the caller even when work ignores cancellation. Resources
 * returned after ownership expires are disposed instead of being published. */
export async function runWithDeadline<T>(operation:(signal:AbortSignal)=>Promise<T>,timeoutMs:number|null,parent?:AbortSignal,discard?:(value:T)=>void):Promise<T>{
 const timeout=new AbortController(),signal=parent?AbortSignal.any([parent,timeout.signal]):timeout.signal;
 const timer=timeoutMs===null?undefined:setTimeout(()=>timeout.abort(new RequestTimeoutError()),timeoutMs);
 let owned:{value:T}|undefined,delivered=false;
 let onAbort!:()=>void;
 const cancelled=new Promise<never>((_,reject)=>{
  onAbort=()=>reject(signal.reason);
  if(signal.aborted)onAbort();else signal.addEventListener('abort',onAbort,{once:true});
 });
 const running=(async()=>{
  signal.throwIfAborted();
  const value=await operation(signal);
  if(signal.aborted){discard?.(value);signal.throwIfAborted();}
  owned={value};return value;
 })();
 try{
  const value=await Promise.race([running,cancelled]);
  signal.throwIfAborted();delivered=true;return value;
 }finally{
  // A reader may reject before consuming its response body. Stop subordinate
  // streams/workers on every unsuccessful handoff, preserving the original error.
  if(!delivered)timeout.abort();
  clearTimeout(timer);signal.removeEventListener('abort',onAbort);
  if(!delivered&&owned)discard?.(owned.value);
  owned=undefined;
 }
}

/** Bound fetching and body consumption together. No request is retried here. */
export function readWithDeadline<T>(url:string,init:RequestInit,read:(response:Response,signal:AbortSignal)=>Promise<T>,timeoutMs:number|null,discard?:(value:T)=>void):Promise<T>{
 return runWithDeadline(async signal=>{
  const response=await fetch(url,{...init,signal});
  if(signal.aborted){void response.body?.cancel().catch(()=>{});signal.throwIfAborted();}
  // Keep cancellation connected to body readers as well as fetch. A stalled
  // custom transport must release its reader/bytes even if it ignores signal.
  const bounded=response.body?new Response(response.body.pipeThrough(new TransformStream(),{signal}),{
   status:response.status,statusText:response.statusText,headers:response.headers,
  }):response;
  try{return await read(bounded,signal);}
  finally{
   // With no reader, TransformStream backpressure can keep pipe abort waiting
   // for its first write. Release an unread body explicitly on early exit.
   if(bounded.body&&!bounded.body.locked)void bounded.body.cancel().catch(()=>{});
  }
 },timeoutMs,init.signal??undefined,discard);
}
