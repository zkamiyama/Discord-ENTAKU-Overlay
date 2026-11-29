import {GaussianPlyDataError} from '../contracts/gaussian-errors.ts';
import {gunzip,gunzipSync,zstdDecompress,zstdDecompressSync} from 'node:zlib';
import {promisify} from 'node:util';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {GAUSSIAN_LIMITS,validateGaussianFileSize,type GaussianBounds} from './gaussian-profile.ts';
export interface GaussianSourceInfo { format: 'ply'|'spz'; splatCount: number; bounds?: GaussianBounds }
const decoder = new TextDecoder('utf-8', {fatal:true});
const sizes: Record<string,number> = {char:1,int8:1,uchar:1,uint8:1,short:2,int16:2,ushort:2,uint16:2,int:4,int32:4,uint:4,uint32:4,float:4,float32:4,double:8,float64:8};
const required = ['x','y','z','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
type Decompression={codec:'gzip'|'zstd';bytes:Uint8Array;maximum:number};
type Inspection=Generator<Decompression|null,GaussianSourceInfo,Uint8Array|undefined>;
const gunzipAsync=promisify(gunzip),zstdAsync=promisify(zstdDecompress);
const batchPoints=1024;
/** Both APIs drive this same parser. null is a cooperative checkpoint; a
 * decompression request is run by the synchronous or asynchronous zlib API. */
function* ply(bytes: Uint8Array): Inspection {
  // Find the actual header line, not a substring inside comments or binary data.
  const header=Buffer.from(bytes.buffer,bytes.byteOffset,Math.min(bytes.byteLength,65536));
  let end=-1;
  for(let offset=0;offset<header.length;){
    const newline=header.indexOf(10,offset);if(newline<0)break;
    if(header.toString('ascii',offset,newline).trim()==='end_header'){end=newline+1;break;}
    offset=newline+1;
  }
  if(end<0)throw new Error('GAUSSIAN_PLY_HEADER_INVALID');
  const lines = decoder.decode(bytes.subarray(0,end)).trim().split(/\r?\n/);
  if (lines[0] !== 'ply') throw new Error('GAUSSIAN_PLY_HEADER_INVALID');
  let format = '', count = -1, activeVertex = false, stride = 0;
  const properties: Array<{name:string;type:string;offset:number}> = [];
  for (const line of lines.slice(1)) {
    const words = line.trim().split(/\s+/);
    if (words[0] === 'format') {
      if (format || words[2] !== '1.0' || !['ascii','binary_little_endian'].includes(words[1]!)) throw new Error('GAUSSIAN_PLY_FORMAT_UNSUPPORTED');
      format = words[1]!;
    } else if (words[0] === 'element') {
      activeVertex = words[1] === 'vertex';
      const n = Number(words[2]);
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('GAUSSIAN_PLY_HEADER_INVALID');
      if (activeVertex) { if (count !== -1) throw new Error('GAUSSIAN_PLY_HEADER_INVALID'); count = n; }
      else if (n !== 0) throw new Error('GAUSSIAN_PLY_FORMAT_UNSUPPORTED');
    } else if (words[0] === 'property' && activeVertex) {
      if (words.length !== 3 || !sizes[words[1]!] || properties.some(p => p.name === words[2])) throw new Error('GAUSSIAN_PLY_FORMAT_UNSUPPORTED');
      properties.push({type:words[1]!,name:words[2]!,offset:stride}); stride += sizes[words[1]!]!;
      if (properties.length > 128) throw new Error('GAUSSIAN_PLY_HEADER_INVALID');
    }
  }
  if (!format || count < 1 || !stride) throw new Error('GAUSSIAN_PLY_HEADER_INVALID');
  if (count > GAUSSIAN_LIMITS.splats) throw new Error('GAUSSIAN_SPLAT_LIMIT');
  if (required.some(name => !properties.some(p => p.name === name))) throw new Error('GAUSSIAN_PLY_NOT_3DGS');
  const min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
  const needed = required.map(name => properties.findIndex(p => p.name === name));
  // Spark's standard PLY decoder reads these fields and the contiguous SH
  // coefficients. Optional normals and other metadata are not used in 3DGS.
  let shCount=0;
  const names=new Set(properties.map(p=>p.name));
  while(names.has('f_rest_'+shCount))shCount++;
  if(![0,9,24,45].includes(shCount))throw new Error('GAUSSIAN_PLY_FORMAT_UNSUPPORTED');
  const sh=Array.from({length:shCount},(_,i)=>properties.findIndex(p=>p.name==='f_rest_'+i));
  const fail=(detail:string):never=>{throw new GaussianPlyDataError(detail);};
  const atPoint=(point:number,name:string,reason:string):never=>fail('頂点 '+(point+1)+' / '+name+'：'+reason+'。');
  const validate = (values: number[],point:number) => {
    // Rust casts consumed properties to f32 before applying their transforms.
    // Check that representation rather than insisting every raw field is finite.
    for(let i=0;i<needed.length;i++){
      const n=Math.fround(values[needed[i]!]!),name=required[i]!;
      if(i===6){
        // sigmoid(-Infinity)=0 and sigmoid(+Infinity)=1. Only NaN is invalid.
        if(Number.isNaN(n))atPoint(point,name,'不透明度がNaNです');
      }else if(i>=7&&i<10){
        // Negative log scales are legitimate, including a zero-width axis
        // encoded as -Infinity. Retain the existing positive safety ceiling.
        if(Number.isNaN(n)||n>30)atPoint(point,name,'対数スケールがNaNまたは30を超えています');
      }else if(!Number.isFinite(n))atPoint(point,name,'描画に必要な有限値がありません');
    }
    for(let i=0;i<3;i++){
      const n=values[needed[i]!]!;
      if(Math.abs(n)>1e6)atPoint(point,required[i]!,'座標の絶対値が1000000を超えています');
      min[i]=Math.min(min[i]!,n);max[i]=Math.max(max[i]!,n);
    }
    const opacity=Math.fround(values[needed[6]!]!);
    const positiveAxes=needed.slice(7,10).filter(i=>Math.fround(Math.exp(Math.fround(values[i]!)))>0).length;
    // A flat Gaussian (two nonzero axes) is meaningful. Refuse a visible
    // fully collapsed point/line rather than passing a zero-area merge to LoD.
    if(opacity!==-Infinity&&positiveAxes<2)atPoint(point,'scale_0〜2','有効な縮尺が2軸未満です');
    // Match the decoder's f32 normalization. Too-small or too-large finite
    // components can still underflow/overflow the sum of squares.
    const rotation=needed.slice(10).map(i=>Math.fround(values[i]!));
    const norm2=rotation.reduce((sum,n)=>Math.fround(sum+Math.fround(n*n)),0);
    if(!Number.isFinite(norm2)||norm2===0)atPoint(point,'rot_0〜3','回転を正規化できません');
    for(let i=0;i<sh.length;i++){
      if(!Number.isFinite(Math.fround(values[sh[i]!]!)))atPoint(point,'f_rest_'+i,'色の球面調和係数が有限値ではありません');
    }
  };
  if (format === 'ascii') {
    // Read one row at a time: splitting the whole ASCII payload would allocate
    // every row before an asynchronous caller could yield. Outer blank rows
    // keep the previous trim() behaviour; an interior blank row is invalid.
    const data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);let cursor=end,rows=0,blank=false,scanned=0;
    while(cursor<bytes.length){
      const newline=data.indexOf(10,cursor),stop=newline<0?bytes.length:newline;
      if(stop-cursor>65536)fail('ASCII PLYの1行が64KiBを超えています。');
      let row:string;try{row=decoder.decode(bytes.subarray(cursor,stop)).trim();}catch{return fail('ASCII PLYに不正な文字コードがあります。');}cursor=stop+1;
      if(!row){if(rows)blank=true;}
      else{
        if(blank||++rows>count)fail('ASCII PLYの頂点行数がヘッダーと一致しません。');
        const tokens=row.split(/\s+/);
        if(tokens.length!==properties.length)fail('頂点 '+rows+' の属性数がヘッダーと一致しません。');
        const values=tokens.map(token=>{
          if(/^[-+]?inf(?:inity)?$/i.test(token))return token.startsWith('-')?-Infinity:Infinity;
          if(/^[-+]?nan$/i.test(token))return NaN;
          if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token))return fail('頂点 '+rows+' に不正な数値表記があります。');
          return Number(token);
        });
        validate(values,rows-1);
      }
      if(++scanned%batchPoints===0)yield null;
    }
    if(rows!==count)fail('ASCII PLYの頂点数が一致しません（宣言 '+count+'、実際 '+rows+'）。');
  } else {
    const expected=count*stride,actual=bytes.byteLength-end;
    // Spark tolerates trailing bytes. Accept bounded conventional padding,
    // while still rejecting missing records and unexplained extra payloads.
    if(actual<expected||actual>expected+65536||
      bytes.subarray(end+expected).some(byte=>byte!==0&&byte!==9&&byte!==10&&byte!==13&&byte!==32))
      fail('バイナリ長が一致しません（必要 '+expected+' B、実際 '+actual+' B）。');
    const data=new DataView(bytes.buffer,bytes.byteOffset+end,expected);
    const read=(offset:number,type:string) => {
      switch(type){
        case 'char': case 'int8':return data.getInt8(offset);
        case 'uchar':case 'uint8':return data.getUint8(offset);
        case 'short':case 'int16':return data.getInt16(offset,true);
        case 'ushort':case 'uint16':return data.getUint16(offset,true);
        case 'int':case 'int32':return data.getInt32(offset,true);
        case 'uint':case 'uint32':return data.getUint32(offset,true);
        case 'double':case 'float64':return data.getFloat64(offset,true);
        default:return data.getFloat32(offset,true);
      }
    };
    for(let i=0;i<count;i++){
      validate(properties.map(p=>read(i*stride+p.offset,p.type)),i);
      if((i+1)%batchPoints===0)yield null;
    }
  }
  // Degenerate axes are valid splats; leave enough room for an editable default box.
  return {format:'ply',splatCount:count,bounds:{min:min.map((v,i)=>v===max[i]?v-.01:v) as unknown as GaussianBounds['min'],max:max.map((v,i)=>v===min[i]?v+.01:v) as unknown as GaussianBounds['max']}};
}
/** Bounded format inspection follows Spark 2.4.0's spz.rs section layout.
 * Unknown packing extensions are rejected rather than silently misinterpreted. */
function* spz(bytes:Uint8Array):Inspection {
  const rawMagic=bytes.length>=4?new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0,true):0;
  let decoded:Uint8Array;
  if(rawMagic===0x5053474e)decoded=bytes;
  else decoded=(yield {codec:'gzip',bytes,maximum:GAUSSIAN_LIMITS.spzDecodedBytes})!;
  if(decoded.length<16)throw new Error('GAUSSIAN_SPZ_INVALID');
  const view=new DataView(decoded.buffer,decoded.byteOffset,decoded.byteLength);
  if(view.getUint32(0,true)!==0x5053474e)throw new Error('GAUSSIAN_SPZ_INVALID');
  const version=view.getUint32(4,true),count=view.getUint32(8,true),degree=decoded[12]!,bits=decoded[13]!,flags=decoded[14]!;
  if(![1,2,3,4].includes(version)||(version===4)!==(rawMagic===0x5053474e))throw new Error('GAUSSIAN_SPZ_VERSION_UNSUPPORTED');
  if(count<1||count>GAUSSIAN_LIMITS.splats)throw new Error('GAUSSIAN_SPLAT_LIMIT');
  if(degree>3||bits>24)throw new Error('GAUSSIAN_SPZ_INVALID');
  if(flags&~1)throw new Error('GAUSSIAN_SPZ_EXTENSION_UNSUPPORTED');
  const requiredBytes=count*((version===1?6:9)+1+3+3+(version<3?3:4)+3*((degree+1)**2-1));
  let payload:Uint8Array;
  if(version===4){
    if(decoded.length<32)throw new Error('GAUSSIAN_SPZ_INVALID');
    const streams=decoded[15]!,toc=view.getUint32(16,true),tocEnd=toc+streams*16;
    if(streams<1||streams>16||toc<32||tocEnd>decoded.length)throw new Error('GAUSSIAN_SPZ_INVALID');
    const chunks:Uint8Array[]=[];let cursor=tocEnd,total=0;
    for(let i=0;i<streams;i++){
      const compressed=Number(view.getBigUint64(toc+i*16,true)),uncompressed=Number(view.getBigUint64(toc+i*16+8,true));
      if(!Number.isSafeInteger(compressed)||compressed<1||cursor+compressed>decoded.length||!Number.isSafeInteger(uncompressed)||uncompressed<0||total+uncompressed>requiredBytes)throw new Error('GAUSSIAN_SPZ_INVALID');
      const chunk=(yield {codec:'zstd',bytes:decoded.subarray(cursor,cursor+compressed),maximum:Math.max(1,uncompressed)})!;
      if(chunk.length!==uncompressed)throw new Error('GAUSSIAN_SPZ_INVALID');
      chunks.push(chunk);total+=chunk.length;cursor+=compressed;
    }
    if(cursor!==decoded.length||total!==requiredBytes)throw new Error('GAUSSIAN_SPZ_INVALID');
    payload=new Uint8Array(total);let offset=0;
    for(const chunk of chunks)for(let start=0;start<chunk.length;start+=1024*1024){
      const part=chunk.subarray(start,start+1024*1024);payload.set(part,offset);offset+=part.length;yield null;
    }
  }else{
    if(decoded[15]!==0||decoded.length!==16+requiredBytes)throw new Error('GAUSSIAN_SPZ_INVALID');
    payload=decoded.subarray(16);
  }
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<count;i++){
    for(let axis=0;axis<3;axis++){
      const at=(i*3+axis)*(version===1?2:3);let value:number;
      if(version===1){const h=payload[at]!|(payload[at+1]!<<8),sign=h&0x8000?-1:1,exp=(h>>10)&31,mantissa=h&1023;value=exp===0?sign*2**-14*(mantissa/1024):exp===31?NaN:sign*2**(exp-15)*(1+mantissa/1024);}
      else{let packed=payload[at]!|(payload[at+1]!<<8)|(payload[at+2]!<<16);if(packed&0x800000)packed|=0xff000000;value=packed/2**bits;}
      if(!Number.isFinite(value)||Math.abs(value)>1e6)throw new Error('GAUSSIAN_SPZ_INVALID');
      min[axis]=Math.min(min[axis]!,value);max[axis]=Math.max(max[axis]!,value);
    }
    if((i+1)%batchPoints===0)yield null;
  }
  return {format:'spz',splatCount:count,bounds:{min:min.map((v,i)=>v===max[i]?v-.01:v) as unknown as GaussianBounds['min'],max:max.map((v,i)=>v===min[i]?v+.01:v) as unknown as GaussianBounds['max']}};
}
function inspection(bytes:Uint8Array,path:string):Inspection {
  validateGaussianFileSize(path,bytes.byteLength);
  if(/\.ply$/i.test(path))return ply(bytes);
  if(/\.spz$/i.test(path))return spz(bytes);
  throw new Error('GAUSSIAN_FORMAT_UNSUPPORTED');
}
export function inspectGaussianSource(bytes:Uint8Array,path:string):GaussianSourceInfo {
  const work=inspection(bytes,path);let step=work.next();
  while(!step.done){
    let output:Uint8Array|undefined;
    if(step.value){
      const {codec,bytes,maximum}=step.value;
      try{output=(codec==='gzip'?gunzipSync:zstdDecompressSync)(bytes,{maxOutputLength:maximum});}
      catch{throw new Error('GAUSSIAN_SPZ_INVALID');}
    }
    step=work.next(output);
  }
  return step.value;
}
/** Used by imports so point scans and gzip/zstd expansion leave room for live
 * voice, camera and WebSocket work. Every point and bound is still inspected. */
export async function inspectGaussianSourceAsync(bytes:Uint8Array,path:string):Promise<GaussianSourceInfo> {
  const work=inspection(bytes,path);let step=work.next();
  while(!step.done){
    let output:Uint8Array|undefined;
    if(step.value){
      const {codec,bytes,maximum}=step.value;
      try{output=await (codec==='gzip'?gunzipAsync:zstdAsync)(bytes,{maxOutputLength:maximum});}
      catch{throw new Error('GAUSSIAN_SPZ_INVALID');}
    }else await yieldTurn();
    step=work.next(output);
  }
  return step.value;
}
