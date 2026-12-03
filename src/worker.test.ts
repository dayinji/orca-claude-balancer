// Runs src/worker.ts's activate(orca) over a mock host with a fake keychain/CLI/network.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Backend } from './backend'
import type { AccountUsage } from './scoring'
import * as main from './worker'
import { setLang } from './i18n'

// These cases read the Chinese UI; the English one is covered in view.test.ts.
setLang('zh')

const H = 3_600_000

function fakeBackend(usage: Record<string, Partial<AccountUsage>>, selectedId: string | null) {
  const selected: string[] = []
  const backend: Backend = {
    async listAccounts() {
      return {
        accounts: Object.keys(usage).map((id) => ({ id, team: `Team ${id}`, home: `/h/${id}`, organizationUuid: id })),
        selectedId,
        systemTwinId: null
      }
    },
    async selectAccount(id) {
      selected.push(id)
      selectedId = id
    },
    async usage(account) {
      return {
        id: account.id,
        team: account.team,
        fiveHour: 0,
        fiveHourResetsAt: Date.now() + H,
        sevenDay: 0,
        sevenDayResetsAt: Date.now() + 100 * H,
        ...usage[account.id]
      }
    }
  }
  ;(globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend = backend
  return selected
}

/** A host for someone who already pressed Got it on the welcome card (most cases). */
function seenHost(options: Parameters<typeof mockHost>[0] = {}) {
  return mockHost({ ...options, storage: { welcome: 'done', ...(options.storage ?? {}) } })
}

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

test('refresh auto-selects a clearly better account and paints the status bar', async () => {
  const selected = fakeBackend(
    { a: { fiveHour: 90, sevenDay: 50 }, b: { fiveHour: 5, sevenDay: 30, sevenDayResetsAt: Date.now() + 5 * H } },
    'a'
  )
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['b'])
  assert.equal(snapshot.currentId, 'b')
  assert.equal(snapshot.rows[0].id, 'b')
  const bar = worker.host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.match(bar.text, /Team b · 5h 5% · 7d 30%/)
  assert.match(bar.tooltip, /Team a/)
  assert.ok(worker.logs.every((line) => !/Bearer|accessToken/.test(line)))
  assert.deepEqual(worker.refusals, [])
})

test('auto-select off keeps the current account', async () => {
  const selected = fakeBackend({ a: { fiveHour: 90 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, [])
  assert.equal(snapshot.currentId, 'a')
})

test('a waiting Claude on a full account gets a notification, once', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  const host = seenHost({
    // With failover on the default would already have moved; this covers the case it is off.
    settings: { autoSelect: false, autoFailover: false },
    results: {
      'agents.list': {
        agents: [{ terminalId: 't1', title: 'Claude', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's1' }]
      },
      'terminal.read': { lines: ['> '], truncated: false }
    }
  })
  worker = await mountWorker(main, { host })
  const event = { workspaceId: 'w1', paneKey: 'p1', terminalId: 't1', state: 'waiting' as const, receivedAt: 1, sessionId: 's1' }
  await worker.emit('agent.status.changed', event)
  await worker.emit('agent.status.changed', event)
  const notes = host.callsOf('notifications.show')
  assert.equal(notes.length, 1)
  const body = (notes[0] as { body: string }).body
  assert.match(body, /Team a 的 5 小时额度已用 100%/)
  assert.match(body, /开着自动切换会自动换到空闲账号；也可以在面板里把空闲账号设为默认（现在最空闲的是 Team b）。Chat 的下一条消息就会用新账号继续/)
  assert.deepEqual(worker.refusals, [])
})

test('a rate-limited read keeps the last good numbers, marked stale', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 10, sevenDay: 20 }, b: {} }
  fakeBackend(usage, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  await worker.request('usage.refresh')
  usage.a = { fiveHour: null, sevenDay: null, error: '用量接口限流（429）' }
  const snapshot = await worker.request('usage.refresh')
  const a = snapshot.rows.find((row) => row.id === 'a')
  assert.equal(a?.fiveHour, 10)
  assert.equal(a?.stale, '用量接口限流（429）')
  assert.equal(a?.error, undefined)
})

test('fails over at once when the current default runs out, even with auto-select off', async () => {
  const selected = fakeBackend({ a: { fiveHour: 99, sevenDay: 10 }, b: { fiveHour: 40, sevenDay: 60 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected.slice(0, 1), ['b'])
  assert.equal(snapshot.currentId, 'b')
  assert.equal(snapshot.lastFailover?.from, 'Team a')
  assert.equal(snapshot.lastFailover?.to, 'Team b')
  assert.equal(snapshot.lastFailover?.reason, '5h 已用 99%（切走阈值 95%）')
  const notes = worker.host.callsOf('notifications.show') as { title: string }[]
  assert.ok(notes.some((n) => /已切到 Team b/.test(n.title)))
})

test('auto failover can be turned off', async () => {
  const selected = fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false, autoFailover: false } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, [])
  assert.equal(snapshot.lastFailover ?? null, null)
})

test('near the limit it polls only the current account, then fails over with fresh numbers', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 92 }, b: { sevenDay: 20 } }
  const reads: string[] = []
  const selected = fakeBackend(usage, 'a')
  const fake = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  const inner = fake.usage
  fake.usage = async (account) => {
    reads.push(account.id)
    return inner(account)
  }
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  const first = await worker.request('usage.refresh')
  assert.equal(first.fastPolling, true)
  reads.length = 0
  await worker.request('usage.poll')
  assert.deepEqual(reads, ['a'], 'a fast poll reads only the current account')
  reads.length = 0
  usage.a = { fiveHour: 99 }
  const fast = await worker.request('usage.poll')
  assert.ok(reads.includes('b'), 'running out re-reads everyone before choosing')
  assert.equal(fast.currentId, 'b')
  assert.deepEqual(selected.at(-1), 'b')
})

test('the current default over the candidate limit stays until its leave threshold', async () => {
  const selected = fakeBackend({ a: { fiveHour: 88, sevenDay: 40 }, b: { fiveHour: 0, sevenDay: 40 } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const kept = await worker.request('usage.refresh')
  assert.deepEqual(selected, [], 'auto-select does not leave at 88% when the score gap is small')
  assert.equal(kept.currentId, 'a')
  assert.equal(kept.fastPolling, true, '88% is within 10 points of 95%')
})

test('a lower leave threshold set in settings triggers failover there', async () => {
  const selected = fakeBackend({ a: { fiveHour: 91 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { leaveFiveHour: 90 } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.equal(selected[0], 'b')
  assert.equal(snapshot.lastFailover?.reason, '5h 已用 91%（切走阈值 90%）')
})

test('with auto-switch off the plugin never selects, but still suggests', async () => {
  const selected = fakeBackend({ a: { fiveHour: 100, sevenDay: 10 }, b: { sevenDay: 5, sevenDayResetsAt: Date.now() + 2 * H } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSwitch: false } }) })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, [], 'neither failover nor auto-select ran account select')
  assert.equal(snapshot.autoSwitch, false)
  assert.equal(snapshot.rows[0].id, 'b', 'the recommendation is still there')
  const notes = worker.host.callsOf('notifications.show') as { body: string }[]
  assert.ok(notes.some((n) => /自动切换已关闭/.test(n.body)), 'it suggests instead')
  // The panel toggle (and the palette commands) flip the setting.
  const on = await worker.request('autoSwitch.set', { on: true })
  assert.equal(on.autoSwitch, true)
  assert.equal(worker.host.data().settings.autoSwitch, true)
  assert.equal(await worker.command('claude-balancer.autoSwitchOff'), '自动切换已关闭：插件只给建议，不会自己切换')
  assert.equal(worker.host.data().settings.autoSwitch, false)
})

test('the panel locale switches worker text to English', async () => {
  fakeBackend({ a: { fiveHour: 10 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  await worker.request('locale.set', { locale: 'en-US' })
  assert.equal(worker.host.data().storage.locale, 'en')
  assert.equal(await worker.command('claude-balancer.autoSwitchOn'), 'Auto-switch is on')
  await worker.request('locale.set', { locale: 'zh-CN' })
})

test('style, language and refresh interval persist in settings and reach the snapshot', async () => {
  fakeBackend({ a: { fiveHour: 10 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  let snap = await worker.request('prefs.set', { style: 'race', language: 'en', refreshMinutes: 0 })
  const settings = worker.host.data().settings
  assert.equal(settings.panelStyle, 'race')
  assert.equal(settings.language, 'en')
  assert.equal(settings.refreshMinutes, 0)
  assert.deepEqual(snap.prefs, { style: 'race', language: 'en', refreshMinutes: 0 })
  // English wins over Orca's Chinese locale while the setting is English...
  await worker.request('locale.set', { locale: 'zh-CN' })
  assert.equal(await worker.command('claude-balancer.autoSwitchOn'), 'Auto-switch is on')
  // ...and Auto follows Orca's locale again.
  snap = await worker.request('prefs.set', { language: 'auto' })
  assert.equal(snap.prefs?.language, 'auto')
  assert.equal(await worker.command('claude-balancer.autoSwitchOn'), '自动切换已开启')
  // Unknown values are ignored rather than stored.
  await worker.request('prefs.set', { style: 'nope', refreshMinutes: 7 })
  assert.equal(worker.host.data().settings.panelStyle, 'classic')
  assert.equal(worker.host.data().settings.refreshMinutes, 0)
})

test('opening the panel refreshes only when the data is older than a minute', async () => {
  const reads: string[] = []
  fakeBackend({ a: {}, b: {} }, 'a')
  const fake = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  const inner = fake.usage
  fake.usage = async (account) => {
    reads.push(account.id)
    return inner(account)
  }
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  await worker.request('usage.refresh')
  reads.length = 0
  await worker.request('usage.refreshIfStale', { maxAgeMs: 60_000 })
  assert.deepEqual(reads, [], 'fresh data is not read again')
  await worker.request('usage.refreshIfStale', { maxAgeMs: 0 })
  assert.deepEqual(reads, [], 'the floor of 10 seconds still applies')
})

test('a new install shows the welcome card and never switches before Got it', async () => {
  const selected = fakeBackend(
    { a: { fiveHour: 100, sevenDay: 50 }, b: { fiveHour: 5, sevenDay: 30, sevenDayResetsAt: Date.now() + 5 * H } },
    'a'
  )
  worker = await mountWorker(main, { host: mockHost() })
  let snapshot = await worker.request('usage.refresh')
  assert.equal(snapshot.welcome, 'first')
  assert.equal(worker.host.data().storage.welcome, 'pending')
  assert.deepEqual(selected, [], 'neither failover nor auto-select moved the default')
  assert.equal(snapshot.currentId, 'a')
  const notes = worker.host.callsOf('notifications.show') as { body: string }[]
  assert.ok(!notes.some((n) => /自动切换已关闭/.test(n.body)), 'no "auto-switch is off" notice either')
  // Got it: the card is gone for good and the rules run at once.
  snapshot = await worker.request('welcome.dismiss')
  assert.equal(snapshot.welcome, null)
  assert.equal(worker.host.data().storage.welcome, 'done')
  assert.deepEqual(selected, ['b'])
  assert.equal(snapshot.currentId, 'b')
})

test('Got it with auto-switch off changes nothing', async () => {
  const selected = fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: mockHost({ settings: { autoSwitch: false } }) })
  await worker.request('usage.refresh')
  const snapshot = await worker.request('welcome.dismiss')
  assert.deepEqual(selected, [])
  assert.equal(snapshot.welcome, null)
})

test('the welcome stays dismissed after a restart; an upgrade from 1.1 never shows it', async () => {
  fakeBackend({ a: {}, b: {} }, 'a')
  worker = await mountWorker(main, { host: mockHost({ storage: { welcome: 'done' } }) })
  assert.equal((await worker.request('usage.get')).welcome, null)
  await worker.deactivate()
  // 1.1 left a snapshot but no welcome key: an existing user.
  worker = await mountWorker(main, { host: mockHost({ storage: { snapshot: { rows: [], currentId: null, currentIsSystem: false, refreshedAt: Date.now(), refreshing: false, lastDecision: null, error: null } } }) })
  assert.equal((await worker.request('usage.get')).welcome, null)
  assert.equal(worker.host.data().storage.welcome, 'done')
})

test('Show the welcome again brings the card back without holding auto-switch', async () => {
  const selected = fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const shown = await worker.request('welcome.show')
  assert.equal(shown.welcome, 'again')
  assert.equal(worker.host.data().storage.welcome, 'again')
  await worker.request('usage.refresh')
  assert.deepEqual(selected, ['b'], 'auto-switch still acts')
  assert.equal((await worker.request('welcome.dismiss')).welcome, null)
})

/** Runs `fn` with the clock moved forward by `ms`. */
async function later<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now
  Date.now = () => real() + ms
  try {
    return await fn()
  } finally {
    Date.now = real
  }
}

test('accounts whose sign-in stays unrenewed for half an hour get one notification, with the reason', async () => {
  const state: Record<string, Partial<AccountUsage>> = {
    a: {},
    b: { fiveHour: null, sevenDay: null, errorKind: 'expired', error: 'x' },
    c: { fiveHour: null, sevenDay: null, errorKind: 'expired', error: 'x' },
    // A sign-in that lapsed for good has its own notification.
    d: { fiveHour: null, sevenDay: null, errorKind: 'auth', error: 'x' }
  }
  fakeBackend(state, 'a')
  const backend = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  let sink: Parameters<NonNullable<Backend['onRenewal']>>[0] = () => {}
  backend.onRenewal = (fn) => {
    sink = fn
  }
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  const notes = () => worker!.host.callsOf('notifications.show') as { title: string; body: string }[]
  await worker.request('usage.refresh')
  sink({ at: Date.now(), team: 'Team b', result: 'failed', reason: '/usage: exit 1: API Error: 500', claude: '/bin/claude 2.1.333' })
  await later(20 * 60_000, () => worker!.request('usage.refresh'))
  assert.equal(notes().length, 0)
  await later(31 * 60_000, () => worker!.request('usage.refresh'))
  assert.equal(notes().length, 1)
  assert.equal(notes()[0].title, 'Team b、Team c 读不到额度：登录没续上')
  assert.match(notes()[0].body, /超过 30 分钟没能续上这些账号的登录（\/usage: exit 1: API Error: 500）。用这个账号开一次 Claude/)
  // Still failing an hour on: no second notification within six hours.
  await later(2 * 3_600_000, () => worker!.request('usage.refresh'))
  assert.equal(notes().length, 1)
  await later(7 * 3_600_000, () => worker!.request('usage.refresh'))
  assert.equal(notes().length, 2)
  // Both read again, then one fails anew: it starts over.
  state.b = {}
  state.c = {}
  await later(8 * 3_600_000, () => worker!.request('usage.refresh'))
  state.c = { fiveHour: null, sevenDay: null, errorKind: 'expired', error: 'x' }
  await later(8 * 3_600_000 + 60_000, () => worker!.request('usage.refresh'))
  assert.equal(notes().length, 2)
  await later(8 * 3_600_000 + 32 * 60_000, () => worker!.request('usage.refresh'))
  assert.equal(notes().length, 3)
  assert.equal(notes()[2].title, 'Team c 读不到额度：登录没续上')
  assert.match(notes()[2].body, /没能续上这个账号的登录。用这个账号/)
})

test('renewal outcomes are kept in storage, after the ones already there, a hundred at most', async () => {
  fakeBackend({ a: {} }, 'a')
  const backend = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  let sink: Parameters<NonNullable<Backend['onRenewal']>>[0] = () => {}
  backend.onRenewal = (fn) => {
    sink = fn
  }
  const old = Array.from({ length: 99 }, (_, i) => ({ at: i, team: 'Team a', result: 'ok', method: 'usage' }))
  const host = seenHost({ storage: { renewals: old } })
  worker = await mountWorker(main, { host })
  await worker.request('usage.refresh')
  sink({ at: 1000, team: 'Team a', result: 'failed', reason: '/usage: exit 1: API Error: 500', claude: '/bin/claude 2.1.333' })
  sink({ at: 2000, team: 'Team a', result: 'ok', method: 'model', claude: '/bin/claude 2.1.333', validUntil: 9000 })
  await new Promise((resolve) => setTimeout(resolve, 10))
  const kept = host.data().storage.renewals as { at: number; result: string }[]
  assert.equal(kept.length, 100)
  assert.equal(kept[0].at, 1)
  assert.deepEqual(kept.slice(-2).map((e) => [e.at, e.result]), [[1000, 'failed'], [2000, 'ok']])
})

// ---- Fable ---------------------------------------------------------------------------------------

const fable = (used: number | null) => ({
  modelQuotas: used === null ? [] : [{ model: 'Fable', used, resetsAt: Date.now() + 50 * H }]
})
const noCredits = { credits: { enabled: false, usable: false, used: null, limit: null, currency: null } }
const credits = (used: number) => ({ credits: { enabled: true, usable: used < 200, used, limit: 200, currency: 'USD' } })

test('moves off an account whose plan has no Fable at once, and says Fable in the status bar', async () => {
  const selected = fakeBackend(
    {
      ext5: { sevenDay: 15, ...fable(null), ...noCredits },
      research: { sevenDay: 50, ...fable(88), ...credits(35.2) },
      ext2: { sevenDay: 49, ...fable(57), ...noCredits }
    },
    'ext5'
  )
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext2'])
  assert.equal(snapshot.lastFailover?.reason, '不能用 Fable（套餐不含 Fable）')
  assert.match(snapshot.lastDecision ?? '', /Team ext5 不能用 Fable（套餐不含 Fable），已自动切到 Team ext2/)
  const bar = worker.host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.match(bar.text, /Team ext2 · 5h 0% · 7d 49% · Fable 57%/)
  assert.match(bar.tooltip, /5h\/7d\/Fable %/)
  const notes = worker.host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.ok(notes.some((n) => /不能用 Fable/.test(n.body)))
  assert.equal(snapshot.rules?.needFable, true, 'on by default')
})

test('"Sessions use Fable" lives in the plugin storage, not in its settings', async () => {
  const selected = fakeBackend({ ext5: { sevenDay: 15, ...fable(null), ...noCredits }, ext2: { sevenDay: 49, ...fable(57), ...noCredits } }, 'ext5')
  const host = seenHost({ storage: { needFable: false } })
  worker = await mountWorker(main, { host })
  let snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, [], 'not using Fable: an account without it is fine')
  assert.equal(snapshot.rules?.needFable, false)
  snapshot = await worker.request('fable.set', { on: true })
  assert.equal(host.data().storage.needFable, true)
  assert.equal('needFable' in host.data().settings, false)
  assert.deepEqual(selected, ['ext2'], 'turning it on re-reads and moves off the account without Fable')
  assert.equal(snapshot.currentId, 'ext2')
})

test('no account can run Fable and none has usage credits: 5h at 95% still moves (the 1.3.8 hole)', async () => {
  const selected = fakeBackend(
    {
      ext5: { fiveHour: 95, sevenDay: 15, ...fable(null), ...noCredits },
      ext1: { sevenDay: 55, ...fable(100), ...noCredits },
      ext2: { sevenDay: 30, ...fable(100), ...noCredits }
    },
    'ext5'
  )
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext2'], 'the best by 5h/7d')
  assert.equal(snapshot.lastFailover?.reason, '5h 已用 95%（切走阈值 95%）')
  assert.ok(worker.logs.some((line) => /no account can run Fable on its plan quota; switching by 5h\/7d alone/.test(line)))
  const bar = worker.host.callsOf('statusBar.update').at(-1) as { text: string; tone: string; tooltip: string }
  assert.match(bar.text, /Team ext2 · 5h 0% · 7d 30% · Fable 都用完了/)
  assert.equal(bar.tone, 'warning')
  assert.match(bar.tooltip, /\nFable 都用完：只按 5h\/7d 换号，最早 [^\n]*Team ext[12] 恢复\n更新/)
})

test('with every plan out of Fable it balances by 5h/7d and never moves for usage credits', async () => {
  const selected = fakeBackend(
    {
      ext5: { fiveHour: 96, sevenDay: 15, ...fable(null), ...noCredits },
      platform: { sevenDay: 46, ...fable(100), ...credits(120.5) },
      research: { sevenDay: 50, ...fable(100), ...credits(35.2) },
      ext1: { sevenDay: 30, ...fable(100), ...noCredits }
    },
    'ext5'
  )
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext1'], 'the most 7d left, not the most usage credits')
  assert.ok(snapshot.rows.every((r) => !('onCredits' in r)))
  assert.deepEqual(snapshot.rows.filter((r) => r.skip).map((r) => r.id), ['ext5'], 'only its 5h counts; Fable used up is no reason to skip')
  // On the next refresh it stays: nothing is better by the switch gap.
  await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext1'])
})

test('on an account with usage credits on, the status bar warns that Fable would pay', async () => {
  const selected = fakeBackend(
    { platform: { sevenDay: 20, ...fable(100), ...credits(120.5) }, ext1: { sevenDay: 30, ...fable(100), ...noCredits } },
    'platform'
  )
  worker = await mountWorker(main, { host: seenHost() })
  await worker.request('usage.refresh')
  assert.deepEqual(selected, [], 'paying is no reason to leave, and ext1 is no better by 5h/7d')
  const bar = worker.host.callsOf('statusBar.update').at(-1) as { text: string; tone: string; tooltip: string }
  assert.match(bar.text, /Team platform · 5h 0% · 7d 20% · Fable 会花用量额度/)
  assert.equal(bar.tone, 'warning')
  assert.match(bar.tooltip, /●Team platform 0\/20\/100\$/)
})

test('when an account gets its Fable back, the next refresh moves Fable sessions there, then stays', async () => {
  const usage = {
    ext5: { sevenDay: 50, ...fable(null), ...noCredits },
    ext1: { sevenDay: 60, ...fable(100), ...noCredits },
    fresh: { sevenDay: 45, ...fable(100), ...noCredits }
  }
  const selected = fakeBackend(usage, 'ext5')
  worker = await mountWorker(main, { host: seenHost() })
  await worker.request('usage.refresh')
  assert.deepEqual(selected, [], 'no plan Fable anywhere: ext5 is fine by 5h/7d')
  usage.ext1 = { ...usage.ext1, ...fable(0) }
  let snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext1'])
  assert.equal(snapshot.lastFailover?.reason, '不能用 Fable（套餐不含 Fable）')
  assert.ok(worker.logs.some((line) => /an account can run Fable again; Fable rules back on/.test(line)))
  snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext1'], 'no way back: fresh is out of Fable')
  assert.match((worker.host.callsOf('statusBar.update').at(-1) as { text: string }).text, /Team ext1 · 5h 0% · 7d 60% · Fable 0%/)
})

test('near its Fable leave threshold the current account is polled every minute', async () => {
  fakeBackend({ a: { sevenDay: 40, ...fable(96), ...noCredits }, b: { sevenDay: 40, ...fable(97), ...noCredits } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.equal(snapshot.currentId, 'a')
  assert.equal(snapshot.fastPolling, true)
  assert.ok(worker.logs.some((line) => /Fable >= 95%, checking every minute/.test(line)))
})
