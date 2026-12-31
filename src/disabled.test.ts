// Disabled accounts (disabled.ts): the pure rules, then src/worker.ts's activate(orca) over a mock
// host with a fake keychain/CLI/network: every way the default moves, or a session is moved, with a
// disabled account in the way.
import { afterEach, assert, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Backend } from './backend'
import { cannotDisable, isLastEnabled, refusal, storedMarks } from './disabled'
import { setLang } from './i18n'
import type { SwitchRecord } from './quiet'
import { DEFAULT_RULES, decide, enabledOf, failover, leaveDisabled, rankAccounts, type AccountUsage, type Mode } from './scoring'
import { allUsedNotice, goneVerdict, stuckVerdict, type ChatProcess, type StuckIo, type Waiting } from './stuck'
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

// ---- pure rules --------------------------------------------------------------------------------

const row = (id: string, fiveHour: number, sevenDay = 10, extra: Partial<AccountUsage> = {}): AccountUsage => ({
  id,
  team: `Team ${id}`,
  fiveHour,
  fiveHourResetsAt: 2 * H,
  sevenDay,
  sevenDayResetsAt: 100 * H,
  ...extra
})

test('the stored list: nothing stored is none disabled, a list is read by id, anything else is not known', () => {
  assert.deepEqual([...storedMarks(undefined, undefined)!.ids], [])
  assert.deepEqual([...storedMarks(null, null)!.ids], [])
  assert.deepEqual([...storedMarks(['a', 'b', 'a', 7, ''], undefined)!.ids], ['a', 'b'])
  assert.equal(storedMarks('a', undefined), null)
  assert.equal(storedMarks({ a: true }, undefined), null)
  assert.equal(storedMarks(['a'], ['t']), null, 'teams that are not a record are not known either')
  assert.equal(storedMarks(['a'], 'x'), null)
  assert.equal(refusal('a', null), 'unknown', 'a list that is not known refuses every account')
  assert.equal(refusal('a', new Set(['a'])), 'disabled')
  assert.equal(refusal('b', new Set(['a'])), null)
})

test('the last enabled account cannot be disabled; an id Orca no longer lists does not count as enabled', () => {
  assert.equal(cannotDisable('a', ['a', 'b'], new Set()), null)
  assert.match(cannotDisable('a', ['a', 'b'], new Set(['b']))!, /至少要留一个启用的号/)
  assert.match(cannotDisable('a', ['a'], new Set())!, /至少要留一个启用的号/)
  // A disabled id that Orca dropped is still in the list, and is not an enabled account.
  assert.match(cannotDisable('a', ['a', 'b'], new Set(['b', 'gone']))!, /至少要留一个/)
  assert.match(cannotDisable('x', ['a', 'b'], new Set())!, /已经没有这个账号/)
  assert.equal(isLastEnabled('a', ['a', 'b'], new Set(['b'])), true)
  assert.equal(isLastEnabled('a', ['a', 'b', 'c'], new Set(['b'])), false)
  assert.equal(isLastEnabled('b', ['a', 'b'], new Set(['b'])), false)
})

test('a disabled account is no candidate in any mode or stage, usage credits included', () => {
  const off = new Set(['b'])
  const paying = { credits: { enabled: true, usable: true, used: 0, limit: 500, currency: 'USD' } }
  const fable = (used: number) => ({ modelQuotas: [{ model: 'Fable', used, resetsAt: 100 * H }] })
  for (const mode of ['fable-opus-paid', 'fable-paid-opus', 'opus-paid'] as Mode[]) {
    const rules = { ...DEFAULT_RULES, mode }
    // b is the best by far in every stage (Fable left, 5h/7d left, the most credits), and disabled.
    const rows = [row('a', 100, 100, { ...fable(100) }), row('b', 0, 0, { ...fable(0), ...paying }), row('c', 100, 100, { ...fable(100) })]
    const live = enabledOf(rows, off)
    assert.equal(failover(live, 'a', rules, 0)?.switchTo, null, `${mode}: failover finds nobody`)
    assert.equal(decide(live, 'a', rules, 0).switchTo, null, `${mode}: auto-select finds nobody`)
    assert.equal(leaveDisabled(rows, new Set(['b', 'c']), rules, 0), null)
    const ranked = rankAccounts(rows, off, 'a', rules, 0)
    assert.deepEqual(ranked.map((r) => r.id).slice(-1), ['b'], 'ranked last')
    assert.equal(ranked.find((r) => r.id === 'b')!.skip, '已禁用')
    assert.equal(ranked.find((r) => r.id === 'b')!.disabled, true)
  }
  // Only a disabled account could pay: the paid stage has nobody, so nothing is paid for.
  const rules = { ...DEFAULT_RULES, mode: 'opus-paid' as Mode }
  assert.equal(leaveDisabled([row('a', 100), row('b', 100, 10, paying)], new Set(['b']), rules, 0), null)
  assert.deepEqual(leaveDisabled([row('a', 100, 10, paying), row('b', 0)], new Set(['b']), rules, 0)?.pays, true)
})

const proc = (home: string): ChatProcess => ({ pid: 601, ppid: 600, started: 'x', command: 'claude', sessionId: 's', configDir: home, model: null, shells: 0 })

test('a stuck session is never moved onto a disabled default, nor while the list is not known', () => {
  const rows = [row('a', 100), row('b', 5)]
  const input = {
    enabled: true,
    orcaSessionId: 'o',
    lead: 'done' as const,
    outcome: 'failure',
    state: 'done' as const,
    procs: [proc('/h/a')],
    accountByHome: new Map([['/h/a', 'a'], ['/h/b', 'b']]),
    rows,
    defaultId: 'b',
    rules: DEFAULT_RULES,
    tried: new Set<number>(),
    gaveUp: false
  }
  assert.equal(stuckVerdict(input).act, true, 'not disabled: moved')
  assert.equal(stuckVerdict({ ...input, disabled: new Set() }).act, true)
  const off = stuckVerdict({ ...input, disabled: new Set(['b']) })
  assert.deepEqual([off.act, !off.act && off.skip], [false, 'default-disabled'])
  const unknown = stuckVerdict({ ...input, disabled: null })
  assert.deepEqual([unknown.act, !unknown.act && unknown.skip], [false, 'default-disabled'])
  // Its own account being disabled does not hold it: it is moved off it.
  assert.equal(stuckVerdict({ ...input, disabled: new Set(['a']) }).act, true)

  const session: Waiting = { sessionId: 's', orcaSessionId: 'o', workspaceId: 'w', title: 't', lead: 'done', outcome: 'failure', state: 'done', at: 0, skip: 'same-account', worker: false }
  const gone = { session, tried: false, procs: [], listing: { listed: true as const, state: 'done' as const, task: false }, rows, defaultId: 'b', rules: DEFAULT_RULES }
  assert.equal(goneVerdict(gone).kind, 'send')
  const held = goneVerdict({ ...gone, disabled: new Set(['b']) })
  assert.deepEqual([held.kind, held.kind === 'wait' && held.skip], ['wait', 'default-disabled'])
  assert.equal(goneVerdict({ ...gone, disabled: null }).kind, 'wait')
})

test('“every account is used up” says enabled, and names the disabled ones, when some are disabled', () => {
  const plain = allUsedNotice({ from: 'Team a', reason: '5h 已用 100%' })
  assert.equal(plain.title, 'Claude 所有账号额度都满了')
  const some = allUsedNotice({ from: 'Team a', reason: '5h 已用 100%', disabled: ['Claude Team b'] })
  assert.equal(some.title, '启用的 Claude 账号都用满了')
  assert.match(some.body, /其余启用的号也都没有余量。Team b 在面板里禁用了，所以插件不会切过去/)
})

// ---- the worker --------------------------------------------------------------------------------

type Fake = { selected: string[]; reads: string[]; usage: Record<string, Partial<AccountUsage>>; select(id: string | null): void; list: { fail: boolean; empty: boolean } }

function fakeBackend(usage: Record<string, Partial<AccountUsage>>, selectedId: string | null): Fake {
  const selected: string[] = []
  const reads: string[] = []
  const list = { fail: false, empty: false }
  const backend: Backend = {
    async listAccounts() {
      if (list.fail) throw new Error('orca CLI failed')
      return {
        accounts: list.empty ? [] : Object.keys(usage).map((id) => ({ id, team: `Team ${id}`, home: `/h/${id}`, organizationUuid: id })),
        selectedId,
        systemTwinId: null
      }
    },
    async selectAccount(id) {
      selected.push(id)
      selectedId = id
    },
    async usage(account) {
      reads.push(account.id)
      return { id: account.id, team: account.team, fiveHour: 0, fiveHourResetsAt: Date.now() + H, sevenDay: 0, sevenDayResetsAt: Date.now() + 100 * H, ...usage[account.id] }
    }
  }
  ;(globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend = backend
  return { selected, reads, usage, list, select: (id) => void (selectedId = id) }
}

function seenHost(options: Parameters<typeof mockHost>[0] = {}) {
  return mockHost({ ...options, storage: { welcome: 'done', ...(options.storage ?? {}) } })
}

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

const switches = (w: TestWorker) => ((w.host.data().storage.switches as SwitchRecord[] | undefined) ?? []).map((e) => [e.kind, e.from, e.to])
const notes = (w: TestWorker) => (w.host.callsOf('notifications.show') as { title: string; body: string }[]).map((n) => n.title)
const lastBar = (w: TestWorker) => w.host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
const stored = (w: TestWorker) => w.host.data().storage.disabledAccounts

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

test('balancing never moves to a disabled account, however much better it is; enabled again, it is picked at once', async () => {
  // b is far better than the current a (the switch gap), c is not.
  const fake = fakeBackend({ a: { fiveHour: 20, sevenDay: 50 }, b: { sevenDay: 1, sevenDayResetsAt: Date.now() + 2 * H }, c: { fiveHour: 20, sevenDay: 50 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  const w = worker
  let snapshot = await later(61 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, [], 'every chat idle for an hour, and still no switch')
  assert.equal(snapshot.waiting ?? null, null)
  const b = snapshot.rows.find((r) => r.id === 'b')!
  assert.deepEqual([b.disabled, b.skip, b.fiveHour, b.sevenDay], [true, '已禁用', 0, 1], 'its usage is still read and shown')
  assert.equal(snapshot.rows.at(-1)!.id, 'b', 'after the enabled ones')
  assert.match(lastBar(w).tooltip, /\n·Team b 100\/99\/—✕/)
  // "Pick the freest account now" does not pick it either.
  await later(61 * MIN, () => w.command('claude-balancer.pickNow'))
  assert.deepEqual(fake.selected, [])
  // Enabled again: the very next look picks it.
  snapshot = await later(61 * MIN, () => w.request('account.setDisabled', { id: 'b', disabled: false }))
  assert.deepEqual(stored(w), [])
  assert.equal(snapshot.rows.find((r) => r.id === 'b')!.disabled, undefined)
  snapshot = await later(62 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['b'])
  assert.equal(snapshot.currentId, 'b')
  assert.deepEqual(w.refusals, [])
})

test('the default at its leave threshold fails over to an enabled account, never to a disabled one with more room', async () => {
  const fake = fakeBackend({ a: { fiveHour: 96 }, b: { fiveHour: 0, sevenDay: 0 }, c: { fiveHour: 40, sevenDay: 60 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, ['c'])
  assert.equal(snapshot.currentId, 'c')
  assert.deepEqual(switches(worker), [['must', 'Team a', 'Team c']])
})

test('7d used up, a locked default, and each switch mode: none of them falls back to a disabled account', async () => {
  const paying = { credits: { enabled: true, usable: true, used: 0, limit: 500, currency: 'USD' } }
  const fable = (used: number) => ({ modelQuotas: [{ model: 'Fable', used, resetsAt: Date.now() + 100 * H }] })
  const cases: [string, Partial<AccountUsage>][] = [
    ['7d used up', { sevenDay: 100 }],
    ['locked', { locked: 'org_disabled' }],
    ['5h used up', { fiveHour: 100 }]
  ]
  for (const mode of ['fable-opus-paid', 'fable-paid-opus', 'opus-paid'] as Mode[]) {
    for (const [what, current] of cases) {
      // b could serve every stage (Fable, 5h/7d, credits) and is disabled; a has nothing left.
      const fake = fakeBackend({ a: { ...current, ...fable(100) }, b: { ...fable(0), ...paying } }, 'a')
      const host = seenHost({ storage: { disabledAccounts: ['b'], mode } })
      worker = await mountWorker(main, { host })
      const snapshot = await worker.request('usage.refresh')
      assert.deepEqual(fake.selected, [], `${mode}, ${what}`)
      assert.equal(snapshot.currentId, 'a')
      assert.match(snapshot.lastDecision ?? '', /启用的号里没有可切换的（Team b 已禁用）/, `${mode}, ${what}`)
      assert.deepEqual(notes(worker), ['启用的 Claude 账号都用满了'], `${mode}, ${what}`)
      assert.match(lastBar(worker).tooltip, /启用的号都用满了/)
      await worker.deactivate()
      worker = undefined
    }
  }
})

test('the paid stage pays with an enabled account only', async () => {
  const pay = (limit: number) => ({ credits: { enabled: true, usable: true, used: 0, limit, currency: 'USD' } })
  // Every plan is used up; b has the most credits by far, and is disabled.
  const fake = fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 100, ...pay(5000) }, c: { fiveHour: 100, ...pay(50) } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'], mode: 'opus-paid' } }) })
  await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, ['c'])
})

test('Set as default and Switch now are refused for a disabled account, and nothing is switched', async () => {
  const fake = fakeBackend({ a: {}, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  await worker.request('usage.refresh')
  await assert.rejects(worker.request('account.select', { id: 'b' }), /Team b 已禁用，先在面板里启用/)
  assert.deepEqual(fake.selected, [])
  assert.ok(worker.logs.some((line) => /^switch refused: Set as default on Team b: it is disabled in the panel$/.test(line)))
  await worker.request('account.setDisabled', { id: 'b', disabled: false })
  assert.equal((await worker.request('account.select', { id: 'b' })).currentId, 'b')
  assert.deepEqual(fake.selected, ['b'])
})

test('disabled between the decision and the switch: the switch itself refuses', async () => {
  const fake = fakeBackend({ a: { fiveHour: 20, sevenDay: 50 }, b: { sevenDay: 1, sevenDayResetsAt: Date.now() + 2 * H }, c: { fiveHour: 20, sevenDay: 50 } }, 'a')
  let w: TestWorker | undefined
  let press: Promise<unknown> | null = null
  const host = seenHost({
    results: {
      // The worker asks Orca once more what its sessions do, after it decided on b and before it
      // switches: that is when the person presses Disable on b.
      'agents.list': async () => {
        if (w && !press) {
          press = w.request('account.setDisabled', { id: 'b', disabled: true })
          press.catch(() => undefined)
          await settle()
        }
        return { agents: [] }
      }
    }
  })
  worker = w = await mountWorker(main, { host })
  await w.request('usage.refresh')
  press = null
  const snapshot = await later(61 * MIN, () => w!.request('usage.refresh'))
  assert.ok(press, 'Disable was pressed during the refresh')
  await press
  assert.deepEqual(fake.selected, [], 'b was decided on, and not switched to')
  assert.ok(w.logs.some((line) => /^switch refused: auto-select of Team b: it is disabled in the panel$/.test(line)))
  assert.match(snapshot.lastDecision ?? '', /Team b 刚被禁用，没有切过去/)
  assert.deepEqual(stored(w), ['b'])
  assert.equal((await w.request('usage.get')).rows.find((r) => r.id === 'b')!.disabled, true)
})

test('disabling the default moves to the best enabled account at once, without a notification', async () => {
  const fake = fakeBackend({ a: { fiveHour: 10 }, b: { fiveHour: 30, sevenDay: 60 }, c: { fiveHour: 5, sevenDay: 5 } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  await worker.request('usage.refresh')
  const snapshot = await worker.request('account.setDisabled', { id: 'a', disabled: true })
  assert.deepEqual(fake.selected, ['c'], 'the best of the enabled ones, by the usual score')
  assert.equal(snapshot.currentId, 'c')
  assert.equal(snapshot.lastDecision, 'Team a 已禁用，已换到 Team c；要用它先在面板里启用。')
  assert.deepEqual(switches(worker), [['must', 'Team a', 'Team c']])
  assert.deepEqual(notes(worker), [], 'the person just pressed it: the panel says it')
  assert.deepEqual(stored(worker), ['a'])
  assert.equal(snapshot.rows.find((r) => r.id === 'a')!.disabled, true)
  assert.equal(lastBar(worker).text, 'Team c · 刚换号')
})

test('disabling the default while no enabled account has room: it stays, the panel says why, and it is left once one has room', async () => {
  const fake = fakeBackend({ a: { fiveHour: 10 }, b: { fiveHour: 100 } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  await w.request('usage.refresh')
  let snapshot = await w.request('account.setDisabled', { id: 'a', disabled: true })
  assert.deepEqual(fake.selected, [])
  assert.equal(snapshot.currentId, 'a')
  assert.match(snapshot.lastDecision ?? '', /Team a 已禁用，但启用的号现在都没有额度，先留在它上面，等有号恢复就换走/)
  assert.equal(lastBar(w).text, 'Team a · 已禁用，等着换走')
  assert.match(lastBar(w).tooltip, /Team a 已禁用，但启用的号都没有额度/)
  // b's window resets: the next refresh leaves the disabled default, and says so.
  fake.usage.b = { fiveHour: 0 }
  snapshot = await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, ['b'])
  assert.equal(snapshot.currentId, 'b')
  assert.deepEqual(notes(w), ['Claude 默认账号已切到 Team b'])
  assert.match((w.host.callsOf('notifications.show')[0] as { body: string }).body, /Team a 已禁用，已换到 Team b；要用它先在面板里启用。/)
})

test('a disabled account picked as the default outside the plugin is left while the plugin may act on its own, and the person is told', async () => {
  for (const settings of [{}, { autoFailover: false, autoSelect: false }] as Record<string, boolean>[]) {
    const fake = fakeBackend({ a: {}, b: { fiveHour: 20 } }, 'a')
    worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] }, settings }) })
    await worker.request('usage.refresh')
    assert.deepEqual(fake.selected, [])
    // The person picks b in Orca's own account switcher.
    fake.select('b')
    const snapshot = await worker.request('usage.refresh')
    assert.deepEqual(fake.selected, ['a'], JSON.stringify(settings))
    assert.equal(snapshot.currentId, 'a')
    assert.deepEqual(notes(worker), ['Claude 默认账号已切到 Team a'])
    await worker.deactivate()
    worker = undefined
  }
})

test('auto-switch off: a refresh that finds the default disabled does not move it and sends nothing; turning auto-switch on leaves it', async () => {
  const fake = fakeBackend({ a: {}, b: { fiveHour: 20 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] }, settings: { autoSwitch: false } }) })
  const w = worker
  await w.request('usage.refresh')
  // The person picks b in Orca's own account switcher.
  fake.select('b')
  let snapshot = await w.request('usage.refresh')
  assert.deepEqual(fake.selected, [], 'the master switch is off: the plugin does not switch on its own')
  assert.equal(snapshot.currentId, 'b')
  assert.equal(snapshot.lastDecision, 'Team b 已禁用；自动换号关着，先留在它上面，要换走就把别的号设为默认')
  assert.equal(lastBar(w).text, 'Team b · 已禁用，自动换号关着')
  assert.match(lastBar(w).tooltip, /Team b 已禁用；自动换号关着，先留在它上面/)
  // Later refreshes do not move it either.
  snapshot = await later(6 * MIN, () => w.request('usage.refresh'))
  snapshot = await later(40 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, [])
  assert.deepEqual(notes(w), [])
  assert.deepEqual(switches(w), [])
  // Auto-switch back on: left by the usual rule, and the person is told.
  snapshot = await w.request('autoSwitch.set', { on: true })
  assert.deepEqual(fake.selected, ['a'])
  assert.equal(snapshot.currentId, 'a')
  assert.deepEqual(switches(w), [['must', 'Team b', 'Team a']])
  assert.deepEqual(notes(w), ['Claude 默认账号已切到 Team a'])
})

test('auto-switch off: pressing Disable on the default still leaves it at once, because the person asked', async () => {
  const fake = fakeBackend({ a: { fiveHour: 10 }, b: { fiveHour: 30, sevenDay: 60 }, c: { fiveHour: 5, sevenDay: 5 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSwitch: false } }) })
  await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, [])
  const snapshot = await worker.request('account.setDisabled', { id: 'a', disabled: true })
  assert.deepEqual(fake.selected, ['c'])
  assert.equal(snapshot.currentId, 'c')
  assert.deepEqual(switches(worker), [['must', 'Team a', 'Team c']])
  assert.deepEqual(notes(worker), [])
})

test('auto-switch off: disabling or enabling another account does not move a disabled default; nor does a default disabled while nothing had room', async () => {
  const fake = fakeBackend({ a: { fiveHour: 10 }, b: { fiveHour: 100 }, c: { fiveHour: 100 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSwitch: false } }) })
  const w = worker
  await w.request('usage.refresh')
  // Pressed while no enabled account has room: it stays.
  await w.request('account.setDisabled', { id: 'a', disabled: true })
  assert.deepEqual(fake.selected, [])
  // b has room again: a refresh finds the disabled default, and leaves it alone.
  fake.usage.b = { fiveHour: 0 }
  let snapshot = await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.selected, [])
  assert.match(snapshot.lastDecision ?? '', /Team a 已禁用；自动换号关着/)
  // Pressing Disable / Enable on another account is not a request to leave the default.
  await w.request('account.setDisabled', { id: 'c', disabled: true })
  snapshot = await w.request('account.setDisabled', { id: 'c', disabled: false })
  assert.deepEqual(fake.selected, [])
  assert.equal(snapshot.currentId, 'a')
  assert.deepEqual(notes(w), [])
})

test('at startup a disabled default is left, and the marks outlive a restart, an update and a stored snapshot without them', async () => {
  const fake = fakeBackend({ a: {}, b: {}, c: { fiveHour: 50 } }, 'b')
  const host = seenHost({ storage: { disabledAccounts: ['b'] } })
  worker = await mountWorker(main, { host })
  await settle()
  await worker.request('usage.get')
  assert.deepEqual(fake.selected, ['a'], 'the first refresh after the start')
  await worker.request('account.setDisabled', { id: 'c', disabled: true })
  assert.deepEqual(stored(worker), ['b', 'c'])
  const kept = host.data().storage
  await worker.deactivate()
  // A new worker (a restart of the plugin or of Orca, or the next version) on the same storage,
  // with a snapshot from before any account was disabled.
  const old = { ...(kept.snapshot as { rows: { disabled?: boolean }[] }) }
  old.rows = old.rows.map(({ disabled: _d, ...rest }) => rest)
  fakeBackend({ a: {}, b: {}, c: { fiveHour: 50 } }, 'a')
  worker = await mountWorker(main, { host: mockHost({ storage: { ...kept, snapshot: old } as never }) })
  const first = await worker.request('usage.get')
  assert.deepEqual(first.rows.filter((r) => r.disabled).map((r) => r.id).sort(), ['b', 'c'], 'marked before the first refresh')
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(snapshot.rows.filter((r) => r.disabled).map((r) => r.id).sort(), ['b', 'c'])
  assert.deepEqual(stored(worker), ['b', 'c'])
})

test('a new account is enabled; a failed or empty account list never clears the marks', async () => {
  const fake = fakeBackend({ a: {}, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  await worker.request('usage.refresh')
  fake.list.fail = true
  let snapshot = await worker.request('usage.refresh')
  assert.match(snapshot.error ?? '', /orca CLI failed/)
  assert.deepEqual(stored(worker), ['b'])
  assert.equal(snapshot.rows.find((r) => r.id === 'b')!.disabled, true, 'the last rows still show it disabled')
  fake.list.fail = false
  fake.list.empty = true
  snapshot = await worker.request('usage.refresh')
  assert.deepEqual(snapshot.rows, [])
  assert.deepEqual(stored(worker), ['b'], 'an empty list forgets nobody')
  fake.list.empty = false
  fake.usage.d = {}
  snapshot = await worker.request('usage.refresh')
  assert.deepEqual(snapshot.rows.map((r) => [r.id, !!r.disabled]).sort(), [['a', false], ['b', true], ['d', false]])
  assert.deepEqual(fake.selected, [])
})

test('the last enabled account cannot be disabled', async () => {
  fakeBackend({ a: {}, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  await worker.request('usage.refresh')
  await assert.rejects(worker.request('account.setDisabled', { id: 'a', disabled: true }), /至少要留一个启用的号/)
  assert.deepEqual(stored(worker), ['b'])
  await assert.rejects(worker.request('account.setDisabled', { id: 'nope', disabled: true }), /已经没有这个账号/)
})

test('only disabled accounts are left (the enabled one was removed from Orca): nothing switches, and the panel says so', async () => {
  const fake = fakeBackend({ b: { fiveHour: 100 }, c: {} }, 'b')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b', 'c'] } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, [])
  assert.equal(snapshot.lastDecision, '没有启用的号，不换号')
  assert.match(lastBar(worker).tooltip, /没有启用的号/)
  assert.equal(lastBar(worker).text, 'Team b · 暂停换号')
  assert.deepEqual(notes(worker), [])
  await assert.rejects(worker.request('account.select', { id: 'c' }), /已禁用/)
  // Enabling one is always allowed, and switching goes on.
  await worker.request('account.setDisabled', { id: 'c', disabled: false })
  assert.deepEqual(fake.selected, ['c'])
})

/** A host whose storage cannot give the list of disabled accounts while `broken.on`. */
function brokenStorage(storage: Record<string, unknown>) {
  const broken = { on: true }
  const host: ReturnType<typeof mockHost> = mockHost({
    storage: { welcome: 'done', ...storage } as never,
    results: {
      'storage.get': (params: { key: string }) => {
        if (params.key === 'disabledAccounts' && broken.on) throw hostError('unavailable', 'storage is not ready')
        return { value: host.data().storage[params.key] ?? null }
      }
    }
  })
  return { host, broken }
}

test('while the list of disabled accounts cannot be read nothing switches; it is not taken for all enabled', async () => {
  // a ran out and b has room: without the list, b might be a disabled account.
  const fake = fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  const { host, broken } = brokenStorage({ disabledAccounts: ['b'] })
  worker = await mountWorker(main, { host })
  const w = worker
  let snapshot = await w.request('usage.refresh')
  // The mock's own answer for the other keys must be what the worker reads; else this case says nothing.
  assert.equal(snapshot.welcome ?? null, null, 'the other keys were read')
  assert.deepEqual(fake.selected, [])
  assert.equal(snapshot.disabledProblem, 'unread')
  assert.equal(snapshot.lastDecision, '读不到禁用名单，先不换号，读到了再继续')
  assert.match(lastBar(w).tooltip, /读不到禁用名单，先不换号/)
  assert.deepEqual(fake.reads.sort(), ['a', 'b'], 'usage is still read')
  await assert.rejects(w.request('account.select', { id: 'b' }), /读不到禁用名单/)
  await assert.rejects(w.request('account.setDisabled', { id: 'b', disabled: false }), /读不到禁用名单/)
  await later(61 * MIN, () => w.command('claude-balancer.pickNow'))
  assert.deepEqual(fake.selected, [], 'not by hand either')
  assert.equal(w.logs.filter((line) => /the list could not be read/.test(line)).length, 1, 'logged once')
  // Readable again: the next refresh reads it, and b turns out to be disabled.
  broken.on = false
  snapshot = await w.request('usage.refresh')
  assert.equal(snapshot.disabledProblem ?? null, null)
  assert.deepEqual(fake.selected, [], 'b is disabled, so still no switch')
  assert.equal(snapshot.rows.find((r) => r.id === 'b')!.disabled, true)
  assert.deepEqual(host.data().storage.disabledAccounts, ['b'], 'never overwritten meanwhile')
})

test('a stored value that is not a list holds every switch until the person starts the list over', async () => {
  const fake = fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: 'b' } }) })
  let snapshot = await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, [])
  assert.equal(snapshot.disabledProblem, 'corrupt')
  await assert.rejects(worker.request('account.setDisabled', { id: 'b', disabled: true }), /先点账号上方的按钮重建名单/)
  assert.equal(stored(worker), 'b', 'left as it is')
  snapshot = await worker.request('disabled.reset')
  assert.equal(snapshot.disabledProblem ?? null, null)
  assert.deepEqual(stored(worker), [])
  await worker.request('usage.refresh')
  assert.deepEqual(fake.selected, ['b'])
})

test('a disabled account is read like the others (usage, and with it its sign-in renewal), on every kind of refresh', async () => {
  const fake = fakeBackend({ a: { fiveHour: 90 }, b: {}, c: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] }, settings: { autoSelect: false } }) })
  const w = worker
  await w.request('usage.refresh')
  assert.deepEqual(fake.reads.sort(), ['a', 'b', 'c'])
  fake.reads.length = 0
  await later(11 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.reads.sort(), ['a', 'b', 'c'], 'each full refresh reads the disabled one too')
  // Disabling reads nothing and stops no read.
  fake.reads.length = 0
  await w.request('account.setDisabled', { id: 'c', disabled: true })
  await later(22 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(fake.reads.sort(), ['a', 'b', 'c'])
})

test('a disabled account still warns about its sign-in: one about to lapse, and one that is not renewed', async () => {
  const soon = Date.now() + 24 * H
  const unrenewed = { fiveHour: null, sevenDay: null, errorKind: 'expired' as const, error: 'x' }
  fakeBackend({ a: {}, b: { ...unrenewed, signInExpiresAt: soon }, c: { ...unrenewed } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  const w = worker
  await w.request('usage.refresh')
  const snapshot = await later(31 * MIN, () => w.request('usage.refresh'))
  const all = (w.host.callsOf('notifications.show') as { title: string; body: string }[]).map((n) => `${n.title} ${n.body}`).join(' | ')
  assert.match(all, /Team b/, `the disabled account's sign-in is warned about: ${all}`)
  assert.match(all, /Team c/, all)
  assert.equal(snapshot.rows.find((r) => r.id === 'b')!.error, 'x')
})

test('a disabled account that is used up and back sends nothing about its quota', async () => {
  const fake = fakeBackend({ a: {}, b: { fiveHour: 100, sevenDay: 100 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { disabledAccounts: ['b'] } }) })
  const w = worker
  await w.request('usage.refresh')
  fake.usage.b = { fiveHour: 0, sevenDay: 0 }
  await later(6 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(notes(w), [])
})

const SID = '0b7e1c52-9a43-4d0e-8f6a-2c1d3e4f5a6b'
const ORCA_ID = '5f2d8c1a-3b4e-4f6a-9c7d-8e9f0a1b2c3d'
const stoppedChat = {
  workspaceId: 'w1',
  paneKey: `structured-agent-session-${ORCA_ID}:8bba1f04-c0d3-490d-a42c-6b1570341f20`,
  title: 'Port the parser',
  state: 'done' as const,
  receivedAt: 1,
  sessionId: SID,
  mainAgent: { state: 'done' as const, outcome: 'failure' as const, stateStartedAt: 1 }
}
const listedChat = { 'agents.list': { agents: [{ terminalId: null, title: 'Port the parser', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: SID, task: null }] } }

/** One Orca chat process for the session on `home`; a message makes "Orca" start it on /h/b. */
function fakeProcesses(home: string | null) {
  const first: ChatProcess = { pid: 601, ppid: 600, started: 'x', command: 'claude', sessionId: SID, configDir: home, model: null, shells: 0 }
  let running: ChatProcess[] = home ? [first] : []
  const calls = { terminated: [] as number[], killed: [] as number[], sent: [] as string[] }
  const io: StuckIo = {
    find: async () => running,
    async terminate(p) {
      calls.terminated.push(p.pid)
      running = []
      return true
    },
    async kill(p) {
      calls.killed.push(p.pid)
      running = []
      return true
    },
    stop: async () => true,
    alive: async (p) => running.some((r) => r.pid === p.pid),
    async send(id) {
      calls.sent.push(id)
      running = [{ ...first, pid: 700, configDir: '/h/b' }]
    },
    sleep: async () => undefined,
    later: () => () => {}
  }
  ;(globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo = io
  return calls
}

test('“Continue stuck sessions”: a chat stuck at its limit is not moved onto a disabled default, and is moved once that account is enabled', async () => {
  // The chat runs on a, used up. The default is b, with room, and disabled (it could not be left:
  // a is the only enabled account and is full).
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ results: listedChat, storage: { continueStuck: true, disabledAccounts: ['b'] } })
  worker = await mountWorker(main, { host })
  await worker.request('usage.refresh')
  await worker.emit('agent.status.changed', stoppedChat)
  await settle()
  assert.deepEqual([procs.terminated, procs.killed, procs.sent], [[], [], []], 'its process is left alone')
  const kept = host.data().storage.decisions as { result: string; reason?: string }[]
  assert.deepEqual(kept.map((d) => [d.result, d.reason]), [['skipped', 'default-disabled']])
  assert.ok(worker.logs.some((line) => /left alone \(default-disabled: the default Team b is disabled in the panel/.test(line)))
  assert.deepEqual((host.data().storage.waiting as { skip: string }[]).map((s) => s.skip), ['default-disabled'], 'it waits for the default')
})

test('a waiting chat whose process is gone gets no “Continue” onto a disabled default', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses(null)
  const waiting: Waiting[] = [
    { sessionId: SID, orcaSessionId: ORCA_ID, workspaceId: 'w1', title: 'Port the parser', lead: 'done', outcome: 'failure', state: 'done', at: Date.now(), skip: 'default-full', worker: false, fromId: 'a' }
  ]
  const host = seenHost({ results: listedChat, storage: { continueStuck: true, disabledAccounts: ['b'], waiting: waiting as never } })
  worker = await mountWorker(main, { host })
  await worker.request('usage.refresh')
  await worker.emit('agent.status.changed', stoppedChat)
  await settle()
  assert.deepEqual(procs.sent, [])
  assert.deepEqual((host.data().storage.waiting as { skip: string }[]).map((s) => s.skip), ['default-disabled'])
})

test('a session that stops on a used-up disabled account is reported like any other, once, and is pointed at an enabled account only', async () => {
  // The chat ran on b (disabled, now full); the default is a, with room; c is disabled and empty.
  fakeBackend({ a: { fiveHour: 20 }, b: { fiveHour: 100 }, c: { fiveHour: 0 } }, 'a')
  fakeProcesses('/h/b')
  const host = seenHost({ results: listedChat, storage: { disabledAccounts: ['b', 'c'] }, settings: { autoSwitch: false } })
  worker = await mountWorker(main, { host })
  await worker.request('usage.refresh')
  await worker.emit('agent.status.changed', stoppedChat)
  await settle()
  const sent = worker.host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.deepEqual(sent.map((n) => n.title), ['Claude 额度满了：Team b'])
  assert.ok(!/Team c/.test(sent[0]!.body), 'a disabled account is never where to go on')
  // The same stop reported again: still one notification for this limit.
  await worker.emit('agent.status.changed', stoppedChat)
  await settle()
  assert.equal(worker.host.callsOf('notifications.show').length, 1)
})
