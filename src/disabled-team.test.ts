// A disabled account is told by its team (Orca's organizationUuid), not by its Orca account id:
// signing in again gives the same team a new id, and it must stay disabled. The pure rules, then
// the worker over a fake account list whose entries come and go.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Backend } from './backend'
import { cannotDisable, disabledIds, isLastEnabled, isOff, learnMarks, marksToStore, storedMarks, toggleMarks, type Marks } from './disabled'
import { setLang } from './i18n'
import type { AccountUsage } from './scoring'
import type { UpdateIo } from './update'
import * as main from './worker'

setLang('zh')

;(globalThis as { __claudeBalancerUpdateIo?: UpdateIo }).__claudeBalancerUpdateIo = {
  install: async () => null,
  latest: async () => ({ kind: 'none' }),
  update: async () => ({ exitCode: 0, signal: null, timedOut: false, stdout: '', stderr: '' }),
  later: () => () => {}
}
;(globalThis as { __claudeBalancerPlatform?: string }).__claudeBalancerPlatform = 'darwin'

const H = 3_600_000
const MIN = 60_000
const DAY = 24 * H

// ---- pure rules --------------------------------------------------------------------------------

const marksOf = (ids: string[], teams: Record<string, string[]> = {}): Marks => storedMarks(ids, teams)!
/** What would be stored, in a fixed order. */
const plain = (marks: Marks) => {
  const { ids, teams } = marksToStore(marks)
  return { ids: ids.sort(), teams: Object.fromEntries(Object.entries(teams).map(([team, seen]) => [team, seen.sort()])) }
}
/** The marks as they come back from storage. */
const reread = (marks: Marks): Marks => {
  const { ids, teams } = JSON.parse(JSON.stringify(marksToStore(marks)))
  return storedMarks(ids, teams)!
}
const listed = (...pairs: [string, string | null][]) => pairs.map(([id, organizationUuid]) => ({ id, organizationUuid }))

test('marks: an id stored by 1.3.31 marks its team once Orca lists it; an account without a team stays by id', () => {
  const old = marksOf(['b', 'n'])
  assert.equal(learnMarks(old, []), null, 'an empty list teaches nothing and takes nothing away')
  assert.equal(learnMarks(old, listed(['a', 'org-a'])), null)
  const learnt = learnMarks(old, listed(['a', 'org-a'], ['b', 'org-b'], ['n', null]))!
  assert.deepEqual(plain(learnt), { ids: ['b', 'n'], teams: { 'org-b': ['b'] } })
  assert.deepEqual(plain(old), { ids: ['b', 'n'], teams: {} }, 'the marks given are not changed')
  assert.equal(learnMarks(learnt, listed(['a', 'org-a'], ['b', 'org-b'], ['n', null])), null, 'nothing new the second time')
  // No team: by id only, and another account without a team is not disabled with it.
  assert.equal(isOff('n', null, learnt), true)
  assert.equal(isOff('m', null, learnt), false)
})

test('marks: the same team under a new id is disabled, while both entries are listed and after the old one is gone', () => {
  const marks = marksOf(['b'], { 'org-b': ['b'] })
  assert.equal(isOff('b2', 'org-b', marks), true, 'by team, before anything was learnt')
  const both = learnMarks(marks, listed(['a', 'org-a'], ['b', 'org-b'], ['b2', 'org-b']))!
  assert.deepEqual(plain(both), { ids: ['b', 'b2'], teams: { 'org-b': ['b', 'b2'] } })
  assert.deepEqual([...disabledIds(both, ['a', 'b', 'b2'], new Map([['a', 'org-a'], ['b', 'org-b'], ['b2', 'org-b']]))], ['b', 'b2'])
  // The old entry removed: nothing is forgotten.
  assert.equal(learnMarks(both, listed(['a', 'org-a'], ['b2', 'org-b'])), null)
  // The team not listed at all for a while, then back under a third id.
  assert.equal(learnMarks(both, listed(['a', 'org-a'])), null)
  const back = learnMarks(both, listed(['a', 'org-a'], ['b3', 'org-b']))!
  assert.deepEqual(plain(back).teams, { 'org-b': ['b', 'b2', 'b3'] })
  assert.equal(isOff('a', 'org-a', back), false)
})

test('marks: Disable and Enable count for the whole team, whichever of its entries is pressed', () => {
  const teamOf = new Map<string, string | null>([['a', 'org-a'], ['b', 'org-b'], ['b2', 'org-b'], ['n', null]])
  const off = toggleMarks(marksOf([]), 'b2', true, teamOf)
  assert.deepEqual(plain(off), { ids: ['b', 'b2'], teams: { 'org-b': ['b', 'b2'] } })
  // Enabled on the other entry: the team and every id of it go, an old id no longer listed too.
  const withOld = marksOf(['b0', 'b', 'b2', 'n'], { 'org-b': ['b0', 'b', 'b2'] })
  assert.deepEqual(plain(toggleMarks(withOld, 'b', false, teamOf)), { ids: ['n'], teams: {} })
  assert.deepEqual(plain(toggleMarks(withOld, 'b2', false, teamOf)), { ids: ['n'], teams: {} })
  // Without a team: that id only.
  assert.deepEqual(plain(toggleMarks(withOld, 'n', false, teamOf)), { ids: ['b', 'b0', 'b2'], teams: { 'org-b': ['b', 'b0', 'b2'] } })
  assert.deepEqual(plain(toggleMarks(marksOf([]), 'n', true, teamOf)), { ids: ['n'], teams: {} })
  // An entry not listed since the start, known only from the stored team: still the whole team.
  assert.deepEqual(plain(toggleMarks(withOld, 'b0', false, new Map())), { ids: ['n'], teams: {} })
})

test('marks: what is stored still reads as a 1.3.31 list, with every id of a disabled team in it', () => {
  const marks = learnMarks(marksOf(['b']), listed(['b', 'org-b'], ['b2', 'org-b']))!
  const stored = marksToStore(marks)
  assert.deepEqual(stored.ids.sort(), ['b', 'b2'])
  // 1.3.31 reads `disabledAccounts` as a list of ids and nothing else.
  assert.ok(Array.isArray(stored.ids) && stored.ids.every((id) => typeof id === 'string'))
  assert.deepEqual(plain(storedMarks(stored.ids, stored.teams)!), plain(marks))
})

test('one team has to stay enabled: two entries of one team count once', () => {
  const teamOf = new Map<string, string | null>([['a', 'org-a'], ['a2', 'org-a'], ['b', 'org-b'], ['c', 'org-c']])
  // b is disabled; a and a2 are one team, the last enabled one.
  assert.match(cannotDisable('a', ['a', 'a2', 'b'], new Set(['b']), teamOf)!, /至少要留一个启用的号/)
  assert.match(cannotDisable('a2', ['a', 'a2', 'b'], new Set(['b']), teamOf)!, /至少要留一个启用的号/)
  assert.equal(isLastEnabled('a', ['a', 'a2', 'b'], new Set(['b']), teamOf), true)
  assert.equal(isLastEnabled('a2', ['a', 'a2', 'b'], new Set(['b']), teamOf), true)
  // With another team enabled it can be.
  assert.equal(cannotDisable('a', ['a', 'a2', 'b', 'c'], new Set(['b']), teamOf), null)
  assert.equal(isLastEnabled('c', ['a', 'a2', 'b', 'c'], new Set(['b']), teamOf), false)
  // Without teams known it goes by entry, as before.
  assert.equal(cannotDisable('a', ['a', 'a2', 'b'], new Set(['b'])), null)
})

test('marks: an entry signed in again as another team goes by its team at every step, also after the marks are read back from storage', () => {
  // x was team A and disabled; team B has its own entry y, never disabled.
  const list = (xTeam: string | null) => listed(['x', xTeam], ['y', 'org-b'], ['z', 'org-c'])
  const teamsOf = (xTeam: string | null) => new Map(list(xTeam).map((a) => [a.id, a.organizationUuid]))
  const offNow = (marks: Marks, xTeam: string | null) => [...disabledIds(marks, ['x', 'y', 'z'], teamsOf(xTeam))]
  let marks = toggleMarks(marksOf([]), 'x', true, teamsOf('org-a'))
  assert.deepEqual(plain(marks), { ids: ['x'], teams: { 'org-a': ['x'] } })
  // Each step is checked on the marks in memory and on the marks read back from storage.
  const step = (xTeam: string | null, expected: string[], what: string) => {
    marks = learnMarks(marks, list(xTeam)) ?? marks
    for (const m of [marks, reread(marks)]) {
      assert.deepEqual(offNow(m, xTeam), expected, what)
      assert.equal(learnMarks(m, list(xTeam)), null, `${what}: nothing more to learn`)
    }
    marks = reread(marks)
  }
  step('org-a', ['x'], 'x is team A: disabled')
  // x signs in again as team B: enabled, and B's own entry is not disabled with it.
  step('org-b', [], 'x is team B now: enabled, and so is y')
  assert.equal(isOff('x', 'org-b', marks), false)
  assert.equal(isOff('y', 'org-b', marks), false)
  // Team A is still disabled, under whichever entry it signs in.
  assert.deepEqual(plain(marks), { ids: [], teams: { 'org-a': [] } })
  assert.equal(isOff('w', 'org-a', marks), true, 'team A on a new entry')
  assert.equal(isOff('y', 'org-a', marks), true, 'team A on an entry that was another team')
  // Disable and Enable on x now count for team B.
  marks = toggleMarks(marks, 'x', true, teamsOf('org-b'))
  step('org-b', ['x', 'y'], 'B disabled on x: both of its entries')
  assert.deepEqual(plain(marks), { ids: ['x', 'y'], teams: { 'org-a': [], 'org-b': ['x', 'y'] } })
  marks = toggleMarks(marks, 'x', false, teamsOf('org-b'))
  step('org-b', [], 'B enabled on x: enabled, the press works')
  assert.deepEqual(plain(marks), { ids: [], teams: { 'org-a': [] } }, 'team A is still disabled')
  // x signs in as team A again: disabled again.
  step('org-a', ['x'], 'x is team A again: disabled')
  assert.deepEqual(plain(marks), { ids: ['x'], teams: { 'org-a': ['x'] } })
  // And enabling there enables team A for good.
  marks = toggleMarks(marks, 'x', false, teamsOf('org-a'))
  step('org-a', [], 'A enabled')
  assert.deepEqual(plain(marks), { ids: [], teams: {} })
})

test('marks: with a team the team decides; the id counts only without a team, or while no team was found for it', () => {
  // x was seen under disabled team A.
  const marks = marksOf(['x'], { 'org-a': ['x'] })
  assert.equal(isOff('x', 'org-a', marks), true)
  assert.equal(isOff('x', 'org-b', marks), false, 'listed under an enabled team: enabled, before anything is learnt')
  assert.equal(isOff('x', null, marks), true, 'no team given: its last known team was disabled')
  // An id 1.3.31 stored, no team found yet: the id counts whatever team it is listed under.
  const old = marksOf(['x'])
  assert.equal(isOff('x', 'org-b', old), true)
  assert.equal(isOff('x', null, old), true)
  // Once found, it is the team that is disabled, and only that.
  const found = learnMarks(old, listed(['x', 'org-b']))!
  assert.deepEqual(plain(found), { ids: ['x'], teams: { 'org-b': ['x'] } })
  assert.equal(isOff('x', 'org-c', found), false)
  // An account without a team that gets one later: its team is disabled from then on.
  const bare = learnMarks(marksOf(['n']), listed(['n', 'org-n']))!
  assert.equal(isOff('n2', 'org-n', bare), true)
})

// ---- the worker --------------------------------------------------------------------------------

type Entry = { org: string | null; name: string; usage?: Partial<AccountUsage> }
type Fake = { selected: string[]; accounts: Record<string, Entry>; current: string | null; list: { fail: boolean; empty: boolean } }

function fakeBackend(accounts: Record<string, Entry>, current: string | null): Fake {
  const fake: Fake = { selected: [], accounts, current, list: { fail: false, empty: false } }
  const backend: Backend = {
    async listAccounts() {
      if (fake.list.fail) throw new Error('orca CLI failed')
      return {
        accounts: fake.list.empty ? [] : Object.entries(fake.accounts).map(([id, a]) => ({ id, team: a.name, home: `/h/${id}`, organizationUuid: a.org })),
        selectedId: fake.current,
        systemTwinId: null
      }
    },
    async selectAccount(id) {
      fake.selected.push(id)
      fake.current = id
    },
    async usage(account) {
      return {
        id: account.id,
        team: account.team,
        fiveHour: 0,
        fiveHourResetsAt: Date.now() + H,
        sevenDay: 0,
        sevenDayResetsAt: Date.now() + 100 * H,
        ...fake.accounts[account.id]?.usage
      }
    }
  }
  ;(globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend = backend
  return fake
}

const seenHost = (options: Parameters<typeof mockHost>[0] = {}) => mockHost({ ...options, storage: { welcome: 'done', ...(options.storage ?? {}) } })

async function later<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now
  Date.now = () => real() + ms
  try {
    return await fn()
  } finally {
    Date.now = real
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const storedIds = (w: TestWorker) => {
  const ids = w.host.data().storage.disabledAccounts
  return Array.isArray(ids) ? [...ids].sort() : ids
}
const storedTeams = (w: TestWorker) => w.host.data().storage.disabledTeams
const offRows = (snapshot: { rows: { id: string; disabled?: boolean }[] }) => snapshot.rows.filter((r) => r.disabled).map((r) => r.id).sort()
/** No team's id in a log line, a notification or a decision. */
const noTeamIds = (w: TestWorker) => assert.ok(!JSON.stringify([w.logs, w.host.callsOf('notifications.show')]).includes('org-'), w.logs.filter((l) => l.includes('org-')).join('\n'))

// The default (Team One) is at its 5h leave threshold; Team Two has all the room and is the one
// to switch to by every rule; Team Three has less.
const ONE: Entry = { org: 'org-one', name: 'Team One', usage: { fiveHour: 96 } }
const TWO: Entry = { org: 'org-two', name: 'Team Two', usage: { fiveHour: 0, sevenDay: 0 } }
const THREE: Entry = { org: 'org-three', name: 'Team Three', usage: { fiveHour: 40, sevenDay: 60 } }

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

test('signed in again, new entry added before the old one is removed: both entries are disabled, and the team is never switched to', async () => {
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO, three: THREE }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  await w.request('usage.refresh')
  await w.request('account.setDisabled', { id: 'two', disabled: true })
  assert.deepEqual(storedIds(w), ['two'])
  assert.deepEqual(storedTeams(w), { 'org-two': ['two'] })
  // `orca account add`: Team Two is there twice. The default reaches its leave threshold just then.
  fake.accounts.two2 = { ...TWO }
  fake.accounts.one = ONE
  let snapshot = await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['three'], 'not the new entry of the disabled team, which has the most room')
  assert.deepEqual(offRows(snapshot), ['two', 'two2'])
  await settle()
  assert.deepEqual(storedIds(w), ['two', 'two2'])
  assert.deepEqual(storedTeams(w), { 'org-two': ['two', 'two2'] })
  // The old entry is removed.
  delete fake.accounts.two
  fake.accounts.three = { ...THREE, usage: { fiveHour: 97 } }
  snapshot = await later(12 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(offRows(snapshot), ['two2'])
  assert.ok(!fake.selected.includes('two2') && !fake.selected.includes('two'), fake.selected.join(','))
  await assert.rejects(w.request('account.select', { id: 'two2' }), /Team Two 已禁用，先在面板里启用/)
  assert.ok(w.logs.some((line) => /^switch refused: Set as default on Team Two: it is disabled in the panel$/.test(line)))
  noTeamIds(w)
})

test('signed in again, old entry removed first: the mark is kept while the team is not listed, days long, and the new entry is disabled at its first refresh', async () => {
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO, three: THREE }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  await w.request('usage.refresh')
  await w.request('account.setDisabled', { id: 'two', disabled: true })
  delete fake.accounts.two
  for (const days of [1, 2, 5]) {
    const snapshot = await later(days * DAY, () => w.request('usage.refresh'))
    assert.deepEqual(offRows(snapshot), [])
    assert.deepEqual(storedTeams(w), { 'org-two': ['two'] }, 'kept while Orca lists no account of the team')
    assert.deepEqual(storedIds(w), ['two'])
  }
  // Back under a new id, just as the default reaches its leave threshold.
  fake.accounts.two2 = { ...TWO }
  fake.accounts.one = ONE
  const snapshot = await later(6 * DAY, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['three'])
  assert.deepEqual(offRows(snapshot), ['two2'])
  assert.equal(snapshot.rows.find((r) => r.id === 'two2')!.skip, '已禁用')
  await settle()
  assert.deepEqual(storedTeams(w), { 'org-two': ['two', 'two2'] })
  noTeamIds(w)
})

test('signed in again while the plugin was not running: the first refresh after the start never switches to the team', async () => {
  for (const settings of [{}, { autoFailover: false }] as Record<string, boolean>[]) {
    // Stored by the earlier run: Team Two disabled under its old id. Orca now lists it under a new one.
    const fake = fakeBackend({ one: ONE, two2: TWO, three: THREE }, 'one')
    worker = await mountWorker(main, { host: seenHost({ settings, storage: { disabledAccounts: ['two'], disabledTeams: { 'org-two': ['two'] } } }) })
    await settle()
    const snapshot = await worker.request('usage.refresh')
    if (settings.autoFailover !== false) assert.deepEqual(fake.selected, ['three'])
    assert.deepEqual(offRows(snapshot), ['two2'])
    await worker.command('claude-balancer.pickNow')
    assert.ok(!fake.selected.includes('two2'), `${JSON.stringify(settings)}: ${fake.selected.join(',')}`)
    await worker.deactivate()
    worker = undefined
  }
})

test('signed in again while the plugin was not running, and the default in Orca is now the new entry: it is left as a disabled default', async () => {
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two2: TWO }, 'two2')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['two'], disabledTeams: { 'org-two': ['two'] } } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, ['one'])
  assert.match(snapshot.lastDecision ?? '', /Team Two 已禁用，已换到 Team One/)
})

test('updated from 1.3.31: its list of ids is kept, the teams are stored at the first account list read, and a later sign-in is still disabled', async () => {
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO, three: THREE, bare: { org: null, name: 'Team Bare' } }, 'one')
  fake.list.fail = true
  const host = seenHost({ storage: { disabledAccounts: ['two', 'bare', 'gone'] } })
  worker = await mountWorker(main, { host })
  const w = worker
  // The list cannot be read, then reads empty: the ids stay as they are, no team is stored.
  await w.request('usage.refresh')
  fake.list.fail = false
  fake.list.empty = true
  await later(6 * MIN, () => w.request('usage.refresh'))
  await settle()
  assert.deepEqual(storedIds(w), ['bare', 'gone', 'two'])
  assert.equal(storedTeams(w), undefined)
  assert.deepEqual(fake.selected, [])
  // The first list that reads: Team Two's team is stored; the account without a team and the id
  // Orca no longer lists stay by id.
  fake.list.empty = false
  let snapshot = await later(12 * MIN, () => w.request('usage.refresh'))
  await settle()
  assert.deepEqual(offRows(snapshot), ['bare', 'two'])
  assert.deepEqual(storedIds(w), ['bare', 'gone', 'two'])
  assert.deepEqual(storedTeams(w), { 'org-two': ['two'] })
  // Back on 1.3.31, `disabledAccounts` is all it reads: still a list holding its three ids.
  assert.deepEqual(storedIds(w), ['bare', 'gone', 'two'])
  // Team Two signs in again; the default is at its leave threshold.
  delete fake.accounts.two
  fake.accounts.two2 = { ...TWO }
  fake.accounts.one = ONE
  snapshot = await later(18 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['three'])
  assert.deepEqual(offRows(snapshot), ['bare', 'two2'])
  // A failed and an empty list afterwards clear nothing.
  fake.list.fail = true
  await later(24 * MIN, () => w.request('usage.refresh'))
  fake.list.fail = false
  fake.list.empty = true
  await later(30 * MIN, () => w.request('usage.refresh'))
  await settle()
  assert.deepEqual(storedIds(w), ['bare', 'gone', 'two', 'two2'])
  assert.deepEqual(storedTeams(w), { 'org-two': ['two', 'two2'] })
  noTeamIds(w)
})

test('updated from 1.3.31 after the sign-in already happened is the one case that cannot be told: the old id alone names no team', async () => {
  // Stored by 1.3.31: an id Orca no longer lists. Nothing says which team it was.
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two2: TWO }, 'one')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['two'] } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(offRows(snapshot), [])
  assert.deepEqual(storedIds(worker), ['two'], 'the id is kept all the same')
  void fake
})

test('an account without a team is disabled by its id, as before', async () => {
  const fake = fakeBackend({ one: ONE, bare: { org: null, name: 'Team Bare' }, bare2: { org: null, name: 'Team Bare Two', usage: { fiveHour: 50 } } }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  fake.accounts.one = { ...ONE, usage: {} }
  await w.request('usage.refresh')
  const snapshot = await w.request('account.setDisabled', { id: 'bare', disabled: true })
  assert.deepEqual(offRows(snapshot), ['bare'], 'another account without a team is not disabled with it')
  assert.deepEqual(storedIds(w), ['bare'])
  assert.deepEqual(storedTeams(w), {})
  fake.accounts.one = ONE
  await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['bare2'])
})

test('Enable on either entry of a team enables the whole team, and both can be picked again', async () => {
  for (const pressed of ['two', 'two2']) {
    const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: { ...TWO, usage: { fiveHour: 30, sevenDay: 30 } }, two2: TWO }, 'one')
    worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['two'], disabledTeams: { 'org-two': ['two'] } } }) })
    const w = worker
    let snapshot = await w.request('usage.refresh')
    assert.deepEqual(offRows(snapshot), ['two', 'two2'])
    snapshot = await w.request('account.setDisabled', { id: pressed, disabled: false })
    assert.deepEqual(offRows(snapshot), [], pressed)
    assert.deepEqual(storedIds(w), [])
    assert.deepEqual(storedTeams(w), {})
    // Both can be the default again.
    assert.equal((await w.request('account.select', { id: 'two' })).currentId, 'two')
    assert.equal((await w.request('account.select', { id: 'two2' })).currentId, 'two2')
    assert.deepEqual(fake.selected, ['two', 'two2'])
    // Disable on one entry disables both again.
    snapshot = await w.request('account.setDisabled', { id: pressed, disabled: true })
    assert.deepEqual(offRows(snapshot), ['two', 'two2'])
    assert.deepEqual(storedIds(w), ['two', 'two2'])
    await w.deactivate()
    worker = undefined
  }
})

test('enabled again, the team is picked by the rules at the next refresh', async () => {
  const fake = fakeBackend({ one: ONE, two: TWO, two2: { ...TWO, usage: { fiveHour: 30, sevenDay: 30 } } }, 'one')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSwitch: false }, storage: { disabledAccounts: ['two'], disabledTeams: { 'org-two': ['two'] } } }) })
  const w = worker
  await w.request('usage.refresh')
  await w.request('account.setDisabled', { id: 'two2', disabled: false })
  await w.request('autoSwitch.set', { on: true })
  await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['two'])
})

test('two entries of one team cannot be used to disable every team: the last enabled team stays', async () => {
  fakeBackend({ one: ONE, one2: { ...ONE }, two: TWO, three: THREE }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  let snapshot = await w.request('usage.refresh')
  assert.ok(snapshot.rows.every((r) => !r.onlyEnabled))
  await w.request('account.setDisabled', { id: 'two', disabled: true })
  snapshot = await w.request('account.setDisabled', { id: 'three', disabled: true })
  // Team One has two entries and is the only enabled team: neither entry can be disabled.
  assert.deepEqual(snapshot.rows.filter((r) => r.onlyEnabled).map((r) => r.id).sort(), ['one', 'one2'])
  await assert.rejects(w.request('account.setDisabled', { id: 'one', disabled: true }), /至少要留一个启用的号/)
  await assert.rejects(w.request('account.setDisabled', { id: 'one2', disabled: true }), /至少要留一个启用的号/)
  assert.deepEqual(offRows(await w.request('usage.get')), ['three', 'two'])
  // With Team Three enabled again, disabling one entry of Team One disables both, and then Team
  // Three is the last one.
  await w.request('account.setDisabled', { id: 'three', disabled: false })
  snapshot = await w.request('account.setDisabled', { id: 'one2', disabled: true })
  assert.deepEqual(offRows(snapshot), ['one', 'one2', 'two'])
  assert.deepEqual(snapshot.rows.filter((r) => r.onlyEnabled).map((r) => r.id), ['three'])
  await assert.rejects(w.request('account.setDisabled', { id: 'three', disabled: true }), /至少要留一个启用的号/)
  noTeamIds(w)
})

test('the marks outlive a restart by team: stored once, read again, the new entry disabled without the old id being listed', async () => {
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO, three: THREE }, 'one')
  const first = await mountWorker(main, { host: seenHost() })
  await first.request('usage.refresh')
  await first.request('account.setDisabled', { id: 'two', disabled: true })
  const storage = structuredClone(first.host.data().storage) as NonNullable<NonNullable<Parameters<typeof mockHost>[0]>['storage']>
  await first.deactivate()
  delete fake.accounts.two
  fake.accounts.two2 = { ...TWO }
  fake.accounts.one = ONE
  worker = await mountWorker(main, { host: mockHost({ storage }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, ['three'])
  assert.deepEqual(offRows(snapshot), ['two2'])
})

test('an entry signed in again as another team: enabled as that team, the old team still disabled, across restarts', async () => {
  const A: Entry = { org: 'org-a', name: 'Team A', usage: { fiveHour: 0, sevenDay: 0 } }
  const B: Entry = { org: 'org-b', name: 'Team B', usage: { fiveHour: 0, sevenDay: 0 } }
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, x: A, y: { ...B, usage: { fiveHour: 50 } } }, 'one')
  let host = seenHost()
  worker = await mountWorker(main, { host })
  await worker.request('usage.refresh')
  await worker.request('account.setDisabled', { id: 'x', disabled: true })
  /** The plugin restarts on what it stored; the next refresh is its first. */
  const restart = async (ms: number) => {
    await settle()
    const storage = structuredClone(worker!.host.data().storage) as NonNullable<NonNullable<Parameters<typeof mockHost>[0]>['storage']>
    await worker!.deactivate()
    host = mockHost({ storage })
    worker = await mountWorker(main, { host })
    return await later(ms, () => worker!.request('usage.refresh'))
  }
  // x signs in again as team B, picked by mistake on the web page.
  fake.accounts.x = { ...B }
  let snapshot = await later(6 * MIN, () => worker!.request('usage.refresh'))
  assert.deepEqual(offRows(snapshot), [], 'x is team B now, which was never disabled; y, the entry team B always had, is not disabled either')
  snapshot = await restart(12 * MIN)
  assert.deepEqual(offRows(snapshot), [])
  assert.deepEqual(storedTeams(worker), { 'org-a': [] }, 'team A stays disabled, with no entry of it listed')
  assert.equal((await worker.request('account.select', { id: 'x' })).currentId, 'x')
  // Team A signs in on another entry: disabled, whichever entry.
  fake.accounts.a2 = { ...A }
  fake.current = 'one'
  fake.accounts.one = ONE
  snapshot = await restart(18 * MIN)
  assert.deepEqual(offRows(snapshot), ['a2'])
  assert.ok(!fake.selected.includes('a2'), fake.selected.join(','))
  delete fake.accounts.a2
  fake.accounts.one = { ...ONE, usage: {} }
  await later(20 * MIN, () => worker!.request('usage.refresh'))
  // Disable on x counts for team B (both entries), and Enable takes it back.
  snapshot = await worker.request('account.setDisabled', { id: 'x', disabled: true })
  assert.deepEqual(offRows(snapshot), ['x', 'y'])
  snapshot = await restart(24 * MIN)
  assert.deepEqual(offRows(snapshot), ['x', 'y'])
  snapshot = await worker.request('account.setDisabled', { id: 'x', disabled: false })
  assert.deepEqual(offRows(snapshot), [], 'Enable on x works')
  snapshot = await restart(30 * MIN)
  assert.deepEqual(offRows(snapshot), [])
  // x signs in as team A again: disabled again.
  fake.accounts.x = { ...A }
  snapshot = await restart(36 * MIN)
  assert.deepEqual(offRows(snapshot), ['x'])
  await assert.rejects(worker.request('account.select', { id: 'x' }), /Team A 已禁用，先在面板里启用/)
  noTeamIds(worker)
})

test('Set as default on an account Orca does not list says so, not that it is disabled', async () => {
  for (const lang of ['zh', 'en'] as const) {
    // After a restart the panel shows the stored accounts, and the account list cannot be read.
    const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO }, 'one')
    const first = await mountWorker(main, { host: seenHost({ storage: { locale: lang } }) })
    await first.request('usage.refresh')
    const storage = structuredClone(first.host.data().storage) as NonNullable<NonNullable<Parameters<typeof mockHost>[0]>['storage']>
    await first.deactivate()
    fake.list.fail = true
    worker = await mountWorker(main, { host: mockHost({ storage }) })
    const said = lang === 'zh' ? /Orca 现在没有列出 Team Two，所以没有设为默认。刷新后再试。/ : /Orca does not list Team Two right now, so it was not made the default\. Refresh, then try again\./
    await assert.rejects(worker.request('account.select', { id: 'two' }), (error: unknown) => said.test(String(error)) && !/已禁用|is disabled/.test(String(error)))
    // The list reads again, and the account was removed from Orca meanwhile: the same.
    fake.list.fail = false
    await worker.request('usage.refresh')
    delete fake.accounts.two
    await later(6 * MIN, () => worker!.request('usage.refresh'))
    // (Its row is gone with it, so it goes by its id.)
    await assert.rejects(worker.request('account.select', { id: 'two' }), lang === 'zh' ? /Orca 现在没有列出 two，所以没有设为默认/ : /Orca does not list two right now/)
    assert.deepEqual(fake.selected, [])
    assert.ok(worker.logs.some((line) => /^switch refused: Set as default on Team Two: Orca does not list this account now/.test(line)), worker.logs.filter((l) => l.startsWith('switch refused')).join('\n'))
    // A disabled account still says disabled.
    await worker.request('account.setDisabled', { id: 'one', disabled: false })
    fake.accounts.two = TWO
    await later(12 * MIN, () => worker!.request('usage.refresh'))
    await worker.request('account.setDisabled', { id: 'two', disabled: true })
    await assert.rejects(worker.request('account.select', { id: 'two' }), lang === 'zh' ? /Team Two 已禁用，先在面板里启用/ : /Team Two is disabled\. Enable it in the panel first\./)
    await worker.deactivate()
    worker = undefined
  }
  setLang('zh')
})

test('a new account Orca gives no team for yet is not switched to while a team is disabled; given the disabled team, it is disabled', async () => {
  const fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO, three: THREE }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  await w.request('usage.refresh')
  await w.request('account.setDisabled', { id: 'two', disabled: true })
  delete fake.accounts.two
  // Team Two signs in again; Orca lists the new entry without its team at first.
  fake.accounts.two2 = { ...TWO, org: null }
  fake.accounts.one = ONE
  let snapshot = await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['three'], 'not the new entry, which has the most room')
  assert.ok(w.logs.some((line) => /^new account Team Two has no team in Orca's list yet: not switched to for 10 min/.test(line)))
  await assert.rejects(w.request('account.select', { id: 'two2' }), /Team Two 刚加进来，Orca 还没给出它的团队，所以没有设为默认。过几分钟刷新后再试。/)
  // The team arrives: it is the disabled one.
  fake.accounts.two2 = { ...TWO }
  fake.accounts.three = { ...THREE, usage: { fiveHour: 97 } }
  snapshot = await later(8 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(offRows(snapshot), ['two2'])
  assert.ok(!fake.selected.includes('two2'), fake.selected.join(','))
  await later(30 * MIN, () => w.request('usage.refresh'))
  assert.ok(!fake.selected.includes('two2'), fake.selected.join(','))
})

test('an account that never gets a team is used as usual once the wait is over, and at once when no team is disabled', async () => {
  // A team is disabled: the new account without a team waits 10 minutes, then is picked.
  let fake = fakeBackend({ one: { ...ONE, usage: {} }, two: TWO, three: { ...THREE, usage: { fiveHour: 97 } } }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  let w = worker
  await w.request('usage.refresh')
  await w.request('account.setDisabled', { id: 'two', disabled: true })
  fake.accounts.bare = { org: null, name: 'Team Bare', usage: { fiveHour: 0, sevenDay: 0 } }
  fake.accounts.one = ONE
  await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, [], 'held for now')
  const snapshot = await later(17 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['bare'])
  assert.deepEqual(offRows(snapshot), ['two'], 'it was never marked disabled')
  await w.deactivate()
  // No team is disabled: nothing to wait for.
  fake = fakeBackend({ one: { ...ONE, usage: {} }, three: { ...THREE, usage: { fiveHour: 97 } } }, 'one')
  worker = await mountWorker(main, { host: seenHost() })
  w = worker
  await w.request('usage.refresh')
  fake.accounts.bare = { org: null, name: 'Team Bare', usage: { fiveHour: 0, sevenDay: 0 } }
  fake.accounts.one = ONE
  await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['bare'])
})
