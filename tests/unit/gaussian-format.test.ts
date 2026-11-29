import {expect,test} from 'bun:test';
import {gzipSync,gunzipSync,zstdCompressSync} from 'node:zlib';
import {inspectGaussianSource} from '../../src/assets/gaussian-format.ts';
import {gaussianPly,gaussianSpz} from '../helpers/gaussian.ts';
import {GAUSSIAN_LIMITS,gaussianFileByteLimit,validateGaussianFileSize} from '../../src/assets/gaussian-profile.ts';
test('published SPZ v1-v4 layouts validate bounded counts and complete payloads',()=>{
  for(const v of [1,2,3,4] as const){const bytes=gaussianSpz(v,5);expect(inspectGaussianSource(bytes,'avatar.spz')).toMatchObject({format:'spz',splatCount:5});expect(()=>inspectGaussianSource(bytes.subarray(0,bytes.length-2),'avatar.spz')).toThrow('GAUSSIAN_SPZ_INVALID');}
  const header=Buffer.from(gunzipSync(gaussianSpz(3)));header.writeUInt32LE(5,4);expect(()=>inspectGaussianSource(gzipSync(header),'avatar.spz')).toThrow('GAUSSIAN_SPZ_VERSION_UNSUPPORTED');
  header.writeUInt32LE(3,4);header[14]=2;expect(()=>inspectGaussianSource(gzipSync(header),'avatar.spz')).toThrow('GAUSSIAN_SPZ_EXTENSION_UNSUPPORTED');
  header[14]=0;header.writeUInt32LE(1_000_001,8);expect(()=>inspectGaussianSource(gzipSync(header),'avatar.spz')).toThrow('GAUSSIAN_SPLAT_LIMIT');
});
test('SPZ v4 refuses forged stream sizes and decompression exceeding declared output',()=>{
  const bad=Buffer.from(gaussianSpz(4));bad.writeBigUInt64LE(2n**62n,32);expect(()=>inspectGaussianSource(bad,'avatar.spz')).toThrow('GAUSSIAN_SPZ_INVALID');
  const normal=Buffer.from(gaussianSpz(4)),oversized=zstdCompressSync(Buffer.alloc(4096));normal.writeBigUInt64LE(BigInt(oversized.length),32);normal.writeBigUInt64LE(60n,40);
  expect(()=>inspectGaussianSource(Buffer.concat([normal.subarray(0,48),oversized]),'avatar.spz')).toThrow('GAUSSIAN_SPZ_INVALID');
});
test('3DGS PLY requires Gaussian fields and finite nondegenerate rotations',()=>{
  const bytes=gaussianPly(2,30);expect(inspectGaussianSource(bytes,'avatar.ply')).toMatchObject({format:'ply',splatCount:30});
  const pointCloud=Buffer.from('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n');
  expect(()=>inspectGaussianSource(pointCloud,'avatar.ply')).toThrow('GAUSSIAN_PLY_NOT_3DGS');
  const cut=bytes.subarray(0,bytes.length-1);expect(()=>inspectGaussianSource(cut,'avatar.ply')).toThrow('GAUSSIAN_PLY_DATA_INVALID');
  const bad=Buffer.from(bytes),header=bad.indexOf('end_header\n')+11;bad.writeFloatLE(Infinity,header);expect(()=>inspectGaussianSource(bad,'avatar.ply')).toThrow('GAUSSIAN_PLY_DATA_INVALID');
  bad.writeFloatLE(0,header);for(let i=13;i<17;i++)bad.writeFloatLE(0,header+i*4);expect(()=>inspectGaussianSource(bad,'avatar.ply')).toThrow('GAUSSIAN_PLY_DATA_INVALID');
  const huge=Buffer.from(bytes);const text=huge.toString('utf8',0,header).replace('vertex 30','vertex 1000001');expect(()=>inspectGaussianSource(Buffer.concat([Buffer.from(text),huge.subarray(header)]),'avatar.ply')).toThrow('GAUSSIAN_SPLAT_LIMIT');
});
test('ascii GS remains supported while unknown formats and image-size assumptions are rejected',()=>{
  const names=['x','y','z','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
  const ascii=Buffer.from(`ply\nformat ascii 1.0\nelement vertex 1\n${names.map(n=>`property float ${n}`).join('\n')}\nend_header\n0 0 0 0 0 0 3 -3 -3 -3 1 0 0 0\n`);
  expect(inspectGaussianSource(ascii,'one.ply').splatCount).toBe(1);expect(()=>inspectGaussianSource(ascii,'one.splat')).toThrow('GAUSSIAN_FORMAT_UNSUPPORTED');
  expect(GAUSSIAN_LIMITS.fileBytes).toBeGreaterThan(32*1024*1024);
});

test('SPZ and PLY share an inclusive 512 MiB file-size limit; decoded and ordinary limits remain independent',()=>{
 const mib=1024*1024,limit=512*mib;
 expect(GAUSSIAN_LIMITS.sourceFileBytes).toBe(limit);
 for(const path of ['avatar.spz','nested/AVATAR.SPZ','avatar.ply','nested/AVATAR.PLY']){
  expect(gaussianFileByteLimit(path)).toBe(limit);
  expect(()=>validateGaussianFileSize(path,limit-1)).not.toThrow();
  expect(()=>validateGaussianFileSize(path,limit)).not.toThrow();
  expect(()=>validateGaussianFileSize(path,limit+1)).toThrow('GAUSSIAN_FILE_TOO_LARGE');
 }
 for(const path of ['proxy.glb','texture.png','avatar.spz.png','avatar.ply.glb','other.bin']){
  expect(gaussianFileByteLimit(path)).toBe(128*mib);
  expect(()=>validateGaussianFileSize(path,128*mib+1)).toThrow('GAUSSIAN_FILE_TOO_LARGE');
 }
 expect(GAUSSIAN_LIMITS.spzDecodedBytes).toBe(128*mib);
 expect(GAUSSIAN_LIMITS.splats).toBe(1_000_000);
 expect(GAUSSIAN_LIMITS.archiveBytes).toBeGreaterThan(limit);
 expect(GAUSSIAN_LIMITS.unpackedBytes).toBeGreaterThan(limit);
});

test('standard PLY accepts unused normals, endpoint opacity logits, narrow and flat Gaussians without rewriting bytes',()=>{
 const bytes=Buffer.from(gaussianPly(0,3)),start=bytes.indexOf('end_header\n')+11;
 bytes.writeFloatLE(NaN,start+3*4);bytes.writeFloatLE(Infinity,start+4*4);
 bytes.writeFloatLE(Infinity,start+9*4);bytes.writeFloatLE(-40,start+10*4);
 bytes.writeFloatLE(-Infinity,start+68+9*4);
 bytes.writeFloatLE(-Infinity,start+2*68+10*4);
 expect(inspectGaussianSource(bytes,'avatar.ply')).toMatchObject({format:'ply',splatCount:3});
 expect(inspectGaussianSource(Buffer.concat([bytes,Buffer.from([0,10,32])]),'avatar.ply').splatCount).toBe(3);
 const header=bytes.subarray(0,start).toString().replace('format binary_little_endian 1.0','format binary_little_endian 1.0\ncomment this is not end_header').replaceAll('\n','\r\n');
 expect(inspectGaussianSource(Buffer.concat([Buffer.from(header),bytes.subarray(start)]),'avatar.ply').splatCount).toBe(3);
});
test('PLY still rejects broken consumed attributes and reports exact location or length',()=>{
 const good=Buffer.from(gaussianPly(0,3)),start=good.indexOf('end_header\n')+11;
 for(const [attribute,value] of [[0,NaN],[6,Infinity],[9,NaN],[10,31],[13,NaN]] as const){
  const bytes=Buffer.from(good);bytes.writeFloatLE(value,start+68+attribute*4);
  try{inspectGaussianSource(bytes,'avatar.ply');throw Error('accepted bad data');}
  catch(error){expect((error as {message:string}).message).toBe('GAUSSIAN_PLY_DATA_INVALID');expect((error as {detail:string}).detail).toContain('頂点 2');}
 }
 const collapsed=Buffer.from(good);collapsed.writeFloatLE(-Infinity,start+10*4);collapsed.writeFloatLE(-Infinity,start+11*4);
 expect(()=>inspectGaussianSource(collapsed,'avatar.ply')).toThrow('GAUSSIAN_PLY_DATA_INVALID');
 const hugeRotation=Buffer.from(good);hugeRotation.writeFloatLE(1e30,start+13*4);
 expect(()=>inspectGaussianSource(hugeRotation,'avatar.ply')).toThrow('GAUSSIAN_PLY_DATA_INVALID');
 try{inspectGaussianSource(good.subarray(0,good.length-1),'avatar.ply');throw Error('accepted truncated data');}
 catch(error){expect((error as {detail:string}).detail).toContain('バイナリ長');}
 expect(()=>inspectGaussianSource(Buffer.concat([good,Buffer.from([1])]),'avatar.ply')).toThrow('GAUSSIAN_PLY_DATA_INVALID');
});
