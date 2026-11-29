import type {SparkRenderer} from '@sparkjsdev/spark';

/** Spark 2.4 has no public error callback. Public update() does not own its
 * detached LoD, delayed sort and autoUpdate promises; all three report through
 * this native disposal guard. Keep their normal scheduling/rendering intact
 * and route active-view failures to the runtime's bounded recovery instead.
 * This narrow adapter must fail closed if the pinned Spark contract changes.
 */
export function installGaussianAsyncErrors(view:SparkRenderer,failed:(error:unknown)=>void):void {
 const native=view as unknown as {isDisposed:boolean;dropErrorIfDisposed:(error:unknown)=>void};
 if(typeof native.isDisposed!=='boolean'||typeof native.dropErrorIfDisposed!=='function')throw new Error('SPARK_2_4_ERROR_HOOK_CHANGED');
 native.dropErrorIfDisposed=error=>{if(!native.isDisposed)failed(error);};
}
