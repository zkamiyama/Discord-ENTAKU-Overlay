/** The length header is only an early rejection. Stop consuming the stream as
 * soon as its actual byte count exceeds the endpoint's limit. */
async function consume(request:Request,limit:number,tooLarge:string,accept:(chunk:Uint8Array)=>void):Promise<void>{
 if(!Number.isSafeInteger(limit)||limit<0)throw new Error('INVALID_BODY_LIMIT');
 request.signal.throwIfAborted();
 const length=Number(request.headers.get('content-length')??0);
 if(length>limit){void request.body?.cancel().catch(()=>{});throw new Error(tooLarge);}
 if(!request.body)return;
 const reader=request.body.getReader();
 const abort=()=>{void reader.cancel(request.signal.reason).catch(()=>{});};
 request.signal.addEventListener('abort',abort,{once:true});
 let bytes=0;
 try{
  for(;;){
   const part=await reader.read();
   request.signal.throwIfAborted();
   if(part.done)return;
   bytes+=part.value.byteLength;
   if(bytes>limit){void reader.cancel().catch(()=>{});throw new Error(tooLarge);}
   accept(part.value);
  }
 }finally{request.signal.removeEventListener('abort',abort);reader.releaseLock();}
}

export async function boundedText(request:Request,limit:number,tooLarge='COMMAND_TOO_LARGE'):Promise<string>{
 const decoder=new TextDecoder();let text='';
 await consume(request,limit,tooLarge,chunk=>{text+=decoder.decode(chunk,{stream:true});});
 return text+decoder.decode();
}

export async function boundedBytes(request:Request,limit:number,tooLarge:string):Promise<Uint8Array>{
 const chunks:Uint8Array[]=[];
 await consume(request,limit,tooLarge,chunk=>{chunks.push(chunk);});
 return Buffer.concat(chunks);
}
