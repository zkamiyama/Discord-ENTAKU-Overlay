import {createHash} from 'node:crypto';
import {boundedText} from '../bounded-body.ts';
import {MAX_COMMAND_BYTES,MAX_STUDIO_COMMAND_BYTES} from '../payload-limits.ts';
import {parseCommand} from '../../contracts/commands.ts';
import type {ProviderEvent} from '../../contracts/domain.ts';
import {capturePreset} from '../../presets/schema.ts';
import {DEFAULT_STUDIO_SCENE} from '../../studio/manifest.ts';
import {demoParticipant} from '../../replay/demo.ts';
import {validOrigin} from '../security.ts';
import {json,assetErrors} from '../http.ts';
import type {RouteContext,HttpRoute} from './context.ts';
export function commandRoute(context:RouteContext):HttpRoute {
 const {options,now,settings,presets,recording,broadcast,serial}=context;
 const {engine}=options;
 const replies=new Map<string,{digest:string;result:unknown}>();let demoId=1000;
 const activeRequests=new Map<string,{digest:string;result:Promise<Response>}>();
 const applyDemo=(event:ProviderEvent)=>{engine.apply(event,now());};
 return async(request,url,port)=>{
      if (request.method === 'POST' && url.pathname === '/api/commands') {
        if (!validOrigin(request, port)) return json({ error: 'ORIGIN_REJECTED' }, 403);
                if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'JSON_REQUIRED' }, 415);
        let raw:string,c:ReturnType<typeof parseCommand>;
        try{
          raw=await boundedText(request,MAX_STUDIO_COMMAND_BYTES);
          const value=JSON.parse(raw);
          if(value?.type!=='studio-set'&&Buffer.byteLength(raw)>MAX_COMMAND_BYTES)throw new Error('COMMAND_TOO_LARGE');
          c=parseCommand(value);
        }
        catch(error){
          if(error instanceof Error&&error.message==='COMMAND_TOO_LARGE')return json({error:'COMMAND_TOO_LARGE'},413);
          return json({error:error instanceof Error&&error.message==='INVALID_COMMAND'?'INVALID_COMMAND':'COMMAND_REJECTED'},422);
        }
        const digest=createHash('sha256').update(raw).digest('hex');
        if(request.signal.aborted)return json({error:'REQUEST_CANCELLED'},503);
        const prior=replies.get(c.requestId);
        if(prior)return prior.digest===digest?json(prior.result):json({error:'REQUEST_ID_CONFLICT'},409);
        const active=activeRequests.get(c.requestId);
        if(active)return active.digest===digest?(await active.result).clone():json({error:'REQUEST_ID_CONFLICT'},409);
        const execute=async()=>{
          if(request.signal.aborted)return json({error:'REQUEST_CANCELLED'},503);
          if (c.expectedRevision !== engine.currentRevision) return json({ error: 'REVISION_CONFLICT', revision: engine.currentRevision }, 409);
        try {
          const current = now();let extra:Record<string,unknown>={};
          if(c.type==='preset-save'){
            const preset=capturePreset(engine.snapshot(),c.theme);
            extra={presetName:await presets.create(c.name,preset),presetSignature:JSON.stringify(preset)};
          }else if(c.type==='preset-apply'){
            extra=await settings.preset(c.name,c.expectedRevision);
          }else if(c.type==='record-start')recording.start(engine.snapshot(now()));
          else if(c.type==='record-stop')recording.stop(now());
          else if(c.type==='replay-control'&&options.replay){
            await options.replay.control({action:c.action,value:c.value});
          } else if(c.type==='studio-set'||c.type==='studio-reset'){
            await settings.scene(c.type==='studio-reset'?DEFAULT_STUDIO_SCENE:c.scene,c.expectedRevision);
          } else if(c.type==='avatar-set'){
            await settings.avatar(c.profile,c.expectedRevision);
          } else if(c.type==='avatar-reset'){
            await settings.resetAvatar(c.userId,c.expectedRevision);
          } else if(c.type==='mode')engine.control({type:'mode',mode:c.mode},c.expectedRevision,current);
          else if(c.type==='seat-reserve')settings.reserveMembers(c.channelId,c.sessionId,c.userIds,c.expectedRevision);
          else if(c.type==='seat-reserve-id')settings.reserveMemberId(c.channelId,c.sessionId,c.userId,c.label,c.expectedRevision);
          else if(c.type==='seat-visibility')settings.setSeatVisibility(c.channelId,c.sessionId,c.userId,c.visible,c.expectedRevision);
          else if(c.type==='seat-move')engine.control({type:'seat-move',userId:c.userId,slotIndex:c.slotIndex},c.expectedRevision,current);
          else if(c.type==='moderators')engine.control({type:'moderators',userIds:c.userIds},c.expectedRevision,current);
          else if(c.type==='wide')engine.control({type:'shot',shot:{kind:'WIDE',userIds:[]}},c.expectedRevision,current);
          else if(c.type==='overview')engine.control({type:'overview'},c.expectedRevision,current);
          else if(c.type==='single')engine.control({type:'shot',shot:{kind:'SINGLE',userIds:[c.userId]}},c.expectedRevision,current);
          else if(c.type==='release')engine.control({type:'release',userId:c.userId},c.expectedRevision,current);
          else if(c.type==='new-session')engine.control({type:'new-session'},c.expectedRevision,current);
          else if (c.type === 'retry' && options.retry) options.retry();
          else if (engine.source === 'demo' && c.type === 'demo-add') {
            const occupied = new Set([
              ...engine.snapshot().participants.map(p => p.userId),
              ...engine.sessions().flatMap(s => [...s.reservations.map(r => r.userId), ...s.waitingUserIds, ...(s.hiddenUserIds??[])]),
            ]);
            while (occupied.has(String(++demoId))) { /* Do not reuse a restored reservation. */ }
            const id = String(demoId);
            applyDemo({ type: 'participant-upsert', participant: demoParticipant(id), sourceGeneration: 1, receivedAtMs: current });
          } else if (engine.source === 'demo' && (c.type==='demo-speaking'||c.type==='demo-presence')) {
            const reserved=engine.snapshot().session.reservations.find(r=>r.userId===c.userId);
            const person = engine.participant(c.userId)??(c.type==='demo-presence'&&c.present&&reserved?.member?{...demoParticipant(c.userId,reserved.member.displayName),username:reserved.member.username,channelId:engine.snapshot().session.channelId}:undefined);
            if (!person) throw new Error('TARGET_NOT_PRESENT');
            if(c.type==='demo-speaking')applyDemo({ type: 'speaking', userId: person.userId, state: c.active ? 'active' : 'inactive', sourceGeneration: 1, receivedAtMs: current });
            else applyDemo(c.present
              ? { type: 'participant-upsert', participant: person, sourceGeneration: 1, receivedAtMs: current }
              : { type: 'participant-left', userId: person.userId, sourceGeneration: 1, receivedAtMs: current });
          } else throw new Error('INVALID_COMMAND');
          options.onChange?.(); broadcast();
          const result = { requestId: c.requestId, revision: engine.currentRevision, ok: true,...extra };
          if (replies.size >= 256) replies.delete(replies.keys().next().value!);
          replies.set(c.requestId, { digest, result }); return json(result);
        } catch (error) {
          const code = error instanceof Error && (/^(STUDIO|PRESET|SETTINGS|GAUSSIAN)_[A-Z0-9_]+$/.test(error.message) || assetErrors.has(error.message) || ['REVISION_CONFLICT','INVALID_COMMAND','TARGET_NOT_PRESENT','CANNOT_RELEASE_PRESENT_USER','RESERVATION_NOT_FOUND','RESERVATION_EXISTS','RESERVATION_MEMBER_UNKNOWN','SEAT_CAPACITY_REACHED','SEAT_CONTEXT_CHANGED','SEAT_MEMBER_HIDDEN','SEAT_VISIBILITY_LIMIT_REACHED','INVALID_RESERVATION_SELECTION','INVALID_DISCORD_USER_ID','INVALID_SEAT_LABEL','REPLAY_READ_ONLY','INVALID_SEAT_TARGET','NO_CHANNEL','MEMBERSHIP_UNCONFIRMED','INVALID_MODERATORS','CANNOT_RECORD_REPLAY','RECORDING_ALREADY_ACTIVE','INVALID_REPLAY_TIME','INVALID_REPLAY_RATE'].includes(error.message)) ? error.message : 'COMMAND_REJECTED';
          const status=/_CONFLICT$|_CONTEXT_CHANGED$/.test(code)?409:/_WRITE_FAILED$/.test(code)?500:422;
          return json({ error: code }, status);
        }
        };
        // These synchronous on-air controls must not wait for disk validation or
        // uploads. Their revision change also invalidates an older settings draft.
        // Reserve the ID before admission, including while the writer is busy.
        // Each waiter gets its own body; failures and cancellations release the ID.
        const result=Promise.resolve().then(()=>c.type==='mode'||c.type==='wide'||c.type==='overview'||c.type==='single'?execute():serial(execute,request.signal));
        activeRequests.set(c.requestId,{digest,result});
        try{return (await result).clone();}finally{activeRequests.delete(c.requestId);}
      }
 };
}
