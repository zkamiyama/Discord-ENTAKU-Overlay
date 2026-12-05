import {studioCameraKey} from '../studio/change-keys.ts';
import {MembershipState} from './membership-state.ts';
import {sampleSeatLayout,updateSeatLayout} from './layout-coordinator.ts';
import {CameraContext} from './camera-context.ts';
import {withDecisionPhase} from './decision-phase.ts';
import {adjacentSeats} from '../geometry/seat-relations.ts';
import {seatingSession,validatePreset,type ParameterPreset,type SeatingPreset} from '../presets/schema.ts';
import {DEFAULT_DIRECTION} from '../studio/direction.ts';
import {getSeatingSettings} from '../studio/seating.ts';
import { protectStudioCamera } from '../studio/camera-safety.ts';
import { DEFAULT_STUDIO_SCENE, validateStudioScene, type StudioScene } from '../studio/manifest.ts';
import { validateProfile, type AvatarProfile } from '../assets/avatar-profile.ts';
import type { AppSnapshot, CameraPlan, CameraPose, Channel, ConnectionStatus, Decision, DirectorMode, Participant, ProviderEvent, SeatSession, SeatTransform, Shot } from '../contracts/domain.ts';
import {MAX_KNOWN_SEAT_MEMBERS,MAX_SEAT_MEMBER_NAME,SEAT_MEMBER_PAGE_SIZE,parseSeatUserId,validSeatAvatarUrl,type SeatMemberPage,type SeatMemberLookup} from '../contracts/seat-members.ts';
import { APP,TABLE } from './defaults.ts';
import { makeLayout, makeSessionLayout, type DeskLayout } from '../geometry/capsule.ts';
import { compareIds, newSession, SeatAllocator } from './seat-allocator.ts';
import { ShotDirector } from './shot-director.ts';
import { moderatorRearLimit, pairPose, planCamera, samplePlan, widePose, wideFaces, fitsCameraFrame, avatarFramePoints, type AvatarExtent } from './camera-planner.ts';
import { AUTO_WIDE_DWELL_MS, planWideMotion } from './wide-motion-planner.ts';
import {withCameraSwitch} from './camera-switch.ts';
import {ReactionDirector,type ReactionContext} from './reaction-director.ts';
import {planReactionCamera,reactionSlideCandidates} from './reaction-camera.ts';

interface WideMotionState {
  since: number | null;
  members: string | null;
  attempted: boolean;
  active?: { planId: number; sweep: CameraPlan; next: CameraPose };
}

export interface EngineOptions {
  source: AppSnapshot['source'];
  seatingDefaults?:SeatingPreset; autoCamera?:boolean;
  serverEpoch: string;
  sessions?: SeatSession[];
  avatarProfiles?: AvatarProfile[];
  studio?: StudioScene;
  utcNow?: () => string;
  sessionId?: () => string;
}
export class AppEngine {
  private cameraContext=new CameraContext();
  private observers=new Set<(event:ProviderEvent,processingMs:number)=>void>();
  private studio: StudioScene;
  private profiles = new Map<string,AvatarProfile>();
  private membership = new MembershipState();
  private allocators = new Map<string, SeatAllocator>();
  private allocator = new SeatAllocator(newSession('0', 'unbound'));
  private director = new ShotDirector();
  private channel: Channel | null = null;
  private connection: ConnectionStatus = 'disconnected';
  private error?: string;
  private generation = -1;
  private contextVersion = 0;
  get settingsContextVersion(): number {return this.contextVersion;}
  get currentRevision():number{return this.revision;}
  get source():AppSnapshot['source']{return this.options.source;}
  participant(id:string):Participant|undefined {
    const person=this.membership.participants.get(id);return person?structuredClone(person):undefined;
  }
  avatarProfiles():AvatarProfile[]{return structuredClone([...this.profiles.values()]);}
  private now = 0;
  private seq = 0;
  private revision = 0;
  private layout = makeLayout(TABLE.minSeats);
  private layoutMotion?: AppSnapshot['layoutMotion'];
  private layoutHoldUntil = -Infinity;
  private layoutHoldReason='LAYOUT_GROWTH';
  private membershipDue: number | null = null;
  private pendingManual: Shot | null = null;
  private camera: CameraPlan;
  private manualOverview = false;
  private wideMotion: WideMotionState = { since: null, members: null, attempted: false };
  private reactions=new ReactionDirector();
  private decision: Decision = { shot: { kind: 'WIDE', userIds: [] }, reason: 'SOURCE_LOST', changed: false, holdRemainingMs: 0 };

  constructor(private options: EngineOptions) {
    this.studio=validateStudioScene(options.studio??DEFAULT_STUDIO_SCENE);
    this.configureDirection();
    if(options.autoCamera===false)this.director.setMode('HOLD');
    for (const session of options.sessions ?? []) this.allocators.set(session.channelId, new SeatAllocator(session));
    for(const profile of options.avatarProfiles??[]){const clean=validateProfile(profile);this.profiles.set(clean.userId,clean);}
    const pose = widePose(0,this.avatarExtents().values());
    this.camera = { id: 0, shot: { kind: 'WIDE', userIds: [] }, reason: 'BOOT', transition: 'CUT', from: pose, to: pose, startMs: 0, durationMs: 0 };
  }
  private advance(now: number): void {
    if (!Number.isFinite(now) || now < 0) throw new Error('INVALID_TIME');
    // Provider receive timestamps may predate a timer tick. Never rewind the domain clock.
    this.now = Math.max(this.now, now);
  }
  private clearSpeech(stale: boolean): void {
    this.membership.clearSpeech(stale);this.cancelPendingManual();this.reactions.reset(this.now);
  }
  private cancelPendingManual():void {
    if(this.pendingManual&&this.director.mode==='MANUAL'&&this.director.autoResumeAtMs===null)this.director.setMode('AUTO');
    this.pendingManual=null;
  }
  private rememberParticipants(participants:readonly Participant[],returned=false):void {
    if(this.channel?.kind!=='guild-voice')return;
    const name=(value:unknown,fallback:string):string=>{
      const text=typeof value==='string'&&value.length?value:fallback;
      return text.slice(0,MAX_SEAT_MEMBER_NAME).replace(/[\uD800-\uDBFF]$/,'')||fallback.slice(0,MAX_SEAT_MEMBER_NAME);
    };
    const members=participants.filter(person=>person.channelId===this.channel?.channelId&&typeof person.userId==='string'&&/^\d{1,20}$/.test(person.userId)).map(person=>{
      const username=name(person.username,`user-${person.userId.slice(-4)}`);
      return {userId:person.userId,username,displayName:name(person.displayName,username),
        ...(validSeatAvatarUrl(person.avatarUrl,person.userId)?{avatarUrl:person.avatarUrl}:{})};
    });
    this.allocator.remember(members,returned);
  }
  apply(event: ProviderEvent, processingMs = event.receivedAtMs): boolean {
    if (event.sourceGeneration < this.generation) return false;
    this.advance(processingMs);
    if(event.type!=='speaking')this.cameraContext.invalidate();
    if (event.sourceGeneration > this.generation) {
      this.generation = event.sourceGeneration;this.contextVersion++;this.cameraContext.invalidate();
      this.clearSpeech(true);
      this.connection = 'syncing';
    }
    switch (event.type) {
      case 'connection':
        this.connection = event.status; this.error = event.errorCode;
        if (['disconnected', 'discovering', 'degraded', 'auth-required'].includes(event.status)) this.clearSpeech(true);
        break;
      case 'snapshot': {
        const nextId = event.channel?.channelId;
        const changedChannel = nextId !== this.channel?.channelId;
        if (changedChannel) {
          this.contextVersion++;
          const auto=this.director.mode!=='HOLD';this.pendingManual=null; this.director.reset();this.director.setMode(auto?'AUTO':'HOLD'); this.clearSpeech(false); this.membership.participants.clear(); this.membershipDue = null;
          if (nextId) {
            let allocator = this.allocators.get(nextId);
            if (!allocator) {
              allocator = new SeatAllocator(this.options.seatingDefaults?seatingSession(this.options.seatingDefaults,nextId,this.options.sessionId?.()??crypto.randomUUID()):newSession(nextId,this.options.sessionId?.()??crypto.randomUUID()));
              this.allocators.set(nextId, allocator);
            }
            this.allocator = allocator;
            this.layout = makeSessionLayout(allocator.snapshot(false));
            this.layoutMotion = undefined;
            this.layoutHoldUntil = -Infinity;
            this.forceWide('CHANNEL_CHANGED');
          }
        }
        this.channel = event.channel;
        const returned=event.participants.some(person=>this.membership.participants.get(person.userId)?.presence!=='present');
        this.membership.replace(event.participants,this.now);
        this.allocate();
        this.rememberParticipants(event.participants,returned);
        break;
      }
      case 'participant-upsert': {
        if (event.participant.channelId !== this.channel?.channelId) return false;
        const returned=this.membership.participants.get(event.participant.userId)?.presence!=='present';
        this.membership.upsert(event.participant,this.now);
        this.rememberParticipants([event.participant],returned);
        this.membershipDue ??= this.now + 500;
        break;
      }
      case 'participant-left':
        this.membership.leave(event.userId,this.now);
        this.membershipDue ??= this.now + 500;
        break;
      case 'speaking':
        this.membership.speak(event.userId,event.state,this.now);
        break;
    }
    this.seq++;
    this.tick(this.now);
    for(const observer of this.observers)observer(structuredClone(event),this.now);
    return true;
  }
  private presentIds(): string[] {return this.membership.presentIds();}
  private allocate(transition?:{layout:DeskLayout;byUser:ReadonlyMap<string,SeatTransform>}): void {
    this.cameraContext.invalidate();
    const oldLayout=this.layout;
    const next=updateSeatLayout(this.allocator,this.presentIds(),this.profiles,this.options.utcNow?.()??new Date().toISOString(),getSeatingSettings(this.studio.seating),this.options.source==='replay'?'recorded':'live');
    if(transition||JSON.stringify(next)!==JSON.stringify(oldLayout)){
      this.layout=next;
      const from=transition?.layout??sampleSeatLayout(oldLayout,this.layoutMotion,this.now);
      const reservations=this.allocator.snapshot(false).reservations;
      const fromSeats=transition?next.seats.map(seat=>{
        const reservation=reservations.find(r=>r.slotIndex===seat.slotIndex),previous=reservation&&transition.byUser.get(reservation.userId);
        return previous?{...previous,slotIndex:seat.slotIndex}:seat;
      }):from.seats;
      this.layoutMotion={fromSeats,fromStraightLength:from.straightLength,fromDeskOffsetZ:from.offsetZ??0,startMs:this.now,durationMs:TABLE.growthDurationMs};
      this.layoutHoldUntil=this.now+TABLE.growthDurationMs+500;this.layoutHoldReason='LAYOUT_GROWTH';
      this.forceWide('LAYOUT_GROWTH');
    }
    const session=this.allocator.snapshot(false),reservations=session.reservations;
    // A burst can exceed the bounded history before the layout debounce assigns
    // seats. Recover identities from actual members once those seats are known;
    // the allocator now protects them from eviction. Ordinary ticks skip this path.
    const seated=reservations.flatMap(reservation=>{
      const person=this.membership.participants.get(reservation.userId);
      return person?.presence==='present'?[person]:[];
    });
    if(seated.length)this.rememberParticipants(seated);
    this.membership.pruneAbsent(new Set([...reservations.map(reservation=>reservation.userId),...(session.hiddenUserIds??[])]));
    this.membershipDue=null;
  }
  private byUser(): Map<string, SeatTransform> {
    return this.cameraContext.geometry(()=>this.allocator.snapshot(false),this.layout,this.membership.participants,this.profiles).seats;
  }
  private avatarExtents(): Map<string,AvatarExtent> {
    return this.cameraContext.geometry(()=>this.allocator.snapshot(false),this.layout,this.membership.participants,this.profiles).extents;
  }
  /** Roll back synchronous settings failures, including camera/layout planning.
   * The optional commit runs last and must be synchronous. Never span an await:
   * provider events must not be restored from an old snapshot. */
  private settingsTransaction(change: () => void, commit?: () => void): void {
    const allocators = new Map<SeatAllocator, SeatAllocator>();
    const copyAllocator = (a: SeatAllocator): SeatAllocator => {
      if (!allocators.has(a)) allocators.set(a, a.clone());
      return allocators.get(a)!;
    };
    const before = {
      ...structuredClone({studio:this.studio, profiles:this.profiles,
        now:this.now, seq:this.seq, revision:this.revision, layout:this.layout,
        layoutMotion:this.layoutMotion, layoutHoldUntil:this.layoutHoldUntil, layoutHoldReason:this.layoutHoldReason,
        membershipDue:this.membershipDue, pendingManual:this.pendingManual, camera:this.camera, decision:this.decision, manualOverview:this.manualOverview, wideMotion:this.wideMotion}),
      options:{...this.options}, membership:this.membership.clone(), director:this.director.clone(),reactions:this.reactions.clone(),
      allocators:new Map([...this.allocators].map(([id,a]) => [id,copyAllocator(a)])),
      allocator:copyAllocator(this.allocator),
    };
    try {change();commit?.();} catch (error) {Object.assign(this,before);this.cameraContext.invalidate();throw error;}
  }
  setAvatarProfiles(profiles: readonly AvatarProfile[], expectedRevision: number, now: number, commit?: () => void): void {
    this.settingsTransaction(() => this.replaceAvatarProfiles(profiles, expectedRevision, now),commit);
  }
  private resetCameraForSettings():void {
    this.cancelPendingManual();this.reactions.reset(this.now);
    const resumeAt=this.director.autoResumeAtMs;
    this.director.reset();
    // A completed manual shot keeps its original lease across new geometry.
    this.director.autoResumeAtMs=resumeAt;
  }
  private replaceAvatarProfiles(profiles: readonly AvatarProfile[], expectedRevision: number, now: number): void {
    if(expectedRevision!==this.revision)throw new Error('REVISION_CONFLICT');
    const clean=profiles.map(validateProfile);
    if(new Set(clean.map(p=>p.userId)).size!==clean.length)throw new Error('INVALID_AVATAR_PROFILE');
    this.advance(now);this.cameraContext.invalidate();this.profiles=new Map(clean.map(p=>[p.userId,p]));
    this.revision++;this.seq++;this.resetCameraForSettings();this.layoutHoldUntil=this.now+500;this.allocate();
    this.layoutHoldReason='AVATAR_CHANGED';this.forceWide('AVATAR_CHANGED');this.tick(this.now);
  }
  private configureDirection():void {
    const d=this.studio.direction??DEFAULT_DIRECTION;this.membership.tracker.configure(d);this.director.configure(d);
  }
  setStudioScene(scene: StudioScene, expectedRevision: number, now: number, commit?: () => void): void {
    this.settingsTransaction(() => this.replaceStudioScene(scene, expectedRevision, now),commit);
  }
  private replaceStudioScene(scene: StudioScene, expectedRevision: number, now: number): void {
    if(expectedRevision!==this.revision)throw new Error('REVISION_CONFLICT');
    const clean=validateStudioScene(scene);this.advance(now);
    const previous=this.studio.direction??DEFAULT_DIRECTION,next=clean.direction??DEFAULT_DIRECTION;
    const framingChanged=['portraitFov','wideHeightRatio','nearClip','closeupScale','reactionWideScale'].some(key=>previous[key as keyof typeof previous]!==next[key as keyof typeof next]);
    const directionChanged=JSON.stringify(previous)!==JSON.stringify(next);
    const structureChanged=studioCameraKey(clean)!==studioCameraKey(this.studio);
    const seatingChanged=JSON.stringify(getSeatingSettings(clean.seating))!==JSON.stringify(getSeatingSettings(this.studio.seating));
    this.studio=clean;
    if(directionChanged){this.cameraContext.invalidate();this.configureDirection();}
    if(seatingChanged){
      this.revision++;this.seq++;this.resetCameraForSettings();this.allocate();
      this.layoutHoldReason='SEATING_SETTINGS_CHANGED';this.forceWide('SEATING_SETTINGS_CHANGED');this.tick(this.now);return;
    }
    if(!structureChanged){
      this.revision++;this.seq++;
      const endReaction=directionChanged&&!!this.reactions.current;
      if(directionChanged)this.reactions.reset(this.now);
      if(framingChanged||endReaction){
        // Parameter edits are manual operations: reframe the current shot now,
        // preserving AUTO/HOLD and its manual lease instead of waiting for speech.
        this.resetWideMotion();
        this.camera=this.protect(planCamera(this.camera,endReaction?this.director.current():this.camera.shot,'CAMERA_SETTINGS_CHANGED',this.byUser(),this.layout.straightLength,this.now,this.avatarExtents(),this.layout.offsetZ??0,next));
      }
      if(directionChanged)this.tick(this.now);
      return;
    }
    this.cameraContext.invalidate();
    this.revision++;this.seq++;this.resetCameraForSettings();
    this.layoutHoldUntil=this.now+1000;this.layoutHoldReason='STUDIO_CHANGED';
    this.forceWide('STUDIO_CHANGED');this.tick(this.now);
  }
  applyPreset(input:ParameterPreset,expectedRevision:number,now:number,commit?:()=>void):void {
    this.settingsTransaction(() => this.replacePreset(input, expectedRevision, now),commit);
  }
  private replacePreset(input:ParameterPreset,expectedRevision:number,now:number):void {
    if(expectedRevision!==this.revision)throw new Error('REVISION_CONFLICT');
    const p=validatePreset(input);this.cameraContext.invalidate();
    const next=new SeatAllocator(seatingSession(p.seating,this.channel?.channelId??'0',crypto.randomUUID()));
    if(this.channel?.channelId===this.allocator.snapshot(false).channelId)next.remember(this.allocator.knownMembers());
    next.updatePresent(this.presentIds(),this.options.utcNow?.()??new Date().toISOString());
    // Validate the entire replacement before touching the active state.
    makeSessionLayout(next.snapshot());this.advance(now);
    this.studio={...p.studio,revision:input.studio.revision};this.configureDirection();this.profiles=new Map(p.avatarProfiles.map(a=>[a.userId,a]));
    this.options.seatingDefaults=p.seating;this.options.autoCamera=p.autoCamera;this.allocator=next;
    if(this.channel)this.allocators.set(this.channel.channelId,next);
    this.layout=makeSessionLayout(next.snapshot());this.layoutMotion=undefined;this.allocate();this.layoutMotion=undefined;
    this.manualOverview=false;this.pendingManual=null;this.director.reset();this.director.setMode(p.autoCamera?'AUTO':'HOLD');
    this.layoutHoldUntil=this.now+1000;this.layoutHoldReason='PRESET_APPLIED';this.forceWide('PRESET_APPLIED');
    this.revision++;this.seq++;this.tick(this.now);
  }
  private protect(plan:CameraPlan):CameraPlan{
    if(!this.studio.camera?.blockers?.length)return plan;
    const extents=this.avatarExtents();
    const points=[...this.byUser()].flatMap(([id,seat])=>avatarFramePoints(seat,extents.get(id)??{halfWidth:.35,topY:1.6,bottomY:.85}));
    return protectStudioCamera(plan,this.studio,widePose(this.layout.straightLength,extents.values(),this.layout.offsetZ??0,(this.studio.direction??DEFAULT_DIRECTION).wideHeightRatio,wideFaces(this.byUser(),extents),(this.studio.direction??DEFAULT_DIRECTION).nearClip),pose=>pose.position[2]>=moderatorRearLimit(this.layout.straightLength,this.layout.offsetZ??0)&&Math.abs(pose.position[0])<1e-6&&Math.abs(pose.target[0])<1e-6&&fitsCameraFrame(pose,points,.90,(this.studio.direction??DEFAULT_DIRECTION).nearClip));
  }
  private switchCamera(plan:CameraPlan):CameraPlan {
    const protectedPlan=this.protect(plan);
    // Seeking renews the transport epoch; replayed cuts must keep their style.
    return this.connection==='ready'&&this.now>=this.layoutHoldUntil
      ?withCameraSwitch(protectedPlan,this.options.source==='replay'?'replay':this.options.serverEpoch):protectedPlan;
  }
  private forceWide(reason: string): void {
    this.resetWideMotion();this.reactions.reset(this.now);
    this.camera = this.protect(planCamera(this.camera, { kind: 'WIDE', userIds: [] }, reason, this.byUser(), this.layout.straightLength, this.now,this.avatarExtents(),this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
  }
  private resetWideMotion(): void {
    this.wideMotion = { since: null, members: null, attempted: false };
  }
  private stopWideMotion(reason: string): void {
    const members = this.wideMotion.members;
    if (this.wideMotion.active?.planId === this.camera.id) {
      const pose = samplePlan(this.camera, this.now);
      this.camera = { ...this.camera, id: this.camera.id + 1, reason, transition: 'CUT',
        from: pose, to: pose, via: undefined, startMs: this.now, durationMs: 0 };
      this.seq++;
    }
    this.resetWideMotion();
    // A frozen frame still belongs to its old subjects. Preserve that baseline
    // across HOLD/source loss so returning members trigger reframing on AUTO.
    this.wideMotion.members = members;
  }
  private updateWideMotion(seats: ReadonlyMap<string, SeatTransform>, extents: ReadonlyMap<string, AvatarExtent>, present: readonly string[]): void {
    // Ordinary plans, including manual shots and safety reframing, own the camera.
    if (this.wideMotion.active && this.wideMotion.active.planId !== this.camera.id) this.resetWideMotion();
    const members = present.join(',');
    this.wideMotion.members ??= members;
    const requested = this.manualOverview || (this.director.mode === 'AUTO' && present.length > 0);
    const eligible = requested && this.connection === 'ready' && this.now >= this.layoutHoldUntil &&
      this.decision.shot.kind === 'WIDE' && this.camera.shot.kind === 'WIDE' &&
      !this.camera.studioHidden && !this.camera.safetyReason;
    if (!eligible) { this.stopWideMotion(this.decision.reason); return; }

    // A member can occupy an existing reservation without changing table size.
    // Reframe that new set of subjects before constructing another motion path.
    if (this.wideMotion.members !== members) {
      this.forceWide('WIDE_SUBJECTS_CHANGED');
      this.seq++;
    }
    this.wideMotion.since ??= this.now;
    this.wideMotion.members = members;
    const active = this.wideMotion.active;
    if (active) {
      if (this.now < this.camera.startMs + this.camera.durationMs) return;
      const from = samplePlan(this.camera, this.now), to = active.next;
      active.next = this.camera.to;
      this.camera = { ...active.sweep, id: this.camera.id + 1, from, to, startMs: this.now };
      active.planId = this.camera.id;
      this.seq++;
      return;
    }
    if (this.wideMotion.attempted || (!this.manualOverview && this.now - this.wideMotion.since < AUTO_WIDE_DWELL_MS)) return;
    this.wideMotion.attempted = true;
    const path = planWideMotion(this.camera, seats, this.layout.straightLength, this.now, extents,
      this.layout.offsetZ ?? 0, this.studio.direction ?? DEFAULT_DIRECTION);
    if (!path) return;
    const entry = this.protect(path.entry), sweep = this.protect(path.sweep);
    // A cinematic loop must never inherit the safety layer's emergency CUT.
    // Check the whole symmetric sweep once; unchanged geometry reuses that path.
    if ([entry, sweep].some(plan => plan.transition !== 'MOVE' || plan.studioHidden || plan.safetyReason)) return;
    this.wideMotion.active = { planId: entry.id, sweep, next: sweep.to };
    this.camera = entry;
    this.seq++;
    // Do not call transitionEndsAt: speech may interrupt this long move normally.
  }
  private updateReaction(seats:ReadonlyMap<string,SeatTransform>,extents:ReadonlyMap<string,AvatarExtent>):void {
    const settings=this.studio.direction??DEFAULT_DIRECTION;
    const context:ReactionContext={now:this.now,mode:this.director.mode,sourceReady:this.connection==='ready',
      layoutMoving:this.now<this.layoutHoldUntil,decision:this.decision,camera:this.camera,seats,
      tracker:this.membership.tracker,settings,seed:this.options.source==='replay'?'replay':this.options.serverEpoch};
    const action=this.reactions.update(context);if(!action)return;
    if(action.type==='RETURN'){
      this.reactions.finish(context);
      const actual=this.director.current(),shot=actual.userIds.every(id=>seats.has(id))?actual:{kind:'WIDE' as const,userIds:[] as []};
      this.camera=this.switchCamera(planCamera(this.camera,shot,'REACTION_RETURN',seats,this.layout.straightLength,this.now,extents,this.layout.offsetZ??0,settings));
      this.reactions.returned(this.camera,context);
      this.seq++;return;
    }
    for(const candidate of action.candidates){
      const requested=planReactionCamera(this.camera,action.speakerUserId,candidate.listenerUserId,candidate.kind,
        seats,this.layout.straightLength,this.now,extents,this.layout.offsetZ??0,settings);
      if(!requested)continue;
      const plan=this.switchCamera(requested);
      if(plan.safetyReason||plan.studioHidden||plan.visibilityReason==='NO_CLEAR_COMPOSITION'||plan.visibilityReason==='TARGET_UNAVAILABLE')continue;
      plan.reaction={speakerUserId:action.speakerUserId,kind:candidate.kind,
        endMs:this.now+plan.durationMs+settings.reactionDurationSeconds*1000};
      if(candidate.kind==='WIDE'){
        for(const slide of reactionSlideCandidates(plan,action.speakerUserId,candidate.listenerUserId,
          seats,this.layout.straightLength,extents,this.layout.offsetZ??0,settings,context.seed)){
          const safe=this.protect(slide);
          // The safety layer's emergency fallback is not the intended lateral
          // path. Try the opposite or shorter path before keeping a static view.
          if(safe.transition==='MOVE'&&!safe.safetyReason&&!safe.studioHidden){
            plan.reaction.slideTo=safe.to.position;break;
          }
        }
      }
      this.reactions.begin(plan,candidate,context);this.camera=plan;this.seq++;
      // Reaction duration is an editorial deadline, never a speech/director hold.
      return;
    }
    this.reactions.skip(context,action.speakerUserId);
  }
  tick(now: number): void {
    this.advance(now);
    this.membership.expire(this.now);
    if (this.membershipDue !== null && this.now >= this.membershipDue) this.allocate();
    const {seats:byUser,extents,presentIds:present}=this.cameraContext.geometry(()=>this.allocator.snapshot(false),this.layout,this.membership.participants,this.profiles);
    if(this.pendingManual&&this.connection==='ready'&&this.now>=this.layoutHoldUntil){
      const shot=this.pendingManual;this.cancelPendingManual();
      if(shot.userIds.every(id=>present.includes(id))){
        const requested=this.director.manual(shot,this.now,this.studio.direction?.manualReturnSeconds??10);
        if(requested.changed)this.camera=this.switchCamera(planCamera(this.camera,shot,requested.reason,byUser,this.layout.straightLength,this.now,this.avatarExtents(),this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
        this.seq++;
      }
    }
    this.decision = this.director.update(this.now, this.membership.tracker, {
      presentIds: present, sourceReady: this.connection === 'ready', layoutMoving: this.now < this.layoutHoldUntil, layoutReason:this.layoutHoldReason,
      splitEnabled:(this.studio.direction??DEFAULT_DIRECTION).splitEnabled,
      preferPair:(a,b)=>!!byUser.get(a)&&!!byUser.get(b)&&adjacentSeats(byUser.get(a)!,byUser.get(b)!),
      canSplit:(a,b)=>{
        if(byUser.get(a)&&byUser.get(b)&&adjacentSeats(byUser.get(a)!,byUser.get(b)!))return false;
        const key=a+','+b;const cached=this.cameraContext.splits.get(key);if(cached!==undefined)return cached;
        const candidate=this.protect(planCamera(this.camera,{kind:'SPLIT',userIds:[a,b]},'SPLIT_FEASIBILITY',byUser,this.layout.straightLength,this.now,extents,this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
        const ok=candidate.shot.kind==='SPLIT';if(this.cameraContext.splits.size>=32)this.cameraContext.splits.delete(this.cameraContext.splits.keys().next().value!);this.cameraContext.splits.set(key,ok);return ok;
      },
      canPair: (a, b) => this.cameraContext.pair(a,b,()=>!!byUser.get(a) && !!byUser.get(b) && pairPose(byUser.get(a)!, byUser.get(b)!,[a,b].flatMap(id=>extents.has(id)?[extents.get(id)!]:[]),(this.studio.direction??DEFAULT_DIRECTION).portraitFov) !== null),
    });
    if (this.decision.changed) {
      this.resetWideMotion();
      this.camera = this.switchCamera(planCamera(this.camera, this.decision.shot, this.decision.reason, byUser, this.layout.straightLength, this.now,this.avatarExtents(),this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
      this.director.transitionEndsAt(this.now + this.camera.durationMs);
      this.seq++;
    }else if(this.director.mode==='AUTO'&&this.camera.reaction?.frozenAtMs!==undefined){
      // A manual lease can expire with the same person still selected. Remove
      // the frozen presentation even when ShotDirector reports changed=false.
      this.reactions.reset(this.now);
      this.camera=this.switchCamera(planCamera(this.camera,this.decision.shot,'AUTO_RESUMED',byUser,this.layout.straightLength,this.now,extents,this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
      this.seq++;
    }
    this.updateReaction(byUser,extents);
    this.updateWideMotion(byUser, extents, present);
  }
  control(command: { type: 'mode'; mode: DirectorMode } | { type: 'overview' } | { type: 'shot'; shot: Shot } | { type: 'release'; userId: string } | { type: 'new-session' } | { type:'moderators';userIds:string[] } | {type:'seat-move';userId:string;slotIndex:number}, expectedRevision: number, now: number): number {
    if (expectedRevision !== this.revision) throw new Error('REVISION_CONFLICT');
    this.advance(now);
    if (command.type === 'overview') {
      this.pendingManual = null;
      this.manualOverview = true;
      this.director.setMode('HOLD');
      this.director.manual({kind:'WIDE', userIds:[]}, this.now);
      // Keep a running sweep at its current position. A close-up or a reaction
      // needs a safe full-table frame before the existing entry path can start.
      if (this.camera.shot.kind !== 'WIDE' || this.camera.reaction) this.forceWide('MANUAL_OVERRIDE');
      else this.reactions.reset(this.now);
    } else if (command.type === 'mode') {
      this.manualOverview = false;
      if (command.mode !== 'AUTO' || this.director.mode !== 'AUTO') this.stopWideMotion('MANUAL_OVERRIDE');
      this.pendingManual=null;this.director.setMode(command.mode);
      if(command.mode!=='AUTO'&&this.camera.reaction){
        // HOLD fixes the picture that is actually on air, including a partly
        // completed entrance. The renderer samples this immutable frozen time.
        this.camera={...this.camera,id:this.camera.id+1,reason:'MANUAL_OVERRIDE',reaction:{...this.camera.reaction,
          frozenAtMs:this.camera.reaction.frozenAtMs??Math.min(this.now,this.camera.reaction.endMs)}};
        this.director.manual(this.camera.shot,this.now,this.studio.direction?.manualReturnSeconds??10);
      }else if(command.mode==='AUTO'&&this.camera.reaction){
        const shot=this.reactions.current?this.director.current():this.camera.shot;
        this.camera=this.protect(planCamera(this.camera,shot,'AUTO_RESUMED',this.byUser(),this.layout.straightLength,this.now,this.avatarExtents(),this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
      }
      this.reactions.reset(this.now);
    }
    else if (command.type === 'shot') {
      if (command.shot.userIds.some(id => this.membership.participants.get(id)?.presence !== 'present' || !this.byUser().has(id))) throw new Error('TARGET_NOT_PRESENT');
      if (command.shot.kind === 'TWO_SHOT'||command.shot.kind==='SPLIT') throw new Error('MANUAL_PAIR_NOT_AVAILABLE');
      this.manualOverview = false;
      const wasReaction=!!this.camera.reaction;this.reactions.reset(this.now);
      if(this.now<this.layoutHoldUntil){
        // Keep the operator's latest request instead of silently losing it to the safety wide.
        this.pendingManual=structuredClone(command.shot);if(this.director.mode!=='HOLD')this.director.setMode('MANUAL');
      }else{
        this.resetWideMotion();
        this.pendingManual=null;const decision=this.director.manual(command.shot,this.now,this.studio.direction?.manualReturnSeconds??10);
        if(decision.changed || wasReaction || command.shot.kind==='WIDE')this.camera=this.switchCamera(planCamera(this.camera,decision.shot,decision.reason,this.byUser(),this.layout.straightLength,this.now,this.avatarExtents(),this.layout.offsetZ??0,this.studio.direction??DEFAULT_DIRECTION));
      }
    } else if(command.type==='seat-move'){
      if(!this.channel)throw new Error('NO_CHANNEL');
      this.allocator.move(command.userId,command.slotIndex);this.allocate();
      const auto=this.director.mode!=='HOLD';this.pendingManual=null;this.director.reset();this.director.setMode(auto?'AUTO':'HOLD');this.layoutMotion=undefined;
      this.layoutHoldUntil=this.now+1000;this.layoutHoldReason='SEAT_MOVED';this.forceWide('SEAT_MOVED');
    } else if(command.type==='moderators'){
      if(!this.channel)throw new Error('NO_CHANNEL');
      this.allocator.setModerators(command.userIds);this.allocate();
    } else if (command.type === 'release') {
      if (this.connection !== 'ready' || this.channel?.channelId !== this.allocator.snapshot(false).channelId || this.membership.participants.get(command.userId)?.presence === 'stale') throw new Error('MEMBERSHIP_UNCONFIRMED');
      this.allocator.release(command.userId, this.presentIds()); this.allocate();
    }
    else {
      if (!this.channel) throw new Error('NO_CHANNEL');
      const previousHosts=(this.allocator.snapshot(false).moderatorIds??[]).filter(id=>this.presentIds().includes(id));
      const knownMembers=this.allocator.knownMembers(),hiddenUserIds=this.allocator.snapshot(false).hiddenUserIds;
      this.allocator = new SeatAllocator({...newSession(this.channel.channelId, this.options.sessionId?.() ?? crypto.randomUUID()),...(hiddenUserIds?.length?{hiddenUserIds}:{})});
      this.allocator.remember(knownMembers);
      this.allocators.set(this.channel.channelId, this.allocator);
      this.allocator.updatePresent(this.presentIds(),this.options.utcNow?.()??new Date().toISOString());
      if(previousHosts.length)this.allocator.setModerators(previousHosts);
      this.layout = makeLayout(TABLE.minSeats);this.layoutMotion=undefined; this.allocate();
      this.manualOverview=false;this.pendingManual=null; this.director.reset(); this.director.setMode('AUTO'); this.layoutHoldUntil = this.now + 1700;this.layoutHoldReason='NEW_SESSION'; this.forceWide('NEW_SESSION');
    }
    this.revision++; this.seq++; this.tick(this.now);
    return this.revision;
  }
  observeEvents(observer:(event:ProviderEvent,processingMs:number)=>void):()=>void{this.observers.add(observer);return ()=>this.observers.delete(observer);}
  rewindReplay(sessions:SeatSession[]):void{
    if(this.options.source!=='replay')throw new Error('REPLAY_ONLY');
    const observers=this.observers;
    Object.assign(this,new AppEngine({...this.options,sessions,serverEpoch:crypto.randomUUID()}));
    this.observers=observers;
  }
  sessions(): SeatSession[] { return [...this.allocators.values()].map(a => a.snapshot()); }
  sessionCheckpoints():Array<Pick<SeatSession,'channelId'|'sessionId'|'revision'>>{
    return [...this.allocators.values()].map(allocator=>allocator.checkpoint());
  }
  session(channelId:string):SeatSession|undefined{return this.allocators.get(channelId)?.snapshot();}
  currentSession():SeatSession|undefined{
    return this.channel&&this.allocator.checkpoint().channelId===this.channel.channelId?this.allocator.snapshot():undefined;
  }
  seatMembers(query:string,after?:string):SeatMemberPage {
    if(this.source==='replay')throw new Error('REPLAY_READ_ONLY');
    if(!this.channel)throw new Error('NO_CHANNEL');
    const session=this.allocator.snapshot(false);
    if(this.connection!=='ready'||this.channel.kind!=='guild-voice'||this.channel.channelId!==session.channelId)throw new Error('MEMBERSHIP_UNCONFIRMED');
    if(typeof query!=='string'||query.length>100||(after!==undefined&&(typeof after!=='string'||!/^\d{1,20}$/.test(after))))throw new Error('INVALID_MEMBER_QUERY');
    const match=query.normalize('NFKC').trim().toLowerCase(),history=this.allocator.knownMembers();
    const matching=history.filter(member=>(!after||compareIds(member.userId,after)>0)&&
      (!match||[member.username,member.displayName,member.userId].some(text=>text.normalize('NFKC').toLowerCase().includes(match))))
      .sort((a,b)=>compareIds(a.userId,b.userId));
    const members=matching.slice(0,SEAT_MEMBER_PAGE_SIZE);
    return {channelId:this.channel.channelId,sessionId:session.sessionId,source:this.source==='demo'?'demo':'history',members,
      nextAfter:matching.length>members.length?members.at(-1)!.userId:null,limited:history.length===MAX_KNOWN_SEAT_MEMBERS};
  }
  /** Exact local lookup. A missing history entry is not proof that an ID exists. */
  seatMember(userId:string):SeatMemberLookup {
    if(this.source==='replay')throw new Error('REPLAY_READ_ONLY');
    if(!this.channel)throw new Error('NO_CHANNEL');
    const session=this.allocator.snapshot(false);
    if(this.connection!=='ready'||this.channel.kind!=='guild-voice'||this.channel.channelId!==session.channelId)throw new Error('MEMBERSHIP_UNCONFIRMED');
    if(parseSeatUserId(userId)!==userId)throw new Error('INVALID_DISCORD_USER_ID');
    return {channelId:this.channel.channelId,sessionId:session.sessionId,source:this.source==='demo'?'demo':'history',userId,
      member:this.allocator.knownMembers().find(member=>member.userId===userId)??null,
      reserved:session.reservations.some(reservation=>reservation.userId===userId)};
  }
  /** The caller persists the complete active session in the same synchronous transaction. */
  reserveMembers(channelId:string,sessionId:string,userIds:readonly string[],expectedRevision:number,now:number,commit?:()=>void):void {
    if(this.source==='replay')throw new Error('REPLAY_READ_ONLY');
    if(expectedRevision!==this.revision)throw new Error('REVISION_CONFLICT');
    const session=this.allocator.snapshot(false);
    if(channelId!==this.channel?.channelId||channelId!==session.channelId||sessionId!==session.sessionId)throw new Error('SEAT_CONTEXT_CHANGED');
    if(this.connection!=='ready'||this.channel.kind!=='guild-voice')throw new Error('MEMBERSHIP_UNCONFIRMED');
    this.settingsTransaction(()=>{
      this.advance(now);
      // Process the current membership before filling seats from history, even
      // while a real arrival is still inside the layout debounce window.
      this.allocate();
      this.allocator.reserve(userIds,this.options.utcNow?.()??new Date().toISOString());
      this.allocate();this.revision++;this.seq++;this.tick(this.now);
    },commit);
  }
  reserveMemberId(channelId:string,sessionId:string,userId:string,label:string|undefined,expectedRevision:number,now:number,commit?:()=>void):void {
    if(this.source==='replay')throw new Error('REPLAY_READ_ONLY');
    if(expectedRevision!==this.revision)throw new Error('REVISION_CONFLICT');
    const session=this.allocator.snapshot(false);
    if(channelId!==this.channel?.channelId||channelId!==session.channelId||sessionId!==session.sessionId)throw new Error('SEAT_CONTEXT_CHANGED');
    if(this.connection!=='ready'||this.channel.kind!=='guild-voice')throw new Error('MEMBERSHIP_UNCONFIRMED');
    this.settingsTransaction(()=>{
      this.advance(now);this.allocate();
      this.allocator.reserveId(userId,this.options.utcNow?.()??new Date().toISOString(),label);
      this.allocate();this.revision++;this.seq++;this.tick(this.now);
    },commit);
  }
  /** Persist visibility without altering the provider's voice membership. */
  setSeatVisibility(channelId:string,sessionId:string,userId:string,visible:boolean,expectedRevision:number,now:number,commit?:()=>void):void {
    if(this.source==='replay')throw new Error('REPLAY_READ_ONLY');
    if(expectedRevision!==this.revision)throw new Error('REVISION_CONFLICT');
    const session=this.allocator.snapshot(false);
    if(channelId!==this.channel?.channelId||channelId!==session.channelId||sessionId!==session.sessionId)throw new Error('SEAT_CONTEXT_CHANGED');
    if(this.connection!=='ready'||this.channel.kind!=='guild-voice')throw new Error('MEMBERSHIP_UNCONFIRMED');
    if(typeof userId!=='string'||!/^\d{1,20}$/.test(userId)||typeof visible!=='boolean')throw new Error('INVALID_COMMAND');
    const hidden=session.hiddenUserIds?.includes(userId)??false;
    if(hidden===!visible)return;
    if(!visible&&!session.reservations.some(r=>r.userId===userId)&&this.membership.participants.get(userId)?.presence!=='present')throw new Error('TARGET_NOT_PRESENT');
    this.settingsTransaction(()=>{
      this.advance(now);
      const layout=sampleSeatLayout(this.layout,this.layoutMotion,this.now);
      const byUser=new Map(session.reservations.map(r=>[r.userId,layout.seats[r.slotIndex]!]));
      this.allocator.setVisible(userId,visible);
      this.allocate({layout,byUser});
      const auto=this.director.mode!=='HOLD';this.pendingManual=null;this.director.reset();this.director.setMode(auto?'AUTO':'HOLD');
      this.layoutHoldReason='SEAT_VISIBILITY_CHANGED';this.forceWide('SEAT_VISIBILITY_CHANGED');
      this.revision++;this.seq++;this.tick(this.now);
    },commit);
  }
  journalState(now=this.now):Pick<AppSnapshot,'camera'|'mode'|'connection'|'serverNowMs'>{
    return {camera:structuredClone(this.camera),mode:this.director.mode,connection:this.connection,serverNowMs:Math.max(this.now,now)};
  }
  snapshot(now = this.now): AppSnapshot {
    if (!Number.isFinite(now)) throw new Error('INVALID_TIME');
    return structuredClone({
      protocolVersion: APP.protocolVersion, serverEpoch: this.options.serverEpoch, seq: this.seq, revision: this.revision, serverNowMs: Math.max(this.now, now),
      speech:this.presentIds().map(userId=>{const s=this.membership.tracker.stats(userId,this.now);return {userId,activeMs:s.activeMs,ratio:s.ratio,qualified:s.qualified,speechWindowMs:s.windowMs,speechMs10s:this.membership.tracker.intervals(userId,this.now,10000).reduce((n,i)=>n+i.end-i.start,0)};}),
      studio:this.studio, avatarProfiles:[...this.profiles.values()],
      connection: this.connection, errorCode: this.error, channel: this.channel, participants: [...this.membership.participants.values()],
      session: this.allocator.snapshot(false), straightLength: this.layout.straightLength, deskOffsetZ:this.layout.offsetZ??0, seats: this.layout.seats, layoutMotion: this.layoutMotion,
      autoResumeAtMs:this.director.autoResumeAtMs, mode: this.director.mode, decision: {...withDecisionPhase(this.decision), ...(this.manualOverview ? {manualOverview:true} : {})}, camera: this.camera, source: this.options.source,
    });
  }
}
