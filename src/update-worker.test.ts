// The worker's side of new releases (update.ts): when it asks GitHub, the one notification per
// version, Update from the panel, and the new version saying it is done. GitHub, `orca plugin
// list` / `update` and the timer are fakes; so are the accounts.
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { Backend } from './backend'
import { setLang } from './i18n'
import type { Snapshot } from './protocol'
import { START_DELAY_MS, type CheckResult, type CliRun, type Install, type UpdateIo, type UpdateState } from './update'
import * as main from './worker'

setLang('zh')

const H = 3_600_000
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const REPO = 'dayinji/orca-claude-balancer'
const KEY = 'dayinji.claude-balancer'
const page = (v: string) => `https://github.com/${REPO}/releases/tag/v${v}`

/** Two accounts with room, so the worker's own start has nothing to say. */
;(globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend = {
  async listAccounts() {
    return { accounts: ['a', 'b'].map((id) => ({ id, team: `Team ${id}`, home: `/h/${id}`, organizationUuid: id })), selectedId: 'a', systemTwinId: null }
  },
  async selectAccount() {},
  async usage(account) {
    return { id: account.id, team: account.team, fiveHour: 10, fiveHourResetsAt: Date.now() + H, sevenDay: 10, sevenDayResetsAt: Date.now() + 100 * H }
  }
}

type Timer = { ms: number; fn: () => void; cancelled: boolean; fired: boolean }

function fakeUpdates(install: Install | null) {
  const f = {
    install,
    answers: [] as CheckResult[],
    asked: [] as { repo: string; etag: string | null }[],
    updated: [] as string[],
    timers: [] as Timer[],
    /** What `orca plugin update` answers; a pending promise stands for one still running. */
    run: Promise.resolve<CliRun>({ exitCode: 0, signal: null, timedOut: false, stdout: '', stderr: '' }) as Promise<CliRun>
  }
  const io: UpdateIo = {
    install: async () => f.install,
    latest: async (repo, etag) => {
      f.asked.push({ repo, etag })
      return f.answers.shift() ?? { kind: 'not-modified' }
    },
    update: (key) => {
      f.updated.push(key)
      return f.run
    },
    later: (ms, fn) => {
      const t: Timer = { ms, fn, cancelled: false, fired: false }
      f.timers.push(t)
      return () => {
        t.cancelled = true
      }
    }
  }
  ;(globalThis as { __claudeBalancerUpdateIo?: UpdateIo }).__claudeBalancerUpdateIo = io
  return f
}

const git: Install = { pluginKey: KEY, version: '1.3.21', kind: 'git', repo: REPO, contentHash: HASH_A }
const releaseAnswer = (v: string, etag = `W/"${v}"`): CheckResult => ({ kind: 'release', release: { version: v, url: page(v) }, etag })
const updatedRun = (v: string): CliRun => ({
  exitCode: 0,
  signal: null,
  timedOut: false,
  stdout: JSON.stringify({ ok: true, result: { status: 'updated', pluginKey: KEY, version: v, previousVersion: '1.3.21', approval: 'kept' } }),
  stderr: ''
})

/** Lets the worker's background steps run. */
async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** Fires the armed timers (the release check, the wait for an update begun before a restart). */
async function fire(f: ReturnType<typeof fakeUpdates>): Promise<void> {
  for (const t of f.timers.filter((t) => !t.cancelled && !t.fired)) {
    t.fired = true
    t.fn()
  }
  await settle()
}

const stored = (w: TestWorker) => w.host.data().storage.update as UpdateState
const notices = (w: TestWorker) => w.host.callsOf('notifications.show') as { title: string; body: string }[]
const view = async (w: TestWorker) => ((await w.request('usage.get')) as Snapshot).update ?? null

function host(storage: Record<string, unknown> = {}) {
  return mockHost({ storage: { welcome: 'done', ...(storage as Record<string, never>) } })
}

let worker: TestWorker | undefined
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

test('a GitHub-link install asks soon after starting, once per version notifies, and shows Update', async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.3.22'))
  worker = await mountWorker(main, { host: host() })
  await settle()
  assert.equal(f.timers.length, 1)
  assert.equal(f.timers[0].ms, START_DELAY_MS)
  await fire(f)
  assert.deepEqual(f.asked, [{ repo: REPO, etag: null }])
  assert.deepEqual(notices(worker), [{ title: 'Claude Balancer 有新版本 1.3.22', body: '打开「Claude 额度」面板，点顶部的「更新」。' }])
  assert.equal(stored(worker).notified, '1.3.22')
  const v = await view(worker)
  assert.equal(v?.state, 'available')
  assert.equal(v?.version, '1.3.22')
  assert.equal(v?.url, page('1.3.22'))
  assert.ok(worker.posts.some((p) => p.event === 'usage.changed' && (p.payload as Snapshot).update?.state === 'available'), 'open panels hear it')
  // Six hours on: asked again with the ETag; the same release says nothing more.
  const next = f.timers.find((t) => !t.fired && !t.cancelled)!
  assert.ok(next.ms >= 6 * H - 1000 && next.ms <= 6.5 * H)
  await fire(f)
  assert.deepEqual(f.asked[1], { repo: REPO, etag: 'W/"1.3.22"' })
  assert.equal(notices(worker).length, 1)
  // A later release is told once too.
  f.answers.push(releaseAnswer('1.3.23'))
  await fire(f)
  assert.equal(notices(worker).length, 2)
  assert.equal(notices(worker)[1].title, 'Claude Balancer 有新版本 1.3.23')
  assert.deepEqual(worker.refusals, [])
})

test('a restart does not notify again about the same version', async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.3.22'))
  worker = await mountWorker(main, { host: host({ update: { latest: { version: '1.3.22', url: page('1.3.22') }, notified: '1.3.22', checkedAt: Date.now() - 2 * H } }) })
  await settle()
  assert.equal((await view(worker))?.state, 'available', 'shown from storage before asking')
  await fire(f)
  assert.equal(notices(worker).length, 0)
})

test("Orca's directory, a folder or a development copy: no check, no line, no notification", async () => {
  for (const kind of ['marketplace', 'local-path', 'dev']) {
    const f = fakeUpdates({ ...git, kind, repo: null })
    f.answers.push(releaseAnswer('1.3.22'))
    worker = await mountWorker(main, { host: host({ update: { latest: { version: '1.3.22', url: page('1.3.22') } } }) })
    await settle()
    assert.equal(f.timers.length, 0, kind)
    assert.deepEqual(f.asked, [], kind)
    assert.equal(await view(worker), null, kind)
    assert.ok(worker.logs.some((line) => line.startsWith(`update check off: installed as ${kind}`)), kind)
    await worker.deactivate()
    worker = undefined
  }
  // Orca's list cannot say which copy this is (or does not answer yet): asked twice more, ten
  // minutes apart, then nothing.
  const f = fakeUpdates(null)
  worker = await mountWorker(main, { host: host() })
  await settle()
  assert.deepEqual(f.timers.map((t) => t.ms), [10 * 60_000])
  await fire(f)
  await fire(f)
  assert.equal(f.timers.length, 2)
  assert.deepEqual(f.asked, [])
  assert.ok(worker.logs.includes('update check off: Orca does not say which installed copy runs here'))
  // It answers on the second try: checks as usual.
  await worker.deactivate()
  const g = fakeUpdates(null)
  worker = await mountWorker(main, { host: host() })
  await settle()
  g.install = git
  await fire(g)
  assert.equal(g.timers.at(-1)?.ms, START_DELAY_MS)
})

test("GitHub's rate limit or no network: quiet, the last release stays, and the next try comes later", async () => {
  const f = fakeUpdates(git)
  f.answers.push({ kind: 'limited', retryAfterMs: null }, { kind: 'error', message: 'fetch failed' }, releaseAnswer('1.3.22'))
  worker = await mountWorker(main, { host: host() })
  await settle()
  await fire(f)
  assert.equal(notices(worker).length, 0)
  assert.equal(await view(worker), null)
  assert.ok(worker.logs.some((line) => /^update check: GitHub's rate limit; next in (6\d|7\d) min$/.test(line)))
  let next = f.timers.find((t) => !t.fired && !t.cancelled)!
  assert.ok(next.ms >= H - 1000 && next.ms < 1.2 * H)
  await fire(f)
  assert.ok(worker.logs.some((line) => line.startsWith('update check: no answer (fetch failed)')))
  assert.equal(notices(worker).length, 0)
  next = f.timers.find((t) => !t.fired && !t.cancelled)!
  assert.ok(next.ms < 1.2 * H)
  await fire(f)
  assert.equal(notices(worker).length, 1, 'the release once GitHub answers')
  // Nothing the person sees went wrong on the way.
  const snapshot = (await worker.request('usage.get')) as Snapshot
  assert.equal(snapshot.error, null)
})

test("don't remind me: hides the line for that version and keeps it hidden after a restart", async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.3.22'))
  worker = await mountWorker(main, { host: host() })
  await settle()
  await fire(f)
  const snapshot = (await worker.request('update.dismiss', { version: '1.3.22' })) as Snapshot
  assert.equal(snapshot.update, null)
  assert.equal(stored(worker).dismissed, '1.3.22')
  // An old version name is not taken.
  await worker.request('update.dismiss', { version: '1.0.0' })
  assert.equal(stored(worker).dismissed, '1.3.22')
  const kept = stored(worker)
  await worker.deactivate()
  fakeUpdates(git)
  worker = await mountWorker(main, { host: host({ update: kept as never }) })
  await settle()
  assert.equal(await view(worker), null)
})

test('Update: kept as pending first, then `orca plugin update` without --approve; Orca stopping the worker is no failure', async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.3.22'))
  let finish: (run: CliRun) => void = () => {}
  f.run = new Promise<CliRun>((resolve) => {
    finish = resolve
  })
  worker = await mountWorker(main, { host: host() })
  await settle()
  await fire(f)
  const snapshot = (await worker.request('update.run')) as Snapshot
  assert.equal(snapshot.update?.state, 'updating', 'answered at once')
  assert.deepEqual(f.updated, [KEY])
  const pending = stored(worker).pending!
  assert.deepEqual({ from: pending.from, to: pending.to, fromHash: pending.fromHash }, { from: '1.3.21', to: '1.3.22', fromHash: HASH_A })
  // Pressed again while it runs: nothing more.
  await worker.request('update.run')
  assert.deepEqual(f.updated, [KEY])
  // Orca replaces the plugin: this worker is stopped, then the CLI's end comes in.
  const w = worker
  await w.deactivate()
  worker = undefined
  finish({ exitCode: null, signal: 'SIGTERM', timedOut: false, stdout: '', stderr: '' })
  await settle()
  assert.deepEqual(w.host.data().storage.update && (w.host.data().storage.update as UpdateState).pending, pending, 'the record waits for the new version')
  assert.equal((w.host.data().storage.update as UpdateState).result, null, 'no failure recorded')
  assert.ok(!w.logs.some((line) => /update to 1\.3\.22: (failed|unchanged)/.test(line)))
})

test('the new version starts with the record: one notification that it is done, and no line', async () => {
  const at = Date.now() - 20_000
  const f = fakeUpdates({ ...git, version: '1.3.22', contentHash: HASH_B })
  worker = await mountWorker(main, {
    host: host({ update: { latest: { version: '1.3.22', url: page('1.3.22') }, notified: '1.3.22', pending: { from: '1.3.21', to: '1.3.22', at, fromHash: HASH_A } } })
  })
  await settle()
  assert.deepEqual(notices(worker), [{ title: 'Claude Balancer 已更新到 1.3.22', body: '设置和自动换号都照旧。' }])
  assert.equal(stored(worker).pending, null)
  assert.equal(await view(worker), null)
  assert.ok(worker.logs.includes('update: now running 1.3.22 (updated from 1.3.21)'))
  // A later restart says nothing more.
  await worker.deactivate()
  fakeUpdates({ ...git, version: '1.3.22', contentHash: HASH_B })
  worker = await mountWorker(main, { host: host({ update: stored(worker) as never }) })
  await settle()
  assert.equal(notices(worker).length, 0)
  void f
})

test('the record says 1.3.21 to 1.3.22 but Orca installed a newer 1.3.23: it says updated to 1.3.23, the version that runs', async () => {
  // A release came out between the check and the press, and Orca updates to the latest tag.
  const at = Date.now() - 20_000
  fakeUpdates({ ...git, version: '1.3.23', contentHash: HASH_B })
  worker = await mountWorker(main, {
    host: host({ update: { latest: { version: '1.3.22', url: page('1.3.22') }, notified: '1.3.22', pending: { from: '1.3.21', to: '1.3.22', at, fromHash: HASH_A } } })
  })
  await settle()
  assert.deepEqual(notices(worker), [{ title: 'Claude Balancer 已更新到 1.3.23', body: '设置和自动换号都照旧。' }])
  assert.ok(!notices(worker).some((n) => n.title.includes('1.3.22')), 'not the version the record named')
  assert.equal(stored(worker).pending, null)
  assert.equal(stored(worker).result, null)
  assert.equal(await view(worker), null, 'nothing newer than what runs: no line')
  assert.ok(worker.logs.includes('update: now running 1.3.23 (updated from 1.3.21)'))
})

test('a restart of the old version while its update may still run: updating, then lost after ten minutes', async () => {
  const f = fakeUpdates(git)
  worker = await mountWorker(main, {
    host: host({ update: { latest: { version: '1.3.22', url: page('1.3.22') }, pending: { from: '1.3.21', to: '1.3.22', at: Date.now() - 60_000, fromHash: HASH_A } } })
  })
  await settle()
  assert.equal((await view(worker))?.state, 'updating')
  const wait = f.timers.find((t) => t.ms > 8 * 60_000 && t.ms <= 9 * 60_000)
  assert.ok(wait, 'the rest of the ten minutes')
  await fire(f)
  const v = await view(worker)
  assert.equal(v?.state, 'failed')
  assert.equal(v?.code, 'lost')
  assert.equal(stored(worker).pending, null)
})

test('approval_required: no --approve, the panel shows what it asks and the command; Try again is not offered', async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.4.0'))
  const data = {
    approvalFingerprint: 'ap1-0123456789abcdef0123456789abcdef',
    command: `orca plugin update ${KEY} --json --approve ap1-0123456789abcdef0123456789abcdef`,
    update: { fromVersion: '1.3.21', growth: { capabilities: ['agent:launch'], execution: null, contributions: [] }, repositoryMoved: null }
  }
  f.run = Promise.resolve({ exitCode: 3, signal: null, timedOut: false, stdout: JSON.stringify({ ok: false, error: { code: 'approval_required', message: 'needs approval', data } }), stderr: '' })
  worker = await mountWorker(main, { host: host() })
  await settle()
  await fire(f)
  await worker.request('update.run')
  await settle()
  assert.deepEqual(f.updated, [KEY], 'once, and the fake saw no --approve: the key alone')
  const v = await view(worker)
  assert.equal(v?.state, 'approval')
  assert.equal(v?.command, `orca plugin update ${KEY} --approve ap1-0123456789abcdef0123456789abcdef`)
  assert.equal(stored(worker).pending, null)
  assert.ok(worker.logs.includes('update to 1.4.0: approval'))
})

test('a failed update shows why and can be tried again; the same version again says to reinstall', async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.3.22'))
  f.run = Promise.resolve({ exitCode: 1, signal: null, timedOut: false, stdout: JSON.stringify({ ok: false, error: { code: 'git_auth_failed', message: 'git could not read it' } }), stderr: '' })
  worker = await mountWorker(main, { host: host() })
  await settle()
  await fire(f)
  await worker.request('update.run')
  await settle()
  let v = await view(worker)
  assert.equal(v?.state, 'failed')
  assert.equal(v?.code, 'git_auth_failed')
  // Try again: this time Orca has nothing newer for this install.
  f.run = Promise.resolve({ exitCode: 0, signal: null, timedOut: false, stdout: JSON.stringify({ ok: true, result: { status: 'pinned', reason: 'It is pinned to commit d877f4f3aa20.', pluginKey: KEY, version: '1.3.21' } }), stderr: '' })
  await worker.request('update.run')
  await settle()
  v = await view(worker)
  assert.equal(v?.state, 'unchanged')
  assert.equal(v?.message, 'It is pinned to commit d877f4f3aa20.')
  assert.deepEqual(f.updated, [KEY, KEY])
})

test('an update that installs while this worker still runs keeps the record for the new version', async () => {
  const f = fakeUpdates(git)
  f.answers.push(releaseAnswer('1.3.22'))
  f.run = Promise.resolve(updatedRun('1.3.22'))
  worker = await mountWorker(main, { host: host() })
  await settle()
  await fire(f)
  await worker.request('update.run')
  await settle()
  assert.equal(stored(worker).pending?.to, '1.3.22')
  assert.equal((await view(worker))?.state, 'updating')
  assert.equal(notices(worker).length, 1, 'only the release notice; "updated" comes from the new version')
})
