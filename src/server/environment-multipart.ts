import busboy from 'busboy';
import {Readable,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

type WriteChunk=(chunk:Uint8Array)=>Promise<void>;

/** Older Docks send multipart forms. The parser owns boundary detection, and
 * backpressure propagates from the private ZIP file to the request body. */
export async function readEnvironmentMultipart(request:Request,fieldNames:readonly string[],fields:Map<string,string>,write:WriteChunk,signal:AbortSignal):Promise<void> {
 if(!request.body)throw new Error('ENVIRONMENT_REQUEST_INVALID');
 const parser=busboy({headers:{'content-type':request.headers.get('content-type')??''},highWaterMark:64*1024,fileHwm:64*1024,
  limits:{files:1,fields:fieldNames.length,parts:fieldNames.length+2,fieldSize:128}});
 const invalid=()=>new Error('ENVIRONMENT_REQUEST_INVALID');
 let fileWork:Promise<void>|undefined,problem:Error|undefined,received=0,fileBytes=0;
 const reject=(error=invalid())=>{
  problem??=error;
  // Busboy can still be updating the active file inside an event callback.
  queueMicrotask(()=>parser.destroy(error));
 };
 parser.on('file',(name,file)=>{
  if(name!=='archive'||fileWork){file.on('error',()=>{});file.resume();reject();return;}
  const sink=new Writable({write(chunk:Buffer,_encoding,done){
   fileBytes+=chunk.length;write(chunk).then(()=>done(),done);
  }});
  fileWork=pipeline(file,sink,{signal}).catch(reject);
 });
 parser.on('field',(name,value,info)=>{
  if(!fieldNames.includes(name)||fields.has(name)||info.nameTruncated||info.valueTruncated){reject();return;}
  fields.set(name,value);
 });
 parser.on('filesLimit',()=>reject()).on('partsLimit',()=>reject()).on('fieldsLimit',()=>reject());
 // Bound non-file bytes (including a preamble or epilogue) independently of
 // the archive's size. Slice network buffers before charging parser lookahead.
 // Bun's Node adapter accepts a standard web stream. Its declarations also
 // list shortcut methods on its own stream type that the adapter does not use.
 const input=Readable.fromWeb(request.body as unknown as Parameters<typeof Readable.fromWeb>[0],{signal});
 try{
  await pipeline(input,async function* (chunks){
   for await(const chunk of chunks){
    const data=chunk as Buffer;
    for(let at=0;at<data.length;at+=64*1024){
     const part=data.subarray(at,at+64*1024);
     received+=part.length;
     if(received-fileBytes>1024*1024)throw invalid();
     yield part;
    }
   }
  },parser,{signal});
 }catch(error){throw problem??error;}
 finally{await fileWork;}
 if(problem)throw problem;
 if(!fileWork||fields.size!==fieldNames.length)throw invalid();
}
