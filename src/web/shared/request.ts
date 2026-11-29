export class RequestTimeoutError extends Error {
 constructor(){super('REQUEST_TIMEOUT');this.name='RequestTimeoutError';}
}

/** Bound the whole HTTP operation, including body consumption. The race also
 * releases UI ownership when an adapter ignores AbortSignal; its late result
 * cannot turn an uncertain write into success. No request is retried here. */
export async function readWithDeadline<T>(url:string,init:RequestInit,read:(response:Response)=>Promise<T>,timeoutMs:number):Promise<T>{
 const timeout=new AbortController(),signal=init.signal?AbortSignal.any([init.signal,timeout.signal]):timeout.signal;
 const timer=setTimeout(()=>timeout.abort(new RequestTimeoutError()),timeoutMs);
 let onAbort!:()=>void;
 const cancelled=new Promise<never>((_,reject)=>{
  onAbort=()=>reject(signal.reason);
  if(signal.aborted)onAbort();else signal.addEventListener('abort',onAbort,{once:true});
 });
 const operation=(async()=>{
  signal.throwIfAborted();
  const response=await fetch(url,{...init,signal});
  if(signal.aborted){void response.body?.cancel().catch(()=>{});signal.throwIfAborted();}
  // Keep cancellation connected to body readers as well as fetch. A stalled
  // custom transport must release its reader/bytes even if it ignores signal.
  const bounded=response.body?new Response(response.body.pipeThrough(new TransformStream(),{signal}),{
   status:response.status,statusText:response.statusText,headers:response.headers,
  }):response;
  const value=await read(bounded);signal.throwIfAborted();return value;
 })();
 try{return await Promise.race([operation,cancelled]);}
 finally{clearTimeout(timer);signal.removeEventListener('abort',onAbort);}
}
