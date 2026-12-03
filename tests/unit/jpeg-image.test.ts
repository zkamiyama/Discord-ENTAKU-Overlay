import {expect,test} from 'bun:test';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectImage,MAX_IMAGE_BYTES} from '../../src/assets/image.ts';
import {inspectImageSilhouette} from '../../src/assets/image-silhouette.ts';
import {AvatarStore} from '../../src/assets/store.ts';
import {jpeg,JPEG_WIDTH,JPEG_HEIGHT} from '../helpers/jpeg.ts';

const encodedInfo={width:JPEG_WIDTH,height:JPEG_HEIGHT,mime:'image/jpeg' as const};
function marker(bytes:Buffer,code:number):number{
  const offset=bytes.indexOf(Buffer.from([0xff,code]));
  if(offset<0)throw new Error('Fixture marker missing');return offset;
}
function withoutSegment(bytes:Buffer,code:number):Buffer{
  const start=marker(bytes,code),end=start+2+bytes.readUInt16BE(start+2);
  return Buffer.concat([bytes.subarray(0,start),bytes.subarray(end)]);
}

test('baseline with restart markers and progressive JPEGs are decoded as opaque images',async()=>{
  expect(jpeg().includes(Buffer.from([0xff,0xd0]))).toBe(true);
  for(const progressive of [false,true]){
    const bytes=jpeg({progressive});
    expect(marker(bytes,progressive?0xc2:0xc0)).toBeGreaterThan(0);
    expect(inspectImage(bytes)).toEqual(encodedInfo);
    expect(await inspectImageSilhouette(bytes)).toEqual({...encodedInfo,alphaBounds:[0,0,1,1]});
  }
});

test('JPEG metadata uses displayed dimensions for every Exif orientation',async()=>{
  for(const progressive of [false,true])for(let orientation=1;orientation<=8;orientation++){
    const bytes=jpeg({progressive,orientation}),swapped=orientation>=5;
    expect(inspectImage(bytes)).toEqual(encodedInfo);
    expect(await inspectImageSilhouette(bytes)).toEqual({mime:'image/jpeg',width:swapped?JPEG_HEIGHT:JPEG_WIDTH,
      height:swapped?JPEG_WIDTH:JPEG_HEIGHT,alphaBounds:[0,0,1,1]});
  }
  // Exif JPEGs do not need JFIF's APP0 marker.
  const exifOnly=withoutSegment(jpeg({orientation:6}),0xe0);
  expect(await inspectImageSilhouette(exifOnly)).toEqual({mime:'image/jpeg',width:JPEG_HEIGHT,height:JPEG_WIDTH,alphaBounds:[0,0,1,1]});
});

test('JPEG container gate rejects truncation, invalid segment bounds and unsupported coding',()=>{
  const bytes=jpeg();
  for(const length of [2,4,20,bytes.length-2,bytes.length-10])expect(()=>inspectImage(bytes.subarray(0,length))).toThrow('INVALID_IMAGE');
  expect(()=>inspectImage(Buffer.concat([bytes,Buffer.from([0])]))).toThrow('INVALID_IMAGE');
  for(const length of [0,1,65535]){
    const broken=Buffer.from(bytes);broken.writeUInt16BE(length,4);
    expect(()=>inspectImage(broken)).toThrow('INVALID_IMAGE');
  }
  for(const code of [0xc3,0xc6,0xc9]){
    const unsupported=Buffer.from(bytes);unsupported[marker(unsupported,0xc0)+1]=code;
    expect(()=>inspectImage(unsupported)).toThrow('IMAGE_FORMAT_REJECTED');
  }
  const deep=Buffer.from(bytes);deep[marker(deep,0xc0)+4]=12;
  expect(()=>inspectImage(deep)).toThrow('IMAGE_FORMAT_REJECTED');
});

test('JPEG dimensions and compressed byte limits are checked before pixel decoding',()=>{
  for(const offset of [5,7])for(const size of [0,4097]){
    const bytes=jpeg();bytes.writeUInt16BE(size,marker(bytes,0xc0)+offset);
    expect(()=>inspectImage(bytes)).toThrow('IMAGE_DIMENSIONS_REJECTED');
  }
  const oversized=Buffer.alloc(MAX_IMAGE_BYTES+1);oversized[0]=0xff;oversized[1]=0xd8;
  expect(()=>inspectImage(oversized)).toThrow('IMAGE_TOO_LARGE');
});

test('a bounded JPEG container still needs a successful pixel decode',async()=>{
  const broken=withoutSegment(jpeg(),0xdb);
  expect(inspectImage(broken)).toEqual(encodedInfo);
  await expect(inspectImageSilhouette(broken)).rejects.toThrow('INVALID_IMAGE');
});

test('JPEG source bytes, content ID and displayed metadata survive store restart',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'entaku-jpeg-'));
  try{
    const bytes=jpeg({progressive:true,orientation:6}),store=new AvatarStore(directory),image=await store.importImage(bytes);
    expect(image.assetId).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(image).toMatchObject({width:JPEG_HEIGHT,height:JPEG_WIDTH,mime:'image/jpeg',alphaBounds:[0,0,1,1],byteLength:bytes.length});
    const profile=await store.validateDraft({userId:'1',assetId:image.assetId,faceRect:[.25,.125,.5,.25],scale:1,offsetX:0,offsetY:0});
    expect(profile.image).toEqual({width:JPEG_HEIGHT,height:JPEG_WIDTH,mime:'image/jpeg',alphaBounds:[0,0,1,1]});
    const restarted=new AvatarStore(directory),restored=await restarted.get(image.assetId);
    expect(restored.bytes).toEqual(bytes);expect(restored.info).toEqual(image);
    expect(await restarted.importImage(bytes)).toEqual(image);
  }finally{await rm(directory,{recursive:true,force:true});}
});
