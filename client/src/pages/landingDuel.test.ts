import { describe, expect, it } from 'vitest'
import {
  applyDuelEvent,
  DUEL_EVENTS,
  duelAt,
  duelVerdict,
  MAX_ROWS,
  OPENING,
  type DuelSide,
  type DuelState,
} from './landingDuel'

/**
 * The script the landing page's hero plays, checked as data.
 *
 * A still poster could only be wrong in one frame. This one has eleven, and a wrong one would sit
 * on the front door telling strangers that the score does not follow the chores.
 */

const SIDES: DuelSide[] = ['alex', 'blake']
const frames = () => Array.from({ length: DUEL_EVENTS.length + 1 }, (_, step) => duelAt(step))

const approvedOnScreen = (state: DuelState, side: DuelSide) =>
  state[side].chores
    .filter((chore) => chore.status === 'Approved')
    .reduce((sum, chore) => sum + chore.points, 0)

describe('the opening frame', () => {
  it('is what step 0 returns', () => {
    expect(duelAt(0)).toEqual(OPENING)
    // A negative step is not a frame; it must not slice from the end of the list.
    expect(duelAt(-1)).toEqual(OPENING)
  })

  /**
   * The poster used to print 25 — 15 above rows that added up to 30 and 25. Nothing checked it,
   * because both sides were literals. Now the score is the rows.
   */
  it.each(SIDES)('scores %s exactly what the approved rows add up to', (side) => {
    expect(OPENING[side].score).toBe(approvedOnScreen(OPENING, side))
  })

  it('says who is ahead, and by how much', () => {
    expect(duelVerdict(OPENING)).toBe('Alex is ahead by 10.')
  })
})

describe('every event does something', () => {
  it('approves only a chore that is pending and still on screen', () => {
    DUEL_EVENTS.forEach((event, index) => {
      if (event.kind !== 'approve') return
      const before = duelAt(index)
      const target = before[event.side].chores.find((chore) => chore.id === event.id)
      expect(target?.status, `event ${index} approves "${event.id}"`).toBe('Pending')
    })
  })

  it('never logs the same chore twice', () => {
    const ids = [
      ...OPENING.alex.chores.map((chore) => chore.id),
      ...OPENING.blake.chores.map((chore) => chore.id),
      ...DUEL_EVENTS.filter((event) => event.kind === 'log').map((event) => event.id),
    ]
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('changes the picture at every step, so no frame is a pause by accident', () => {
    const all = frames()
    for (let step = 1; step < all.length; step++) {
      expect(all[step], `step ${step}`).not.toEqual(all[step - 1])
    }
  })
})

describe('the rules of the app hold in every frame', () => {
  it('raises a score only by approving, and by exactly that chore’s Points', () => {
    DUEL_EVENTS.forEach((event, index) => {
      const before = duelAt(index)
      const after = duelAt(index + 1)
      const other: DuelSide = event.side === 'alex' ? 'blake' : 'alex'

      // Nothing an event does on one side moves the other side's score.
      expect(after[other].score).toBe(before[other].score)

      if (event.kind === 'log') {
        // Logging pays nothing. Points land when the partner approves.
        expect(after[event.side].score).toBe(before[event.side].score)
      } else {
        const points = before[event.side].chores.find((chore) => chore.id === event.id)!.points
        expect(after[event.side].score).toBe(before[event.side].score + points)
      }
    })
  })

  it('puts a logged chore first in its column, pending', () => {
    DUEL_EVENTS.forEach((event, index) => {
      if (event.kind !== 'log') return
      const [first] = duelAt(index + 1)[event.side].chores
      expect(first).toMatchObject({ id: event.id, status: 'Pending', arrived: true })
    })
  })

  it(`never shows more than ${MAX_ROWS} rows in a column`, () => {
    for (const frame of frames()) {
      for (const side of SIDES) {
        expect(frame[side].chores.length).toBeLessThanOrEqual(MAX_ROWS)
      }
    }
  })

  it('fills a column to the limit at least once, or the limit is untested', () => {
    expect(frames().some((frame) => frame.alex.chores.length === MAX_ROWS)).toBe(true)
  })

  it('leaves the rejected chore rejected and unpaid to the end', () => {
    const last = duelAt(DUEL_EVENTS.length)
    const everyBlakeRow = frames().flatMap((frame) => frame.blake.chores)
    expect(
      everyBlakeRow.filter((chore) => chore.id === 'bed').every((c) => c.status === 'Rejected'),
    ).toBe(true)
    // 15 at the start, plus Watered plants 5, Cleaned oven 25, Hung washing 20.
    expect(last.blake.score).toBe(65)
    expect(last.alex.score).toBe(55)
  })
})

describe('the story the loop tells', () => {
  const verdicts = () => frames().map(duelVerdict)

  it('changes the lead, goes level, and ends on the other player', () => {
    expect(verdicts()).toEqual([
      'Alex is ahead by 10.',
      'Alex is ahead by 15.',
      'Alex is ahead by 10.',
      'Alex is ahead by 10.',
      'Blake is ahead by 15.',
      'Blake is ahead by 15.',
      'Neck and neck.',
      'Neck and neck.',
      'Alex is ahead by 10.',
      'Alex is ahead by 10.',
      'Blake is ahead by 10.',
    ])
  })
})

describe('applyDuelEvent', () => {
  it('does not change the state it was given', () => {
    const snapshot = JSON.stringify(OPENING)
    applyDuelEvent(OPENING, { kind: 'approve', side: 'alex', id: 'cat' })
    applyDuelEvent(OPENING, { kind: 'log', side: 'alex', id: 'x', title: 'X', points: 5 })
    expect(JSON.stringify(OPENING)).toBe(snapshot)
  })

  it.each([
    ['a chore that is not there', 'nothing'],
    ['a chore that is already approved', 'dinner'],
  ])('ignores approving %s', (_name, id) => {
    expect(applyDuelEvent(OPENING, { kind: 'approve', side: 'alex', id })).toBe(OPENING)
  })

  it('ignores approving a rejected chore: a decision is final', () => {
    expect(applyDuelEvent(OPENING, { kind: 'approve', side: 'blake', id: 'bed' })).toBe(OPENING)
  })

  it('drops the oldest row when a full column gets a new chore', () => {
    const after = applyDuelEvent(OPENING, {
      kind: 'log',
      side: 'blake',
      id: 'new',
      title: 'New chore',
      points: 5,
    })

    expect(after.blake.chores.map((chore) => chore.id)).toEqual(['new', 'plants', 'vacuum', 'bed'])
    // The score counts the whole day, not only the rows still on screen.
    expect(after.blake.score).toBe(OPENING.blake.score)
  })
})
