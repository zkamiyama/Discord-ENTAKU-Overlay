import {expect,test} from 'bun:test';
import {createHash} from 'node:crypto';
import {readEnvironmentMultipart} from '../../src/server/environment-multipart.ts';

test('multipart streams larger archives past the envelope budget and accepts fields after the ZIP',async()=>{
 const bytes=Buffer.alloc(4*1024*1024,65),hash=createHash('sha256'),boundary='entaku-transfer-78c4';
 const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="archive"; filename="setup.zip"\r\nContent-Type: application/zip\r\n\r\n'),bytes,
  Buffer.from('\r\n--'+boundary+'\r\nContent-Disposition: form-data; name="expectedGeneration"\r\n\r\n12\r\n--'+boundary+'--\r\n')]);
 let offset=0;
 const stream=new ReadableStream<Uint8Array>({pull(controller){
  if(offset===body.length){controller.close();return;}
  const part=body.subarray(offset,offset+4093);offset+=part.length;controller.enqueue(part);
 }});
 const request=new Request('http://localhost/',{method:'POST',body:stream,headers:{'Content-Type':'multipart/form-data; boundary='+boundary}});
 const fields=new Map<string,string>();let size=0;
 await readEnvironmentMultipart(request,['expectedGeneration'],fields,async chunk=>{size+=chunk.length;hash.update(chunk);},request.signal);
 expect(size).toBe(bytes.length);expect(hash.digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
 expect(fields.get('expectedGeneration')).toBe('12');
});
