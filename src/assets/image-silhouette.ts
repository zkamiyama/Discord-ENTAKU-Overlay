import { Image } from 'imagescript';
import { inspectImage, MAX_IMAGE_SIDE, IMAGE_ALPHA_THRESHOLD, type ImageAlphaBounds, type ImageInfo } from './image.ts';

export function rgbaAlphaBounds(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): ImageAlphaBounds | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || rgba.length !== width * height * 4) throw new Error('INVALID_IMAGE');
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (rgba[(y * width + x) * 4 + 3]! < IMAGE_ALPHA_THRESHOLD) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return right < left ? null : [left / width, top / height, (right + 1 - left) / width, (bottom + 1 - top) / height];
}

/** Server-only decoder. Keep this out of the browser's image/profile modules.
 * The container gate rejects animation and oversized images before decoding;
 * the codec also enforces the pixel cap before allocating its RGBA buffer. */
export async function inspectImageSilhouette(input: Uint8Array): Promise<ImageInfo> {
  const info = inspectImage(input);
  try {
    const decoded = await Image.decode(input, {
      maxPixels: MAX_IMAGE_SIDE * MAX_IMAGE_SIDE, threads: 1,
      applyOrientation: true, applyColorProfile: false, gainMap: false,
    });
    const sameSize=decoded.width===info.width&&decoded.height===info.height;
    // ImageScript applies all Exif rotations/mirrors. A quarter turn swaps the
    // encoded sides; profiles must use the dimensions browsers actually show.
    const rotatedJpeg=info.mime==='image/jpeg'&&decoded.width===info.height&&decoded.height===info.width;
    if(!sameSize&&!rotatedJpeg)throw new Error('INVALID_IMAGE');
    return { ...info, width:decoded.width, height:decoded.height, alphaBounds: rgbaAlphaBounds(decoded.bitmap, decoded.width, decoded.height) };
  } catch (error) { throw new Error('INVALID_IMAGE', { cause: error }); }
}
