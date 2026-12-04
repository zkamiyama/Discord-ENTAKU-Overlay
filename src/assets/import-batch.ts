/** A staged environment package can reopen a private file for publication.
 * Keep only metadata across batch admission while preserving the eager API for
 * ordinary asset imports. Verify a reopened snapshot against its planned ID. */
export type ImportInput<T>=T|(()=>Promise<T>);
export async function prepareImportBatch<T extends object,P,M>(
  input:readonly ImportInput<T>[],prepare:(value:T)=>P|Promise<P>,metadata:(item:P)=>M,identity:(meta:M)=>string,
){
  const order:string[]=[],items=new Map<string,{meta:M;load:()=>Promise<P>}>();
  for(const entry of input){
    if(typeof entry==='function'){
      const read=entry as ()=>Promise<T>;
      const meta=metadata(await prepare(await read())),id=identity(meta);
      items.set(id,{meta,load:async()=>{
        const current=await prepare(await read());
        if(identity(metadata(current))!==id)throw new Error('ASSET_SOURCE_CHANGED');
        return current;
      }});
      order.push(id);
    }else{
      const item=await prepare(entry),meta=metadata(item),id=identity(meta);
      items.set(id,{meta,load:async()=>item});order.push(id);
    }
  }
  return {order,items};
}
