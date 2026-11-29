import {STATE_PROTOCOL} from '../../contracts/state-stream.ts';
import {VERSION} from '../../version.ts';
import {json,headers} from '../http.ts';
import type {RouteContext,HttpRoute} from './context.ts';
export function statusRoutes(context:RouteContext):HttpRoute {
 const {vcChat,diagnostic,recording,presets,now}=context;
 return async(request,url)=>{
      if (request.method === 'GET' && url.pathname === '/api/health') return json({ application: 'Discord ENTAKU Overlay', version: VERSION, protocolVersion: STATE_PROTOCOL });
      if(request.method==='GET'&&url.pathname==='/api/vc-chat')return json(vcChat.snapshot());
      if(request.method==='GET'&&url.pathname==='/api/seat-members'){
        try{return json(context.options.engine.seatMembers(url.searchParams.get('query')??'',url.searchParams.get('after')??undefined));}
        catch(error){
          const code=error instanceof Error&&['NO_CHANNEL','MEMBERSHIP_UNCONFIRMED','REPLAY_READ_ONLY','INVALID_MEMBER_QUERY'].includes(error.message)?error.message:'MEMBER_LIST_UNAVAILABLE';
          return json({error:code},422);
        }
      }
      const memberMatch=/^\/api\/seat-members\/([^/]+)$/.exec(url.pathname);
      if(request.method==='GET'&&memberMatch){
        try{return json(context.options.engine.seatMember(memberMatch[1]!));}
        catch(error){
          const code=error instanceof Error&&['NO_CHANNEL','MEMBERSHIP_UNCONFIRMED','REPLAY_READ_ONLY','INVALID_DISCORD_USER_ID'].includes(error.message)?error.message:'MEMBER_LOOKUP_UNAVAILABLE';
          return json({error:code},422);
        }
      }
      if(request.method==='GET'&&url.pathname==='/api/diagnostics'){
        return json(diagnostic());
      }
      if(request.method==='GET'&&url.pathname==='/api/replay/export'){
        try{return new Response(recording.export(now()),{headers:headers('application/x-ndjson; charset=utf-8')});}
        catch{return json({error:'RECORDING_EMPTY'},422);}
      }
      if(request.method==='GET'&&url.pathname==='/api/presets'){
        try{return json({items:await presets.list()});}catch{return json({error:'PRESET_INDEX_UNAVAILABLE'},500);}
      }
 };
}
