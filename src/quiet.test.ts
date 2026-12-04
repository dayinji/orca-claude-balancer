import { assert, test } from 'orca/testing'
import {
  QUIET_MS,
  SWITCHES_KEPT,
  isQuiet,
  listedActivity,
  noteActivity,
  quietFor,
  startWatching,
  storedSwitches,
  usageRose,
  withSwitch,
  type SwitchRecord
} from './quiet'
import type { AccountUsage } from './scoring'

const MIN = 60_000
const T0 = 1_800_000_000_000

test('just started counts as busy: quiet only an hour after the start', () => {
  const activity = startWatching(T0)
  assert.equal(isQuiet(activity, T0), false)
  assert.equal(isQuiet(activity, T0 + 59 * MIN), false)
  assert.equal(isQuiet(activity, T0 + QUIET_MS), true)
  assert.equal(activity.source, 'start')
})

test('each sign of work starts the hour again; an older one changes nothing', () => {
  let activity = startWatching(T0)
  activity = noteActivity(activity, T0 + 30 * MIN, 'session')
  assert.equal(isQuiet(activity, T0 + 61 * MIN), false, 'a session 31 minutes ago')
  assert.equal(quietFor(activity, T0 + 61 * MIN), 31 * MIN)
  assert.equal(isQuiet(activity, T0 + 90 * MIN), true)
  const same = noteActivity(activity, T0 + 10 * MIN, 'usage')
  assert.deepEqual(same, { at: T0 + 30 * MIN, source: 'session' })
  assert.equal(noteActivity(activity, T0 + 40 * MIN, 'usage').source, 'usage')
})

test('agents.list: a Claude session at work is busy now, others count from their last state change', () => {
  const now = T0 + 100 * MIN
  assert.equal(listedActivity([{ agent: 'claude', state: 'working', stateStartedAt: T0 }], now), now)
  assert.equal(
    listedActivity(
      [
        { agent: 'claude', state: 'done', stateStartedAt: T0 + 20 * MIN },
        { agent: 'claude', state: 'waiting', stateStartedAt: T0 + 50 * MIN }
      ],
      now
    ),
    T0 + 50 * MIN
  )
  assert.equal(listedActivity([{ agent: 'codex', state: 'working', stateStartedAt: T0 }], now), null, 'another agent does not count')
  assert.equal(listedActivity([{ agent: null, state: 'working', stateStartedAt: T0 }], now), now, 'an agent of unknown kind does')
  assert.equal(listedActivity([], now), null)
})

function reading(id: string, fiveHour: number | null, sevenDay: number | null, extra: Partial<AccountUsage> = {}): AccountUsage {
  return { id, team: `Team ${id}`, fiveHour, fiveHourResetsAt: T0 + 3 * 60 * MIN, sevenDay, sevenDayResetsAt: T0 + 3 * 24 * 60 * MIN, ...extra }
}

test('usage rising on the same account between two good readings counts as work', () => {
  assert.equal(usageRose(reading('a', 10, 40), reading('a', 12, 40)), true, '5h up')
  assert.equal(usageRose(reading('a', 10, 40), reading('a', 10, 41)), true, '7d up')
  assert.equal(usageRose(reading('a', 10, 40), reading('a', 10, 40)), false, 'unchanged')
  assert.equal(usageRose(reading('a', 90, 40), reading('a', 0, 40, { fiveHourResetsAt: null })), false, 'the 5h window ended unused')
  assert.equal(
    usageRose(reading('a', 90, 40), reading('a', 3, 40, { fiveHourResetsAt: T0 + 8 * 60 * MIN })),
    true,
    'a new 5h window that already has use'
  )
  assert.equal(usageRose(reading('a', 10, 40), reading('a', 12, 40, { stale: 'rate limited' })), false, 'old numbers say nothing')
  assert.equal(usageRose(reading('a', 10, 40, { error: 'x' }), reading('a', 12, 40)), false)
  assert.equal(usageRose(undefined, reading('a', 12, 40)), false, 'no earlier reading')
  assert.equal(usageRose(reading('a', 10, 40), reading('b', 12, 40)), false, 'another account')
})

test('the switch history keeps the last 50, and drops what does not look like one', () => {
  let history: SwitchRecord[] = []
  for (let i = 0; i < 60; i++) history = withSwitch(history, { at: i, from: 'Team Alpha', to: 'Team Beta', reason: `r${i}`, kind: i % 2 ? 'idle' : 'must' })
  assert.equal(history.length, SWITCHES_KEPT)
  assert.equal(SWITCHES_KEPT, 50)
  assert.equal(history[0].at, 10)
  assert.equal(history.at(-1)?.reason, 'r59')
  assert.deepEqual(storedSwitches(null), [])
  assert.deepEqual(storedSwitches({ at: 1 }), [])
  const kept = storedSwitches([
    { at: 1, from: 'A', to: 'B', reason: 'x', kind: 'idle' },
    { at: 2, from: 'A', to: 'B', reason: 'x', kind: 'sometimes' },
    { at: 'x', from: 'A', to: 'B', reason: 'x', kind: 'must' },
    null,
    { at: 3, from: 'B', to: 'A', reason: 'y', kind: 'manual' }
  ])
  assert.deepEqual(kept.map((e) => e.at), [1, 3])
  assert.equal(storedSwitches(history.concat(history)).length, SWITCHES_KEPT)
})
