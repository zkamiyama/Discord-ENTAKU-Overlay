import {collectStudioCollisionBoxes} from '../studio/collision-proxies.ts';
import {MAX_MODEL_COLLISION_BOXES,MAX_STUDIO_COLLISION_BOXES,STUDIO_COLLISION_VERSION,type StudioCollisionBox,type StudioScene} from '../../studio/manifest.ts';
import {SETTINGS_ERROR_MESSAGES} from './settings-errors.ts';
import * as THREE from 'three';
import {loadStudioBundle,disposeObject} from '../studio/loader.ts';
import type {StudioClient} from '../shared/client.ts';
import type {AppSnapshot} from '../../contracts/domain.ts';
const get=<T extends HTMLElement>(id:string)=>document.getElementById(id) as T;
type CollisionBuilder=(bundleId:string,limit:number,signal:AbortSignal,generate:boolean)=>Promise<StudioCollisionBox[]>;
type CollisionJob={state:AppSnapshot;sceneKey:string;connection:AbortSignal;abort:AbortController;signal:AbortSignal;saving:boolean};
const collisionCurrent=(model:Extract<StudioScene['objects'][number],{kind:'model'}>)=>model.collisionVersion===STUDIO_COLLISION_VERSION&&model.collisionBoxes!==undefined;
const collisionContextChanged=()=>new Error('STUDIO_COLLISION_CONTEXT_CHANGED');
/** Parse with the official loader without a WebGL context when possible.
 * Only GPU-dependent texture transcoding needs a temporary validation renderer. */
export class StudioPanel {
 private busy=false;private key='uninitialized';private generation=0;
 private disposed=false;private collisionJob?:CollisionJob;
 private readonly collisionAttempts=new Set<string>();
 constructor(private client:StudioClient,private readonly collisionBuilder?:CollisionBuilder){
  for(const id of ['studio-files','studio-folder'])get<HTMLInputElement>(id).onchange=()=>void this.load(get<HTMLInputElement>(id));
  get('studio-pick').onclick=()=>get<HTMLInputElement>('studio-files').click();
  get('studio-folder-pick').onclick=()=>get<HTMLInputElement>('studio-folder').click();
  get('studio-reset').onclick=()=>void this.reset();
  get<HTMLSelectElement>('studio-speaker-model').onchange=()=>this.syncSpeakerSelection(this.client.state);
  get('studio-speaker-apply').onclick=()=>void this.saveSpeaker();
  get<HTMLInputElement>('studio-collision-enabled').onchange=()=>void this.saveCollisionEnabled();
  get('studio-collision-build').onclick=()=>void this.rebuildCollisions();
  window.addEventListener('pagehide',()=>{this.disposed=true;this.generation++;this.collisionJob?.abort.abort(collisionContextChanged());},{once:true});
 }
 update(state:AppSnapshot):void {
  if(this.disposed)return;
  if(this.collisionJob&&!this.collisionJob.saving&&!this.currentCollisionJob(this.collisionJob))this.collisionJob.abort.abort(collisionContextChanged());
  const models=state.studio.objects.filter(o=>o.kind==='model');
  if(!this.busy){
   get<HTMLInputElement>('studio-collision-enabled').checked=state.studio.cardCollisionEnabled!==false;
   get<HTMLButtonElement>('studio-collision-build').disabled=!models.length||!this.client.connected||this.client.environmentPreview;
  }
  const generated=models.reduce((n,m)=>n+(collisionCurrent(m)?m.collisionBoxes!.length:0),0),outdated=models.filter(m=>!collisionCurrent(m)).length;
  get('studio-collision-status').textContent=generated+'個のモデル判定箱'+(outdated?' / 更新待ち '+outdated+'モデル（古い判定は使用しません）':'');
  if(outdated&&state.studio.cardCollisionEnabled!==false&&!this.busy&&this.client.connected&&!this.client.environmentPreview&&!this.collisionAttempts.has(this.collisionAttemptKey(state)))void this.rebuildCollisions(true);
  const key=models.map(m=>m.bundleId+':'+m.id+':'+(m.speakerUserId??'')).join(',');
  const displayKey=key+'|'+!!state.studio.broadcast?.enabled+'|'+state.participants.map(p=>p.userId+':'+p.displayName).join(',');
  if(displayKey===this.key)return;this.key=displayKey;const token=++this.generation;
  this.syncSpeakerModels(state);
  get('studio-current').textContent=models.length?'読み込み済みのモデル':state.studio.broadcast?.enabled?'標準セット':'背景なし';
  if(models.length)void this.client.localJson<{entry:string}>('/api/studio/bundles/'+models[0]!.bundleId).then(b=>{if(token===this.generation)get('studio-current').textContent=b.entry+(models.length>1?` ほか${models.length-1}個`:'');}).catch(()=>{});
 }
 private lock(value:boolean){this.busy=value;for(const id of ['studio-files','studio-folder','studio-reset','studio-pick','studio-folder-pick','studio-speaker-model','studio-speaker-user','studio-speaker-apply','studio-collision-enabled','studio-collision-build'])(get(id) as HTMLInputElement).disabled=value||!this.client.connected||this.client.environmentPreview;}
 private syncSpeakerModels(state:AppSnapshot):void {
  const models=state.studio.objects.filter(o=>o.kind==='model');
  get('studio-mesh-speaker-controls').hidden=models.length===0;
  const selection=get<HTMLSelectElement>('studio-speaker-model');
  const previous=selection.value;
  selection.replaceChildren(...models.map(model=>{
   const option=document.createElement('option');option.value=model.id;option.textContent=model.id;return option;
  }));
  if(models.some(m=>m.id===previous))selection.value=previous;
  this.syncSpeakerSelection(state);
 }
 private syncSpeakerSelection(state:AppSnapshot|null):void {
  if(!state)return;
  const id=get<HTMLSelectElement>('studio-speaker-model').value;
  const model=state.studio.objects.find(o=>o.kind==='model'&&o.id===id);
  const users=get<HTMLSelectElement>('studio-speaker-user');
  const option=(value:string,label:string)=>{const o=document.createElement('option');o.value=value;o.textContent=label;return o;};
  users.replaceChildren(option('','関連付けなし'),...state.participants.map(p=>option(p.userId,p.displayName)));
  if(model?.kind==='model'&&model.speakerUserId){
   if(!state.participants.some(p=>p.userId===model.speakerUserId))users.append(option(model.speakerUserId,'保存済みID: '+model.speakerUserId));
   users.value=model.speakerUserId;
  }
 }
 private async saveSpeaker():Promise<void> {
  const state=this.client.state;
  if(this.busy||!state)return;
  const modelId=get<HTMLSelectElement>('studio-speaker-model').value;
  const userId=get<HTMLSelectElement>('studio-speaker-user').value;
  if(!state.studio.objects.some(o=>o.kind==='model'&&o.id===modelId))return;
  this.lock(true);
  try{
   const objects=state.studio.objects.map(item=>item.kind==='model'&&item.id===modelId
    ?{...item,speakerUserId:userId||undefined}:item);
   await this.client.command({type:'studio-set',scene:{...state.studio,objects}},state.revision);
   this.key='';get('studio-feedback').textContent=userId?'発話者と関連付けました。':'関連付けを解除しました。';
  }catch(e){this.report(e);}
  finally{this.lock(false);if(this.client.state)this.update(this.client.state);}
 }
 private async saveCollisionEnabled():Promise<void>{
  const state=this.client.state;if(this.busy||!state)return;
  const enabled=get<HTMLInputElement>('studio-collision-enabled').checked;this.lock(true);
  try{await this.client.command({type:'studio-set',scene:{...state.studio,cardCollisionEnabled:enabled}},state.revision);get('studio-feedback').textContent=enabled?'カードの衝突回避を有効にしました。':'カードの衝突回避を無効にしました。';}
  catch(error){this.report(error);}finally{this.lock(false);if(this.client.state)this.update(this.client.state);}
 }
 private collisionAttemptKey(state:AppSnapshot):string {
  return JSON.stringify([state.serverEpoch,state.studio.objects.filter(o=>o.kind==='model').map(m=>[m.id,m.bundleId,m.collisionVersion??null,m.collisionBoxes!==undefined])]);
 }
 private rememberCollisionAttempt(state:AppSnapshot):void {
  this.collisionAttempts.add(this.collisionAttemptKey(state));
  if(this.collisionAttempts.size>32)this.collisionAttempts.delete(this.collisionAttempts.values().next().value!);
 }
 private startCollisionJob(state:AppSnapshot):CollisionJob|undefined {
  const connection=this.client.connectionSignal;
  if(this.disposed||this.busy||this.client.environmentPreview)return;
  if(!this.client.connected||!connection||connection.aborted){this.report(new Error('サーバーとの接続を確認してください'));return;}
  const abort=new AbortController(),job:CollisionJob={state,sceneKey:JSON.stringify(state.studio),connection,abort,signal:AbortSignal.any([connection,abort.signal]),saving:false};
  this.collisionJob=job;this.lock(true);return job;
 }
 private ownsCollisionJob(job:CollisionJob):boolean {
  return !this.disposed&&this.collisionJob===job&&this.client.connected&&this.client.connectionSignal===job.connection&&!job.signal.aborted;
 }
 private currentCollisionJob(job:CollisionJob):boolean {
  const current=this.client.state;
  return this.ownsCollisionJob(job)&&!!current&&current.serverEpoch===job.state.serverEpoch&&current.revision===job.state.revision&&
   (current.studio===job.state.studio||JSON.stringify(current.studio)===job.sceneKey);
 }
 private assertCollisionJob(job:CollisionJob):void {if(!this.currentCollisionJob(job))throw collisionContextChanged();}
 private async saveCollisionScene(job:CollisionJob,scene:StudioScene):Promise<void> {
  this.assertCollisionJob(job);job.saving=true;
  // The revision lease also rejects a parallel Dock whose newer state has not
  // reached this client yet. Never rebase an old whole-scene write implicitly.
  await this.client.command({type:'studio-set',scene},job.state.revision);
 }
 private failCollisionJob(job:CollisionJob,error:unknown):void {
  if(this.disposed||this.collisionJob!==job)return;
  this.report(!this.ownsCollisionJob(job)?collisionContextChanged():error);
 }
 private finishCollisionJob(job:CollisionJob):void {
  if(this.disposed||this.collisionJob!==job)return;
  this.collisionJob=undefined;job.abort.abort();this.lock(false);
  if(this.client.state)this.update(this.client.state);
 }
 private generateCollisionBoxes(bundleId:string,limit:number,signal:AbortSignal,generate=true):Promise<StudioCollisionBox[]> {
  return this.collisionBuilder?this.collisionBuilder(bundleId,limit,signal,generate):this.collisionBoxes(bundleId,limit,signal,generate);
 }
 private async collisionBoxes(bundleId:string,limit:number,signal:AbortSignal,generate:boolean){
  let renderer:THREE.WebGLRenderer|undefined,model:THREE.Group|undefined;
  try{
   signal.throwIfAborted();
   try{model=await loadStudioBundle(this.client,undefined,bundleId,signal);}
   catch(error){
    signal.throwIfAborted();
    if(!(error instanceof Error)||error.message!=='STUDIO_GPU_VALIDATION_REQUIRED')throw error;
    renderer=new THREE.WebGLRenderer({canvas:document.createElement('canvas'),antialias:false});
    model=await loadStudioBundle(this.client,renderer,bundleId,signal);
   }
   // Turning collision off skips only proxy generation. The imported visual
   // must still pass GLTFLoader's geometry and dependent-material validation.
   return generate?await collectStudioCollisionBoxes(model,limit,signal):[];
  }finally{if(model)disposeObject(model);renderer?.dispose();renderer?.forceContextLoss();}
 }
 private async rebuildCollisions(automatic=false):Promise<void>{
  const state=this.client.state;if(this.busy||!state)return;
  const models=state.studio.objects.filter(o=>o.kind==='model');if(!models.length)return;
  const targets=automatic?models.filter(m=>!collisionCurrent(m)):models;if(!targets.length)return;
  const job=this.startCollisionJob(state);if(!job)return;
  this.rememberCollisionAttempt(state);get('studio-feedback').textContent=automatic?'保存済みスタジオの衝突判定を更新中…':'衝突判定箱を生成中…';
  try{
   const targetIds=new Set(targets.map(m=>m.id)),retained=models.filter(m=>!targetIds.has(m.id)).reduce((n,m)=>n+(m.collisionBoxes?.length??0),0);
   const limit=Math.min(MAX_MODEL_COLLISION_BOXES,Math.floor((MAX_STUDIO_COLLISION_BOXES-retained)/targets.length));
   if(limit<1)throw new Error('STUDIO_COLLISION_COMPLEXITY_LIMIT');
   const objects:StudioScene['objects']=[];
   for(const item of state.studio.objects){
    this.assertCollisionJob(job);
    if(item.kind==='model'&&targetIds.has(item.id)){
     const collisionBoxes=await this.generateCollisionBoxes(item.bundleId,limit,job.signal);
     this.assertCollisionJob(job);objects.push({...item,collisionBoxes,collisionVersion:STUDIO_COLLISION_VERSION});
    }else objects.push(item);
   }
   await this.saveCollisionScene(job,{...state.studio,objects});
   if(this.ownsCollisionJob(job))get('studio-feedback').textContent='衝突判定箱を更新しました。';
  }catch(error){this.failCollisionJob(job,error);}finally{this.finishCollisionJob(job);}
 }
 private collisionErrorMessage(e:unknown):string {
  const code=e instanceof Error?e.message:'STUDIO_IMPORT_FAILED';
  const messages:Record<string,string>={
   STUDIO_COLLISION_BOUNDS_INVALID:'衝突判定範囲を作成できません。モデルの単位・座標を確認してください。',
   STUDIO_COLLISION_COMPLEXITY_LIMIT:'モデルの形状が複雑なため、衝突判定を生成できませんでした。BlenderでCOLLIDER_から始まる名前の簡単な専用メッシュを用意して、再生成してください。',
   STUDIO_COLLISION_CONTEXT_CHANGED:'生成中に設定または接続が変わったため、結果を破棄しました。現在のモデルから再生成してください。',
   REVISION_CONFLICT:'別の操作で設定が更新されたため、生成結果を保存しませんでした。現在のモデルから再生成してください。',
  };
  return messages[code]??SETTINGS_ERROR_MESSAGES[code]??code;
 }
 private report(e:unknown){get('studio-feedback').textContent=this.collisionErrorMessage(e);}
 private async load(input:HTMLInputElement):Promise<void>{
  const files=[...(input.files??[])];if(this.busy||!files.length||!this.client.state)return;
  const state=this.client.state,job=this.startCollisionJob(state);if(!job)return;
  this.rememberCollisionAttempt(state);get('studio-feedback').textContent='素材と衝突判定範囲を検証中…';
  try{
   const bundle=await this.client.importStudio(files,undefined,job.signal);this.assertCollisionJob(job);
   let collisionBoxes:StudioCollisionBox[]|undefined,complexityError:Error|undefined;
   if(state.studio.cardCollisionEnabled!==false){
    try{collisionBoxes=await this.generateCollisionBoxes(bundle.bundleId,MAX_MODEL_COLLISION_BOXES,job.signal);}
    catch(error){
     this.assertCollisionJob(job);
     if(!(error instanceof Error)||error.message!=='STUDIO_COLLISION_COMPLEXITY_LIMIT')throw error;
     complexityError=error;
    }
   }else await this.generateCollisionBoxes(bundle.bundleId,MAX_MODEL_COLLISION_BOXES,job.signal,false);
   const scene:StudioScene={...state.studio,objects:[{id:'studio',kind:'model',bundleId:bundle.bundleId,
    ...(collisionBoxes===undefined?{}:{collisionBoxes,collisionVersion:STUDIO_COLLISION_VERSION}),
    transform:{position:[0,0,0],yawDeg:0,scale:[1,1,1]}}],camera:{blockers:[]},broadcast:{enabled:false,title:'',subtitle:''}};
   // A valid visual asset is still useful when it exceeds the collision budget.
   // Record that new model before its snapshot arrives so it cannot immediately
   // launch the same expensive automatic attempt again.
   if(complexityError)this.rememberCollisionAttempt({...state,studio:scene});
   await this.saveCollisionScene(job,scene);
   if(this.ownsCollisionJob(job))get('studio-feedback').textContent=complexityError?
    'モデルを適用しました。カードの衝突判定は未生成です。'+this.collisionErrorMessage(complexityError):'適用しました';
  }catch(e){this.failCollisionJob(job,e);}finally{if(!this.disposed)input.value='';this.finishCollisionJob(job);}
 }
 private async reset():Promise<void>{
  if(this.busy||!this.client.state)return;this.lock(true);
  try{const s=this.client.state;await this.client.command({type:'studio-set',scene:{...s.studio,objects:[],camera:{blockers:[]},broadcast:{enabled:true,title:'円卓討論',subtitle:'ENTAKU STUDIO'}}},s.revision);this.key='reset';this.update(this.client.state!);get('studio-feedback').textContent='標準セットへ戻しました';}
  catch(e){this.report(e);}finally{this.lock(false);if(this.client.state)this.update(this.client.state);}
 }
}
