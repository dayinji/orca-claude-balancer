// New releases and Update (update.ts): versions, which copy runs here, when to ask GitHub, what an
// `orca plugin update` answer means, and what the panel says. No network and no CLI.
import { assert, test } from 'orca/testing'
import { setLang } from './i18n'
import {
  afterCheck,
  afterOutcome,
  approveCommand,
  CHECK_EVERY_MS,
  CHECK_JITTER_MS,
  compareVersions,
  EMPTY_UPDATE,
  failureWords,
  firstCheckAt,
  FRESH_MS,
  githubRepo,
  githubRetryMs,
  growthWords,
  installOf,
  newer,
  offersUpdates,
  outcomeOf,
  parseVersion,
  pendingOnStart,
  PENDING_GRACE_MS,
  releaseOf,
  RETRY_MS,
  shouldNotify,
  START_DELAY_MS,
  storedUpdate,
  updateView,
  type CliRun,
  type Install,
  type UpdateState
} from './update'
import { renderPanel, updateLine } from './view'

setLang('zh')

const MIN = 60_000
const H = 60 * MIN
const NOW = 1_800_000_000_000
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const REPO = 'dayinji/orca-claude-balancer'

const git: Install = { pluginKey: 'dayinji.claude-balancer', version: '1.3.21', kind: 'git', repo: REPO, contentHash: HASH_A }
const release = (version: string) => ({ version, url: `https://github.com/${REPO}/releases/tag/v${version}` })
const state = (extra: Partial<UpdateState> = {}): UpdateState => ({ ...EMPTY_UPDATE, ...extra })
const ok = (result: unknown): CliRun => ({ exitCode: 0, signal: null, timedOut: false, stdout: JSON.stringify({ ok: true, result }, null, 2), stderr: '' })
const fail = (error: unknown, exitCode = 1): CliRun => ({ exitCode, signal: null, timedOut: false, stdout: JSON.stringify({ ok: false, error }, null, 2), stderr: '' })

test('versions compare by number, with or without v; anything else is no version', () => {
  assert.deepEqual(parseVersion('v1.3.22'), [1, 3, 22])
  assert.deepEqual(parseVersion('1.3.22'), [1, 3, 22])
  assert.equal(parseVersion('1.3.22-beta.1'), null)
  assert.equal(parseVersion('latest'), null)
  assert.equal(parseVersion(undefined), null)
  assert.ok(compareVersions('1.3.22', '1.3.21') > 0)
  assert.ok(compareVersions('1.3.9', '1.3.10') < 0, '9 < 10, not by text')
  assert.ok(compareVersions('2.0.0', '1.99.99') > 0)
  assert.equal(compareVersions('v1.3.21', '1.3.21'), 0)
  assert.equal(compareVersions('nightly', '1.3.21'), 0, 'not a version: never newer')
})

test('the release GitHub calls latest: drafts, pre-releases and odd tags are not new versions', () => {
  assert.deepEqual(releaseOf({ tag_name: 'v1.3.22', html_url: `https://github.com/${REPO}/releases/tag/v1.3.22`, draft: false, prerelease: false }, REPO), release('1.3.22'))
  assert.equal(releaseOf({ tag_name: 'v1.3.22', draft: true }, REPO), null)
  assert.equal(releaseOf({ tag_name: 'v1.3.22', prerelease: true }, REPO), null)
  assert.equal(releaseOf({ tag_name: 'v1.4.0-rc.1' }, REPO), null)
  assert.equal(releaseOf(null, REPO), null)
  // A page elsewhere is not trusted as the link: the tag's own page is used.
  assert.deepEqual(releaseOf({ tag_name: 'v1.3.22', html_url: 'https://example.com/x' }, REPO), release('1.3.22'))
})

test('GitHub repositories from https and ssh links; nothing else', () => {
  assert.equal(githubRepo('https://github.com/dayinji/orca-claude-balancer'), REPO)
  assert.equal(githubRepo('https://github.com/dayinji/orca-claude-balancer.git'), REPO)
  assert.equal(githubRepo('git@github.com:dayinji/orca-claude-balancer.git'), REPO)
  assert.equal(githubRepo('ssh://git@github.com/dayinji/orca-claude-balancer'), REPO)
  assert.equal(githubRepo('https://gitlab.com/dayinji/orca-claude-balancer'), null)
  assert.equal(githubRepo('https://github.com/dayinji/orca-claude-balancer/releases'), null)
  assert.equal(githubRepo(null), null)
})

test('which copy runs here: the install whose folder holds this file, else the only one with this id', () => {
  const listed = [
    { pluginKey: 'stablyai.theme', version: '1.0.0', isDev: false, source: { kind: 'bundled', contentHash: 'c'.repeat(64) } },
    { pluginKey: 'dayinji.claude-balancer', version: '1.3.21', isDev: false, source: { kind: 'git', url: 'https://github.com/dayinji/orca-claude-balancer', contentHash: HASH_A } },
    { pluginKey: 'local.claude-balancer', version: '1.3.22', isDev: true, source: null }
  ]
  const installed = `/Users/x/Library/Application Support/orca/plugins/dayinji.claude-balancer/${HASH_A}/src/update-io.ts`
  assert.deepEqual(installOf(listed, { path: installed, id: 'claude-balancer' }), git)
  // A development copy next to the installed one: it cannot tell, so it offers nothing.
  assert.equal(installOf(listed, { path: '/Users/x/code/orca-claude-balancer/src/update-io.ts', id: 'claude-balancer' }), null)
  // Only the development copy: it is one, and offers nothing.
  const dev = installOf([listed[2]], { path: '/Users/x/code/orca-claude-balancer/src/update-io.ts', id: 'claude-balancer' })
  assert.equal(dev?.kind, 'dev')
  assert.equal(offersUpdates(dev), false)
  // Orca's folder layout changed: the only install with this id is still found.
  assert.equal(installOf(listed.slice(0, 2), { path: '/elsewhere/src/update-io.ts', id: 'claude-balancer' })?.pluginKey, 'dayinji.claude-balancer')
  assert.equal(installOf('nope', { path: installed, id: 'claude-balancer' }), null)
})

test('only a copy installed from a GitHub link is told about releases', () => {
  assert.equal(offersUpdates(git), true)
  assert.equal(offersUpdates({ ...git, kind: 'marketplace', repo: null }), false, 'Orca updates it by itself')
  assert.equal(offersUpdates({ ...git, kind: 'local-path', repo: null }), false)
  assert.equal(offersUpdates({ ...git, kind: 'bundled', repo: null }), false)
  assert.equal(offersUpdates({ ...git, kind: 'dev', repo: null }), false)
  assert.equal(offersUpdates({ ...git, repo: null }), false, 'a Git link elsewhere than GitHub')
  assert.equal(offersUpdates(null), false)
})

test('when to ask: soon after a start, but not again within an hour of the last try', () => {
  assert.equal(firstCheckAt(state(), NOW), NOW + START_DELAY_MS)
  assert.equal(firstCheckAt(state({ checkedAt: NOW - FRESH_MS, nextAt: NOW + H }), NOW), NOW + START_DELAY_MS, 'an hour ago: ask now')
  assert.equal(firstCheckAt(state({ checkedAt: NOW - 10 * MIN, nextAt: NOW + 5 * H }), NOW), NOW + 5 * H)
  assert.equal(firstCheckAt(state({ checkedAt: NOW - 10 * MIN, nextAt: NOW - MIN }), NOW), NOW + START_DELAY_MS, 'never before the start delay')
})

test('after a check: every six hours plus a little; a rate limit or no network waits an hour or as asked', () => {
  const found = afterCheck(state(), { kind: 'release', release: release('1.3.22'), etag: 'W/"x"' }, NOW, 0.5)
  assert.deepEqual(found.latest, release('1.3.22'))
  assert.equal(found.etag, 'W/"x"')
  assert.equal(found.checkedAt, NOW)
  assert.equal(found.nextAt, NOW + CHECK_EVERY_MS + CHECK_JITTER_MS / 2)
  // 304: the same release, the same ETag.
  const same = afterCheck(found, { kind: 'not-modified' }, NOW + 6 * H, 0)
  assert.deepEqual(same.latest, release('1.3.22'))
  assert.equal(same.etag, 'W/"x"')
  // 403/429 without a hint, or no answer: an hour. A longer Retry-After wins, up to six hours.
  const limited = afterCheck(found, { kind: 'limited', retryAfterMs: null }, NOW, 0)
  assert.equal(limited.nextAt, NOW + RETRY_MS)
  assert.deepEqual(limited.latest, release('1.3.22'), 'what was found stays')
  assert.equal(afterCheck(found, { kind: 'limited', retryAfterMs: 3 * H }, NOW, 0).nextAt, NOW + 3 * H)
  assert.equal(afterCheck(found, { kind: 'limited', retryAfterMs: 30 * H }, NOW, 0).nextAt, NOW + CHECK_EVERY_MS)
  assert.equal(afterCheck(found, { kind: 'error', message: 'fetch failed' }, NOW, 0).nextAt, NOW + RETRY_MS)
  // Nothing released (404) forgets an old one.
  assert.equal(afterCheck(found, { kind: 'none' }, NOW, 0).latest, null)
  // GitHub's wait hints.
  assert.equal(githubRetryMs('120', null, NOW), 120_000)
  assert.equal(githubRetryMs(null, String(NOW / 1000 + 900), NOW), 900_000)
  assert.equal(githubRetryMs(null, null, NOW), null)
})

test('one notification per version; none for a dismissed one, an older one, or while updating', () => {
  const s = state({ latest: release('1.3.22') })
  assert.equal(shouldNotify(s, '1.3.21'), true)
  assert.equal(shouldNotify({ ...s, notified: '1.3.22' }, '1.3.21'), false, 'already told')
  assert.equal(shouldNotify({ ...s, notified: '1.3.22', latest: release('1.3.23') }, '1.3.21'), true, 'a newer one is told again')
  assert.equal(shouldNotify({ ...s, dismissed: '1.3.22' }, '1.3.21'), false)
  assert.equal(shouldNotify(s, '1.3.22'), false, 'already running it')
  assert.equal(shouldNotify({ ...s, pending: { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: null } }, '1.3.21'), false)
})

test("don't remind me: the panel says nothing about that version, and again about the next", () => {
  const s = state({ latest: release('1.3.22'), dismissed: '1.3.22' })
  assert.equal(newer(s, '1.3.21'), null)
  assert.equal(updateView(s, git, NOW), null)
  assert.equal(updateView({ ...s, latest: release('1.3.23') }, git, NOW)?.version, '1.3.23')
})

test('an update that installs the new version: Orca replaces the plugin, the pending record stays', () => {
  const run = ok({ status: 'updated', pluginKey: 'dayinji.claude-balancer', version: '1.3.22', previousVersion: '1.3.21', approval: 'kept' })
  assert.deepEqual(outcomeOf(run, git.pluginKey, '1.3.21'), { kind: 'updated', version: '1.3.22' })
  const pending = { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: HASH_A }
  assert.deepEqual(afterOutcome(state({ pending }), { kind: 'updated', version: '1.3.22' }, NOW).pending, pending)
})

test('up to date, pinned, or the same version again: unchanged, with Orca reason', () => {
  assert.deepEqual(outcomeOf(ok({ status: 'up-to-date', reason: 'v1.3.21 is installed.', pluginKey: 'k', version: '1.3.21' }), 'k', '1.3.21'), {
    kind: 'unchanged',
    reason: 'v1.3.21 is installed.'
  })
  assert.equal(outcomeOf(ok({ status: 'pinned', reason: 'It is pinned to commit d877f4f3aa20.' }), 'k', '1.3.21').kind, 'unchanged')
  assert.deepEqual(outcomeOf(ok({ status: 'updated', version: '1.3.21' }), 'k', '1.3.21'), { kind: 'unchanged', reason: 'Orca installed 1.3.21 again.' })
  const after = afterOutcome(state({ latest: release('1.3.22'), pending: { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: null } }), { kind: 'unchanged', reason: 'r' }, NOW)
  assert.equal(after.pending, null)
  const view = updateView(after, git, NOW)!
  assert.equal(view.state, 'unchanged')
  const html = updateLine(view)
  assert.match(html, /更新后还是 1\.3\.21/)
  assert.match(html, /用插件的链接重新装一次/)
  assert.match(html, /data-copy="orca plugin install https:\/\/github\.com\/dayinji\/orca-claude-balancer"/)
})

test('approval_required: what more it asks, and the approve command for the person; never run by the plugin', () => {
  const data = {
    pluginKey: 'dayinji.claude-balancer',
    version: '1.4.0',
    approvalFingerprint: 'ap1-0123456789abcdef0123456789abcdef',
    command: 'orca plugin update dayinji.claude-balancer --json --approve ap1-0123456789abcdef0123456789abcdef',
    grants: { capabilities: [{ kind: 'agent:launch', description: 'Start and resume agents in your workspaces, local and SSH' }] },
    update: { fromVersion: '1.3.21', growth: { capabilities: ['agent:launch'], execution: null, contributions: ['commands'] }, repositoryMoved: null }
  }
  const outcome = outcomeOf(fail({ code: 'approval_required', message: 'dayinji.claude-balancer 1.4.0 needs approval before it can run.', data }, 3), 'dayinji.claude-balancer', '1.3.21')
  assert.equal(outcome.kind, 'approval')
  if (outcome.kind !== 'approval') return
  assert.equal(outcome.command, 'orca plugin update dayinji.claude-balancer --approve ap1-0123456789abcdef0123456789abcdef', 'for a terminal: no --json')
  assert.deepEqual(outcome.growth.capabilities, [{ kind: 'agent:launch', description: 'Start and resume agents in your workspaces, local and SSH' }])
  assert.deepEqual(growthWords(outcome.growth), ['agent:launch (Start and resume agents in your workspaces, local and SSH)', '新的命令'])
  // Without Orca's command line, the fingerprint still makes one.
  assert.equal(approveCommand({ approvalFingerprint: 'ap1-ff' }, 'dayinji.claude-balancer'), 'orca plugin update dayinji.claude-balancer --approve ap1-ff')
  assert.equal(approveCommand({ approvalFingerprint: 'ap1-ff; rm -rf ~' }, 'k'), null, 'nothing odd is put in a command')
  const s = afterOutcome(state({ latest: { version: '1.4.0', url: 'https://github.com/x/y/releases/tag/v1.4.0' }, pending: { from: '1.3.21', to: '1.4.0', at: NOW, fromHash: null } }), outcome, NOW)
  const html = updateLine(updateView(s, git, NOW))
  assert.match(html, /1\.4\.0 要多一些权限/)
  assert.match(html, /<li>agent:launch \(Start and resume agents/)
  assert.match(html, /插件不会替你批准/)
  assert.match(html, /data-action="copy" data-copy="orca plugin update dayinji\.claude-balancer --approve ap1-0123456789abcdef0123456789abcdef"/)
  assert.match(html, /这个版本不再提醒/)
})

test('other failures: the reason in plain words and Orca message, and Try again', () => {
  const outcome = outcomeOf(fail({ code: 'git_auth_failed', message: 'git could not read https://github.com/dayinji/orca-claude-balancer\nSign Git in on this host.' }), 'k', '1.3.21')
  assert.deepEqual(outcome, { kind: 'failed', code: 'git_auth_failed', message: 'git could not read https://github.com/dayinji/orca-claude-balancer' })
  assert.deepEqual(outcomeOf({ exitCode: null, signal: null, timedOut: false, stdout: '', stderr: 'spawn orca ENOENT' }, 'k', '1.3.21'), { kind: 'failed', code: 'cli', message: 'spawn orca ENOENT' })
  assert.equal(outcomeOf({ exitCode: null, signal: 'SIGTERM', timedOut: true, stdout: '', stderr: '' }, 'k', '1.3.21').kind, 'failed')
  const s = afterOutcome(state({ latest: release('1.3.22'), pending: { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: null } }), outcome, NOW)
  assert.equal(s.pending, null)
  const html = updateLine(updateView(s, git, NOW))
  assert.match(html, /没能更新到 1\.3\.22/)
  assert.match(html, /Orca 读不到 GitHub 上的仓库/)
  assert.match(html, /git could not read/)
  assert.match(html, /data-action="update-run">重试/)
  assert.equal(failureWords('something_new'), 'Orca 没能完成更新。')
})

test('the worker being stopped mid-update is not a failure: the CLI was ended, nothing is recorded', () => {
  const pending = { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: HASH_A }
  const outcome = outcomeOf({ exitCode: null, signal: 'SIGTERM', timedOut: false, stdout: '', stderr: '' }, 'k', '1.3.21')
  assert.deepEqual(outcome, { kind: 'interrupted' })
  const s = afterOutcome(state({ latest: release('1.3.22'), pending }), outcome, NOW)
  assert.deepEqual(s.pending, pending)
  assert.equal(s.result, null)
  assert.equal(updateView(s, git, NOW + MIN)?.state, 'updating')
})

test('a start with an update pending: a new version is done, the same files wait, then count as lost', () => {
  const pending = { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: HASH_A }
  assert.equal(pendingOnStart(pending, { ...git, version: '1.3.22', contentHash: HASH_B }, NOW + MIN), 'updated')
  assert.equal(pendingOnStart(pending, { ...git, version: '1.3.23', contentHash: HASH_B }, NOW + MIN), 'updated', 'newer than the record named')
  assert.equal(pendingOnStart(pending, { ...git, contentHash: HASH_B }, NOW + MIN), 'unchanged', 'other files, same version')
  assert.equal(pendingOnStart(pending, git, NOW + MIN), 'waiting')
  assert.equal(pendingOnStart(pending, git, NOW + PENDING_GRACE_MS), 'lost')
})

test('what is stored is read back; anything odd is left out', () => {
  const s: UpdateState = {
    checkedAt: NOW,
    nextAt: NOW + H,
    etag: 'W/"x"',
    latest: release('1.3.22'),
    notified: '1.3.22',
    dismissed: null,
    pending: { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: HASH_A },
    result: { kind: 'failed', version: '1.3.22', code: 'git_auth_failed', message: 'm', at: NOW }
  }
  assert.deepEqual(storedUpdate(JSON.parse(JSON.stringify(s))), s)
  assert.deepEqual(storedUpdate(null), EMPTY_UPDATE)
  assert.deepEqual(storedUpdate({ latest: { version: 'x', url: 'u' }, pending: { from: 1 }, result: { kind: 'odd', version: '1', at: 1 } }), EMPTY_UPDATE)
})

test('the panel line: new version with Update, release notes and dismiss, on top of the panel; English too', () => {
  const s = state({ latest: release('1.3.22') })
  const view = updateView(s, git, NOW)!
  assert.deepEqual(
    { state: view.state, version: view.version, current: view.current, url: view.url },
    { state: 'available', version: '1.3.22', current: '1.3.21', url: release('1.3.22').url }
  )
  let html = updateLine(view)
  assert.match(html, /有新版本 1\.3\.22/)
  assert.match(html, /当前 1\.3\.21/)
  assert.match(html, /<button class="btn pri" data-action="update-run">更新<\/button>/)
  assert.match(html, /data-action="update-notes" data-url="https:\/\/github\.com\/dayinji\/orca-claude-balancer\/releases\/tag\/v1\.3\.22">更新说明/)
  assert.match(html, /data-action="update-dismiss" data-version="1\.3\.22">这个版本不再提醒/)
  // It sits right under the header, before everything else.
  const panel = renderPanel(
    { rows: [], currentId: null, currentIsSystem: false, refreshedAt: null, refreshing: false, lastDecision: null, error: null, update: view },
    { busy: false, message: null },
    NOW
  )
  assert.ok(panel.indexOf('class="upd"') > panel.indexOf('</header>'))
  assert.ok(panel.indexOf('class="upd"') < panel.indexOf('class="empty"'))
  // Updating: says so, nothing to press.
  html = updateLine(updateView({ ...s, pending: { from: '1.3.21', to: '1.3.22', at: NOW, fromHash: null } }, git, NOW + MIN))
  assert.match(html, /正在更新到 1\.3\.22…/)
  assert.ok(!html.includes('data-action="update-run"'))
  setLang('en')
  try {
    html = updateLine(view)
    assert.match(html, /New version 1\.3\.22/)
    assert.match(html, /you have 1\.3\.21/)
    assert.match(html, />Update<\/button>/)
    assert.match(html, /Release notes/)
    assert.match(html, />Don't remind me about this version</)
  } finally {
    setLang('zh')
  }
  // Nothing newer, or not a GitHub install: no line.
  assert.equal(updateView(state({ latest: release('1.3.21') }), git, NOW), null)
  assert.equal(updateView(s, { ...git, kind: 'marketplace', repo: null }, NOW), null)
  assert.equal(updateLine(null), '')
})
