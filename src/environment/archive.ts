import {createHash} from 'node:crypto';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {crc32} from 'node:zlib';
import {Inflate} from 'fflate';
import {gaussianFileByteLimit} from '../assets/gaussian-profile.ts';
import {ENVIRONMENT_LIMITS as limits} from './types.ts';
import {environmentPath,validateEnvironmentPaths,MAX_ENVIRONMENT_PATH_BYTES} from './paths.ts';

const fail=(code='ARCHIVE_INVALID'):never=>{throw new Error(`ENVIRONMENT_${code}`);};
function maximum(path:string):number {
  if(path==='entaku.json')return limits.manifestBytes;
  if(path.startsWith('assets/images/'))return limits.ordinaryFileBytes;
  if(path.startsWith('assets/gaussians/'))return gaussianFileByteLimit(path.split('/').slice(3).join('/'));
  return limits.fileBytes;
}
type ArchiveInput=Uint8Array|Blob;
export const environmentByteLength=(source:ArchiveInput):number=>source instanceof Uint8Array?source.byteLength:source.size;
const blockSize=256*1024;

/** A file-backed Blob stays on disk. Read ahead for nearby local/central headers
 * so that thousands of short filenames do not require separate disk accesses. */
class ArchiveReader {
  readonly size:number;
  private cache=new Uint8Array(0);
  private cacheStart=0;
  constructor(private source:ArchiveInput,private signal?:AbortSignal){this.size=environmentByteLength(source);}
  async read(start:number,length:number):Promise<Uint8Array>{
    this.signal?.throwIfAborted();
    const end=start+length;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||start<0||length<0||start>this.size-length)return fail();
    if(this.source instanceof Uint8Array)return this.source.subarray(start,end);
    if(start<this.cacheStart||end>this.cacheStart+this.cache.length){
      const readEnd=Math.min(this.size,start+Math.max(length,blockSize));
      this.cache=new Uint8Array(await this.source.slice(start,readEnd).arrayBuffer());
      this.cacheStart=start;
      if(this.cache.length!==readEnd-start)return fail();
    }
    return this.cache.subarray(start-this.cacheStart,end-this.cacheStart);
  }
}

/** Hash large payloads without monopolising the server's voice/event loop. */
export async function environmentHash(bytes:ArchiveInput,signal?:AbortSignal):Promise<string> {
  signal?.throwIfAborted();
  const hash=createHash('sha256'),reader=new ArchiveReader(bytes,signal),step=1024*1024;
  for(let offset=0;offset<reader.size;offset+=step){
    hash.update(await reader.read(offset,Math.min(step,reader.size-offset)));
    if(offset+step<reader.size)await yieldTurn();
  }
  return hash.digest('hex');
}

interface Member {name:string;size:number;originalSize:number;crc:number;compression:number;flags:number;offset:number;start:number}
type ArchiveSink=(chunk:Uint8Array)=>Promise<void>;
const uint32Max=0xffffffff;
const header=(bytes:Uint8Array)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
function uint64(view:DataView,at:number):number {
  const value=Number(view.getBigUint64(at,true));
  if(!Number.isSafeInteger(value))return fail();
  return value;
}

function decodeName(raw:Uint8Array,flags:number):string {
  if(!raw.length||raw.length>MAX_ENVIRONMENT_PATH_BYTES||(!(flags&0x0800)&&raw.some(byte=>byte>127)))return fail('PATH_REJECTED');
  let name:string;try{name=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);}catch{return fail('PATH_REJECTED');}
  return environmentPath(name);
}
/** PKWARE APPNOTE 4.5.3. Only fields with a sentinel in the fixed header
 * appear in the ZIP64 extra block, in uncompressed/compressed/offset/disk order. */
async function entryFields(reader:ArchiveReader,start:number,nameLength:number,extraLength:number,flags:number,
  originalSize:number,size:number,offset=0,disk=0){
  if(!nameLength||nameLength>MAX_ENVIRONMENT_PATH_BYTES)return fail('PATH_REJECTED');
  const bytes=await reader.read(start,nameLength+extraLength),name=decodeName(bytes.subarray(0,nameLength),flags);
  const view=header(bytes);let seen=false;
  for(let at=nameLength;at<bytes.length;){
    if(at+4>bytes.length)return fail();
    const id=view.getUint16(at,true),end=at+4+view.getUint16(at+2,true);at+=4;
    if(end>bytes.length)return fail();
    if(id===1){
      if(seen)return fail();seen=true;
      const wide=()=>{if(at+8>end)return fail();const n=uint64(view,at);at+=8;return n;};
      if(originalSize===uint32Max)originalSize=wide();
      if(size===uint32Max)size=wide();
      if(offset===uint32Max)offset=wide();
      if(disk===0xffff){if(at+4>end)return fail();disk=view.getUint32(at,true);at+=4;}
      if(at!==end)return fail();
    }
    at=end;
  }
  if(!seen&&(originalSize===uint32Max||size===uint32Max||offset===uint32Max||disk===0xffff))return fail();
  if(disk!==0)return fail();
  return {name,originalSize,size,offset};
}

async function directoryLocation(reader:ArchiveReader) {
  if(reader.size<22)return fail();
  const tailStart=Math.max(0,reader.size-65557),tail=header(await reader.read(tailStart,reader.size-tailStart));
  let at=tail.byteLength-22;
  while(at>=0&&(tail.getUint32(at,true)!==0x06054b50||at+22+tail.getUint16(at+20,true)!==tail.byteLength))at--;
  if(at<0)return fail();
  const disk=tail.getUint16(at+4,true),centralDisk=tail.getUint16(at+6,true);
  const diskCount=tail.getUint16(at+8,true),count=tail.getUint16(at+10,true),size=tail.getUint32(at+12,true),start=tail.getUint32(at+16,true),end=tailStart+at;
  if(disk===0&&centralDisk===0&&diskCount===count&&count!==0xffff&&size!==uint32Max&&start!==uint32Max&&start+size===end)return {count,start,end};
  if(end<76)return fail();
  const locator=header(await reader.read(end-20,20));
  if(locator.getUint32(0,true)!==0x07064b50||locator.getUint32(4,true)!==0||locator.getUint32(16,true)!==1)return fail();
  const recordAt=uint64(locator,8),record=header(await reader.read(recordAt,56));
  if(record.getUint32(0,true)!==0x06064b50||uint64(record,4)!==end-20-recordAt-12||recordAt+56>end-20||
    record.getUint32(16,true)!==0||record.getUint32(20,true)!==0)return fail();
  const entries=uint64(record,32),centralBytes=uint64(record,40),centralAt=uint64(record,48);
  const agrees=(legacy:number,actual:number,sentinel:number)=>legacy===sentinel||legacy===actual;
  if(uint64(record,24)!==entries||!agrees(disk,0,0xffff)||!agrees(centralDisk,0,0xffff)||!agrees(diskCount,entries,0xffff)||
    !agrees(count,entries,0xffff)||!agrees(size,centralBytes,uint32Max)||!agrees(start,centralAt,uint32Max)||recordAt-centralAt!==centralBytes)return fail();
  return {count:entries,start:centralAt,end:recordAt};
}

/** Validate all central and local headers and establish unambiguous data
 * ranges before expanding any member. Names never become extraction paths. */
async function directory(reader:ArchiveReader):Promise<Member[]> {
  const {count,start:centralStart,end}=await directoryLocation(reader);
  if(!count||count>limits.files)return fail('FILE_LIMIT');
  const names=new Set<string>(),members:Member[]=[];let at=centralStart;
  for(let index=0;index<count;index++){
    if(at+46>end)return fail();
    const view=header(await reader.read(at,46));
    const u16=(i:number)=>view.getUint16(i,true),u32=(i:number)=>view.getUint32(i,true);
    if(u32(0)!==0x02014b50)return fail();
    const flags=u16(8),compression=u16(10),crc=u32(16);
    const nameLength=u16(28),extraLength=u16(30),commentLength=u16(32),next=at+46+nameLength+extraLength+commentLength;
    const fileType=(u32(38)>>>16)&0xf000;
    if(next>end||flags&~0x080e||(compression!==0&&compression!==8)||(compression===0&&(flags&6))||(fileType!==0&&fileType!==0x8000))return fail();
    const {name,originalSize,size,offset}=await entryFields(reader,at+46,nameLength,extraLength,flags,u32(24),u32(20),u32(42),u16(34));
    if(names.has(name))return fail('DUPLICATE_PATH');names.add(name);
    // Stored payloads use exactly their source length. A deflate stream can
    // be a little larger than incompressible input, but must remain bounded.
    if(originalSize>maximum(name)||size>maximum(name)+1024*1024)return fail('FILE_TOO_LARGE');
    if(offset>centralStart-30||(compression===0&&size!==originalSize))return fail();
    members.push({name,size,originalSize,crc,compression,flags,offset,start:0});at=next;
    if(index%256===255)await yieldTurn();
  }
  if(at!==end||!names.has('entaku.json'))return fail('MANIFEST_MISSING');
  validateEnvironmentPaths(names);
  members.sort((a,b)=>a.offset-b.offset);
  if(members[0]!.offset!==0)return fail();
  for(const [index,member] of members.entries()){
    const {offset,size,flags,compression,crc,originalSize}=member,next=members[index+1]?.offset??centralStart;
    const view=header(await reader.read(offset,30));
    const u16=(i:number)=>view.getUint16(i,true),u32=(i:number)=>view.getUint32(i,true);
    if(u32(0)!==0x04034b50||u16(6)!==flags||u16(8)!==compression)return fail();
    const nameLength=u16(26),extraLength=u16(28),start=offset+30+nameLength+extraLength,finish=start+size;
    if(finish>next)return fail();
    const local=await entryFields(reader,offset+30,nameLength,extraLength,flags,u32(22),u32(18));
    if(local.name!==member.name)return fail();
    const localCrc=u32(14),len=next-finish;
    if(flags&8){
      if((localCrc!==0&&localCrc!==crc)||(local.size!==0&&local.size!==size)||(local.originalSize!==0&&local.originalSize!==originalSize))return fail();
      if(![12,16,20,24].includes(len))return fail();
      const desc=header(await reader.read(finish,len)),signed=len===16||len===24,base=signed?4:0;
      if(signed&&desc.getUint32(0,true)!==0x08074b50)return fail();
      if(desc.getUint32(base,true)!==crc)return fail();
      if(len-base===12){if(desc.getUint32(base+4,true)!==size||desc.getUint32(base+8,true)!==originalSize)return fail();}
      else if(uint64(desc,base+4)!==size||uint64(desc,base+12)!==originalSize)return fail();
    }else if(len!==0||localCrc!==crc||local.size!==size||local.originalSize!==originalSize)return fail();
    member.start=start;
  }
  return members;
}

async function extract(reader:ArchiveReader,member:Member,write:ArchiveSink):Promise<void> {
  let length=0,crc=0,complete=false,budget=0,turn=performance.now();
  const pending:Uint8Array[]=[];
  const consume=(chunk:Uint8Array,final:boolean)=>{
    if(length+chunk.length>member.originalSize)return fail('EXPANSION_LIMIT');
    length+=chunk.length;crc=crc32(chunk,crc);budget+=chunk.length;
    if(chunk.length)pending.push(chunk);if(final)complete=true;
  };
  const inflate=member.compression===8?new Inflate(consume):null,step=inflate?4096:blockSize;
  let offset=0;
  do{
    const size=Math.min(step,member.size-offset),chunk=await reader.read(member.start+offset,size);
    offset+=size;
    try{if(inflate)inflate.push(chunk,offset===member.size);else consume(chunk,offset===member.size);}
    catch(error){if(error instanceof Error&&error.message.startsWith('ENVIRONMENT_'))throw error;return fail();}
    for(const part of pending)await write(part);
    pending.length=0;
    if(budget>=blockSize||performance.now()-turn>=8){await yieldTurn();budget=0;turn=performance.now();}
  }while(offset<member.size);
  if(!complete||length!==member.originalSize||crc!==member.crc)return fail('ARCHIVE_CORRUPT');
}

export async function openEnvironmentArchive(bytes:ArchiveInput,signal?:AbortSignal){
  const reader=new ArchiveReader(bytes,signal),members=await directory(reader);
  const byName=new Map(members.map(entry=>[entry.name,entry]));
  const sizes:ReadonlyMap<string,number>=new Map(members.map(entry=>[entry.name,entry.originalSize]));
  const member=(name:string)=>byName.get(name)??fail('REFERENCE_MISMATCH');
  return {sizes,
    async write(name:string,sink:ArchiveSink){await extract(reader,member(name),sink);},
    async read(name:string){
      const entry=member(name),output=new Uint8Array(entry.originalSize);let offset=0;
      await extract(reader,entry,async(chunk)=>{output.set(chunk,offset);offset+=chunk.length;});
      return output;
    },
  };
}

/** In-memory convenience for existing callers that explicitly request bytes. */
export async function unpackEnvironmentArchive(bytes:ArchiveInput):Promise<Map<string,Uint8Array>> {
  const archive=await openEnvironmentArchive(bytes),files=new Map<string,Uint8Array>();
  for(const name of archive.sizes.keys())files.set(name,await archive.read(name));
  return files;
}

const utf8=new TextEncoder();
const storedFlags=0x0808; // UTF-8 and a trailing data descriptor with the CRC.
function storedLayout(files:ReadonlyMap<string,ArchiveInput>){
  if(!files.has('entaku.json'))return fail('MANIFEST_MISSING');
  if(files.size>limits.files)return fail('FILE_LIMIT');
  validateEnvironmentPaths(files.keys());
  let at=0,centralBytes=0;
  const members=Array.from(files,([name,source])=>{
    const length=environmentByteLength(source);
    if(!Number.isSafeInteger(length)||length<0||length>maximum(name))return fail('FILE_TOO_LARGE');
    const raw=utf8.encode(name),offset=at,wide=offset>=uint32Max;
    at+=30+raw.length+length+16;
    centralBytes+=46+raw.length+(wide?12:0);
    return {raw,source,length,offset,wide,crc:0};
  });
  const wide=at>=uint32Max;
  return {members,centralStart:at,centralBytes,wide,size:at+centralBytes+22+(wide?76:0)};
}
export function environmentArchiveSize(files:ReadonlyMap<string,ArchiveInput>):number{return storedLayout(files).size;}

/** Only local offsets can exceed ZIP32 with the per-entry and count limits.
 * Each entry stays stored and uses a 32-bit descriptor. Large archives encode
 * 64-bit central offsets and the ZIP64 end record (APPNOTE 4.3 and 4.5.3). */
export async function writeEnvironmentArchive(files:ReadonlyMap<string,ArchiveInput>,write:ArchiveSink):Promise<void>{
  const {members,centralStart,centralBytes,wide}=storedLayout(files);
  let bytesSinceYield=0;
  for(const member of members){
    const {raw,source,length}=member;
    const local=Buffer.alloc(30+raw.length);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(storedFlags,6);
    local.writeUInt16LE(33,12);local.writeUInt16LE(raw.length,26);local.set(raw,30);
    await write(local);
    const reader=new ArchiveReader(source);
    for(let at=0;at<length;at+=blockSize){
      const chunk=await reader.read(at,Math.min(blockSize,length-at));
      member.crc=crc32(chunk,member.crc);await write(chunk);
      bytesSinceYield+=chunk.length;
      if(bytesSinceYield>=blockSize){await yieldTurn();bytesSinceYield=0;}
    }
    const descriptor=Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50,0);descriptor.writeUInt32LE(member.crc,4);
    descriptor.writeUInt32LE(length,8);descriptor.writeUInt32LE(length,12);await write(descriptor);
  }
  for(const {offset,wide,raw,length,crc} of members){
    const extra=wide?12:0,version=wide?45:20,record=Buffer.alloc(46+raw.length+extra);
    record.writeUInt32LE(0x02014b50,0);record.writeUInt16LE(version,4);record.writeUInt16LE(version,6);
    record.writeUInt16LE(storedFlags,8);record.writeUInt16LE(33,14);record.writeUInt32LE(crc,16);
    record.writeUInt32LE(length,20);record.writeUInt32LE(length,24);record.writeUInt16LE(raw.length,28);
    record.writeUInt16LE(extra,30);record.writeUInt32LE(wide?uint32Max:offset,42);record.set(raw,46);
    if(wide){const at=46+raw.length;record.writeUInt16LE(1,at);record.writeUInt16LE(8,at+2);record.writeBigUInt64LE(BigInt(offset),at+4);}
    await write(record);
  }
  if(wide){
    const record=Buffer.alloc(56);record.writeUInt32LE(0x06064b50,0);record.writeBigUInt64LE(44n,4);
    record.writeUInt16LE(45,12);record.writeUInt16LE(45,14);record.writeBigUInt64LE(BigInt(members.length),24);
    record.writeBigUInt64LE(BigInt(members.length),32);record.writeBigUInt64LE(BigInt(centralBytes),40);
    record.writeBigUInt64LE(BigInt(centralStart),48);await write(record);
    const locator=Buffer.alloc(20);locator.writeUInt32LE(0x07064b50,0);locator.writeBigUInt64LE(BigInt(centralStart+centralBytes),8);
    locator.writeUInt32LE(1,16);await write(locator);
  }
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(members.length,8);end.writeUInt16LE(members.length,10);
  end.writeUInt32LE(centralBytes,12);end.writeUInt32LE(wide?uint32Max:centralStart,16);await write(end);
}

export async function packEnvironmentArchive(files:ReadonlyMap<string,ArchiveInput>):Promise<Uint8Array>{
  const output=new Uint8Array(environmentArchiveSize(files));let offset=0;
  await writeEnvironmentArchive(files,async(chunk)=>{output.set(chunk,offset);offset+=chunk.length;});
  return output;
}
