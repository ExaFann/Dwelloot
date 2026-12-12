import type { ActivityLogStatus } from '../features/activity/activityApi'

/**
 * The script the landing page's hero card plays: a short duel between Alex and Blake, on a loop.
 *
 * Kept apart from the page so it can be checked as data. A poster that plays has more ways to be
 * wrong than one that stands still: a score that does not match the chores above it, an approval of
 * a chore that already scrolled away, a lead that flips without the numbers saying why. Those are
 * all properties of this list, and `landingDuel.test.ts` checks them without rendering anything.
 *
 * No request is made and nothing here is real data. The landing page must render with the API
 * asleep, so the duel is a fixture.
 */

export type DuelSide = 'alex' | 'blake'

export type DuelChore = {
  id: string
  title: string
  status: ActivityLogStatus
  points: number
  /** Logged during the loop, so its row slides in. The opening rows are simply there. */
  arrived?: boolean
}

export type DuelPlayer = {
  /** Today's approved Points. */
  score: number
  /** Most recent first, like the real card. */
  chores: DuelChore[]
}

export type DuelState = Record<DuelSide, DuelPlayer>

export type DuelEvent =
  | { kind: 'log'; side: DuelSide; id: string; title: string; points: number }
  /** The *other* player approves a pending chore on `side`, and its Points land. */
  | { kind: 'approve'; side: DuelSide; id: string }

/** The real card shows a short list per player. Four keeps the poster the height it always was. */
export const MAX_ROWS = 4

/**
 * The first frame, and the only frame under reduced motion.
 *
 * Each score is the sum of the approved rows under it. Pending and rejected rows pay nothing, which
 * is the app's rule and the reason both are on the poster.
 */
export const OPENING: DuelState = {
  alex: {
    score: 25,
    chores: [
      { id: 'cat', title: 'Fed the cat', status: 'Pending', points: 5 },
      { id: 'dinner', title: 'Cooked dinner', status: 'Approved', points: 20 },
      { id: 'bins', title: 'Bins out', status: 'Approved', points: 5 },
    ],
  },
  blake: {
    score: 15,
    chores: [
      { id: 'plants', title: 'Watered plants', status: 'Pending', points: 5 },
      { id: 'vacuum', title: 'Vacuumed', status: 'Approved', points: 10 },
      { id: 'bed', title: 'Made the bed', status: 'Rejected', points: 5 },
      { id: 'dishes', title: 'Washed up', status: 'Approved', points: 5 },
    ],
  },
}

/**
 * Log, then approve: the loop in the product, which is the thing the poster is for.
 *
 * Titles are short on purpose. On a 375px phone a column is 140px wide, and a row also holds the
 * status dot and a two-digit figure, which leaves about 90px. A longer title gets cut off with an
 * ellipsis the moment its chore is approved.
 */
export const DUEL_EVENTS: readonly DuelEvent[] = [
  { kind: 'approve', side: 'alex', id: 'cat' },
  { kind: 'approve', side: 'blake', id: 'plants' },
  { kind: 'log', side: 'blake', id: 'oven', title: 'Cleaned oven', points: 25 },
  // The lead changes hands here.
  { kind: 'approve', side: 'blake', id: 'oven' },
  { kind: 'log', side: 'alex', id: 'mop', title: 'Mopped floors', points: 15 },
  // Level.
  { kind: 'approve', side: 'alex', id: 'mop' },
  { kind: 'log', side: 'alex', id: 'laundry', title: 'Folded laundry', points: 10 },
  { kind: 'approve', side: 'alex', id: 'laundry' },
  { kind: 'log', side: 'blake', id: 'washing', title: 'Hung washing', points: 20 },
  // And back again, so the loop ends on a different leader than it started with.
  { kind: 'approve', side: 'blake', id: 'washing' },
]

export function applyDuelEvent(state: DuelState, event: DuelEvent): DuelState {
  const player = state[event.side]

  if (event.kind === 'log') {
    const logged: DuelChore = {
      id: event.id,
      title: event.title,
      status: 'Pending',
      points: event.points,
      arrived: true,
    }
    return {
      ...state,
      [event.side]: { ...player, chores: [logged, ...player.chores].slice(0, MAX_ROWS) },
    }
  }

  const target = player.chores.find((chore) => chore.id === event.id)
  // Only a pending chore can be approved. Anything else leaves the duel as it was.
  if (!target || target.status !== 'Pending') return state

  return {
    ...state,
    [event.side]: {
      score: player.score + target.points,
      chores: player.chores.map((chore) =>
        chore.id === event.id ? { ...chore, status: 'Approved' as const } : chore,
      ),
    },
  }
}

/** The duel after the first `step` events. `0` is the opening frame. */
export function duelAt(step: number): DuelState {
  return DUEL_EVENTS.slice(0, Math.max(0, step)).reduce(applyDuelEvent, OPENING)
}

/** The sentence under the bar, in the third person: the visitor is neither player. */
export function duelVerdict(state: DuelState): string {
  const lead = state.alex.score - state.blake.score
  if (lead === 0) return 'Neck and neck.'
  return `${lead > 0 ? 'Alex' : 'Blake'} is ahead by ${Math.abs(lead)}.`
}
