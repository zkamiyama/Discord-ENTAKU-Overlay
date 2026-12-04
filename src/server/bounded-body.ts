/** The length header is only an early rejection. Stop consuming the stream as
 * soon as its actual byte count exceeds the endpoint's limit. */
export async function consumeBoundedBody(request:Request,limit:number,tooLarge:string,accept:(chunk:Uint8Array)=>void|Promise<void>,signal=request.signal):Promise<void>{
 if(!Number.isSafeInteger(limit)||limit<0)throw new Error('INVALID_BODY_LIMIT');
 signal.throwIfAborted();
 const length=Number(request.headers.get('content-length')??0);
 if(length>limit){void request.body?.cancel().catch(()=>{});throw new Error(tooLarge);}
 if(!request.body)return;
 const reader=request.body.getReader();
 const abort=()=>{void reader.cancel(signal.reason).catch(()=>{});};
 signal.addEventListener('abort',abort,{once:true});
 let bytes=0;
 try{
  for(;;){
   const part=await reader.read();
   signal.throwIfAborted();
   if(part.done)return;
   bytes+=part.value.byteLength;
   if(bytes>limit){void reader.cancel().catch(()=>{});throw new Error(tooLarge);}
   await accept(part.value);
  }
 }catch(error){void reader.cancel(error).catch(()=>{});throw error;}finally{signal.removeEventListener('abort',abort);reader.releaseLock();}
}

export async function boundedText(request:Request,limit:number,tooLarge='COMMAND_TOO_LARGE'):Promise<string>{
 const decoder=new TextDecoder();let text='';
 await consumeBoundedBody(request,limit,tooLarge,chunk=>{text+=decoder.decode(chunk,{stream:true});});
 return text+decoder.decode();
}

export async function boundedBytes(request:Request,limit:number,tooLarge:string):Promise<Uint8Array>{
 const chunks:Uint8Array[]=[];
 await consumeBoundedBody(request,limit,tooLarge,chunk=>{chunks.push(chunk);});
 return Buffer.concat(chunks);
}

// The server-wide limit also accommodates raw environment ZIPs. Retain each
// multipart parser's own budget even for transfers without Content-Length.
export async function boundedFormData(request:Request,limit:number,tooLarge:string):Promise<FormData>{
 const type=request.headers.get('content-type')??'';
 if(Number(request.headers.get('content-length'))>limit)throw new Error(tooLarge);
 if(!request.body)throw new Error('MULTIPART_REQUIRED');
 let count=0;
 const stream=request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
  transform(chunk,controller){
   count+=chunk.byteLength;
   if(count>limit)throw new Error(tooLarge);
   controller.enqueue(chunk);
  },
 }),{signal:request.signal});
 try{return await new Response(stream,{headers:{'Content-Type':type}}).formData();}
 catch(error){if(count>limit)throw new Error(tooLarge);throw error;}
}
