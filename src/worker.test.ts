// Runs src/worker.ts's activate(orca) over a mock host with a fake keychain/CLI/network.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Backend } from './backend'
import type { DecisionRecord } from './decisions'
import type { SwitchRecord } from './quiet'
import type { AccountUsage } from './scoring'
import type { BotChat, ChatProcess, Shell, StuckIo } from './stuck'
import type { UpdateIo } from './update'
import * as main from './worker'
import { setLang } from './i18n'

// These cases read the Chinese UI; the English one is covered in view.test.ts.
setLang('zh')

// No case here reaches GitHub or `orca plugin list`: this copy is not one Orca lists, so nothing
// about releases runs (update-worker.test.ts covers that).
;(globalThis as { __claudeBalancerUpdateIo?: UpdateIo }).__claudeBalancerUpdateIo = {
  install: async () => null,
  latest: async () => ({ kind: 'none' }),
  update: async () => ({ exitCode: 0, signal: null, timedOut: false, stdout: '', stderr: '' }),
  later: () => () => {}
}

// Every case runs as on macOS, whatever system runs the tests; the Windows one says so itself.
;(globalThis as { __claudeBalancerPlatform?: string }).__claudeBalancerPlatform = 'darwin'

const H = 3_600_000
const MIN = 60_000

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

test('refresh auto-selects a clearly better account once every chat is idle, and paints the status bar', async () => {
  const selected = fakeBackend(
    { a: { fiveHour: 90, sevenDay: 50 }, b: { fiveHour: 5, sevenDay: 30, sevenDayResetsAt: Date.now() + 5 * H } },
    'a'
  )
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  await w.request('usage.refresh')
  assert.deepEqual(selected, [], 'just started: the hour before is unknown')
  const snapshot = await later(61 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, ['b'])
  assert.equal(snapshot.currentId, 'b')
  assert.equal(snapshot.rows[0].id, 'b')
  const bar = worker.host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  // Just switched: the status bar says so for a few minutes, then shows what is left again.
  assert.equal(bar.text, 'Team b · 刚换号')
  assert.equal((bar as { tone?: string }).tone, 'accent')
  assert.match(bar.tooltip, /^剩余 5h\/7d\/Fable %/)
  assert.match(bar.tooltip, /\n●Team b 95\/70\/—\n/)
  assert.match(bar.tooltip, /\n·Team a 10\/50\/—✕\n/)
  await later(72 * MIN, () => w.request('usage.refresh'))
  assert.equal((worker.host.callsOf('statusBar.update').at(-1) as { text: string }).text, 'Team b · 剩 5h 95% · 7d 70%')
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

const lastBar = (w: TestWorker) => w.host.callsOf('statusBar.update').at(-1) as { text: string; tone: string; tooltip: string }

/** Team b is better than the current Team a by the switch gap only: a switch that can wait. */
function gapBackend(usage: Record<string, Partial<AccountUsage>> = {}) {
  return fakeBackend(
    { a: { fiveHour: 20, sevenDay: 50 }, b: { fiveHour: 5, sevenDay: 30, sevenDayResetsAt: Date.now() + 5 * H }, ...usage },
    'a'
  )
}

const working = { workspaceId: 'w1', paneKey: 'p1', state: 'working' as const, receivedAt: 1, sessionId: 's1' }

function switchHistory(w: TestWorker): SwitchRecord[] {
  return (w.host.data().storage.switches as SwitchRecord[] | undefined) ?? []
}

test('just started counts as busy: a switch that can wait waits an hour, and the panel says why', async () => {
  const selected = gapBackend()
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  let snapshot = await w.request('usage.refresh')
  assert.deepEqual(selected, [])
  assert.equal(snapshot.waiting?.to, 'Team b')
  assert.equal(snapshot.waiting?.toId, 'b')
  assert.ok(w.logs.some((line) => /^auto-select: Team a -> Team b waits until every Claude session has been idle 60 min \(.*; last activity 0 min ago: plugin start\)$/.test(line)))
  assert.match(lastBar(w).tooltip, /\nTeam b 更合适，等聊天空闲再换\n/)
  assert.equal(lastBar(w).text, 'Team a · 空闲后换 Team b')
  snapshot = await later(59 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, [], '59 minutes is not an hour')
  const since = snapshot.waiting?.since
  snapshot = await later(60 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, ['b'])
  assert.equal(snapshot.waiting, null)
  assert.ok(since && since < Date.now() + 60 * MIN, 'the wait kept the time it began')
  assert.deepEqual(worker.refusals, [])
})

test('a switch that can wait does not run while a Claude session is at work, and runs an hour after it', async () => {
  const selected = gapBackend()
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  // An hour after the start, a chat reports it is working: nothing moves.
  let snapshot = await later(61 * MIN, async () => {
    await w.emit('agent.status.changed', working)
    return await w.request('usage.refresh')
  })
  assert.deepEqual(selected, [])
  assert.equal(snapshot.waiting?.to, 'Team b')
  assert.ok(w.logs.some((line) => /waits until every Claude session has been idle 60 min .*last activity 0 min ago: a Claude session\)$/.test(line)))
  // 59 minutes after its last status: still waiting.
  snapshot = await later(120 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, [])
  // An hour after it: the switch runs and is kept as one that waited for idle chats.
  snapshot = await later(122 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, ['b'])
  assert.equal(snapshot.waiting, null)
  const history = switchHistory(w)
  assert.equal(history.length, 1)
  assert.equal(history[0].kind, 'idle')
  assert.equal(history[0].from, 'Team a')
  assert.equal(history[0].to, 'Team b')
  assert.match(history[0].reason, /Team b 评分 .*高出 30% 以上/)
  assert.ok(w.logs.some((line) => /^switch \[idle\]: Team a -> Team b \(Team b 评分 .*\) · every Claude session idle 61 min$/.test(line)))
  assert.deepEqual(worker.refusals, [])
})

test('usage rising on the default account counts as a session at work', async () => {
  const usage: Record<string, Partial<AccountUsage>> = {
    a: { fiveHour: 20, sevenDay: 50 },
    b: { fiveHour: 5, sevenDay: 30, sevenDayResetsAt: Date.now() + 5 * H }
  }
  const selected = fakeBackend(usage, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const w = worker
  await w.request('usage.refresh')
  usage.a = { fiveHour: 24, sevenDay: 50 }
  await later(61 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, [], 'Team a went from 20% to 24%: someone is using it')
  assert.ok(w.logs.some((line) => /last activity 0 min ago: default account usage rose\)$/.test(line)))
  await later(122 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, ['b'], 'no change for an hour')
})

test('a Claude session Orca lists as working holds the switch; another agent does not', async () => {
  const selected = gapBackend()
  const host = seenHost({
    results: { 'agents.list': { agents: [{ terminalId: 't1', title: 'claude', agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: null }] } }
  })
  worker = await mountWorker(main, { host })
  const w = worker
  await later(61 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, [], 'checked once more before switching: a terminal Claude is working')
  assert.ok(host.callsOf('agents.list').length > 0)
  host.respond('agents.list', { agents: [{ terminalId: 't2', title: 'codex', agent: 'codex', state: 'working', stateStartedAt: 1, sessionId: null }] })
  await later(122 * MIN, () => w.request('usage.refresh'))
  assert.deepEqual(selected, ['b'], 'a working Codex does not hold Claude')
})

test('statuses of another agent stop counting once Orca says which agent it is', async () => {
  const selected = gapBackend()
  const host = seenHost({
    results: { 'agents.list': { agents: [{ terminalId: 't9', title: 'codex', agent: 'codex', state: 'working', stateStartedAt: 1, sessionId: null }] } }
  })
  worker = await mountWorker(main, { host })
  const w = worker
  const codex = { workspaceId: 'w1', paneKey: 'p9', terminalId: 't9', state: 'working' as const, receivedAt: 1 }
  // Not known yet, so it counts, and the worker asks Orca which agent runs there.
  await w.emit('agent.status.changed', codex)
  await later(61 * MIN, async () => {
    await w.emit('agent.status.changed', codex)
    await w.request('usage.refresh')
  })
  assert.deepEqual(selected, ['b'])
})

test('a switch the current account needs runs at once, even while a chat is at work', async () => {
  const selected = fakeBackend({ a: { fiveHour: 96 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  await worker.emit('agent.status.changed', working)
  await worker.request('usage.refresh')
  assert.deepEqual(selected, ['b'])
  const history = switchHistory(worker)
  assert.deepEqual(history.map((e) => [e.kind, e.from, e.to, e.reason]), [['must', 'Team a', 'Team b', '5h 已用 96%（切走阈值 95%）']])
  assert.ok(worker.logs.includes('switch [must]: Team a -> Team b (5h 已用 96%（切走阈值 95%）)'))
  await worker.deactivate()
  // With failover off, a locked default is still left at once.
  const again = fakeBackend({ a: { locked: 'org_disabled' }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoFailover: false } }) })
  await worker.emit('agent.status.changed', working)
  await worker.request('usage.refresh')
  assert.deepEqual(again, ['b'])
  assert.equal(switchHistory(worker)[0].kind, 'must')
})

test('Pick now and Set as default never wait, and are kept as manual', async () => {
  const selected = gapBackend()
  worker = await mountWorker(main, { host: seenHost() })
  await worker.emit('agent.status.changed', working)
  await worker.command('claude-balancer.pickNow')
  assert.deepEqual(selected, ['b'])
  const snapshot = await worker.request('account.select', { id: 'a' })
  assert.deepEqual(selected, ['b', 'a'])
  assert.equal(snapshot.waiting, null)
  assert.deepEqual(
    switchHistory(worker).map((e) => [e.kind, e.from, e.to]),
    [
      ['manual', 'Team a', 'Team b'],
      ['manual', 'Team b', 'Team a']
    ]
  )
  assert.equal(switchHistory(worker)[1].reason, '手动设为默认')
})

test('the switch history keeps the last 50, after the stored ones', async () => {
  const old: SwitchRecord[] = Array.from({ length: 50 }, (_, i) => ({ at: i, from: 'Team x', to: 'Team y', reason: `old ${i}`, kind: 'idle' }))
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  worker = await mountWorker(main, { host: seenHost({ storage: { switches: old } }) })
  await worker.request('usage.refresh')
  const history = switchHistory(worker)
  assert.equal(history.length, 50)
  assert.equal(history[0].reason, 'old 1')
  assert.deepEqual([history[49].kind, history[49].to], ['must', 'Team b'])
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
  assert.equal((notes[0] as { title: string }).title, 'Claude 额度满了：Team a')
  assert.match(body, /Team a 的 5 小时额度已用 100%/)
  // Auto-switch could not move the default here, so it names the freest account and both ways on.
  assert.match(body, /现在最空闲的是 Team b：在面板里把它设为默认，一般下一条消息就会用它；如果再发消息还是显示「已达上限」，就在聊天底部那一栏点 ⇆「切换账号」，选 Team b；终端会话要重新启动 Claude。/)
  assert.deepEqual(worker.refusals, [])
})

test('when the check itself moves the default, nothing is notified: the switch is in the panel and the log', async () => {
  const selected = fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const row = (id: string, fiveHour: number) => ({
    id,
    team: `Team ${id}`,
    fiveHour,
    fiveHourResetsAt: Date.now() + H,
    sevenDay: 20,
    sevenDayResetsAt: Date.now() + 100 * H,
    score: 1,
    skip: null
  })
  // Read 2.5 minutes ago with Team a at 90%: shown at startup without a refresh, too old for the check.
  const stored = {
    rows: [row('a', 90), row('b', 10)],
    currentId: 'a',
    currentIsSystem: false,
    refreshedAt: Date.now() - 150_000,
    refreshing: false,
    lastDecision: null,
    lastFailover: null,
    fastPolling: false,
    error: null
  }
  const host = seenHost({
    storage: { snapshot: stored },
    results: {
      'agents.list': {
        agents: [
          { terminalId: null, title: 'Refactor', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's1' }
        ]
      }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p1', title: 'Refactor', state: 'waiting', receivedAt: 1, sessionId: 's1' })
  assert.deepEqual(selected, ['b'])
  // The switch is in the panel and the log; the waiting chat uses Team b with its next message.
  assert.deepEqual(host.callsOf('notifications.show'), [])
  assert.ok(worker.logs.includes('switch [must]: Team a -> Team b (5h 已用 100%（切走阈值 95%）)'))
  assert.ok(worker.logs.includes('limit: Refactor waits for you on a used-up account; the default Team b has room, no notification'))
  assert.deepEqual(worker.refusals, [])
})

test('a worker running a task is told to hand off, not to switch accounts', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  const host = seenHost({
    settings: { autoSelect: false, autoFailover: false },
    results: {
      'agents.list': {
        agents: [{ terminalId: null, title: 'Worker', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's2', task: { title: 'Port the parser' } }]
      }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  // A chat has no terminal: the agent is found by its session id.
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p2', title: 'Worker', state: 'waiting', receivedAt: 1, sessionId: 's2' })
  const notes = host.callsOf('notifications.show') as { body: string }[]
  assert.equal(notes.length, 1)
  assert.equal(
    notes[0].body,
    '「Worker」停下了，Team a 的 5 小时额度已用 100%。现在最空闲的是 Team b，但正在执行任务的 worker 不会跟着换号：在聊天底部「已达上限」那一栏点「交接给智能体」，或等额度重置后再继续。同一个上限下再停下的会话会记在面板里（设置 → 停在上限的会话），不再另发通知。'
  )
})

test('a terminal that shows the limit while the default has room points at the default', async () => {
  fakeBackend({ a: { fiveHour: 99 }, b: { fiveHour: 10 } }, 'b')
  const host = seenHost({
    results: {
      'agents.list': { agents: [{ terminalId: 't1', title: 'Claude', agent: 'claude', state: 'waiting', stateStartedAt: 1, sessionId: 's1' }] },
      'terminal.read': { lines: ["  ⎿  You've hit your limit · resets 5pm"], truncated: false }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', { workspaceId: 'w1', paneKey: 'p1', terminalId: 't1', title: 'Build', state: 'waiting', receivedAt: 1, sessionId: 's1' })
  const notes = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(notes.length, 1)
  // The default (Team b) is not the full one, so the title names no account.
  assert.equal(notes[0].title, 'Claude 到了额度上限')
  assert.match(notes[0].body, /^「Build」停下了，终端里出现了额度上限提示。默认号已换到 Team b，/)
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
  // Nothing for the person to do: no notification, only the panel and the log.
  assert.deepEqual(worker.host.callsOf('notifications.show'), [])
  assert.ok(worker.logs.includes('switch [must]: Team a -> Team b (5h 已用 99%（切走阈值 95%）)'))
})

test('with every account used up, one notification for that limit, however often the check runs', async () => {
  fakeBackend({ a: { fiveHour: 99, fiveHourResetsAt: Date.now() + H }, b: { fiveHour: 98 } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  await worker.request('usage.refresh')
  await worker.request('usage.refresh')
  const notes = worker.host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, 'Claude 所有账号额度都满了')
  assert.match(notes[0].body, /^Team a 5h 已用 99%（切走阈值 95%），其余账号也都没有余量。/)
  assert.ok(worker.logs.includes('notification: every account is used up'))
  assert.ok(worker.logs.includes('no notification, one already went out for this limit: every account is used up'))
})

test('notifyOnLimit off: no notification even with every account used up', async () => {
  fakeBackend({ a: { fiveHour: 99 }, b: { fiveHour: 98 } }, 'a')
  worker = await mountWorker(main, { host: seenHost({ settings: { notifyOnLimit: false } }) })
  await worker.request('usage.refresh')
  assert.deepEqual(worker.host.callsOf('notifications.show'), [])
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

test('language and refresh interval persist in settings and reach the snapshot; a saved panel style is ignored', async () => {
  fakeBackend({ a: { fiveHour: 10 }, b: {} }, 'a')
  // The manifest no longer declares `panelStyle` (1.3.17), but a value saved before stays in the
  // settings Orca hands back. It is left untouched and nothing reads it.
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false, panelStyle: 'race' } }) })
  let snap = await worker.request('prefs.set', { language: 'en', refreshMinutes: 0 })
  const settings = worker.host.data().settings
  assert.equal(settings.panelStyle, 'race')
  assert.equal(settings.language, 'en')
  assert.equal(settings.refreshMinutes, 0)
  assert.deepEqual(snap.prefs, { language: 'en', refreshMinutes: 0 })
  // English wins over Orca's Chinese locale while the setting is English...
  await worker.request('locale.set', { locale: 'zh-CN' })
  assert.equal(await worker.command('claude-balancer.autoSwitchOn'), 'Auto-switch is on')
  // ...and Auto follows Orca's locale again.
  snap = await worker.request('prefs.set', { language: 'auto' })
  assert.equal(snap.prefs?.language, 'auto')
  assert.equal(await worker.command('claude-balancer.autoSwitchOn'), '自动切换已开启')
  // Unknown values are ignored rather than stored.
  await worker.request('prefs.set', { language: 'fr', refreshMinutes: 7 })
  assert.equal(worker.host.data().settings.language, 'auto')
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

// ---- Fable and the switch modes ------------------------------------------------------------------

const fable = (used: number | null) => ({
  modelQuotas: used === null ? [] : [{ model: 'Fable', used, resetsAt: Date.now() + 50 * H }]
})
const noCredits = { credits: { enabled: false, usable: false, used: null, limit: null, currency: null } }
const credits = (used: number) => ({ credits: { enabled: true, usable: used < 200, used, limit: 200, currency: 'USD' } })

test('mode 1 by default: moves off an account whose plan has no Fable at once, and says Fable in the status bar', async () => {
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
  assert.match(snapshot.lastDecision ?? '', /Team ext5 不能用 Fable（套餐不含 Fable），已自动切到 Team ext2$/)
  const bar = lastBar(worker)
  assert.equal(bar.text, 'Team ext2 · 刚换号')
  assert.equal(bar.tone, 'accent')
  assert.match(bar.tooltip, /^剩余 5h\/7d\/Fable %/)
  assert.match(bar.tooltip, /\nFable 优先 · 现在按 Fable 换\n\d\d:\d\d 换到了 Team ext2\n/)
  assert.deepEqual(worker.host.callsOf('notifications.show'), [], 'a switch alone notifies nobody')
  assert.equal(snapshot.rules?.mode, 'fable-opus-paid')
  assert.ok(worker.logs.some((line) => line === 'stage: start -> fable (mode fable-opus-paid)'))
})

test('the mode lives in the plugin storage; 1.3.8 "Sessions use Fable" off becomes mode 3, on becomes mode 1', async () => {
  const accounts = () => fakeBackend({ ext5: { sevenDay: 15, ...fable(null), ...noCredits }, ext2: { sevenDay: 49, ...fable(57), ...noCredits } }, 'ext5')
  let selected = accounts()
  const host = seenHost({ storage: { needFable: false } })
  worker = await mountWorker(main, { host })
  let snapshot = await worker.request('usage.refresh')
  assert.equal(snapshot.rules?.mode, 'opus-paid')
  assert.deepEqual(selected, [], 'mode 3: an account without Fable is fine')
  snapshot = await worker.request('mode.set', { mode: 'fable-opus-paid' })
  assert.equal(host.data().storage.mode, 'fable-opus-paid')
  assert.equal('mode' in host.data().settings || 'needFable' in host.data().settings, false, 'never a setting')
  assert.deepEqual(selected, ['ext2'], 'mode 1 re-reads and moves off the account without Fable')
  assert.equal(snapshot.currentId, 'ext2')
  assert.equal(snapshot.rules?.mode, 'fable-opus-paid')
  assert.ok(worker.logs.some((line) => line === 'switch mode: fable-opus-paid (fable -> opus -> paid)'))
  // Anything else is ignored.
  snapshot = await worker.request('mode.set', { mode: 'nonsense' as never })
  assert.equal(snapshot.rules?.mode, 'fable-opus-paid')
  assert.equal(host.data().storage.mode, 'fable-opus-paid')
  await worker.deactivate()
  // Fable on in 1.3.8 (or never set): mode 1. A stored mode wins over the old preference.
  for (const [storage, mode] of [
    [{ needFable: true }, 'fable-opus-paid'],
    [{}, 'fable-opus-paid'],
    [{ needFable: false, mode: 'fable-paid-opus' }, 'fable-paid-opus']
  ] as const) {
    selected = accounts()
    worker = await mountWorker(main, { host: seenHost({ storage }) })
    snapshot = await worker.request('usage.refresh')
    assert.equal(snapshot.rules?.mode, mode, JSON.stringify(storage))
    assert.deepEqual(selected, ['ext2'], `${mode}: Extended 5 is left`)
    await worker.deactivate()
  }
  worker = undefined
})

test('mode 1 with no Fable anywhere and no usage credits: 5h at 95% still moves (the 1.3.8 hole)', async () => {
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
  assert.ok(worker.logs.some((line) => line === 'stage: start -> opus (mode fable-opus-paid)'))
  const bar = lastBar(worker)
  assert.equal(bar.text, 'Team ext2 · 刚换号')
  assert.match(bar.tooltip, /\nFable 优先 · 现在按 Opus 换\n/)
  // Past the few minutes of "just switched": what is left, and that switching is down to Opus.
  const later11 = await later(11 * MIN, () => worker!.request('usage.refresh'))
  assert.equal(later11.currentId, 'ext2')
  const calm = lastBar(worker)
  assert.equal(calm.text, 'Team ext2 · 剩 5h 100% · 7d 70% · Opus 档')
  assert.equal(calm.tone, 'warning')
  assert.match(calm.tooltip, /\nFable 优先 · 现在按 Opus 换\nFable 都用完了，先按 Opus 换\n/)
})

test('mode 1 on the Opus stage balances by 5h/7d and never moves for usage credits', async () => {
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
  await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext1'], 'it stays: nothing is better by the switch gap')
})

test('on the Opus stage, a default with usage credits on warns that Fable would pay', async () => {
  const selected = fakeBackend(
    { platform: { sevenDay: 20, ...fable(100), ...credits(120.5) }, ext1: { sevenDay: 30, ...fable(100), ...noCredits } },
    'platform'
  )
  worker = await mountWorker(main, { host: seenHost() })
  await worker.request('usage.refresh')
  assert.deepEqual(selected, [], 'paying is no reason to leave, and ext1 is no better by 5h/7d')
  const bar = lastBar(worker)
  assert.equal(bar.text, 'Team platform · 剩 5h 100% · 7d 80% · Opus 档 · Fable 花用量额度')
  assert.equal(bar.tone, 'warning')
  assert.match(bar.tooltip, /●Team platform 100\/80\/0\$/)
})

test('mode 1 pays with usage credits only once 5h/7d are used up, says so, and goes back to plan quota at once', async () => {
  const usage: Record<string, Partial<AccountUsage>> = {
    a: { fiveHour: 96, sevenDay: 40, ...fable(100), ...noCredits },
    b: { fiveHour: 100, sevenDay: 50, ...fable(100), ...noCredits },
    pay: { fiveHour: 100, sevenDay: 60, ...fable(100), ...credits(42.6) }
  }
  const selected = fakeBackend(usage, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  let snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['pay'])
  assert.match(snapshot.lastDecision ?? '', /Team a 5h 已用 96%（切走阈值 95%），已自动切到 Team pay（用量付费，花真钱）/)
  const notes = worker.host.callsOf('notifications.show') as { title: string }[]
  assert.ok(notes.some((n) => n.title === 'Claude 默认账号已切到 Team pay（用量付费，花真钱）'))
  let bar = lastBar(worker)
  assert.equal(bar.text, 'Team pay · 付费中 $42.60')
  assert.equal(bar.tone, 'danger')
  assert.match(bar.tooltip, /\nFable 优先 · 现在花用量额度\n套餐额度都用完了，在花用量额度\n/)
  assert.ok(worker.logs.some((line) => line === 'stage: start -> paid (mode fable-opus-paid)'))
  // b's 5h resets: plan quota again, so it moves at once, whatever the score.
  usage.b = { ...usage.b, fiveHour: 0, sevenDay: 90 }
  snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['pay', 'b'])
  assert.equal(snapshot.lastFailover?.reason, '5h 已用 100%（切走阈值 95%）')
  assert.ok(worker.logs.some((line) => line === 'stage: paid -> opus (mode fable-opus-paid)'))
  bar = lastBar(worker)
  assert.ok(!bar.text.includes('付费中'))
  assert.deepEqual(switchHistory(worker).map((e) => e.kind), ['must', 'must'], 'both moves are urgent: out of quota, then back to plan quota')
})

test('mode 2 goes to usage credits before Opus; mode 3 never counts Fable', async () => {
  let selected = fakeBackend(
    {
      cur: { sevenDay: 40, ...fable(100), ...noCredits },
      pay: { sevenDay: 60, ...fable(null), ...credits(50) },
      best: { sevenDay: 10, sevenDayResetsAt: Date.now() + 20 * H, ...fable(100), ...noCredits }
    },
    'cur'
  )
  worker = await mountWorker(main, { host: seenHost({ storage: { mode: 'fable-paid-opus' } }) })
  let snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['pay'])
  assert.equal(snapshot.lastFailover?.reason, 'Fable 已用满')
  assert.match(lastBar(worker).text, /付费中 \$50$/)
  await worker.deactivate()
  selected = fakeBackend(
    {
      cur: { fiveHour: 96, sevenDay: 40, ...fable(30), ...noCredits },
      busy: { fiveHour: 90, ...fable(0), ...noCredits },
      ext5: { fiveHour: 100, sevenDay: 20, ...fable(null), ...credits(5) }
    },
    'cur'
  )
  worker = await mountWorker(main, { host: seenHost({ storage: { mode: 'opus-paid' } }) })
  snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext5'], 'mode 3: 5h/7d used up, so usage credits, though ext5 has no Fable')
  assert.equal(snapshot.rules?.mode, 'opus-paid')
  const bar = lastBar(worker)
  assert.ok(!/Fable/.test(bar.text), bar.text)
  assert.match(bar.tooltip, /\nOpus 为主 · 现在花用量额度\n套餐额度都用完了，在花用量额度\n/)
  assert.match(bar.tooltip, /●Team ext5 0\/80\$/)
})

test('mode 1: when an account gets its Fable back, the next refresh moves Fable sessions there, then stays', async () => {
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
  assert.ok(worker.logs.some((line) => line === 'stage: opus -> fable (mode fable-opus-paid)'))
  snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, ['ext1'], 'no way back: fresh is out of Fable')
  assert.equal(lastBar(worker).text, 'Team ext1 · 刚换号')
  await later(11 * MIN, () => worker!.request('usage.refresh'))
  assert.equal(lastBar(worker).text, 'Team ext1 · 剩 5h 100% · 7d 40%')
})

test('with no stage left nothing switches, and the status bar says so', async () => {
  const selected = fakeBackend({ a: { fiveHour: 99, ...fable(100), ...noCredits }, b: { fiveHour: 100, ...fable(null), ...noCredits } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.deepEqual(selected, [])
  assert.match(snapshot.lastDecision ?? '', /Team a 5h 已用 99%（切走阈值 95%），但按「Fable 优先」没有可切换的账号/)
  const bar = lastBar(worker)
  assert.equal(bar.text, 'Team a · 没号可换')
  assert.equal(bar.tone, 'warning')
  assert.match(bar.tooltip, /\nFable 优先 · 每一级都没有号\n没有能换的号\n/)
})

test('near its Fable leave threshold the current account is polled every minute', async () => {
  fakeBackend({ a: { sevenDay: 40, ...fable(96), ...noCredits }, b: { sevenDay: 40, ...fable(97), ...noCredits } }, 'a')
  worker = await mountWorker(main, { host: seenHost() })
  const snapshot = await worker.request('usage.refresh')
  assert.equal(snapshot.currentId, 'a')
  assert.equal(snapshot.fastPolling, true)
  assert.ok(worker.logs.some((line) => /Fable >= 95%, checking every minute/.test(line)))
})

test('when the network is what keeps a sign-in from renewing, the notification says so', async () => {
  fakeBackend({ a: {}, b: { fiveHour: null, sevenDay: null, errorKind: 'expired', error: 'x' } }, 'a')
  const backend = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  let sink: Parameters<NonNullable<Backend['onRenewal']>>[0] = () => {}
  backend.onRenewal = (fn) => {
    sink = fn
  }
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false } }) })
  await worker.request('usage.refresh')
  sink({ at: Date.now(), team: 'Team b', result: 'network', reason: 'network not ready: HTTP 403 without a request id: blocked before it reached Anthropic', claude: '/bin/claude 2.1.333' })
  await later(31 * 60_000, () => worker!.request('usage.refresh'))
  const notes = worker.host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, 'Team b 读不到额度：网络问题')
  assert.match(notes[0].body, /连不上 Anthropic 的接口，所以这个账号的登录没法续期（network not ready: HTTP 403 without a request id.*请检查网络、VPN 或代理/)
  assert.ok(worker.logs.some((l) => l.startsWith('quota unreadable for 30 min, network not ready: Team b')))
})

// "Continue stuck sessions on the new default" (stuck.ts): the worker's side, with fake processes.

const STUCK_SID = '0b7e1c52-9a43-4d0e-8f6a-2c1d3e4f5a6b'
const STUCK_ORCA = '5f2d8c1a-3b4e-4f6a-9c7d-8e9f0a1b2c3d'
/** What goes to a waiting session whose process was gone (stuck.ts resumeText), in Chinese. */
const RESUME_ZH = '继续。你之前的进程已经结束，在后台跑的命令或子 agent 也随之停了；还需要的话请重新启动。'

/** A chat whose turn ended on an error, as Orca reports it: main agent done with outcome failure. */
function stopped(over: { state?: 'done' | 'working'; lead?: 'done' | 'working'; outcome?: 'failure' | 'success' | 'cancellation' } = {}) {
  return {
    workspaceId: 'w1',
    paneKey: `structured-agent-session-${STUCK_ORCA}:8bba1f04-c0d3-490d-a42c-6b1570341f20`,
    title: 'Port the parser',
    state: over.state ?? 'done',
    receivedAt: 1,
    sessionId: STUCK_SID,
    mainAgent: { state: over.lead ?? 'done', outcome: over.outcome ?? 'failure', stateStartedAt: 1 }
  } as const
}

/** Processes as a fake: one Orca chat process for the session on `home`; SIGTERM ends it, a
 *  message makes "Orca" start it again on `resumeHome`. */
function fakeProcesses(home: string, options: { resumeHome?: string; shells?: number; background?: Shell[]; sendFails?: boolean } = {}) {
  let next = 4242
  /** Run once at the next `sleep` (what Orca does while the plugin waits). */
  let onSleep: (() => void) | null = null
  /** Callbacks armed with `later`, by id, and the delay each asked for. */
  const timers = new Map<number, { ms: number; fn: () => void }>()
  let timerId = 0
  const first: ChatProcess = {
    pid: 601,
    ppid: 600,
    started: 'Fri Dec 4 10:00:00 2026',
    command: `claude --resume=${STUCK_SID}`,
    sessionId: STUCK_SID,
    configDir: home,
    model: 'claude-opus-5-5',
    shells: options.shells ?? options.background?.length ?? 0,
    ...(options.background ? { background: options.background } : {})
  }
  let running: ChatProcess[] = [first]
  const calls = { find: 0, sessionHomes: 0, terminated: [] as number[], killed: [] as number[], stopped: [] as number[], sent: [] as [string, string][] }
  const io: StuckIo = {
    /** Claude Code's `sessions/<pid>.json` as Windows has it: the homes of the live processes. */
    async sessionHomes(sessionId, homes) {
      calls.sessionHomes++
      return [...new Set(running.filter((p) => p.sessionId === sessionId && p.configDir && homes.includes(p.configDir)).map((p) => p.configDir!))]
    },
    async find(sessionId) {
      calls.find++
      return running.filter((p) => p.sessionId === sessionId)
    },
    async terminate(proc) {
      calls.terminated.push(proc.pid)
      running = running.filter((p) => p.pid !== proc.pid)
      return true
    },
    async kill(proc) {
      calls.killed.push(proc.pid)
      running = running.filter((p) => p.pid !== proc.pid)
      return true
    },
    async stop(shell) {
      calls.stopped.push(shell.pid)
      running = running.map((p) => {
        const background = (p.background ?? []).filter((s) => s.pid !== shell.pid)
        return { ...p, background, shells: Math.max(0, p.shells - 1) }
      })
      return true
    },
    async alive(proc) {
      return running.some((p) => p.pid === proc.pid)
    },
    async send(id, text) {
      if (options.sendFails) throw new Error('chat not found')
      calls.sent.push([id, text])
      running = [{ ...(running[0] ?? first), pid: next++, configDir: options.resumeHome ?? '/h/b', shells: 0, background: [] }]
    },
    async sleep() {
      const fn = onSleep
      onSleep = null
      fn?.()
    },
    later(ms, fn) {
      const id = ++timerId
      timers.set(id, { ms, fn })
      return () => timers.delete(id)
    }
  }
  ;(globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo = io
  return {
    calls,
    /** Runs `fn` while the plugin next waits. */
    duringSleep(fn: () => void) {
      onSleep = fn
    },
    /** Orca started another process for the session (a person continued it). */
    restart(home2: string) {
      running = [{ ...(running[0] ?? first), pid: next++, configDir: home2, shells: 0 }]
    },
    /** Its process is gone, and nothing runs the session on this computer. */
    gone() {
      running = []
    },
    /** The background commands under its process ended. */
    shellsDone() {
      running = running.map((p) => ({ ...p, shells: 0, background: [] }))
    },
    /** The delays of the callbacks armed and not yet run or cancelled. */
    armed(): number[] {
      return [...timers.values()].map((t) => t.ms)
    },
    /** Runs the armed callbacks, as if their time had come, and lets what they started finish. */
    async tick() {
      const due = [...timers.entries()]
      for (const [id] of due) timers.delete(id)
      for (const [, t] of due) t.fn()
      await settle()
    }
  }
}

/** Lets the work a publish started on its own (looking again at stuck sessions) finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const listed = (state: 'done' | 'working') => ({
  'agents.list': { agents: [{ terminalId: null, title: 'Port the parser', agent: 'claude', state, stateStartedAt: 1, sessionId: STUCK_SID, task: { title: 'Port the parser' } }] }
})

test('continue stuck sessions is off by default: a stuck chat is never touched, only told about', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ results: listed('done') })
  worker = await mountWorker(main, { host })
  assert.equal((await worker.request('usage.refresh')).continueStuck, false)
  await worker.emit('agent.status.changed', stopped())
  assert.equal(procs.calls.find, 1, 'one lookup, for the account its process runs on')
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(procs.calls.sent, [])
  const notes = host.callsOf('notifications.show') as { title: string }[]
  assert.deepEqual(notes.map((n) => n.title), ['Claude 额度满了：Team a'])
})

/** Runs `fn` as on Windows: no `ps`, sessions found through Claude Code's `sessions/` folders. */
async function onWindows(fn: () => Promise<void>): Promise<void> {
  const g = globalThis as { __claudeBalancerPlatform?: string }
  g.__claudeBalancerPlatform = 'win32'
  try {
    await fn()
  } finally {
    g.__claudeBalancerPlatform = 'darwin'
  }
}

test('on Windows too, a stuck chat is never touched, only told about: its account comes from Claude Code’s sessions folder', () =>
  onWindows(async () => {
    fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
    const procs = fakeProcesses('/h/a')
    const host = seenHost({ results: listed('done') })
    worker = await mountWorker(main, { host })
    assert.equal((await worker.request('usage.refresh')).continueStuck, false)
    await worker.emit('agent.status.changed', stopped())
    assert.equal(procs.calls.find, 0, 'no ps on Windows')
    assert.equal(procs.calls.sessionHomes, 1, 'one lookup, in the accounts’ sessions folders')
    assert.deepEqual(procs.calls.terminated, [])
    assert.deepEqual(procs.calls.sent, [])
    const notes = host.callsOf('notifications.show') as { title: string }[]
    assert.deepEqual(notes.map((n) => n.title), ['Claude 额度满了：Team a'])
  }))

test('on Windows, with no live session file, or one under two accounts, the default when it stopped decides, as with no process on macOS', () =>
  onWindows(async () => {
    for (const listedUnder of [[], ['/h/a', '/h/b']]) {
      fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
      const procs = fakeProcesses('/h/a')
      ;(globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo!.sessionHomes = async () => listedUnder
      const host = seenHost({ results: listed('done') })
      worker = await mountWorker(main, { host })
      await worker.request('usage.refresh')
      await worker.emit('agent.status.changed', stopped())
      assert.equal(procs.calls.find, 0)
      // The default b has room, so the stop does not count as the limit: no notice.
      assert.deepEqual(host.callsOf('notifications.show'), [], `listed under ${listedUnder.length} accounts`)
      await worker.deactivate()
      worker = undefined
    }
  }))

test('turned on in the panel, it is stored and shown; turned off again, it stops', async () => {
  fakeBackend({ a: {}, b: {} }, 'a')
  fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost() })
  assert.equal((await worker.request('continueStuck.set', { on: true })).continueStuck, true)
  assert.equal(worker.host.data().storage.continueStuck, true)
  assert.ok(worker.logs.includes('continue stuck sessions on'))
  assert.equal((await worker.request('continueStuck.set', { on: false })).continueStuck, false)
  assert.equal(worker.host.data().storage.continueStuck, false)
})

test('on Windows, usage is read and switching works, but continue stuck sessions stays off and no ps runs', async () => {
  const g = globalThis as { __claudeBalancerPlatform?: string }
  g.__claudeBalancerPlatform = 'win32'
  try {
    fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
    const procs = fakeProcesses('/h/a')
    // Turned on before (say, in a copy synced from a Mac): not on here.
    worker = await mountWorker(main, { host: seenHost({ results: listed('done'), storage: { continueStuck: true } }) })
    const snapshot = await worker.request('usage.refresh')
    assert.equal(snapshot.platform, 'win32')
    assert.equal(snapshot.currentId, 'b', 'fails over as on macOS')
    assert.equal(snapshot.continueStuck, false)
    assert.equal((await worker.request('continueStuck.set', { on: true })).continueStuck, false)
    assert.equal(worker.host.data().storage.continueStuck, false)
    assert.ok(!lastBar(worker).text.includes('macOS'))
    await worker.emit('agent.status.changed', stopped())
    assert.equal(procs.calls.find, 0, 'no ps on Windows')
    assert.deepEqual(procs.calls.terminated, [])
    assert.deepEqual(procs.calls.sent, [])
    const notes = worker.host.callsOf('notifications.show') as { title: string }[]
    assert.ok(notes.some((n) => n.title === 'Claude 额度满了：Team a'), 'the out-of-quota notice, by the account it runs on')
  } finally {
    g.__claudeBalancerPlatform = 'darwin'
  }
})

test('on a system whose sign-in it cannot read, nothing is read and the status bar says where it works', async () => {
  const g = globalThis as { __claudeBalancerPlatform?: string }
  g.__claudeBalancerPlatform = 'linux'
  try {
    const selected = fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
    worker = await mountWorker(main, { host: seenHost() })
    const snapshot = await worker.request('usage.refresh')
    assert.equal(snapshot.platform, 'linux')
    assert.deepEqual(snapshot.rows, [])
    assert.deepEqual(selected, [])
    assert.equal(lastBar(worker).text, 'Claude 额度：仅支持 macOS 和 Windows')
  } finally {
    g.__claudeBalancerPlatform = 'darwin'
  }
})

test('a chat that hits the limit of an account the plugin already moved away from continues on the default', async () => {
  // Timing 2: the default is b already; the chat's process still runs on a and now hits a's limit.
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  // A move that worked needs nobody: no notification, only the panel and the log.
  assert.deepEqual(host.callsOf('notifications.show'), [])
  const record = switchHistory(worker).at(-1)
  assert.equal(record?.kind, 'continue')
  assert.equal(record?.from, 'Team a')
  assert.equal(record?.to, 'Team b')
  assert.equal(record?.reason, 'Port the parser: resumed')
  assert.ok(worker.logs.includes('switch [continue]: Team a -> Team b (Port the parser: resumed) · pid 601 -> 4242'))
  // The same stop reported again: the session now runs on b, which has room. Nothing more.
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [601])
})

test('a chat stuck on the default continues once the default moves to an account with room', async () => {
  // Timing 1: the chat stops on a while a is still the default; then b becomes the default.
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [], 'its account is still the default')
  assert.ok(worker.logs.some((l) => l.startsWith('continue: Port the parser left alone (same-account')))
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.ok(worker.logs.includes('continue: Port the parser: ending pid 601 on Team a (claude-opus-5-5) with SIGTERM, to resume it on Team b (the default moved)'))
})

test('a stuck chat that went on by itself on an account with room is no longer waited for, and that is kept', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  // A person continued it on b (⇆ Switch account): Orca started it again there, and a new turn runs.
  procs.restart('/h/b')
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result, last?.reason], ['went-on', 'dropped', 'continued'])
  assert.equal(last?.account?.team, 'Team b')
  assert.equal(last?.detail, 'pid 4242 runs on Team b, which has room')
  assert.ok(worker.logs.includes('continue: Port the parser no longer waited for (continued: pid 4242 runs on Team b, which has room)'))
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [])
  // Its later statuses look nothing up: it no longer waits.
  const lookups = procs.calls.find
  await worker.emit('agent.status.changed', stopped({ outcome: 'success' }))
  assert.equal(procs.calls.find, lookups)
})

test('a new turn of a waiting chat whose process is still on the used-up account keeps it waiting; the default move then moves it', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  // Orca reports a turn that started and ended well, but the process never left a: it reached no model.
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  await worker.emit('agent.status.changed', stopped({ outcome: 'success' }))
  const kept = decisionsOf(worker).at(-1)
  assert.deepEqual([kept?.trigger, kept?.result, kept?.reason, kept?.times], ['went-on', 'skipped', 'still-out', 2])
  assert.equal(kept?.detail, 'pid 601 still runs on Team a, which is used up, so no turn there reaches the model; still waits (same-account)')
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
})

test('a waiting chat whose process is gone while the default has no room keeps waiting; the default move sends “Continue”', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  // Orca cleared its idle process away; the chat stays open, done, with its task.
  procs.gone()
  await worker.emit('agent.status.changed', stopped({ outcome: 'success' }))
  assert.deepEqual(procs.calls.sent, [], 'the default a is used up too')
  const kept = decisionsOf(worker).at(-1)
  assert.deepEqual([kept?.trigger, kept?.result, kept?.reason], ['went-on', 'skipped', 'default-full'])
  assert.match(kept?.detail ?? '', /^its process is gone \(Orca lists it as a worker with its task open\), but the default Team a: .*; waits for the default to move$/)
  await settle()
  assert.deepEqual((host.data().storage.waiting as { skip: string }[]).map((w) => w.skip), ['default-full'])
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [], 'nothing to end')
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, RESUME_ZH]])
  assert.deepEqual(
    decisionsOf(worker).map((d) => [d.trigger, d.result, d.reason ?? null]),
    [
      ['stopped', 'skipped', 'same-account'],
      ['went-on', 'skipped', 'default-full'],
      ['default-moved', 'resumed', null]
    ]
  )
  await settle()
  assert.deepEqual(host.data().storage.waiting, [])
})

test('nothing is ended while the turn runs, after a normal end, or when the default has no room', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 97 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  await worker.emit('agent.status.changed', stopped({ outcome: 'success' }))
  assert.equal(procs.calls.find, 0, 'a running or finished turn needs no process lookup')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [], 'b is over its candidate limit')
  assert.ok(worker.logs.some((l) => l.startsWith('continue: Port the parser left alone (default-full')))
})

test('a process that is not signed in to an Orca account is never ended', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/Users/x/.claude')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [])
  assert.ok(worker.logs.some((l) => l.startsWith('continue: Port the parser left alone (not-orca: pid 601 is not signed in to an Orca account')))
})

test('a chat with a background shell it cannot tell apart waits for it, with no notification', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  // Orca: the turn ended, but the session still works (its background command).
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(procs.calls.killed, [])
  assert.deepEqual(host.callsOf('notifications.show'), [], 'nothing for the person to do: the plugin keeps checking')
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.result, last?.reason], ['skipped', 'background'])
  assert.deepEqual(procs.armed(), [30_000])
})

// The check every 30 seconds on a chat left for its background work: when that work ends under a
// chat whose turn is over, Orca may report nothing new, so no second stop event comes.

test('left for a background command, then the command ends: moved by the 30-second check, with no new stop event', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  // Orca: the turn ended and nothing of it runs; a subagent's Bash still runs under the process.
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(procs.armed(), [30_000], 'one check armed, in 30 seconds')
  assert.equal(decisionsOf(worker).length, 1)
  // Still running at the first check: it keeps waiting, nothing new is kept, the check is armed again.
  await procs.tick()
  assert.deepEqual(procs.calls.terminated, [])
  assert.equal(decisionsOf(worker).length, 1)
  assert.deepEqual(procs.armed(), [30_000])
  procs.shellsDone()
  await procs.tick()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.ok(worker.logs.includes('continue: Port the parser: ending pid 601 on Team a (claude-opus-5-5) with SIGTERM, to resume it on Team b (background finished)'))
  const list = decisionsOf(worker)
  assert.deepEqual(
    list.map((d) => [d.trigger, d.result, d.reason ?? null]),
    [
      ['stopped', 'skipped', 'background'],
      ['background-finished', 'moved', null]
    ]
  )
  assert.equal(list[1].defaultAccount?.team, 'Team b')
  assert.deepEqual(host.callsOf('notifications.show'), [])
  assert.deepEqual(procs.armed(), [], 'nothing waits any more: no check')
})

test('subagents still running do not hold it: moved at once, and told to start them again', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  // A subagent of the ended turn still runs: Orca reports the session as working. On a used-up
  // account it cannot reach the model anyway.
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  assert.deepEqual(procs.calls.terminated, [601])
  assert.equal(procs.calls.sent.length, 1)
  assert.match(procs.calls.sent[0][1], /^继续。\n.*\n下面这些后台任务已经停掉，还需要的话请重新启动：\n- 当时还在跑的子 agent（如果有）$/)
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result], ['stopped', 'moved'])
  assert.equal(last?.detail, 'ended pid 601 (SIGTERM); its subagents ended with it, sent “Continue”; Orca resumed it as pid 4242')
  assert.deepEqual(procs.armed(), [])
  assert.deepEqual(host.callsOf('notifications.show'), [])
})

test('no 30-minute limit: a shell it cannot tell apart is checked every 30 seconds until it can move, nothing ended meanwhile', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  await procs.tick()
  await later(31 * MIN, () => procs.tick())
  await later(54 * MIN, () => procs.tick())
  assert.deepEqual(procs.calls.terminated, [], 'a shell it cannot tell apart is never ended')
  assert.deepEqual(procs.armed(), [30_000], 'still checked')
  assert.deepEqual(decisionsOf(worker).map((d) => [d.result, d.reason ?? null]), [['skipped', 'background']], 'kept once')
  assert.deepEqual(host.callsOf('notifications.show'), [])
  procs.shellsDone()
  await later(55 * MIN, () => procs.tick())
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.armed(), [])
})

test('a session waiting on its background work is let go after 6 hours', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  await later(6 * H + MIN, () => procs.tick())
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result, last?.reason], ['background-check', 'dropped', 'expired'])
  assert.deepEqual(procs.armed(), [])
  assert.deepEqual(procs.calls.terminated, [])
})

// Replays of 12-07/12-08 (the decision history and Claude's own task files): what each session
// left waiting for background work had running, and what 1.3.25 does with it now.

const SHELL_HOME = '/h/a/shell-snapshots/snapshot-zsh-1-abc.sh'
function bgShell(pid: number, kind: Shell['kind'], script: string): Shell {
  return {
    pid,
    ppid: 601,
    started: 'Mon Dec 8 13:20:00 2026',
    command: `/bin/zsh -c source '${SHELL_HOME}' && eval '${script}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`,
    kind,
    script,
    output: kind === 'command' ? `/private/tmp/claude-502/-x/${STUCK_SID}/tasks/b${pid}.output` : null
  }
}

test('replay 12-08 13:26, a worker with Monitors only (gh polling): moved at once, the Monitors stopped first', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { background: [bgShell(610, 'monitor', 'gh pr checks 41 --watch'), bgShell(611, 'monitor', 'gh run watch 7')] })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  assert.deepEqual(procs.calls.stopped, [610, 611])
  assert.deepEqual(procs.calls.terminated, [601], 'no command to keep: SIGTERM, as before')
  assert.deepEqual(procs.calls.killed, [])
  assert.equal(
    procs.calls.sent[0][1],
    [
      '继续。',
      '你停在了额度上限，插件结束了旧进程，在另一个账号上把你接了起来。',
      '下面这些后台任务已经停掉，还需要的话请重新启动：',
      '- Monitor: gh pr checks 41 --watch',
      '- Monitor: gh run watch 7',
      '- 当时还在跑的子 agent（如果有）'
    ].join('\n')
  )
  assert.deepEqual(host.callsOf('notifications.show'), [])
  assert.ok(worker.logs.includes('continue: Port the parser: ending pid 601 on Team a (claude-opus-5-5) with SIGTERM; stopping monitor pid 610, monitor pid 611 first; its subagents end with it, to resume it on Team b (it stopped)'))
})

test('replay 12-08 13:52, a worker with a build and Monitors (waited 54 min in 1.3.24): the build runs on, the agent gets its pid and output', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const build = bgShell(612, 'command', 'node scripts/build.mjs --out ../out/r2 > ../out/r2.log 2>&1')
  const procs = fakeProcesses('/h/a', { background: [build, bgShell(613, 'monitor', 'tail -F ../out/r2.log'), bgShell(614, 'wait', 'sleep 600')] })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.stopped, [613, 614], 'the build is not signalled')
  assert.deepEqual(procs.calls.killed, [601], 'SIGKILL, so Claude ends nothing on its way out')
  assert.deepEqual(procs.calls.terminated, [])
  const text = procs.calls.sent[0][1]
  assert.ok(text.includes(`- pid 612: node scripts/build.mjs --out ../out/r2 > ../out/r2.log 2>&1 → /private/tmp/claude-502/-x/${STUCK_SID}/tasks/b612.output`))
  assert.ok(text.includes('跑完不会再通知你（用 `kill -0 <pid>` 看是否还在跑，用 `tail` 看输出）'))
  assert.ok(text.includes('- Monitor: tail -F ../out/r2.log\n- sleep 600'))
  assert.ok(!text.includes('子 agent'), 'nothing reported at work: no subagents')
  const d = decisionsOf(worker).at(-1)
  assert.equal(d?.result, 'moved')
  assert.equal(d?.detail, 'stopped monitor pid 613, wait pid 614; ended pid 601 (SIGKILL); left 1 background command(s) running (pid 612), sent “Continue”; Orca resumed it as pid 4242')
  assert.deepEqual(host.callsOf('notifications.show'), [])
})

test('replay 12-08 11:40, a worker with a long test job only: SIGKILL, the job runs on', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { background: [bgShell(615, 'command', 'pnpm test:all')] })
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual([procs.calls.stopped, procs.calls.killed, procs.calls.terminated], [[], [601], []])
  assert.match(procs.calls.sent[0][1], /\n- pid 615: pnpm test:all → \/private\/tmp\/claude-502\/-x\/.*\/tasks\/b615\.output$/)
})

test('background work that ends by the check at 30 minutes is moved, not given up on', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  procs.shellsDone()
  await later(30 * MIN, () => procs.tick())
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(
    decisionsOf(worker).map((d) => d.result),
    ['skipped', 'moved']
  )
  assert.ok(!(host.callsOf('notifications.show') as { title: string }[]).some((n) => /还停在/.test(n.title)))
})

test('nothing waiting for background work: no check is armed, and turning the switch off cancels one', async () => {
  // Left for the default to move (its account is still the default): that is no background wait.
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  assert.ok(worker.logs.some((l) => l.startsWith('continue: Port the parser left alone (same-account')))
  assert.deepEqual(procs.armed(), [])
  // The default moves, and now it is the background command that holds it: the check is armed.
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(procs.armed(), [30_000])
  await worker.request('continueStuck.set', { on: false })
  assert.deepEqual(procs.armed(), [], 'switched off: nothing is checked')
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result, last?.reason], ['turned-off', 'dropped', 'off'])
  await settle()
  assert.deepEqual(worker.host.data().storage.waiting, [])
})

test('with the switch off, a chat with a background command arms no check', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  worker = await mountWorker(main, { host: seenHost({ results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.armed(), [])
})

test('a session gone by the time of the check is dropped, and the check stops', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  host.respond('agents.list', { agents: [] })
  await procs.tick()
  const last = decisionsOf(worker).at(-1)
  assert.equal(last?.trigger, 'background-check')
  assert.equal(last?.result, 'dropped')
  assert.equal(last?.reason, 'gone')
  assert.deepEqual(procs.armed(), [])
  assert.deepEqual(procs.calls.terminated, [])
})

test('a person continuing the chat on an account with room while it waits for background work stops the check', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.armed(), [30_000])
  procs.restart('/h/b')
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  assert.deepEqual(procs.armed(), [])
  assert.deepEqual(decisionsOf(worker).at(-1)?.reason, 'continued')
})

// 1.3.19 lost a chat this way: it stopped at the limit while three subagents ran; the last one's
// report started a turn that Claude ended in 6 ms without a request (its account was used up), and
// Orca reported that turn as ended well. The plugin took that for the chat going on, let go of it
// without a word, and the chat sat on the used-up account for hours. It came through only when a
// stop event still in flight happened to put it back on the list after that.

test('a subagent report that ends a turn at once on the used-up account keeps the chat waiting; the 30-second check moves it', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  // 1.3.25 moves a chat whose subagents alone still run at once; a shell it cannot tell apart
  // still holds it, and the same report then arrives while it waits.
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  // Stopped at the limit while its subagents still run: Orca reports the session as working.
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(procs.armed(), [30_000])
  // The last subagent reports: a turn starts and ends well at once, and nothing of the session runs.
  host.respond('agents.list', listed('done')['agents.list'])
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  await worker.emit('agent.status.changed', stopped({ state: 'done', outcome: 'success' }))
  assert.deepEqual(procs.calls.terminated, [], 'a status alone never ends anything')
  assert.deepEqual(procs.armed(), [30_000], 'still checked every 30 seconds')
  const kept = decisionsOf(worker).at(-1)
  assert.deepEqual([kept?.trigger, kept?.result, kept?.reason], ['went-on', 'skipped', 'still-out'])
  assert.match(kept?.detail ?? '', /; still waits \(background\)$/)
  procs.shellsDone()
  await procs.tick()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.deepEqual(
    decisionsOf(worker).map((d) => [d.trigger, d.result, d.reason ?? null]),
    [
      ['stopped', 'skipped', 'background'],
      ['working', 'working-full', null],
      ['went-on', 'skipped', 'still-out'],
      ['background-finished', 'moved', null]
    ]
  )
  assert.deepEqual(procs.armed(), [])
})

test('the same report arriving while the stop is still being looked into keeps the chat waiting too', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  // A stop and the turn that ends well at once, both in flight together, in either order.
  await Promise.all([
    worker.emit('agent.status.changed', stopped({ state: 'working' })),
    worker.emit('agent.status.changed', stopped({ state: 'done', outcome: 'success' }))
  ])
  await Promise.all([
    worker.emit('agent.status.changed', stopped({ state: 'done', outcome: 'success' })),
    worker.emit('agent.status.changed', stopped({ state: 'working' }))
  ])
  assert.deepEqual(procs.armed(), [30_000])
  host.respond('agents.list', listed('done')['agents.list'])
  procs.shellsDone()
  await procs.tick()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.ok(!decisionsOf(worker).some((d) => d.result === 'dropped'), 'never let go of')
})

test('the sessions left waiting survive a restart of the plugin: still checked every 30 seconds, then moved', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  await settle()
  const saved = host.data().storage.waiting as { sessionId: string; skip: string; bgSince?: number }[]
  assert.deepEqual(saved.map((w) => [w.sessionId, w.skip]), [[STUCK_SID, 'background']])
  const since = saved[0].bgSince
  assert.equal(typeof since, 'number')
  // An update or reload: the worker stops (its check with it) and starts again on the same storage.
  await worker.deactivate()
  assert.deepEqual(procs.armed(), [])
  const storage = host.data().storage as Record<string, never>
  worker = await mountWorker(main, { host: seenHost({ storage, results: listed('done') }) })
  await worker.request('usage.get')
  await settle()
  assert.deepEqual(procs.armed(), [30_000], 'checked again after the restart')
  procs.shellsDone()
  await procs.tick()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.equal(decisionsOf(worker).at(-1)?.trigger, 'background-finished')
  await settle()
  assert.deepEqual(worker.host.data().storage.waiting, [])
})

test('the 6-hour limit counts from the first wait, across a restart; no 30-minute one', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  await settle()
  await worker.deactivate()
  const storage = host.data().storage as Record<string, never>
  const host2 = seenHost({ storage, results: listed('done') })
  worker = await mountWorker(main, { host: host2 })
  await worker.request('usage.get')
  await settle()
  await later(31 * MIN, () => procs.tick())
  assert.deepEqual(procs.armed(), [30_000], 'still checked past 30 minutes')
  await later(6 * H + MIN, () => procs.tick())
  assert.deepEqual(procs.calls.terminated, [])
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result, last?.reason], ['background-check', 'dropped', 'expired'])
  assert.deepEqual(host2.callsOf('notifications.show'), [])
})

test('one try per stop: a failed try is reported once and never repeated for that chat', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  const procs = fakeProcesses('/h/a', { sendFails: true })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [601])
  const notes = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(notes.at(-1)?.title, '没能把 Port the parser 换到 Team b')
  assert.match(notes.at(-1)!.body, /进程已结束，但「继续」没发出去。插件不会再为它重试/)
  assert.equal(switchHistory(worker).at(-1)?.reason, 'Port the parser: failed at send')
  // A person restarts it on a again and it stops at the limit again: no second try.
  procs.restart('/h/a')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [601])
  assert.equal((host.callsOf('notifications.show') as unknown[]).length, notes.length)
})

// A waiting session whose process is gone (1.3.21). On 12-07 a worker stopped at the limit while
// three background commands ran, so the plugin left it waiting. Two minutes later its process
// ended and Orca reported the stop again; the plugin found no process and let it go. Its
// coordinator had stopped it (orchestration worker-stop, which closes the worker's pane), so that
// was right. But Orca also clears away the idle process of an open chat, when the default moves
// or after it has been idle a while; such a chat waits for a message that never comes. It gets
// one “Continue”; one that someone closed or stopped gets none.

/** Orca lists the session again, as done: a worker with its task open, a worker whose task is no
 *  longer open (`task: null`), or at work. */
const listedAs = (over: { state?: 'done' | 'working'; task?: null }) => ({
  agents: [{ terminalId: null, title: 'Port the parser', agent: 'claude', state: over.state ?? 'done', stateStartedAt: 1, sessionId: STUCK_SID, task: over.task === null ? null : { title: 'Port the parser' } }]
})

test('the 12-07 worker: waiting for background work, then stopped by its coordinator, gets no “Continue”', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 3 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  await settle()
  const saved = host.data().storage.waiting as { skip: string; worker?: boolean | null; fromId?: string; model?: string }[]
  assert.deepEqual(saved.map((w) => [w.skip, w.worker, w.fromId, w.model]), [['background', true, 'a', 'claude-opus-5-5']])
  // worker-stop closes its pane and ends its process; Orca reports the stop again.
  host.respond('agents.list', { agents: [] })
  procs.gone()
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.sent, [])
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(
    decisionsOf(worker).map((d) => [d.trigger, d.result, d.reason ?? null]),
    [
      ['stopped', 'skipped', 'background'],
      ['stopped', 'dropped', 'closed']
    ]
  )
  assert.equal(decisionsOf(worker).at(-1)?.detail, 'its process is gone, and Orca no longer lists it (closed, archived, or a worker its coordinator stopped); no “Continue”')
  assert.equal(decisionsOf(worker).at(-1)?.account?.team, 'Team a')
  assert.ok(worker.logs.some((l) => l.startsWith('continue: Port the parser no longer waited for (closed: ')))
  await settle()
  assert.deepEqual(host.data().storage.waiting, [])
  assert.deepEqual(procs.armed(), [], 'no check left')
  assert.deepEqual(host.callsOf('notifications.show'), [])
})

test('the same steps, but Orca cleared the process away and the worker is still open: one “Continue” on the default', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 3 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  procs.gone()
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [], 'nothing is ended')
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, RESUME_ZH]])
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result, last?.worker], ['stopped', 'resumed', true])
  assert.equal(last?.account?.team, 'Team a')
  assert.equal(last?.defaultAccount?.team, 'Team b')
  assert.equal(last?.model, 'claude-opus-5-5')
  assert.equal(last?.detail, 'its process was gone; sent “Continue”; Orca started it again as pid 4242')
  assert.ok(worker.logs.some((l) => l === 'continue: Port the parser: its process is gone and Orca lists it as a worker with its task open, done; “Continue” goes to it on Team b (it stopped)'))
  assert.ok(worker.logs.some((l) => l.startsWith('switch [continue]: Team a -> Team b (Port the parser: resumed after its process was gone) · sent “Continue”; Orca started pid 4242')))
  assert.deepEqual(host.callsOf('notifications.show'), [], 'it went on: nothing for the person to do')
  // The same stop reported again: it now runs on b, which has room. Nothing more.
  await worker.emit('agent.status.changed', stopped())
  assert.equal(procs.calls.sent.length, 1)
  assert.equal(decisionsOf(worker).at(-1)?.result, 'resumed')
  await settle()
  assert.deepEqual(host.data().storage.waiting, [])
})

test('with no event at all, the 30-second check finds the process gone and sends “Continue”', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  // A shell it cannot tell apart still runs: Orca reports the session as working.
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  assert.deepEqual(procs.armed(), [30_000])
  // It ends, and Orca clears its process away, reporting nothing new.
  host.respond('agents.list', listed('done')['agents.list'])
  procs.gone()
  await procs.tick()
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, RESUME_ZH]])
  assert.deepEqual(decisionsOf(worker).at(-1)?.trigger, 'background-finished')
  assert.deepEqual(decisionsOf(worker).at(-1)?.result, 'resumed')
  assert.deepEqual(procs.armed(), [])
})

test('an open chat (no task) whose process is gone gets “Continue” too', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: chatListed })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  procs.gone()
  await procs.tick()
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, RESUME_ZH]])
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.result, last?.worker], ['resumed', false])
})

test('no “Continue” for a worker whose task is no longer open, or for a session Orca lists at work', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  // Its coordinator closed its task but left its pane open.
  host.respond('agents.list', listedAs({ task: null }))
  procs.gone()
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.sent, [])
  assert.deepEqual(decisionsOf(worker).at(-1)?.reason, 'task-closed')

  await worker.deactivate()
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs2 = fakeProcesses('/h/a', { shells: 1 })
  const host2 = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host: host2 })
  await worker.emit('agent.status.changed', stopped())
  // A turn runs again, but no process of it on this computer: Orca says it is at work.
  host2.respond('agents.list', listedAs({ state: 'working' }))
  procs2.gone()
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  assert.deepEqual(procs2.calls.sent, [])
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.trigger, last?.result, last?.reason], ['went-on', 'dropped', 'busy'])
})

test('no “Continue” when a turn of it was stopped while it waited, even across a restart', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  // A person sent a message and pressed Stop: Orca reports the turn as cancelled. Its process is
  // still on a, used up, so it keeps waiting.
  await worker.emit('agent.status.changed', stopped({ outcome: 'cancellation' }))
  assert.ok(worker.logs.includes('continue: Port the parser: a turn of it was stopped (cancellation) while it waited'))
  await settle()
  assert.equal((host.data().storage.waiting as { cancelled?: boolean }[])[0]?.cancelled, true)
  await worker.deactivate()
  const storage = host.data().storage as Record<string, never>
  const host2 = seenHost({ storage, results: listed('done') })
  worker = await mountWorker(main, { host: host2 })
  await worker.request('usage.get')
  procs.gone()
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.sent, [])
  assert.deepEqual(decisionsOf(worker).at(-1)?.reason, 'cancelled')
})

test('no “Continue” when Orca starts it again by itself while the plugin waits', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  procs.gone()
  procs.duringSleep(() => procs.restart('/h/b'))
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.sent, [])
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.result, last?.reason], ['dropped', 'restarted'])
  assert.equal(last?.detail, 'a process runs it again (pid 4242); no “Continue”')
})

test('one “Continue” per session, across a restart; none when it is not known whether it was a worker', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1 })
  const had: DecisionRecord = {
    at: Date.now() - H,
    sessionId: STUCK_SID,
    title: 'Port the parser',
    worker: true,
    trigger: 'stopped',
    account: null,
    defaultAccount: null,
    result: 'resumed',
    detail: 'its process was gone; sent “Continue”; Orca started it again as pid 7'
  }
  const host = seenHost({ storage: { continueStuck: true, decisions: [had] }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  procs.gone()
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.sent, [])
  assert.deepEqual(decisionsOf(worker).at(-1)?.reason, 'tried')

  // Left waiting by 1.3.20, which did not keep whether it was a worker; Orca now lists no task.
  await worker.deactivate()
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs2 = fakeProcesses('/h/a')
  procs2.gone()
  const old = { sessionId: STUCK_SID, orcaSessionId: STUCK_ORCA, workspaceId: 'w1', title: 'Port the parser', lead: 'done', outcome: 'failure', state: 'done', at: Date.now(), skip: 'background', bgSince: Date.now() }
  const host2 = seenHost({ storage: { continueStuck: true, waiting: [old] }, results: chatListed })
  worker = await mountWorker(main, { host: host2 })
  await worker.request('usage.get')
  await settle()
  await procs2.tick()
  assert.deepEqual(procs2.calls.sent, [])
  // The first look after the restart (the startup refresh or the 30-second check) decides, once.
  assert.deepEqual(decisionsOf(worker).map((d) => [d.result, d.reason]), [['dropped', 'unsure']])
  assert.match(decisionsOf(worker)[0].detail, /whether it was a worker is not known; no “Continue”$/)
  await settle()
  assert.deepEqual(host2.data().storage.waiting, [])
})

test('a “Continue” that Orca does not answer is kept as failed, told once, and never tried again', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a', { shells: 1, sendFails: true })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  procs.gone()
  await worker.emit('agent.status.changed', stopped())
  const last = decisionsOf(worker).at(-1)
  assert.deepEqual([last?.result, last?.reason], ['failed', 'send'])
  assert.equal(last?.detail, 'its process was gone; failed at send: chat not found')
  const notes = host.callsOf('notifications.show') as { title: string; body: string }[]
  assert.equal(notes.at(-1)?.title, '没能让 Port the parser 在 Team b 接着跑')
  assert.match(notes.at(-1)!.body, /「继续」没发出去。插件不会再为它重试/)
})

// The out-of-quota notice for a turn that ended on an error (Orca: main agent done, outcome
// failure), which is how a chat, a worker and Claude in a terminal stop at a usage limit.

/** Processes as a fake that lists none: no process to go by. */
function noProcesses() {
  const calls = { find: 0 }
  const io: StuckIo = {
    async find() {
      calls.find++
      return []
    },
    async terminate() {
      return false
    },
    async kill() {
      return false
    },
    async stop() {
      return false
    },
    async alive() {
      return false
    },
    async send() {},
    async sleep() {},
    later() {
      return () => {}
    }
  }
  ;(globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo = io
  return calls
}

/** The line every notification about a limit ends with (stuck.ts noticeTail). */
const TAIL = '同一个上限下再停下的会话会记在面板里（设置 → 停在上限的会话），不再另发通知。'

const limitNotes = (w: TestWorker) =>
  (w.host.callsOf('notifications.show') as { title: string; body: string }[]).filter((n) => /^Claude (额度满了|到了额度上限)/.test(n.title))

/** An ordinary chat, not a worker (Orca lists no task). */
const chatListed = {
  'agents.list': { agents: [{ terminalId: null, title: 'Chat', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: STUCK_SID }] }
}

test('a worker stopped at the limit of the account it still runs on gets the worker notice, once', async () => {
  // What happened for real: the default had already moved on to b; the worker kept a's process
  // and hit a's 5-hour limit. Orca reports it done with outcome failure, never waiting.
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  // Orca reports the same stop again (another status change of that stop): no second notice.
  await worker.emit('agent.status.changed', stopped())
  const notes = limitNotes(worker)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, 'Claude 额度满了：Team a')
  assert.equal(
    notes[0].body,
    `「Port the parser」停下了，Team a 的 5 小时额度已用 100%。默认号已换到 Team b，但正在执行任务的 worker 不会跟着换号：在聊天底部「已达上限」那一栏点「交接给智能体」，或等额度重置后再继续。${TAIL}`
  )
  assert.equal(procs.calls.find, 1, 'the second report stops before a process lookup')
  assert.ok(worker.logs.includes('limit notice: Team a 5h 100%, default Team b (turn ended on an error)'))
  assert.deepEqual(worker.refusals, [])
})

test('an ordinary chat stopped at the limit gets the chat notice', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  const host = seenHost({ results: chatListed })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', { ...stopped(), title: 'Chat' })
  const notes = limitNotes(worker)
  assert.equal(notes.length, 1)
  assert.equal(
    notes[0].body,
    `「Chat」停下了，Team a 的 5 小时额度已用 100%。默认号已换到 Team b，一般下一条消息就会用它；如果再发消息还是显示「已达上限」，就在聊天底部那一栏点 ⇆「切换账号」，选 Team b；终端会话要重新启动 Claude。${TAIL}`
  )
})

test('with the switch off, every session stopping at one limit comes to one notification; the rest are kept as merged', async () => {
  fakeBackend({ a: { fiveHour: 100, fiveHourResetsAt: Date.now() + H }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  const host = seenHost({ results: chatListed })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', { ...stopped(), title: 'Chat' })
  // A second session (another id) on the same used-up account stops a moment later.
  const other = { ...stopped(), title: 'Other', sessionId: STUCK_SID.replace('0b7e', '1b7e') }
  ;(globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo!.find = async () => [
    { pid: 700, ppid: 600, started: 'x', command: 'claude', sessionId: other.sessionId, configDir: '/h/a', model: null, shells: 0 }
  ]
  await worker.emit('agent.status.changed', other)
  assert.equal(limitNotes(worker).length, 1)
  const merged = decisionsOf(worker).find((d) => d.title === 'Other')
  assert.deepEqual([merged?.result, merged?.notice], ['notice', 'merged'])
  assert.match(merged?.noticeWhy ?? '', /a notification about this limit already went out$/)
  assert.ok(worker.logs.includes('no notification, one already went out for this limit: limit notice: Team a 5h 100%, default Team b (turn ended on an error)'))
})

test('two reports of one stop arriving together send one notice', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ results: chatListed }) })
  await worker.request('usage.get')
  await Promise.all([worker.emit('agent.status.changed', stopped()), worker.emit('agent.status.changed', stopped())])
  assert.equal(limitNotes(worker).length, 1)
})

test('a chat whose turn ended on another error gets no notice', async () => {
  // Team a is full, but this chat's process runs on b, which has room: a network or API error.
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/b')
  worker = await mountWorker(main, { host: seenHost({ results: chatListed }) })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(limitNotes(worker), [])
  assert.ok(
    worker.logs.includes('limit notice: none for Port the parser, its turn ended on an error but not at the limit (its account Team b has 5h left (10% used))')
  )
})

test('with no account out of 5-hour quota or near it, an error is never the limit, and no process is looked up', async () => {
  fakeBackend({ a: { fiveHour: 84 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoFailover: false }, results: chatListed }) })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(limitNotes(worker), [])
  assert.equal(procs.calls.find, 0)
})

test('a normal end, a running turn or an interrupted one is no stop at the limit', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoFailover: false, autoSelect: false }, results: chatListed }) })
  await worker.request('usage.get')
  // The first refresh is in, as it is a moment after start.
  await settle()
  await worker.emit('agent.status.changed', stopped({ outcome: 'success' }))
  await worker.emit('agent.status.changed', stopped({ state: 'working', lead: 'working' }))
  await worker.emit('agent.status.changed', { ...stopped(), mainAgent: { state: 'done', outcome: 'interruption', stateStartedAt: 1 } })
  assert.deepEqual(limitNotes(worker), [])
  assert.ok(decisionsOf(worker).every((d) => d.trigger !== 'stopped'))
  // The one process lookup is the check of a session that reports working while an account is used up.
  assert.equal(procs.calls.find, 1)
  assert.ok(worker.logs.includes('working on a used-up account: Port the parser on Team a (5h 100%, 7d 0%)'))
})

test('with no process to go by, the default it started on decides', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  const calls = noProcesses()
  worker = await mountWorker(main, { host: seenHost({ settings: { autoFailover: false, autoSelect: false }, results: chatListed }) })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.equal(calls.find, 1)
  const notes = limitNotes(worker)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, 'Claude 额度满了：Team a')
})

test('notifyOnLimit off: no notice for a stop at the limit either', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ settings: { notifyOnLimit: false }, results: listed('done') }) })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(limitNotes(worker), [])
})

test('another agent that stops on an error gets no Claude notice', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  noProcesses()
  const host = seenHost({
    settings: { autoFailover: false, autoSelect: false },
    results: { 'agents.list': { agents: [{ terminalId: null, title: 'Codex', agent: 'codex', state: 'done', stateStartedAt: 1, sessionId: STUCK_SID }] } }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(limitNotes(worker), [])
})

/** Claude in an Orca terminal whose turn ended on an error (its StopFailure hook). */
const terminalStop = {
  workspaceId: 'w1',
  paneKey: 'tab1:pane1',
  terminalId: 't1',
  title: 'Build',
  state: 'done',
  receivedAt: 1,
  sessionId: 's9',
  mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 }
} as const

test('Claude in a terminal that stops at the limit is told once, by what its terminal shows', async () => {
  fakeBackend({ a: { fiveHour: 99 }, b: { fiveHour: 10 } }, 'b')
  const procs = noProcesses()
  const host = seenHost({
    results: {
      'agents.list': { agents: [{ terminalId: 't1', title: 'Build', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's9' }] },
      'terminal.read': { lines: ["  ⎿  You've hit your 5-hour limit · resets 6:30pm"], truncated: false }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', terminalStop)
  await worker.emit('agent.status.changed', terminalStop)
  const notes = limitNotes(worker)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].title, 'Claude 到了额度上限')
  assert.match(notes[0].body, /^「Build」停下了，终端里出现了额度上限提示。默认号已换到 Team b，/)
  assert.equal(procs.find, 0, 'a terminal is read, not looked up among chat processes')
})

test('Claude in a terminal that stops on another error gets no notice, even on a full default', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  const host = seenHost({
    settings: { autoFailover: false, autoSelect: false },
    results: {
      'agents.list': { agents: [{ terminalId: 't1', title: 'Build', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's9' }] },
      'terminal.read': { lines: ['  ⎿  API Error: Connection error.'], truncated: false }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', terminalStop)
  assert.deepEqual(limitNotes(worker), [])
  assert.ok(worker.logs.includes('limit notice: none for Build, its turn ended on an error but not at the limit (its terminal shows no usage-limit message)'))
})

test('a stop at the limit and a later wait in the same session send one notice', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  noProcesses()
  const host = seenHost({
    settings: { autoFailover: false, autoSelect: false },
    results: {
      'agents.list': { agents: [{ terminalId: 't1', title: 'Build', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's9' }] },
      'terminal.read': { lines: ["You've hit your limit"], truncated: false }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', terminalStop)
  await worker.emit('agent.status.changed', { ...terminalStop, state: 'waiting', mainAgent: undefined })
  assert.equal(limitNotes(worker).length, 1)
})

test('when continue stuck sessions takes the chat in hand and moves it, nothing is notified', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  // The same stop reported again once it runs on b.
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(host.callsOf('notifications.show'), [])
})

test('when continue stuck sessions fails, its failure notice is the only one', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  fakeProcesses('/h/a', { sendFails: true })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  await worker.emit('agent.status.changed', stopped())
  const notes = host.callsOf('notifications.show') as { title: string }[]
  assert.deepEqual(notes.map((n) => n.title), ['没能把 Port the parser 换到 Team b'])
})

test('when continue stuck sessions leaves the chat for background work, nothing is notified', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  fakeProcesses('/h/a', { shells: 1 })
  const host = seenHost({ storage: { continueStuck: true }, results: listed('working') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  await worker.emit('agent.status.changed', stopped({ state: 'working' }))
  assert.deepEqual(host.callsOf('notifications.show'), [])
})

test('when continue stuck sessions waits for the default to make room and failover will move it, nothing is notified', async () => {
  // The default b is past its candidate limit (80%) but not yet past its leave limit (95%): the
  // chat waits, and failover moves the default once b reaches 95% (or says every account is used up).
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 85 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(host.callsOf('notifications.show'), [])
  const d = decisionsOf(worker).at(-1)
  assert.deepEqual([d?.result, d?.reason, d?.notice], ['skipped', 'default-full', 'none'])
  assert.match(d?.noticeWhy ?? '', /; the plugin moves it once the default has room \(default-full\)$/)
  assert.ok(worker.logs.includes('limit: Port the parser waits (default-full); the plugin moves it once the default has room, no notification'))
})

test('when continue stuck sessions cannot act yet and automatic failover is off, the limit notice goes out', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(procs.calls.terminated, [])
  const notes = limitNotes(worker)
  assert.equal(notes.length, 1)
  // The 1.3.10 worker wording: nothing has moved, so no promise that the plugin moves it.
  assert.equal(
    notes[0].body,
    `「Port the parser」停下了，Team a 的 5 小时额度已用 100%。现在最空闲的是 Team b，但正在执行任务的 worker 不会跟着换号：在聊天底部「已达上限」那一栏点「交接给智能体」，或等额度重置后再继续。${TAIL}`
  )
  // Then the default moves (by hand): continue stuck sessions moves it, with no notification.
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [601])
  assert.equal((host.callsOf('notifications.show') as unknown[]).length, 1)
})

// The decision history (decisions.ts): what the plugin made of each stop, kept in storage.

function decisionsOf(w: TestWorker): DecisionRecord[] {
  return (w.host.data().storage.decisions as DecisionRecord[] | undefined) ?? []
}

test('a move is kept as one decision: the session, both accounts with their numbers, and how it went', async () => {
  fakeBackend({ a: { fiveHour: 100, sevenDay: 40 }, b: { fiveHour: 10, sevenDay: 30 } }, 'b')
  fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  // The same stop reported again finds it on b, with room: not a decision of its own.
  await worker.emit('agent.status.changed', stopped())
  const list = decisionsOf(worker)
  assert.equal(list.length, 1)
  const d = list[0]
  assert.equal(d.result, 'moved')
  assert.equal(d.trigger, 'stopped')
  assert.equal(d.title, 'Port the parser')
  assert.equal(d.worker, true)
  assert.equal(d.sessionId, STUCK_SID)
  assert.deepEqual(d.account, { team: 'Team a', fiveHour: 100, sevenDay: 40 })
  assert.deepEqual(d.defaultAccount, { team: 'Team b', fiveHour: 10, sevenDay: 30 })
  assert.equal(d.model, 'claude-opus-5-5')
  assert.equal(d.detail, 'ended pid 601 (SIGTERM), sent “Continue”; Orca resumed it as pid 4242')
  assert.equal(typeof d.at, 'number')
})

test('a failed try is kept with the step it failed at', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  fakeProcesses('/h/a', { sendFails: true })
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  const d = decisionsOf(worker)[0]
  assert.equal(d.result, 'failed')
  assert.equal(d.reason, 'send')
  assert.equal(d.detail, 'failed at send: chat not found')
})

test('Orca restarting it on another sign-in is kept without the folder it signed in from', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'b')
  fakeProcesses('/h/a', { resumeHome: '/Users/someone/.claude' })
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  const d = decisionsOf(worker)[0]
  assert.equal(d.result, 'failed')
  assert.equal(d.reason, 'wrong-account')
  assert.equal(d.detail, 'failed at wrong-account: Orca started it again on a sign-in that is not an Orca account')
  assert.ok(!JSON.stringify(decisionsOf(worker)).includes('/Users/'))
})

test('left to wait for the default to move, then moved when it does: one decision for each, with what set it off', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  let list = decisionsOf(worker)
  assert.equal(list.length, 1)
  assert.equal(list[0].result, 'skipped')
  assert.equal(list[0].reason, 'same-account')
  assert.equal(list[0].notice, 'sent', 'the out-of-quota notice went out for the same stop')
  assert.equal(list[0].defaultAccount?.team, 'Team a')
  await worker.request('account.select', { id: 'b' })
  await settle()
  list = decisionsOf(worker)
  assert.equal(list.length, 2)
  assert.equal(list[1].result, 'moved')
  assert.equal(list[1].trigger, 'default-moved')
  assert.equal(list[1].defaultAccount?.team, 'Team b')
})

test('a session that is gone by the time the default moves is kept as no longer waited for', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', stopped())
  host.respond('agents.list', { agents: [] })
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.terminated, [])
  const last = decisionsOf(worker).at(-1)
  assert.equal(last?.result, 'dropped')
  assert.equal(last?.reason, 'gone')
  assert.equal(last?.trigger, 'default-moved')
})

test('with no account used up, an error stop is kept as not looked into, once however often it repeats', async () => {
  fakeBackend({ a: { fiveHour: 50 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false }, storage: { continueStuck: true }, results: listed('done') }) })
  await worker.request('usage.refresh')
  const w = worker
  await w.emit('agent.status.changed', stopped())
  await w.emit('agent.status.changed', stopped())
  await later(10 * MIN, () => w.emit('agent.status.changed', stopped()))
  assert.equal(procs.calls.find, 0)
  const list = decisionsOf(w)
  assert.equal(list.length, 1)
  assert.equal(list[0].result, 'unchecked')
  assert.equal(list[0].times, 3)
  assert.equal(list[0].notice, 'not-limit')
  assert.equal(list[0].noticeWhy, 'the default Team a has 5h left (50% used)')
  assert.equal(list[0].account, null)
  assert.equal(list[0].defaultAccount?.team, 'Team a')
})

test('with the switch off, an error that is not the limit and a stop at the limit are each kept', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/b')
  worker = await mountWorker(main, { host: seenHost({ results: chatListed }) })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  let list = decisionsOf(worker)
  assert.equal(list.length, 1)
  assert.equal(list[0].result, 'not-limit')
  assert.equal(list[0].detail, 'its account Team b has 5h left (10% used)')
  assert.equal(list[0].account?.team, 'Team b')
  assert.equal(list[0].worker, false)
  // The same chat, now on a (full): a stop at the limit, told about.
  procs.restart('/h/a')
  await worker.emit('agent.status.changed', stopped())
  list = decisionsOf(worker)
  assert.equal(list.length, 2)
  assert.equal(list[1].result, 'notice')
  assert.equal(list[1].account?.team, 'Team a')
  assert.equal(list[1].defaultAccount?.team, 'Team b')
  assert.equal(list[1].detail, 'Team a is out of 5h quota (100% used)')
})

test('Claude in a terminal at the limit is kept by what its terminal shows', async () => {
  fakeBackend({ a: { fiveHour: 99 }, b: { fiveHour: 10 } }, 'b')
  noProcesses()
  const host = seenHost({
    results: {
      'agents.list': { agents: [{ terminalId: 't1', title: 'Build', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's9' }] },
      'terminal.read': { lines: ["  ⎿  You've hit your 5-hour limit · resets 6:30pm"], truncated: false }
    }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', terminalStop)
  const d = decisionsOf(worker)[0]
  assert.equal(d.result, 'notice')
  assert.equal(d.title, 'Build')
  assert.equal(d.detail, 'its terminal shows a usage-limit message')
  assert.equal(d.account, null)
})

test('when its processes cannot be listed, that is kept', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const io: StuckIo = {
    async find() {
      throw new Error('ps: Operation not permitted')
    },
    async terminate() {
      return false
    },
    async kill() {
      return false
    },
    async stop() {
      return false
    },
    async alive() {
      return false
    },
    async send() {},
    async sleep() {},
    later() {
      return () => {}
    }
  }
  ;(globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo = io
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', stopped())
  const d = decisionsOf(worker)[0]
  assert.equal(d.result, 'error')
  assert.equal(d.detail, 'cannot list processes (ps: Operation not permitted)')
  assert.equal(d.notice, 'not-limit')
})

test('another agent that stops on an error is not kept', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  noProcesses()
  const host = seenHost({
    settings: { autoFailover: false, autoSelect: false },
    storage: { continueStuck: true },
    results: { 'agents.list': { agents: [{ terminalId: null, title: 'Codex', agent: 'codex', state: 'done', stateStartedAt: 1, sessionId: STUCK_SID }] } }
  })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await worker.emit('agent.status.changed', stopped())
  assert.deepEqual(decisionsOf(worker), [])
})

/** The session reports working (Orca re-sends it every few seconds while a turn runs). */
const stillWorking = () => ({ ...stopped({ state: 'working', lead: 'working' }) })

test('a worker still working on a used-up account is kept, checked at most every ten minutes, and never touched', async () => {
  fakeBackend({ a: { fiveHour: 100, sevenDay: 20 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('working') }) })
  await worker.request('usage.refresh')
  const w = worker
  await w.emit('agent.status.changed', stillWorking())
  await w.emit('agent.status.changed', stillWorking())
  assert.equal(procs.calls.find, 1, 'the second report within ten minutes looks up nothing')
  await later(11 * MIN, () => w.emit('agent.status.changed', stillWorking()))
  assert.deepEqual(procs.calls.terminated, [])
  const list = decisionsOf(w)
  assert.equal(list.length, 1)
  assert.equal(list[0].result, 'working-full')
  assert.equal(list[0].trigger, 'working')
  assert.equal(list[0].times, 2)
  assert.deepEqual(list[0].account, { team: 'Team a', fiveHour: 100, sevenDay: 20 })
  assert.ok(w.logs.includes('working on a used-up account: Port the parser on Team a (5h 100%, 7d 20%)'))
  assert.deepEqual(w.host.callsOf('notifications.show'), [], 'no notification: it is only kept')
})

test('working on an account with room, with usage credits, or past its reset is not kept; nothing is looked up while none is used up', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 50 }, b: { fiveHour: 10 } }
  fakeBackend(usage, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ settings: { autoSelect: false }, results: listed('working') }) })
  await worker.request('usage.refresh')
  const w = worker
  await w.emit('agent.status.changed', stillWorking())
  assert.equal(procs.calls.find, 0, 'no account is used up: no process lookup')
  usage.a = { fiveHour: 100, credits: { enabled: true, usable: true, used: 5, limit: 100, currency: 'USD' } }
  await w.request('usage.refresh')
  await w.emit('agent.status.changed', stillWorking())
  assert.equal(procs.calls.find, 0, 'its usage credits can pay: it may well be working')
  usage.a = { fiveHour: 100, fiveHourResetsAt: Date.now() - MIN }
  await w.request('usage.refresh')
  await w.emit('agent.status.changed', stillWorking())
  assert.equal(procs.calls.find, 0, 'its 5h window has reset since it was read')
  usage.a = { fiveHour: 100 }
  await w.request('usage.refresh')
  procs.restart('/h/b')
  await w.emit('agent.status.changed', stillWorking())
  assert.equal(procs.calls.find, 1)
  assert.deepEqual(decisionsOf(w), [], 'it runs on b, which has room')
})

test('an upgrade keeps the stuck-session switch on, the switch and renewal histories, and adds decisions after the stored ones', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  const oldSwitches: SwitchRecord[] = [{ at: 1, from: 'Team x', to: 'Team y', reason: 'old', kind: 'must' }]
  const oldRenewals = [{ at: 2, team: 'Team x', result: 'renewed', method: 'usage' }]
  const old: DecisionRecord = {
    at: 3,
    sessionId: 'old',
    title: 'Old chat',
    worker: null,
    trigger: 'stopped',
    account: null,
    defaultAccount: null,
    result: 'not-limit',
    detail: 'x'
  }
  const host = seenHost({ storage: { continueStuck: true, switches: oldSwitches, renewals: oldRenewals, decisions: [old] }, results: listed('done') })
  worker = await mountWorker(main, { host })
  assert.equal((await worker.request('usage.refresh')).continueStuck, true)
  await worker.emit('agent.status.changed', stopped())
  assert.equal(host.data().storage.continueStuck, true)
  assert.deepEqual(host.data().storage.renewals, oldRenewals)
  const switches = switchHistory(worker)
  assert.deepEqual(switches[0], oldSwitches[0])
  assert.equal(switches.at(-1)?.kind, 'continue')
  assert.deepEqual(decisionsOf(worker).map((d) => [d.sessionId, d.result]), [
    ['old', 'not-limit'],
    [STUCK_SID, 'moved']
  ])
})

// Bot chats. Orca's `agents.list` gives a chat no title (only a terminal's, or a worker's task), and
// its status none either; a bot's chats have theirs in `orca bot chats`, which the backend reads.

const BOT_CHAT = 'New model page: write-up'
const OTHER_ORCA = '7c4e2a90-1d3b-4c5e-8f6a-0b1c2d3e4f50'

/** A bot's chat as `agents.list` lists it: no terminal, no title, no task. */
const botListed = (state: 'done' | 'working') => ({
  'agents.list': { agents: [{ terminalId: null, title: null, agent: 'claude', state, stateStartedAt: 1, sessionId: STUCK_SID, task: null }] }
})

/** A bot chat's stop as Orca reports it: a chat's status carries no title. */
function botStopped() {
  const { title: _title, ...rest } = stopped()
  return rest
}

/** The bots' chats the fake CLI lists (or why it fails), and how often they were read. */
function fakeBotChats(chats: BotChat[] | Error) {
  const backend = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  const calls = { reads: 0 }
  backend.botChats = async () => {
    calls.reads++
    if (chats instanceof Error) throw chats
    return chats
  }
  return calls
}

const helperChat = (over: Partial<BotChat> = {}): BotChat => ({ id: STUCK_ORCA, title: BOT_CHAT, bot: 'Helper', home: false, ...over })

test('a bot chat stuck at the limit is moved under its title in Orca: the log, the switch history and the decision', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const chats = fakeBotChats([helperChat(), helperChat({ id: OTHER_ORCA, title: 'Another chat' })])
  const host = seenHost({ storage: { continueStuck: true }, results: botListed('done') })
  worker = await mountWorker(main, { host })
  await worker.emit('agent.status.changed', botStopped())
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.deepEqual(decisionsOf(worker).map((d) => [d.title, d.worker, d.result]), [[BOT_CHAT, false, 'moved']])
  assert.equal(switchHistory(worker).at(-1)?.reason, `${BOT_CHAT}: resumed`)
  assert.ok(worker.logs.includes(`continue: ${BOT_CHAT}: ending pid 601 on Team a (claude-opus-5-5) with SIGTERM, to resume it on Team b (it stopped)`))
  assert.ok(!worker.logs.some((l) => l.includes('Claude 会话')))
  assert.equal(chats.reads, 1, 'one read names the stop, its move and its decision')
  assert.deepEqual(host.callsOf('notifications.show'), [], 'moving it still notifies nobody')
})

test('a bot’s Home chat that Orca calls “Home” goes by its bot', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  fakeBotChats([helperChat({ title: 'Home', home: true })])
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: botListed('done') }) })
  await worker.emit('agent.status.changed', botStopped())
  assert.deepEqual(decisionsOf(worker).map((d) => d.title), ['Helper · Home'])
  assert.equal(switchHistory(worker).at(-1)?.reason, 'Helper · Home: resumed')
})

test('a chat with no title in Orca, or one no bot has, keeps the fallback name', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  fakeBotChats([helperChat({ title: null })])
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: botListed('done') }) })
  await worker.emit('agent.status.changed', botStopped())
  assert.deepEqual(decisionsOf(worker).map((d) => d.title), ['Claude 会话'])
  await worker.deactivate()

  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  fakeBotChats([helperChat({ id: OTHER_ORCA })])
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: botListed('done') }) })
  await worker.emit('agent.status.changed', { ...botStopped(), workspaceId: 'e0f1a::/Users/x/orca/workspaces/proj/web' })
  assert.deepEqual(decisionsOf(worker).map((d) => d.title), ['Claude 会话 · web'])
})

test('when the bot chats cannot be read, the fallback name is used, that is logged, and they are read again a minute later', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const chats = fakeBotChats(new Error('orca bot list failed'))
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: botListed('done') }) })
  const w = worker
  await w.emit('agent.status.changed', botStopped())
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']], 'the move does not depend on the name')
  assert.equal(switchHistory(w).at(-1)?.reason, 'Claude 会话: resumed')
  assert.ok(w.logs.includes('bot chat titles: cannot read them (orca bot list failed)'))
  assert.equal(chats.reads, 1, 'not asked again for the same stop')
  await later(61_000, () => w.emit('agent.status.changed', botStopped()))
  assert.equal(chats.reads, 2)
})

test('a bot chat read that hangs holds up nothing: the session is moved under the fallback name, 5 seconds later at most', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  const backend = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  let reads = 0
  backend.botChats = () => {
    reads++
    return new Promise<BotChat[]>(() => {})
  }
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: botListed('done') }) })
  const started = Date.now()
  await worker.emit('agent.status.changed', botStopped())
  const took = Date.now() - started
  assert.ok(took < 7_000, `the stop, its move and its decision took ${took} ms`)
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.equal(switchHistory(worker).at(-1)?.reason, 'Claude 会话: resumed')
  assert.equal(reads, 1, 'the read under way is not started again')
})

test('a worker and Claude in a terminal are named without reading any bot chats', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  fakeProcesses('/h/a')
  const chats = fakeBotChats([helperChat()])
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  await worker.emit('agent.status.changed', botStopped())
  assert.deepEqual(decisionsOf(worker).map((d) => [d.title, d.worker]), [['Port the parser', true]])
  await worker.emit('agent.status.changed', {
    workspaceId: 'w1',
    paneKey: 'tab-1:0',
    terminalId: 't1',
    title: 'Build',
    state: 'done',
    receivedAt: 1,
    mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 }
  })
  assert.equal(chats.reads, 0)
})

test('a bot chat kept waiting by 1.3.25 as “Claude 会话” is renamed at start, and moved under its title when the default moves', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'a')
  const procs = fakeProcesses('/h/a')
  fakeBotChats([helperChat()])
  const old = { sessionId: STUCK_SID, orcaSessionId: STUCK_ORCA, workspaceId: 'w1', title: 'Claude 会话', lead: 'done', outcome: 'failure', state: 'done', at: Date.now(), skip: 'same-account', worker: false, fromId: 'a' }
  const host = seenHost({ settings: { autoFailover: false, autoSelect: false }, storage: { continueStuck: true, waiting: [old] }, results: botListed('done') })
  worker = await mountWorker(main, { host })
  await worker.request('usage.get')
  await settle()
  assert.deepEqual((host.data().storage.waiting as { title: string }[]).map((s) => s.title), [BOT_CHAT])
  await worker.request('account.select', { id: 'b' })
  await settle()
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.equal(switchHistory(worker).at(-1)?.reason, `${BOT_CHAT}: resumed`)
  // The startup refresh looked at it once more (still on the default then): named too.
  assert.deepEqual(decisionsOf(worker).map((d) => [d.title, d.result]), [
    [BOT_CHAT, 'skipped'],
    [BOT_CHAT, 'moved']
  ])
  assert.ok(!worker.logs.some((l) => l.includes('Claude 会话')))
})

// 1.3.29: a stop on an error while its account reads near full. The usage endpoint lags behind the
// limit itself: on 12-10 sessions stopped at a 5-hour limit while it still read 90% (14:33:46; the
// same poll read 100% 9 seconds later) and 98% (20:51; a worker then sat on the used-up account for
// 2 h 14 min, another for 18 min).

/** Counts each account's usage reads from here on. */
function countReads(): Record<string, number> {
  const b = (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend!
  const reads: Record<string, number> = {}
  const usage = b.usage.bind(b)
  b.usage = async (account) => {
    reads[account.id] = (reads[account.id] ?? 0) + 1
    return await usage(account)
  }
  return reads
}

/** The look at sessions whose account is read again, when armed (a minute and a half away). */
const roomArmed = (procs: ReturnType<typeof fakeProcesses>) => procs.armed().filter((ms) => ms > 85_000 && ms <= 90_000).length

const SEC = 1_000

test('replay 12-10 20:51: a worker stops while its account still reads 98%: no “not the limit”, read again, moved once it reads used up', async () => {
  // The default had moved on to b; the worker's process stayed on a, which read 98%.
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 98, sevenDay: 77 }, b: { fiveHour: 0, sevenDay: 17 } }
  fakeBackend(usage, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  const w = worker
  await w.request('usage.refresh')
  const reads = countReads()
  // A minute later it stops: a is read again at once, and still reads 98%.
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  assert.equal(reads.a, 1, 'its account read again before deciding')
  assert.deepEqual(procs.calls.terminated, [])
  assert.deepEqual(host.callsOf('notifications.show'), [])
  let list = decisionsOf(w)
  assert.deepEqual(list.map((d) => [d.trigger, d.result, d.reason ?? null, d.notice ?? null]), [['stopped', 'skipped', 'near-full', null]])
  assert.match(list[0].detail, /^Team a reads 98% 5h, 77% 7d, near full but not used up, and its numbers may lag behind the limit; read again in 90 s/)
  assert.equal(roomArmed(procs), 1, 'looked at again in 90 seconds')
  // 90 seconds later: still 98%. Nothing is moved, nothing new is kept, it is looked at again.
  await later(MIN + 90 * SEC, () => procs.tick())
  assert.equal(reads.a, 2)
  assert.deepEqual(procs.calls.terminated, [])
  assert.equal(decisionsOf(w).length, 1)
  assert.equal(roomArmed(procs), 1)
  // The endpoint catches up: a reads 100% at the next look, and the worker moves to b.
  usage.a = { fiveHour: 100, sevenDay: 77 }
  await later(MIN + 180 * SEC, () => procs.tick())
  assert.equal(reads.a, 3)
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  list = decisionsOf(w)
  assert.deepEqual(
    list.map((d) => [d.trigger, d.result, d.reason ?? null]),
    [
      ['stopped', 'skipped', 'near-full'],
      ['quota-check', 'moved', null]
    ]
  )
  assert.deepEqual(list[1].account, { team: 'Team a', fiveHour: 100, sevenDay: 77 })
  assert.ok(w.logs.includes('continue: Port the parser: ending pid 601 on Team a (claude-opus-5-5) with SIGTERM, to resume it on Team b (its account was read again)'))
  assert.deepEqual(host.callsOf('notifications.show'), [], 'a move that worked needs nobody')
  assert.equal(roomArmed(procs), 0, 'nothing left to look at')
  assert.ok(list.every((d) => d.notice !== 'not-limit'))
})

test('replay 12-10 14:33: the default reads 90% from a few seconds before; read again at the stop, it is used up: failover and move at once', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 90, sevenDay: 58 }, b: { fiveHour: 21, sevenDay: 38 } }
  const selected = fakeBackend(usage, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  const w = worker
  await w.request('usage.refresh')
  // The limit is reached; the plugin's numbers are 30 seconds old.
  usage.a = { fiveHour: 100, sevenDay: 61 }
  await later(30 * SEC, () => w.emit('agent.status.changed', stopped()))
  assert.deepEqual(selected, ['b'], 'the read found a used up: failover')
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, '继续']])
  assert.deepEqual(decisionsOf(w).map((d) => [d.trigger, d.result]), [['stopped', 'moved']])
  assert.equal(roomArmed(procs), 0)
})

test('replay 12-10 14:33 with the numbers lagging longer: the chat’s process is gone by its next report; once its account reads used up, one “Continue”', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 90, sevenDay: 58 }, b: { fiveHour: 21, sevenDay: 38 } }
  const selected = fakeBackend(usage, 'a')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ storage: { continueStuck: true }, results: listed('done') })
  worker = await mountWorker(main, { host })
  const w = worker
  await w.request('usage.refresh')
  await later(30 * SEC, () => w.emit('agent.status.changed', stopped()))
  assert.deepEqual(procs.calls.terminated, [])
  assert.equal(roomArmed(procs), 1)
  // 9 seconds later the poll reads a used up and fails over; Orca then ends the idle chat's process
  // and reports the stop again, with no process left.
  usage.a = { fiveHour: 100, sevenDay: 61 }
  procs.gone()
  await later(45 * SEC, () => w.emit('agent.status.changed', stopped()))
  assert.deepEqual(selected, ['b'])
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, RESUME_ZH]], 'one “Continue”: it stopped at a’s limit, its process is gone')
  assert.deepEqual(
    decisionsOf(w).map((d) => [d.trigger, d.result, d.reason ?? null]),
    [
      ['stopped', 'skipped', 'near-full'],
      ['stopped', 'resumed', null]
    ]
  )
  assert.equal(roomArmed(procs), 0)
  assert.deepEqual(limitNotes(w), [])
})

test('with continue stuck sessions off, the out-of-quota notice waits for the account to be read again, then goes out', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 98 }, b: { fiveHour: 0 } }
  fakeBackend(usage, 'b')
  const procs = fakeProcesses('/h/a')
  const host = seenHost({ results: listed('done') })
  worker = await mountWorker(main, { host })
  const w = worker
  await w.request('usage.refresh')
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  assert.deepEqual(limitNotes(w), [])
  assert.deepEqual(decisionsOf(w).map((d) => [d.trigger, d.result, d.reason ?? null, d.notice ?? null]), [['stopped', 'skipped', 'near-full', null]])
  usage.a = { fiveHour: 100 }
  await later(MIN + 90 * SEC, () => procs.tick())
  assert.deepEqual(limitNotes(w).map((n) => n.title), ['Claude 额度满了：Team a'])
  const list = decisionsOf(w)
  assert.deepEqual(list.at(-1) && [list.at(-1)!.trigger, list.at(-1)!.result, list.at(-1)!.notice], ['quota-check', 'notice', 'sent'])
  assert.deepEqual(procs.calls.terminated, [], 'nothing is ended with the switch off')
  assert.equal(roomArmed(procs), 0)
})

test('an account that keeps reading 98% for four looks (6 minutes): then it was not the limit, kept once, and nothing more is read', async () => {
  fakeBackend({ a: { fiveHour: 98 }, b: { fiveHour: 0 } }, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  const w = worker
  await w.request('usage.refresh')
  const reads = countReads()
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  for (let i = 1; i <= 4; i++) await later(MIN + i * 90 * SEC, () => procs.tick())
  assert.equal(reads.a, 5, 'read at the stop and at each of the four looks')
  assert.deepEqual(procs.calls.terminated, [])
  const list = decisionsOf(w)
  assert.deepEqual(
    list.map((d) => [d.trigger, d.result, d.reason ?? null, d.notice ?? null]),
    [
      ['stopped', 'skipped', 'near-full', null],
      ['quota-check', 'skipped', 'has-room', 'not-limit']
    ]
  )
  assert.match(list[1].detail, /^read again 4 times over 6 min, Team a still reads 98% 5h, 0% 7d, not used up: not the limit$/)
  assert.equal(roomArmed(procs), 0)
  await later(MIN + 10 * 90 * SEC, () => procs.tick())
  assert.equal(reads.a, 5)
})

test('a session that goes on by itself is no longer looked at; a turn that ends at once (a subagent report) does not count as going on', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 98 }, b: { fiveHour: 0 } }
  fakeBackend(usage, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  const w = worker
  await w.request('usage.refresh')
  const turn = (state: 'working' | 'done', at: number, outcome?: 'success') => ({
    ...stopped(),
    state,
    mainAgent: { state, ...(outcome ? { outcome } : {}), stateStartedAt: at }
  })
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  // A subagent's report: a turn that Claude ends 20 ms after it began, reported as ended well.
  await w.emit('agent.status.changed', turn('working', 5_000))
  await w.emit('agent.status.changed', turn('done', 5_020, 'success'))
  assert.equal(roomArmed(procs), 1, 'still looked at again')
  usage.a = { fiveHour: 100 }
  await later(MIN + 90 * SEC, () => procs.tick())
  assert.deepEqual(procs.calls.terminated, [601], 'moved once its account reads used up')
  await w.deactivate()
  // Someone sends it a message and the turn runs a minute and ends well: it went on.
  fakeBackend({ a: { fiveHour: 98 }, b: { fiveHour: 0 } }, 'b')
  const again = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  const w2 = worker
  await w2.request('usage.refresh')
  await later(MIN, () => w2.emit('agent.status.changed', stopped()))
  await w2.emit('agent.status.changed', turn('working', 5_000))
  await w2.emit('agent.status.changed', turn('done', 65_000, 'success'))
  assert.equal(roomArmed(again), 0)
  const list = decisionsOf(w2)
  assert.deepEqual(list.at(-1) && [list.at(-1)!.trigger, list.at(-1)!.result, list.at(-1)!.reason], ['went-on', 'dropped', 'continued'])
  assert.match(list.at(-1)!.detail, /^a turn of it ran 60 s and ended without an error/)
})

test('the normal path is unchanged: an account already read used up is acted on at once, with no read again and nothing armed', async () => {
  fakeBackend({ a: { fiveHour: 100 }, b: { fiveHour: 10 } }, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  const w = worker
  await w.request('usage.refresh')
  const reads = countReads()
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  assert.deepEqual(procs.calls.terminated, [601])
  assert.deepEqual(reads, {}, 'no extra read')
  assert.deepEqual(procs.armed(), [])
  assert.deepEqual(decisionsOf(w).map((d) => [d.trigger, d.result]), [['stopped', 'moved']])
})

test('an error on an account far from full is still not the limit: no read again, nothing armed', async () => {
  // Another account near full makes the plugin look the process up; its own account has room.
  fakeBackend({ a: { fiveHour: 40 }, b: { fiveHour: 10 }, c: { fiveHour: 90 } }, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ storage: { continueStuck: true }, results: listed('done') }) })
  const w = worker
  await w.request('usage.refresh')
  const reads = countReads()
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  assert.equal(procs.calls.find > 0, true)
  assert.deepEqual(reads, {})
  assert.deepEqual(procs.armed(), [])
  assert.deepEqual(decisionsOf(w).map((d) => [d.result, d.reason ?? null, d.notice ?? null]), [['skipped', 'has-room', 'not-limit']])
})

test('with notifications off too: a chat whose process is gone while its account still reads near full keeps being looked at, then gets one “Continue”', async () => {
  const usage: Record<string, Partial<AccountUsage>> = { a: { fiveHour: 98 }, b: { fiveHour: 0 } }
  fakeBackend(usage, 'b')
  const procs = fakeProcesses('/h/a')
  worker = await mountWorker(main, { host: seenHost({ settings: { notifyOnLimit: false }, storage: { continueStuck: true }, results: listed('done') }) })
  const w = worker
  await w.request('usage.refresh')
  await later(MIN, () => w.emit('agent.status.changed', stopped()))
  // Orca ends its process and reports the stop again; a still reads 98%.
  procs.gone()
  await later(MIN + 20 * SEC, () => w.emit('agent.status.changed', stopped()))
  assert.equal(roomArmed(procs), 1, 'still looked at again')
  assert.deepEqual(procs.calls.sent, [])
  usage.a = { fiveHour: 100 }
  await later(MIN + 90 * SEC, () => procs.tick())
  assert.deepEqual(procs.calls.sent, [[STUCK_ORCA, RESUME_ZH]])
  assert.deepEqual(decisionsOf(w).at(-1) && [decisionsOf(w).at(-1)!.trigger, decisionsOf(w).at(-1)!.result], ['quota-check', 'resumed'])
  assert.deepEqual(w.host.callsOf('notifications.show'), [])
})

// ---- an Anthropic API that does not answer, and errors nothing caught ------------------------------

type Hook = typeof globalThis & { __claudeBalancerEventAnswerMs?: number; __claudeBalancerProcess?: unknown; __claudeBalancerBackend?: Backend }

test('replay 12-25: a refresh that never ends no longer holds an event past its answer; the event is answered, its work goes on', async () => {
  // Then: from 09:13 no refresh finished for 49 minutes, every agent.status.changed waited for
  // it, and Orca ended the worker on its 5-minute event limit until it marked the plugin errored.
  fakeBackend({ a: { fiveHour: 100 }, b: {} }, 'a')
  fakeProcesses('/h/a')
  const hook = globalThis as Hook
  const backend = hook.__claudeBalancerBackend!
  const read = backend.usage.bind(backend)
  let answer: () => void = () => {}
  const network = new Promise<void>((resolve) => {
    answer = resolve
  })
  backend.usage = async (account) => {
    await network
    return read(account)
  }
  hook.__claudeBalancerEventAnswerMs = 50
  try {
    worker = await mountWorker(main, { host: seenHost({ settings: { autoFailover: false }, results: chatListed }) })
    const started = Date.now()
    await worker.emit('agent.status.changed', stopped())
    await worker.emit('agent.status.changed', stopped())
    assert.ok(Date.now() - started < 2000, `answered in ${Date.now() - started} ms`)
    const late = worker.logs.filter((line) => line.startsWith('agent.status.changed: still at work'))
    assert.equal(late.length, 1, 'said once a minute at most')
    assert.match(late[0], /^agent\.status\.changed: still at work after 0\.05s \(waiting on: [^)]*refresh[^)]*\); answered Orca, the rest goes on$/)
    // The network answers again: the refresh lands and the stop is decided as before.
    answer()
    await settle()
    assert.ok(worker.logs.some((line) => line.startsWith('refresh: Team a 5h 100%')))
    assert.equal(limitNotes(worker).length, 1, 'the session stopped at the limit gets its notice, once')
    assert.ok(!worker.logs.some((line) => line.includes('failed')))
  } finally {
    delete hook.__claudeBalancerEventAnswerMs
  }
})

/** Node's process as Orca's plugin host has it, as a fake: Orca's one handler on each error event
 *  (which ends the worker) records what it hears instead. */
function orcaHostProcess() {
  const handlers = new Map<string, ((value: unknown) => void)[]>()
  const ended: unknown[] = []
  const orca = (value: unknown) => ended.push(value)
  handlers.set('uncaughtException', [orca])
  handlers.set('unhandledRejection', [orca])
  const proc = {
    argv: ['/Applications/Orca.app/Contents/Frameworks/Orca Helper', '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/plugin-host-entry.js'],
    listeners: (event: string) => [...(handlers.get(event) ?? [])],
    on(event: string, listener: (value: unknown) => void) {
      handlers.set(event, [...(handlers.get(event) ?? []), listener])
    },
    removeListener(event: string, listener: (value: unknown) => void) {
      handlers.set(event, (handlers.get(event) ?? []).filter((l) => l !== listener))
    },
    emit(event: string, value: unknown) {
      for (const listener of handlers.get(event) ?? []) listener(value)
    }
  }
  ;(globalThis as Hook).__claudeBalancerProcess = proc
  return { proc, ended, handlers, orca }
}

test("in Orca's host an error nothing caught is logged and kept, and the worker goes on; a burst ends it once the record is written", async () => {
  fakeBackend({ a: {}, b: {} }, 'a')
  const { proc, ended, handlers, orca } = orcaHostProcess()
  try {
    worker = await mountWorker(main, { host: seenHost() })
    await worker.request('usage.refresh')
    const failure = Object.assign(new TypeError('fetch failed'), {
      stack: 'TypeError: fetch failed\n    at node:internal/deps/undici:13510:13\n    at async usage (/Users/someone/.orca/plugins/x/worker.js:350:20)'
    })
    proc.emit('unhandledRejection', failure)
    await settle()
    assert.deepEqual(ended, [], "Orca's handler, which ends the worker, heard nothing")
    assert.ok(worker.logs.some((line) => /^unhandled rejection: TypeError: fetch failed at undici:13510:13; doing: .*; the worker goes on$/.test(line)))
    const kept = worker.host.data().storage.lastError as { message: string; exited: boolean; stack: string[] }
    assert.equal(kept.message, 'TypeError: fetch failed')
    assert.equal(kept.exited, false)
    assert.deepEqual(kept.stack, ['undici:13510:13', 'usage worker.js:350:20'])
    assert.ok(!JSON.stringify(kept).includes('someone'))
    assert.equal(worker.host.data().storage.lastCrash, undefined, 'the panel has nothing to say')
    assert.equal((await worker.request('usage.get')).lastCrash, null)
    // Five uncaught exceptions in ten minutes: a fresh start is the safer course.
    for (let i = 0; i < 5; i++) proc.emit('uncaughtException', new Error(`broken ${i}`))
    await settle()
    const crash = worker.host.data().storage.lastCrash as { message: string; exited: boolean; kind: string }
    assert.equal(crash.exited, true)
    assert.equal(crash.kind, 'exception')
    assert.equal(crash.message, 'broken 4')
    assert.equal(ended.length, 1, "then Orca's handler ends it")
    await worker.deactivate()
    worker = undefined
    assert.deepEqual(handlers.get('uncaughtException'), [orca], "deactivated: Orca's handlers are back")
    assert.deepEqual(handlers.get('unhandledRejection'), [orca])
  } finally {
    delete (globalThis as Hook).__claudeBalancerProcess
  }
})

test('after an abnormal exit the next start logs it and the panel shows it for a day; an older one is not shown', async () => {
  fakeBackend({ a: {}, b: {} }, 'a')
  const at = Date.now() - 2 * H
  const lastCrash = { at, kind: 'exception', exited: true, message: 'TypeError: x is not a function', stack: ['doRefresh worker.js:10:5'], steps: [{ step: 'refresh', forMs: 61_000 }], version: '1.3.30' }
  worker = await mountWorker(main, { host: seenHost({ storage: { lastCrash } }) })
  const snapshot = await worker.request('usage.get')
  assert.equal(snapshot.lastCrash?.message, 'TypeError: x is not a function')
  assert.ok(worker.logs.includes(`last abnormal exit: ${new Date(at).toISOString()}, uncaught exception: TypeError: x is not a function at doRefresh worker.js:10:5; doing: refresh (1 min) (1.3.30)`))
  assert.equal((await worker.request('usage.refresh')).lastCrash?.message, 'TypeError: x is not a function', 'kept through refreshes')
  await worker.deactivate()
  worker = await mountWorker(main, { host: seenHost({ storage: { lastCrash: { ...lastCrash, at: Date.now() - 25 * H } } }) })
  assert.equal((await worker.request('usage.get')).lastCrash, null)
  assert.ok(!worker.logs.some((line) => line.startsWith('last abnormal exit')))
})
