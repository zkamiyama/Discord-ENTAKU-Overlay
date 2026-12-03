import {expect,test} from 'bun:test';
import {zipSync} from 'fflate';
import {packEnvironmentArchive,unpackEnvironmentArchive} from '../../src/environment/archive.ts';
import {ENVIRONMENT_LIMITS} from '../../src/environment/types.ts';

const json=new TextEncoder().encode('{}');
const id='a'.repeat(64);
const root=`assets/studios/${id}/`;
const archive=(entries:ReadonlyArray<readonly [string,Uint8Array]>)=>zipSync(Object.fromEntries([['entaku.json',json],...entries]),{level:0});

test('portable archive preserves original UTF-8 names and source directories byte for byte',async()=>{
  const entries=new Map<string,Uint8Array>([['entaku.json',json],[`${root}モデル/円卓.gltf`,new Uint8Array([0,1,2])],
    [`${root}テクスチャ/顔 😀.png`,new Uint8Array([3,4,5])],[`assets/images/${id}/出演者.jpg`,new Uint8Array([6,7])]]);
  const restored=await unpackEnvironmentArchive(await packEnvironmentArchive(entries));
  expect([...restored.keys()]).toEqual([...entries.keys()]);
  for(const [name,bytes] of entries)expect(restored.get(name)).toEqual(bytes);
});

test('portable archive rejects traversal, platform aliases and file-directory collisions',async()=>{
  const invalid=['../outside.png','/absolute.png','C:/outside.png','folder\\outside.png','folder/../outside.png',
    './image.png','folder//image.png','NUL.png','con.txt','LPT1.jpg','trailing./image.png','trailing /image.png',
    'body.png:stream','image?.png','bad\u0000.png'];
  for(const relative of invalid){
    const name=root+relative;
    await expect(packEnvironmentArchive(new Map([['entaku.json',json],[name,json]]))).rejects.toThrow();
    await expect(unpackEnvironmentArchive(archive([[name,json]]))).rejects.toThrow();
  }
  for(const pair of [['Face.png','face.png'],['Cafe\u0301.png','Café.png'],['textures','textures/body.png'],['Textures/one.png','textures/two.png']]){
    const entries=pair.map(path=>[root+path,json] as const);
    await expect(packEnvironmentArchive(new Map([['entaku.json',json],...entries]))).rejects.toThrow();
    await expect(unpackEnvironmentArchive(archive(entries))).rejects.toThrow();
  }
});

test('UTF-8 filenames are decoded strictly and central/local names must agree',async()=>{
  const bytes=archive([[root+'素材.png',json]]);
  const nameBytes=new TextEncoder().encode(root+'素材.png');
  const locate=(source:Uint8Array,needle:Uint8Array):number[]=>{
    const found:number[]=[];
    for(let at=0;at<=source.length-needle.length;at++)if(needle.every((byte,index)=>source[at+index]===byte))found.push(at);
    return found;
  };
  const positions=locate(bytes,nameBytes);expect(positions).toHaveLength(2);
  // Preserve entry lengths and all data/CRC fields; only the name encoding is invalid.
  const corrupt=bytes.slice(),nonAscii=new TextEncoder().encode(root).length;
  for(const at of positions)corrupt[at+nonAscii]=0xff;
  await expect(unpackEnvironmentArchive(corrupt)).rejects.toThrow();
  const mismatch=bytes.slice();mismatch[positions[1]!+nameBytes.length-1]='x'.charCodeAt(0);
  await expect(unpackEnvironmentArchive(mismatch)).rejects.toThrow();
});

test('portable archive rejects symlink members and counts physical copies toward the entry limit',async()=>{
  const symlink=archive([[root+'model.gltf',json]]),view=new DataView(symlink.buffer,symlink.byteOffset,symlink.byteLength);
  for(let at=0;at+46<=symlink.length;at++)if(view.getUint32(at,true)===0x02014b50){
    const length=view.getUint16(at+28,true),name=new TextDecoder().decode(symlink.subarray(at+46,at+46+length));
    if(name.startsWith(root))view.setUint32(at+38,(0xa000<<16)>>>0,true);
  }
  await expect(unpackEnvironmentArchive(symlink)).rejects.toThrow();
  const files=new Map<string,Uint8Array>([['entaku.json',json]]),shared=new Uint8Array([42]);
  for(let index=0;index<ENVIRONMENT_LIMITS.files;index++)files.set(`${root}copy-${index}.bin`,shared);
  await expect(packEnvironmentArchive(files)).rejects.toThrow('ENVIRONMENT_FILE_LIMIT');
});
