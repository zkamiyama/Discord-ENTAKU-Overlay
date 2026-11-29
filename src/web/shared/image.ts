import {runWithDeadline} from './request.ts';

/** Native bitmap decoding cannot be cancelled. A timed-out or retired editor
 * stops waiting immediately and closes any bitmap that finishes afterwards. */
export function decodeImage(source:ImageBitmapSource,signal?:AbortSignal,options?:ImageBitmapOptions,timeoutMs=15000):Promise<ImageBitmap>{
 return runWithDeadline(()=>createImageBitmap(source,options),timeoutMs,signal,bitmap=>bitmap.close());
}
