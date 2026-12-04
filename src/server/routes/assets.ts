import {GaussianPlyDataError} from '../../contracts/gaussian-errors.ts';
import {GAUSSIAN_LIMITS,validateGaussianFileSize} from '../../assets/gaussian-profile.ts';
import {MAX_STUDIO_UNPACKED_BYTES} from '../../studio/manifest.ts';
import {unpackStudioZip} from '../../studio/store.ts';
import {inspectImage,MAX_IMAGE_BYTES} from '../../assets/image.ts';
import {boundedBytes,boundedText,boundedFormData} from '../bounded-body.ts';
import {validOrigin} from '../security.ts';
import {json,headers,assetErrors} from '../http.ts';
import type {RouteContext,HttpRoute} from './context.ts';
export function assetRoutes(context:RouteContext):HttpRoute {
 const {studioStore,customAssets,avatars,serial,options:{engine}}=context;
 return async(request,url,port)=>{
      const gaussian=customAssets.gaussian;
      if(request.method==='GET'&&url.pathname==='/api/gaussian-assets'){
        try{return json(await gaussian.list());}catch{return json({error:'GAUSSIAN_INDEX_UNAVAILABLE'},500);}
      }
      const gsMatch=/^\/api\/gaussian-assets\/([a-f0-9]{64})(?:\/(file|export))?$/.exec(url.pathname);
      if(gsMatch&&(request.method==='GET'||(request.method==='POST'&&gsMatch[2]==='export'))){
        if(request.method==='POST'&&!validOrigin(request,port))return json({error:'ORIGIN_REJECTED'},403);
        try{
          if(gsMatch[2]==='file'){const file=await gaussian.file(gsMatch[1]!,url.searchParams.get('path')??'');return new Response(new Blob([file.bytes as Uint8Array<ArrayBuffer>]),{headers:headers(file.mime)});}
          if(gsMatch[2]==='export'){
            let manifest:unknown;if(request.method==='POST'){const body=await boundedText(request,GAUSSIAN_LIMITS.manifestBytes,'GAUSSIAN_FILE_TOO_LARGE');manifest=(JSON.parse(body) as {manifest?:unknown}).manifest;}
            const zip=await gaussian.exportZip(gsMatch[1]!,manifest);return new Response(new Blob([zip as Uint8Array<ArrayBuffer>]),{headers:{...headers('application/zip'),'Content-Disposition':'attachment; filename="entaku-avatar.zip"'}});
          }
          return json(await gaussian.asset(gsMatch[1]!));
        }catch(e){const code=e instanceof Error&&/^GAUSSIAN_[A-Z0-9_]+$/.test(e.message)?e.message:'GAUSSIAN_ASSET_NOT_FOUND';return json({error:code},code==='GAUSSIAN_FILE_TOO_LARGE'?413:request.method==='POST'?422:404);}
      }
      if(request.method==='POST'&&url.pathname==='/api/gaussian-assets/import'){
        if(!validOrigin(request,port))return json({error:'ORIGIN_REJECTED'},403);
        if(Number(request.headers.get('content-length')??0)>GAUSSIAN_LIMITS.archiveBytes+1024*1024)return json({error:'GAUSSIAN_ARCHIVE_TOO_LARGE'},413);
        return serial(async()=>{try{
          const form=await boundedFormData(request,GAUSSIAN_LIMITS.archiveBytes+1024*1024,'GAUSSIAN_ARCHIVE_TOO_LARGE'),archive=form.get('archive');
          if(archive instanceof File){if(archive.size>GAUSSIAN_LIMITS.archiveBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');return json(await gaussian.importZip(new Uint8Array(await archive.arrayBuffer())),201);}
          const splat=form.get('splat');if(!(splat instanceof File))throw new Error('GAUSSIAN_SOURCE_REQUIRED');
          validateGaussianFileSize(splat.name,splat.size);
          const extraFiles:File[]=[];let total=splat.size;
          for(const key of ['proxy','preview']){const file=form.get(key);if(file===null)continue;if(!(file instanceof File))throw new Error('GAUSSIAN_FILE_REJECTED');if(file.size>GAUSSIAN_LIMITS.fileBytes)throw new Error('GAUSSIAN_FILE_TOO_LARGE');extraFiles.push(file);total+=file.size;}
          const text=form.get('manifest');if(text!==null&&(typeof text!=='string'||new TextEncoder().encode(text).length>GAUSSIAN_LIMITS.manifestBytes))throw new Error('GAUSSIAN_MANIFEST_INVALID');
          if(total+(typeof text==='string'?new TextEncoder().encode(text).length:GAUSSIAN_LIMITS.manifestBytes)>GAUSSIAN_LIMITS.unpackedBytes)throw new Error('GAUSSIAN_ARCHIVE_TOO_LARGE');
          let manifest:unknown;try{manifest=text===null?undefined:JSON.parse(text as string);}catch{throw new Error('GAUSSIAN_MANIFEST_INVALID');}
          const extras=[];for(const file of extraFiles)extras.push({path:file.name,bytes:new Uint8Array(await file.arrayBuffer())});
          return json(await gaussian.importRaw({path:splat.name,bytes:new Uint8Array(await splat.arrayBuffer())},extras,manifest),201);
        }catch(e){const code=e instanceof Error&&/^GAUSSIAN_[A-Z0-9_]+$/.test(e.message)?e.message:'GAUSSIAN_IMPORT_FAILED';return json({error:code,...(e instanceof GaussianPlyDataError?{detail:e.detail}:{})},/TOO_LARGE|FILE_LIMIT/.test(code)?413:422);}},request.signal);
      }
      if (request.method === 'GET' && url.pathname === '/api/studio/bundles') {
        try{return json(await studioStore.list());}catch{return json({error:'STUDIO_INDEX_UNAVAILABLE'},500);}
      }
      const bundleMatch=/^\/api\/studio\/bundles\/([a-f0-9]{64})(\/file)?$/.exec(url.pathname);
      if(request.method==='GET'&&bundleMatch){
        try{
          if(!bundleMatch[2])return json(await studioStore.bundle(bundleMatch[1]!));
          const file=await studioStore.file(bundleMatch[1]!,url.searchParams.get('path')??'');
          return new Response(new Blob([file.bytes as Uint8Array<ArrayBuffer>]),{headers:headers(file.mime)});
        }catch{return json({error:'STUDIO_FILE_NOT_FOUND'},404);}
      }
      if(request.method==='POST'&&url.pathname==='/api/studio/import'){
        if(!validOrigin(request,port))return json({error:'ORIGIN_REJECTED'},403);
        return serial(async()=>{
          try{
            const form=await boundedFormData(request,MAX_STUDIO_UNPACKED_BYTES+2*1024*1024,'STUDIO_ARCHIVE_TOO_LARGE'),entry=form.get('entry');
            if(entry!==null&&typeof entry!=='string')throw new Error('STUDIO_ENTRY_REQUIRED');
            const archive=form.get('archive');
            let files;
            if(archive instanceof File){files=unpackStudioZip(new Uint8Array(await archive.arrayBuffer()));}
            else{
              const inputs=[...form.entries()].filter(([name])=>name.startsWith('file:'));
              if(inputs.length>256)throw new Error('STUDIO_FILE_LIMIT');
              files=await Promise.all(inputs.map(async([name,value])=>{
                const file:unknown=value;
                if(!(file instanceof File))throw new Error('STUDIO_FILE_REJECTED');
                return {path:name.slice(5),bytes:new Uint8Array(await file.arrayBuffer())};
              }));
            }
            return json(await studioStore.importFiles(files,entry||undefined),201);
          }catch(e){const code=e instanceof Error&&/^STUDIO_[A-Z_]+$/.test(e.message)?e.message:'STUDIO_IMPORT_FAILED';return json({error:code},/TOO_LARGE/.test(code)?413:422);}
        },request.signal);
      }
      if (request.method === 'POST' && url.pathname === '/api/assets') {
        if (!validOrigin(request,port)) return json({error:'ORIGIN_REJECTED'},403);
        const mediaType=request.headers.get('content-type')??'application/octet-stream';
        if (!['image/png','image/jpeg','image/webp','application/octet-stream'].includes(mediaType)) return json({error:'IMAGE_FORMAT_REJECTED'},415);
        if(Number(request.headers.get('content-length')??0)>MAX_IMAGE_BYTES)return json({error:'IMAGE_TOO_LARGE'},413);
        return serial(async()=>{
          try {
            const name=request.headers.get('x-entaku-filename');let filename:string|undefined;
            if(name!==null){if(!name||name.length>2048)throw new Error('ASSET_FILENAME_REJECTED');try{filename=decodeURIComponent(name);}catch{throw new Error('ASSET_FILENAME_REJECTED');}}
            const data=await boundedBytes(request,MAX_IMAGE_BYTES,'IMAGE_TOO_LARGE');
            if(mediaType!=='application/octet-stream'&&inspectImage(data).mime!==mediaType)throw new Error('IMAGE_FORMAT_REJECTED');
            return json(await customAssets.importImage(data,filename),201);
          }
          catch(e){const code=e instanceof Error&&assetErrors.has(e.message)?e.message:'ASSET_IMPORT_FAILED';return json({error:code},code==='IMAGE_TOO_LARGE'?413:422);}
        },request.signal);
      }
      const customMatch=/^\/api\/assets\/([a-f0-9]{64})$/.exec(url.pathname);
      if(request.method==='GET'&&customMatch){
        try{const {info,bytes}=await customAssets.get(customMatch[1]!);return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]),{headers:headers(info.mime)});}
        catch{return json({error:'ASSET_NOT_FOUND'},404);}
      }
      const avatarMatch = /^\/api\/avatars\/(\d{1,20})$/.exec(url.pathname);
      if (request.method === 'GET' && avatarMatch) {
        const person = engine.participant(avatarMatch[1]!);
        // A current participant can explicitly remove their icon. Only fall
        // back to per-VC history when no live participant record exists.
        let avatarUrl=person?.avatarUrl;
        if(!person){try{avatarUrl=engine.seatMember(avatarMatch[1]!).member?.avatarUrl;}catch{/* No confirmed current VC. */}}
        if (!avatarUrl) return json({ error: 'AVATAR_NOT_FOUND' }, 404);
        try { const data = await avatars.get(avatarUrl); return new Response(new Blob([data as Uint8Array<ArrayBuffer>]), { headers: headers('image/png') }); }
        catch { return json({ error: 'AVATAR_UNAVAILABLE' }, 502); }
      }
 };
}
