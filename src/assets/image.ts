export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 4096;
/** Shared by the body shader and the full-resolution silhouette measurement. */
export const IMAGE_ALPHA_CUTOFF = .1;
export const IMAGE_ALPHA_THRESHOLD = Math.ceil(255 * IMAGE_ALPHA_CUTOFF);
/** Normalised pixel-edge bounds: x, y, width, height. Null means no visible pixel. */
export type ImageAlphaBounds = readonly [number, number, number, number];
export interface ImageInfo {
  width: number; height: number; mime: 'image/png' | 'image/webp' | 'image/jpeg';
  /** Absent only in older profiles. Calculated from the stored image bytes. */
  alphaBounds?: ImageAlphaBounds | null;
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n; for (let i = 0; i < 8; i++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0;
}
function dimensions(width: number, height: number, mime: ImageInfo['mime']): ImageInfo {
  if (width < 1 || height < 1 || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) throw new Error('IMAGE_DIMENSIONS_REJECTED');
  return { width, height, mime };
}
/** Walk JPEG segments without decoding pixels or interpreting Exif. Entropy
 * bytes are opaque; only stuffing/restart markers and segment bounds matter. */
function inspectJpeg(b:Buffer):ImageInfo {
  let offset=2,segments=0,scans=0,info:ImageInfo|undefined;
  while(offset<b.length){
    if(b[offset++]!==0xff)throw new Error('INVALID_IMAGE');
    while(b[offset]===0xff)offset++;
    const marker=b[offset++];
    if(marker===0xd9){
      if(!info||!scans||offset!==b.length)throw new Error('INVALID_IMAGE');
      return info;
    }
    if(marker===undefined||marker===0||marker===0xd8||marker===1||(marker>=0xd0&&marker<=0xd7)||
      ++segments>4096||offset+2>b.length)throw new Error('INVALID_IMAGE');
    const size=b.readUInt16BE(offset),end=offset+size;
    if(size<2||end>b.length)throw new Error('INVALID_IMAGE');
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
      if(![0xc0,0xc1,0xc2].includes(marker))throw new Error('IMAGE_FORMAT_REJECTED');
      if(info||size<8)throw new Error('INVALID_IMAGE');
      if(b[offset+2]!==8)throw new Error('IMAGE_FORMAT_REJECTED');
      const components=b[offset+7]!;
      if(![1,3,4].includes(components)||size!==8+3*components)throw new Error('INVALID_IMAGE');
      info=dimensions(b.readUInt16BE(offset+5),b.readUInt16BE(offset+3),'image/jpeg');
    }
    if(marker===0xda){
      if(!info||size<6||!b[offset+2]||b[offset+2]!>4||size!==6+2*b[offset+2]!)throw new Error('INVALID_IMAGE');
      scans++;offset=end;
      // Progressive JPEGs have several scans, separated by ordinary segments.
      while(offset<b.length){
        const next=b.indexOf(0xff,offset);if(next<0)throw new Error('INVALID_IMAGE');
        let code=next+1;while(b[code]===0xff)code++;
        const value=b[code];if(value===undefined)throw new Error('INVALID_IMAGE');
        if(value===0||(value>=0xd0&&value<=0xd7)){offset=code+1;continue;}
        offset=next;break;
      }
    }else offset=end;
  }
  throw new Error('INVALID_IMAGE');
}
/** Check container structure and encoded dimensions before decoding. Displayed
 * JPEG dimensions after Exif orientation come from inspectImageSilhouette. */
export function inspectImage(input: Uint8Array): ImageInfo {
  if (input.byteLength > MAX_IMAGE_BYTES) throw new Error('IMAGE_TOO_LARGE');
  const b = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if(b.length>=2&&b[0]===0xff&&b[1]===0xd8)return inspectJpeg(b);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    let offset = 8, info: ImageInfo | undefined, ended = false, data = false, chunks = 0;
    while (offset < b.length) {
      if (++chunks > 4096 || offset + 12 > b.length) throw new Error('INVALID_IMAGE');
      const size = b.readUInt32BE(offset), end = offset + 12 + size;
      if (end > b.length) throw new Error('INVALID_IMAGE');
      const type = b.toString('ascii', offset + 4, offset + 8);
      if (crc32(b.subarray(offset + 4, end - 4)) !== b.readUInt32BE(end - 4)) throw new Error('INVALID_IMAGE');
      if (['acTL', 'fcTL', 'fdAT'].includes(type)) throw new Error('ANIMATED_IMAGE_REJECTED');
      if (!info && type !== 'IHDR') throw new Error('INVALID_IMAGE');
      if (type === 'IHDR') {
        if (info || size !== 13) throw new Error('INVALID_IMAGE');
        const depth = b[offset + 16]!, color = b[offset + 17]!;
        const depths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
        if (!depths[color]?.includes(depth) || b[offset + 18] !== 0 || b[offset + 19] !== 0 || b[offset + 20]! > 1) throw new Error('INVALID_IMAGE');
        info = dimensions(b.readUInt32BE(offset + 8), b.readUInt32BE(offset + 12), 'image/png');
      }
      if (type === 'IDAT' && size > 0) data = true;
      if (type === 'IEND') { if (size !== 0 || end !== b.length) throw new Error('INVALID_IMAGE'); ended = true; }
      offset = end;
    }
    if (!info || !data || !ended) throw new Error('INVALID_IMAGE');
    return info;
  }
  if (b.length >= 20 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    if (b.readUInt32LE(4) + 8 !== b.length) throw new Error('INVALID_IMAGE');
    let offset = 12, info: ImageInfo | undefined, canvas: ImageInfo | undefined, chunks = 0;
    while (offset < b.length) {
      if (++chunks > 1024 || offset + 8 > b.length) throw new Error('INVALID_IMAGE');
      const type = b.toString('ascii', offset, offset + 4), size = b.readUInt32LE(offset + 4), p = offset + 8;
      const end = p + size + (size & 1); if (end > b.length) throw new Error('INVALID_IMAGE');
      if (type === 'ANIM' || type === 'ANMF') throw new Error('ANIMATED_IMAGE_REJECTED');
      if (type === 'VP8X') {
        if (offset !== 12 || size !== 10 || canvas || (b[p]! & 0xc1) !== 0) throw new Error('INVALID_IMAGE');
        if (b[p]! & 2) throw new Error('ANIMATED_IMAGE_REJECTED');
        canvas = dimensions(1 + b.readUIntLE(p + 4, 3), 1 + b.readUIntLE(p + 7, 3), 'image/webp');
      } else if (type === 'VP8L') {
        if (info || size < 5 || b[p] !== 0x2f || (b[p + 4]! & 0xe0)) throw new Error('INVALID_IMAGE');
        const packed = b.readUInt32LE(p + 1);
        info = dimensions(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff), 'image/webp');
      } else if (type === 'VP8 ') {
        if (info || size < 10 || (b[p]! & 1) || b.toString('hex', p + 3, p + 6) !== '9d012a') throw new Error('INVALID_IMAGE');
        info = dimensions(b.readUInt16LE(p + 6) & 0x3fff, b.readUInt16LE(p + 8) & 0x3fff, 'image/webp');
      }
      offset = end;
    }
    if (!info || (canvas && (canvas.width !== info.width || canvas.height !== info.height))) throw new Error('INVALID_IMAGE');
    return info;
  }
  throw new Error('IMAGE_FORMAT_REJECTED');
}
