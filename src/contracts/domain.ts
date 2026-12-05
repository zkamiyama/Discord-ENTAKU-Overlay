import type {DecisionPhase} from '../domain/decision-phase.ts';
import type {DialogueEvidence} from '../domain/dialogue-detector.ts';
import type { StudioScene } from '../studio/manifest.ts';
import type { AvatarProfile } from '../assets/avatar-profile.ts';
export type SpeakingState = 'active' | 'inactive' | 'unknown';
export type Presence = 'present' | 'absent' | 'stale';
export type ConnectionStatus = 'disconnected' | 'discovering' | 'authorizing' | 'subscribing' | 'syncing' | 'ready' | 'degraded' | 'auth-required';
export type Vec3 = readonly [number, number, number];
export interface Participant {
  userId: string; channelId: string; username: string; displayName: string;
  avatarUrl?: string; iconAssetId?: string; nick?: string; globalName?: string;
  presence: Presence; speaking: SpeakingState;
  voice: { selfMute: boolean; selfDeaf: boolean; serverMute: boolean; serverDeaf: boolean };
}
export interface Channel { channelId: string; name: string; guildId?: string; kind: 'guild-voice' | 'unsupported' }
export type ProviderEvent = { sourceGeneration: number; receivedAtMs: number } & (
  | { type: 'connection'; status: ConnectionStatus; errorCode?: string }
  | { type: 'snapshot'; channel: Channel | null; participants: Participant[] }
  | { type: 'participant-upsert'; participant: Participant }
  | { type: 'participant-left'; userId: string }
  | { type: 'speaking'; userId: string; state: 'active' | 'inactive' }
);
export interface SeatMemberIdentity { username:string; displayName:string; avatarUrl?:string }
export interface KnownSeatMember extends SeatMemberIdentity { userId:string }
export interface Reservation { userId: string; seatId: string; slotIndex: number; reservedAtUtc: string; member?:SeatMemberIdentity; label?:string }
/** Derived image spacing, persisted so restored layouts use the same geometry. */
export interface AvatarSeatSpacing { rowGaps:number[]; moderatorGap:number; backoffs:number[]; inputKey?:string }
export interface SeatSession {
  schemaVersion: 1; sessionId: string; channelId: string; revision: number;
  minSeats: number; capacity: number; peakPresentCount: number; seatPitch?: number; moderatorIds?: string[]; moderatorSlots?: number[]; straightLengthFloor?: number; growthAnchorLength?: number;
  reservations: Reservation[]; waitingUserIds: string[];
  avatarSpacing?:AvatarSeatSpacing;
  /** Per-channel display exclusions; actual voice membership remains unchanged. */
  hiddenUserIds?:string[];
  /** Oldest first. Local per-channel history, omitted from broadcast snapshots. */
  knownMembers?:KnownSeatMember[];
}
export interface SeatTransform { zone?: 'moderator' | 'left' | 'right' | 'front'; oppositeSlot?: number; row?: number; slotIndex: number; position: Vec3; inward: Vec3; baseYawRad: number; faceAnchor: Vec3 }
export type Shot = { kind: 'WIDE'; userIds: [] } | { kind: 'SINGLE'; userIds: [string] } | { kind: 'TWO_SHOT'; userIds: [string, string] } | { kind: 'SPLIT'; userIds: [string, string] };
export type DirectorMode = 'AUTO' | 'MANUAL' | 'HOLD';
export interface Decision { phase?:DecisionPhase; shot: Shot; reason: string; changed: boolean; holdRemainingMs: number; pendingShot?: Shot; switchAtMs?: number; leaderUserId?:string; dialogue?:DialogueEvidence;
  /** The operator selected the overview, including while motion awaits a safe path. */
  manualOverview?:boolean;
}
export interface CameraPose { position: Vec3; target: Vec3; fov: number }
export type CameraSwitchStyle = 'CUT' | 'LEFT_IN' | 'RIGHT_IN' | 'ZOOM_IN';
/** A temporary program cut; the conversational director still follows the speaker. */
export interface CameraReaction {
  speakerUserId:string;kind:'CLOSE'|'WIDE';endMs:number;
  /** One-way camera travel after the entrance; plan.to keeps the speaker target. */
  slideTo?:Vec3;
  /** HOLD freezes the entrance and the subsequent lateral travel together. */
  frozenAtMs?:number;
}
export interface SplitPanel {userId:string;pose:CameraPose;foregroundUserId?:string;visibilityReason?:string}
export interface CameraPlan {
  panels?:[SplitPanel,SplitPanel];
  reaction?:CameraReaction;
  /** One server-selected entrance, shared by every rendered view of this shot. */
  switchStyle?: CameraSwitchStyle;
  /** Per-shot strength in [0.5, 1.5]; omitted by older plans (strength 1).
   * Playback speed is captured by durationMs rather than sampled in each view. */
  switchAmplitude?: number;
  id: number; shot: Shot; reason: string; transition: 'CUT' | 'MOVE';
  via?: Vec3; from: CameraPose; to: CameraPose; startMs: number; durationMs: number;
  studioHidden?: boolean; safetyReason?: string; composition?: 'SPLIT' | 'WIDE' | 'SINGLE_OTS' | 'SINGLE_CLEAN' | 'TWO_SHOT' | 'MODERATOR_SINGLE' | 'MODERATOR_TWO'; foregroundUserId?: string; visibilityReason?: string;
}
export interface AppSnapshot {
  protocolVersion: 2; serverEpoch: string; seq: number; revision: number; serverNowMs: number; clockRate?: number;
  connection: ConnectionStatus; errorCode?: string; channel: Channel | null;
  studio: StudioScene;
  speech:Array<{userId:string;activeMs:number;ratio:number;qualified:boolean;speechWindowMs?:number;speechMs10s?:number}>;
  avatarProfiles: AvatarProfile[];
  participants: Participant[]; session: SeatSession; straightLength: number; deskOffsetZ?: number; seats: SeatTransform[];
  layoutMotion?: { fromSeats: SeatTransform[]; fromStraightLength: number; fromDeskOffsetZ?: number; startMs: number; durationMs: number };
  autoResumeAtMs?: number | null;
  mode: DirectorMode; decision: Decision; camera: CameraPlan; source: 'demo' | 'replay' | 'ipc';
}
