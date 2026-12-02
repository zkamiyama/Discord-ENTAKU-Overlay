import { TABLE } from './defaults.ts';
import type { AvatarSeatSpacing, KnownSeatMember, SeatSession } from '../contracts/domain.ts';
import {MAX_KNOWN_SEAT_MEMBERS,parseSeatLabel,parseSeatMemberIdentity,parseSeatUserId} from '../contracts/seat-members.ts';

export function compareIds(a: string, b: string): number { return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0); }
function validId(id: unknown): id is string { return typeof id === 'string' && /^\d{1,20}$/.test(id); }
function knownMember(value:unknown):KnownSeatMember {
  const member=value as KnownSeatMember;
  if(!member||!validId(member.userId))throw new Error('INVALID_KNOWN_MEMBER');
  try{return {userId:member.userId,...parseSeatMemberIdentity(member,member.userId)};}
  catch{throw new Error('INVALID_KNOWN_MEMBER');}
}
export function validateSession(input: unknown): SeatSession {
  const s = input as SeatSession;
  if (!s || s.schemaVersion !== 1 || typeof s.sessionId !== 'string' || !s.sessionId || !validId(s.channelId)) throw new Error('INVALID_SESSION');
  if (!Number.isInteger(s.minSeats) || s.minSeats < 1 || s.minSeats > 32 || !Number.isInteger(s.capacity) || s.capacity < s.minSeats || s.capacity > 32) throw new Error('INVALID_CAPACITY');
  if (!Number.isInteger(s.revision) || s.revision < 0 || !Number.isInteger(s.peakPresentCount) || s.peakPresentCount < 0) throw new Error('INVALID_REVISION');
  if (!Array.isArray(s.reservations) || !Array.isArray(s.waitingUserIds)) throw new Error('INVALID_RESERVATIONS');
  const users = new Set<string>(), seats = new Set<string>(), slots = new Set<number>();
  const reservations=s.reservations.map(r=>{
    if (!r || !validId(r.userId) || typeof r.seatId !== 'string' || !r.seatId || !Number.isInteger(r.slotIndex) || r.slotIndex < 0 || r.slotIndex >= s.capacity || !Number.isFinite(Date.parse(r.reservedAtUtc))) throw new Error('INVALID_RESERVATION');
    if (users.has(r.userId) || seats.has(r.seatId) || slots.has(r.slotIndex)) throw new Error('DUPLICATE_RESERVATION');
    const clean=structuredClone(r);
    if(r.member!==undefined){
      try{clean.member=parseSeatMemberIdentity(r.member,r.userId);}
      catch{throw new Error('INVALID_RESERVATION_MEMBER');}
    }
    const label=parseSeatLabel(r.label);
    if(label===undefined)delete clean.label;else clean.label=label;
    users.add(r.userId); seats.add(r.seatId); slots.add(r.slotIndex);
    return clean;
  });
  for (const id of s.waitingUserIds) { if (!validId(id) || users.has(id)) throw new Error('INVALID_WAITING_LIST'); users.add(id); }
  if(s.hiddenUserIds!==undefined){
    if(!Array.isArray(s.hiddenUserIds)||s.hiddenUserIds.length>MAX_KNOWN_SEAT_MEMBERS)throw new Error('INVALID_HIDDEN_USERS');
    const hidden=new Set<string>();
    for(const id of s.hiddenUserIds){if(!validId(id)||users.has(id)||hidden.has(id))throw new Error('INVALID_HIDDEN_USERS');hidden.add(id);}
  }
  let knownMembers:KnownSeatMember[]|undefined;
  if(s.knownMembers!==undefined){
    if(!Array.isArray(s.knownMembers)||s.knownMembers.length>MAX_KNOWN_SEAT_MEMBERS)throw new Error('INVALID_KNOWN_MEMBERS');
    knownMembers=s.knownMembers.map(knownMember);
    if(new Set(knownMembers.map(member=>member.userId)).size!==knownMembers.length)throw new Error('INVALID_KNOWN_MEMBERS');
  }
  const pitch=s.seatPitch??TABLE.seatPitch;
  if(!Number.isFinite(pitch)||pitch<TABLE.seatPitch||pitch>3)throw new Error('INVALID_SEAT_PITCH');
  if(s.avatarSpacing!==undefined){
    const spacing=s.avatarSpacing;
    const numbers=(values:unknown,maxLength:number,lo:number,hi:number):values is number[]=>Array.isArray(values)&&values.length<=maxLength&&Array.from(values).every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=lo&&v<=hi);
    if(!spacing||typeof spacing!=='object'||Array.isArray(spacing)||Object.keys(spacing).some(k=>!['rowGaps','moderatorGap','backoffs','inputKey'].includes(k))||
      !numbers(spacing.rowGaps,15,TABLE.seatPitch,3)||!numbers(spacing.backoffs,32,0,.6)||
      spacing.inputKey!==undefined&&(typeof spacing.inputKey!=='string'||!/^[a-f0-9]{64}$/.test(spacing.inputKey))||
      !Number.isFinite(spacing.moderatorGap)||spacing.moderatorGap<TABLE.seatPitch||spacing.moderatorGap>3)throw new Error('INVALID_AVATAR_SPACING');
  }
  const moderatorIds=s.moderatorIds??[];
  if(!Array.isArray(moderatorIds)||moderatorIds.length>2||new Set(moderatorIds).size!==moderatorIds.length||moderatorIds.some(id=>!validId(id)||!s.reservations.some(r=>r.userId===id)))throw new Error('INVALID_MODERATORS');
  const moderatorSlots=s.moderatorSlots??(moderatorIds.length?moderatorIds.map(id=>s.reservations.find(r=>r.userId===id)!.slotIndex):[0]);
  if(!Array.isArray(moderatorSlots)||moderatorSlots.length<1||moderatorSlots.length>2||new Set(moderatorSlots).size!==moderatorSlots.length||moderatorSlots.some(i=>!Number.isInteger(i)||i<0||i>=s.capacity))throw new Error('INVALID_MODERATORS');
  const assignedHosts=moderatorSlots.flatMap(slot=>{const r=s.reservations.find(r=>r.slotIndex===slot);return r?[r.userId]:[];});
  const floor=s.straightLengthFloor??0;
  if(!Number.isFinite(floor)||floor<0||floor>100)throw new Error('INVALID_LAYOUT_FLOOR');
  if(s.growthAnchorLength!==undefined&&(!Number.isFinite(s.growthAnchorLength)||s.growthAnchorLength<0||s.growthAnchorLength>100))throw new Error('INVALID_GROWTH_ANCHOR');
  return {...structuredClone(s),reservations,...(knownMembers?{knownMembers}:{}),seatPitch:pitch,moderatorIds:assignedHosts,moderatorSlots:[...moderatorSlots],straightLengthFloor:floor};
}
export function newSession(channelId: string, sessionId: string, minSeats: number = TABLE.minSeats): SeatSession {
  return validateSession({ schemaVersion: 1, sessionId, channelId, revision: 0, minSeats, capacity: minSeats, peakPresentCount: 0, reservations: [], waitingUserIds: [] });
}
export class SeatAllocator {
  private session: SeatSession;
  private present = new Set<string>();
  constructor(session: SeatSession) { this.session = validateSession(session); }
  clone(): SeatAllocator {const copy=new SeatAllocator(this.session);copy.present=new Set(this.present);return copy;}
  checkpoint():Pick<SeatSession,'channelId'|'sessionId'|'revision'>{
    const {channelId,sessionId,revision}=this.session;return {channelId,sessionId,revision};
  }
  snapshot(includeKnownMembers=true): SeatSession {
    if(includeKnownMembers)return structuredClone(this.session);
    const {knownMembers:_,...session}=this.session;
    return structuredClone(session);
  }
  knownMembers():KnownSeatMember[]{return structuredClone(this.session.knownMembers??[]);}
  /** Remember identity separately from voice presence. Reserved identities survive eviction. */
  remember(members:readonly KnownSeatMember[],returned=false):void {
    if(members.length>4096)throw new Error('INVALID_KNOWN_MEMBERS');
    const clean=members.map(knownMember),known=new Map((this.session.knownMembers??[]).map(member=>[member.userId,member]));
    const before=JSON.stringify([this.session.knownMembers,this.session.reservations]);
    for(const member of clean){if(returned)known.delete(member.userId);known.set(member.userId,member);}
    const reserved=new Set(this.session.reservations.map(reservation=>reservation.userId));
    for(const userId of known.keys()){
      if(known.size<=MAX_KNOWN_SEAT_MEMBERS)break;
      if(!reserved.has(userId))known.delete(userId);
    }
    if(known.size||this.session.knownMembers)this.session.knownMembers=[...known.values()];
    for(const reservation of this.session.reservations){
      const member=known.get(reservation.userId);
      if(member)reservation.member=parseSeatMemberIdentity(member,member.userId);
    }
    if(JSON.stringify([this.session.knownMembers,this.session.reservations])!==before)this.session.revision++;
  }
  /** All-or-nothing reservation. Call updatePresent first to prioritize real arrivals. */
  reserve(userIds:readonly string[],utc:string):void {
    this.reserveSelection(userIds,utc,false);
  }
  /** An ID-only reservation does not manufacture an observed Discord identity. */
  reserveId(userId:string,utc:string,label?:string):void {
    if(parseSeatUserId(userId)!==userId)throw new Error('INVALID_DISCORD_USER_ID');
    this.reserveSelection([userId],utc,true,parseSeatLabel(label));
  }
  private reserveSelection(userIds:readonly string[],utc:string,allowUnknown:boolean,label?:string):void {
    if(!Array.isArray(userIds)||userIds.length<1||userIds.length>TABLE.maxSeats||new Set(userIds).size!==userIds.length||userIds.some(userId=>!validId(userId))||!Number.isFinite(Date.parse(utc)))throw new Error('INVALID_RESERVATION_SELECTION');
    if(userIds.some(userId=>this.session.hiddenUserIds?.includes(userId)))throw new Error('SEAT_MEMBER_HIDDEN');
    const assigned=new Set(this.session.reservations.map(reservation=>reservation.userId));
    if(userIds.some(userId=>assigned.has(userId)))throw new Error('RESERVATION_EXISTS');
    const known=new Map((this.session.knownMembers??[]).map(member=>[member.userId,member]));
    if(!allowUnknown&&userIds.some(userId=>!known.has(userId)))throw new Error('RESERVATION_MEMBER_UNKNOWN');
    if(this.session.waitingUserIds.length||this.session.reservations.length+userIds.length>TABLE.maxSeats)throw new Error('SEAT_CAPACITY_REACHED');
    const occupied=new Set(this.session.reservations.map(reservation=>reservation.slotIndex));
    for(const userId of userIds){
      let slotIndex=0;while(occupied.has(slotIndex))slotIndex++;
      occupied.add(slotIndex);this.session.capacity=Math.max(this.session.capacity,slotIndex+1);
      const member=known.get(userId);
      this.session.reservations.push({userId,seatId:`seat-${slotIndex}`,slotIndex,reservedAtUtc:utc,
        ...(member?{member:parseSeatMemberIdentity(member,userId)}:{}),...(label===undefined?{}:{label})});
    }
    this.refreshModerators();this.session.revision++;
  }
  expandPitch(pitch:number):boolean{
    if(!Number.isFinite(pitch)||pitch<0||pitch>3)throw new Error('INVALID_SEAT_PITCH');
    if(pitch<=(this.session.seatPitch??TABLE.seatPitch)+1e-9)return false;
    this.session.seatPitch=pitch;this.session.revision++;return true;
  }
  /** Explicit geometry edits may shrink the desk while keeping seat identities and the rear anchor. */
  resetGeometry():void {
    this.session.seatPitch=TABLE.seatPitch;this.session.straightLengthFloor=0;
    delete this.session.avatarSpacing;this.session.revision++;
  }
  setAvatarSpacing(spacing:AvatarSeatSpacing):void {
    if(JSON.stringify(spacing)===JSON.stringify(this.session.avatarSpacing))return;
    this.session=validateSession({...this.session,avatarSpacing:spacing,revision:this.session.revision+1});
  }
  lockGrowthAnchor(length:number):void {
    if(!Number.isFinite(length)||length<0||length>100)throw new Error('INVALID_GROWTH_ANCHOR');
    if(this.session.growthAnchorLength===undefined){this.session.growthAnchorLength=length;this.session.revision++;}
  }
  retainLength(length:number):void {
    if(!Number.isFinite(length)||length<0||length>100)throw new Error('INVALID_LAYOUT_FLOOR');
    if(length>(this.session.straightLengthFloor??0)+1e-8){this.session.straightLengthFloor=length;this.session.revision++;}
  }
  setModerators(ids:readonly string[]):void {
    if(ids.length<1||ids.length>2||new Set(ids).size!==ids.length||ids.some(id=>!this.session.reservations.some(r=>r.userId===id)))throw new Error('INVALID_MODERATORS');
    this.session.moderatorIds=[...ids];this.session.moderatorSlots=ids.map(id=>this.session.reservations.find(r=>r.userId===id)!.slotIndex);this.session.revision++;
  }
  /** Explicit exclusion may compact the table; ordinary departures never do. */
  setVisible(userId:string,visible:boolean):boolean {
    if(!validId(userId)||typeof visible!=='boolean')throw new Error('INVALID_COMMAND');
    const hidden=new Set(this.session.hiddenUserIds??[]);
    if(hidden.has(userId)===!visible)return false;
    if(visible){
      hidden.delete(userId);
    }else{
      if(hidden.size>=MAX_KNOWN_SEAT_MEMBERS)throw new Error('SEAT_VISIBILITY_LIMIT_REACHED');
      hidden.add(userId);
      const hosts=this.session.moderatorIds??[];
      this.session.reservations=this.session.reservations.filter(r=>r.userId!==userId).sort((a,b)=>a.slotIndex-b.slotIndex).map((reservation,slotIndex)=>({...reservation,slotIndex,seatId:`seat-${slotIndex}`}));
      this.session.waitingUserIds=this.session.waitingUserIds.filter(id=>id!==userId);
      this.session.capacity=Math.max(this.session.minSeats,this.session.reservations.length);
      const slots=hosts.flatMap(id=>{const reservation=this.session.reservations.find(r=>r.userId===id);return reservation?[reservation.slotIndex]:[];});
      this.session.moderatorSlots=slots.length?slots:[0];
      this.refreshModerators();
      this.session.seatPitch=TABLE.seatPitch;
      this.session.straightLengthFloor=0;
      delete this.session.avatarSpacing;
    }
    if(hidden.size)this.session.hiddenUserIds=[...hidden];else delete this.session.hiddenUserIds;
    this.session.revision++;
    return true;
  }
  updatePresent(ids: readonly string[], utc: string): { changed: boolean; grew: boolean } {
    if (ids.some(id => !validId(id)) || new Set(ids).size !== ids.length || !Number.isFinite(Date.parse(utc))) throw new Error('INVALID_PARTICIPANTS');
    const before = JSON.stringify(this.session), capacity = this.session.capacity;
    this.present = new Set(ids);
    this.session.peakPresentCount = Math.max(this.session.peakPresentCount, ids.length);
    const hidden=new Set(this.session.hiddenUserIds??[]),visible=ids.filter(id=>!hidden.has(id));
    const assigned = new Set(this.session.reservations.map(r => r.userId));
    // Existing waiting users retain priority; simultaneous new arrivals sort deterministically.
    const waiting = this.session.waitingUserIds.filter(id => this.present.has(id)&&!hidden.has(id));
    const candidates = [...waiting, ...visible.filter(id => !assigned.has(id) && !waiting.includes(id)).sort(compareIds)];
    this.session.waitingUserIds = [];
    for (const userId of candidates) {
      const occupied = new Set(this.session.reservations.map(r => r.slotIndex));
      let slotIndex = 0;
      while (occupied.has(slotIndex)) slotIndex++;
      if (slotIndex >= TABLE.maxSeats) { this.session.waitingUserIds.push(userId); continue; }
      this.session.capacity = Math.max(this.session.capacity, slotIndex + 1);
      const member=this.session.knownMembers?.find(member=>member.userId===userId);
      this.session.reservations.push({ userId, seatId: `seat-${slotIndex}`, slotIndex, reservedAtUtc: utc,
        ...(member?{member:parseSeatMemberIdentity(member,userId)}:{}) });
    }
    this.refreshModerators();
    const changed = JSON.stringify(this.session) !== before;
    if (changed) this.session.revision++;
    return { changed, grew: this.session.capacity > capacity };
  }
  private refreshModerators():void {
    this.session.moderatorIds=(this.session.moderatorSlots??[0]).flatMap(slot=>{
      const r=this.session.reservations.find(r=>r.slotIndex===slot);return r?[r.userId]:[];
    });
  }
  /** Move to a physical slot; occupied slots swap, including their moderator role. */
  move(userId:string,targetSlot:number):void {
    if(!Number.isInteger(targetSlot)||targetSlot<0||targetSlot>=this.session.capacity)throw new Error('INVALID_SEAT_TARGET');
    const moving=this.session.reservations.find(r=>r.userId===userId);
    if(!moving)throw new Error('RESERVATION_NOT_FOUND');
    if(moving.slotIndex===targetSlot)return;
    const other=this.session.reservations.find(r=>r.slotIndex===targetSlot),old=moving.slotIndex;
    moving.slotIndex=targetSlot;moving.seatId=`seat-${targetSlot}`;
    if(other){other.slotIndex=old;other.seatId=`seat-${old}`;}
    this.refreshModerators();this.session.revision++;
  }
  release(userId: string, currentPresentIds?: readonly string[]): void {
    // Membership updates may still be waiting in the layout debounce window.
    if (currentPresentIds && currentPresentIds.some(id => !validId(id))) throw new Error('INVALID_PARTICIPANTS');
    const currentPresent = currentPresentIds ? new Set(currentPresentIds) : this.present;
    if (currentPresent.has(userId)) throw new Error('CANNOT_RELEASE_PRESENT_USER');
    const index = this.session.reservations.findIndex(r => r.userId === userId);
    if (index < 0) throw new Error('RESERVATION_NOT_FOUND');
    this.session.reservations.splice(index, 1);
    this.refreshModerators();
    this.session.revision++;
  }
}
