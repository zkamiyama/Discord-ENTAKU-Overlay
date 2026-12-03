import type { AppSnapshot, Participant, SpeakingState } from '../../contracts/domain.ts';
import { compareIds } from '../../domain/seat-allocator.ts';
import type {EnvironmentPeople} from '../../environment/types.ts';

/** A reservation is not a fabricated Discord participant. Missing metadata stays explicit. */
export interface DockPerson {
  userId: string;
  name: string;
  slotIndex?: number;
  participant?: Participant;
  presence: Participant['presence'] | 'unverified';
  speaking: SpeakingState;
  hidden: boolean;
  canChangeVisibility: boolean;
  canRelease: boolean;
  identityUnverified: boolean;
}
export function dockPeople(state: AppSnapshot,saved?:EnvironmentPeople|null): DockPerson[] {
  const participants = new Map(state.participants.map(p => [p.userId, p]));
  const reservations = new Map(state.session.reservations.map(r => [r.userId, r]));
  const hiddenIds = new Set(state.session.hiddenUserIds ?? []);
  const profileIds=new Set(state.avatarProfiles.map(profile=>profile.userId));
  const identities=new Map(saved?.identities.map(person=>[person.userId,person]));
  const membershipKnown = state.connection === 'ready' && state.channel?.channelId === state.session.channelId;
  // A hidden person remains manageable after leaving or restarting, even when
  // neither voice membership nor a seat reservation supplies an identity.
  const ids = new Set([...participants.keys(), ...reservations.keys(), ...hiddenIds,...profileIds,...identities.keys()]);
  return [...ids].filter(id=>hiddenIds.has(id)||reservations.has(id)||profileIds.has(id)||identities.has(id)||participants.get(id)?.presence!=='absent').map(userId => {
    const participant = participants.get(userId), reservation = reservations.get(userId);
    const presence = participant?.presence ?? (membershipKnown ? 'absent' : 'unverified');
    const hidden = hiddenIds.has(userId);
    return {
      userId, name: participant?.displayName ?? reservation?.member?.displayName ?? reservation?.label ?? identities.get(userId)?.displayName ?? `ID ${userId}（名前未取得）`,
      ...(reservation && !hidden ? { slotIndex: reservation.slotIndex } : {}),
      ...(participant ? { participant } : {}), presence,
      speaking: participant?.speaking ?? 'unknown',
      hidden,
      canChangeVisibility: membershipKnown && state.channel?.kind === 'guild-voice' && state.source !== 'replay' &&
        (presence === 'present' || hidden && presence === 'absent'),
      canRelease: !hidden && !!reservation && membershipKnown && presence === 'absent',
      identityUnverified: !participant && !reservation?.member,
    } satisfies DockPerson;
  }).sort((a, b) => (a.slotIndex ?? Infinity) - (b.slotIndex ?? Infinity) || compareIds(a.userId, b.userId));
}
