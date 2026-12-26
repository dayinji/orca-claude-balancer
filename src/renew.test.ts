import { assert, test } from 'orca/testing'
import {
  CLAUDE_RENEWS_WITHIN_MS,
  claudeCandidates,
  claudeEnv,
  compareVersions,
  failureReason,
  makeRenewer,
  needsRenewal,
  networkDown,
  saysNetworkDown,
  type Probe,
  optionalFlags,
  parseVersion,
  refusedOption,
  RENEW_BEFORE_MS,
  renewArgs,
  type Expiry,
  type RenewDeps,
  type RenewRecord
} from './renew'

const t0 = Date.parse('2026-12-02T00:00:00Z')
const hour = 3600_000
const day = 24 * hour
const lapsed: Expiry = { expiresAt: t0 - hour, signInExpiresAt: t0 + 20 * day }
const fresh: Expiry = { expiresAt: t0 + 8 * hour, signInExpiresAt: t0 + 20 * day }

const NEW = '/home/u/.local/bin/claude'
const OLD = '/opt/homebrew/bin/claude'

type Call = { file: string; args: string[]; env?: Record<string, string | undefined>; cwd?: string }

/** A machine with two Claude Code installs and one account, "Account A", at /acct/a. */
function machine(options: {
  expiry?: Expiry | null
  /** What a renewal run does: return stdout, throw an ExecFailure, or set `m.expiry`. */
  onRun?: (call: Call, m: ReturnType<typeof machine>) => string
  versions?: Record<string, string>
  live?: boolean
  env?: Record<string, string | undefined>
  /** What the unauthenticated request to the API comes to; the network is up without it. */
  probe?: (m: any) => Probe
}) {
  const m = {
    expiry: options.expiry === undefined ? lapsed : options.expiry,
    now: t0,
    logs: [] as string[],
    probes: 0,
    records: [] as RenewRecord[],
    runs: [] as Call[],
    versionChecks: [] as string[],
    renewer: null as unknown as ReturnType<typeof makeRenewer>
  }
  const versions = options.versions ?? { [NEW]: '2.1.333 (Claude Code)', [OLD]: '2.1.193 (Claude Code)' }
  const deps: RenewDeps = {
    async exec(file, args, opts) {
      if (args[0] === '--version') {
        m.versionChecks.push(file)
        if (!(file in versions)) throw { code: 'ENOENT' }
        return versions[file]
      }
      const call = { file, args, env: opts.env, cwd: opts.cwd }
      m.runs.push(call)
      return options.onRun ? options.onRun(call, m) : ''
    },
    expiry: async () => m.expiry,
    hasLiveSession: async () => options.live ?? false,
    workDir: async () => '/tmp/clean',
    env: () => options.env ?? { HOME: '/home/u', PATH: '/usr/bin:/bin' },
    log: (line) => m.logs.push(line),
    ...(options.probe ? { probe: async () => (m.probes++, options.probe!(m)) } : {}),
    record: (entry) => m.records.push(entry),
    now: () => m.now
  }
  m.renewer = makeRenewer(deps)
  return m
}

const renewed = (_call: Call, m: ReturnType<typeof machine>): string => {
  m.expiry = fresh
  return '{"result":"Current session: 0% used"}'
}

test('renews an access token that has lapsed or is about to', () => {
  assert.equal(needsRenewal({ expiresAt: t0 - 1, signInExpiresAt: t0 + 20 * day }, t0), true)
  assert.equal(needsRenewal({ expiresAt: t0 + 3 * 60_000, signInExpiresAt: t0 + 20 * day }, t0), true)
  assert.equal(needsRenewal({ expiresAt: t0 + 5 * 60_000, signInExpiresAt: t0 + 20 * day }, t0), false)
  assert.equal(needsRenewal({ expiresAt: t0 + hour, signInExpiresAt: t0 + 20 * day }, t0), false)
  assert.equal(needsRenewal({ expiresAt: t0 + 3 * 60_000, signInExpiresAt: t0 + 20 * day }, t0, 0), false)
})

test('does not try to renew once the sign-in itself has lapsed, or without an expiry', () => {
  assert.equal(needsRenewal({ expiresAt: t0 - 1, signInExpiresAt: t0 - 1 }, t0), false)
  assert.equal(needsRenewal({ expiresAt: null, signInExpiresAt: null }, t0), false)
  assert.equal(needsRenewal({ expiresAt: t0 - 1, signInExpiresAt: null }, t0), true)
})

test('reads and orders Claude Code versions', () => {
  assert.deepEqual(parseVersion('2.1.333 (Claude Code)'), [2, 1, 333])
  assert.equal(parseVersion('command not found'), null)
  assert.ok(compareVersions([2, 1, 333], [2, 1, 193]) > 0)
  assert.ok(compareVersions([2, 2, 0], [2, 1, 999]) > 0)
  assert.equal(compareVersions([2, 1, 5], [2, 1, 5]), 0)
})

test('looks for Claude Code in the usual places and on PATH, as full paths', () => {
  const found = claudeCandidates({ HOME: '/home/u', PATH: '/usr/bin:relative:/opt/homebrew/bin/:' })
  assert.deepEqual(found, ['/home/u/.local/bin/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude'])
})

test('on Windows, looks for claude.exe: the native install, the copies Orca runs, then PATH', () => {
  const found = claudeCandidates(
    { USERPROFILE: 'C:\\Users\\u', PATH: 'C:\\Windows\\system32;relative;D:\\tools\\;;C:\\Users\\u\\.local\\bin' },
    'win32',
    ['C:\\o\\agent-runtimes\\claude\\2.1.340\\claude.exe']
  )
  assert.deepEqual(found, [
    'C:\\Users\\u\\.local\\bin\\claude.exe',
    'C:\\o\\agent-runtimes\\claude\\2.1.340\\claude.exe',
    'C:\\Windows\\system32\\claude.exe',
    'D:\\tools\\claude.exe'
  ])
})

test('the /usage run calls no model and leaves the user setup out', () => {
  const args = renewArgs('usage')
  assert.deepEqual(args.slice(0, 2), ['-p', '/usage'])
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag), flag)
  assert.equal(args[args.indexOf('--tools') + 1], '')
  assert.ok(!args.includes('--model'))
})

test('the fallback is one short call to the cheapest model, without tools or a transcript', () => {
  const args = renewArgs('model')
  assert.equal(args[args.indexOf('--model') + 1], 'haiku')
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) {
    assert.ok(args.includes(flag), flag)
  }
  assert.equal(args[args.indexOf('--tools') + 1], '')
})

test('Claude Code gets the account config dir and no other way to sign in', () => {
  const env = claudeEnv({ HOME: '/home/u', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'y', CLAUDE_CONFIG_DIR: '/other' }, '/acct/a')
  assert.equal(env.CLAUDE_CONFIG_DIR, '/acct/a')
  assert.equal(env.HOME, '/home/u')
  assert.ok(!('ANTHROPIC_API_KEY' in env))
  assert.ok(!('CLAUDE_CODE_OAUTH_TOKEN' in env))
})

test('a failure names the exit code or cause and the first line, never a token', () => {
  assert.equal(failureReason({ code: 1, stderr: "error: unknown option '--safe-mode'\nmore" }), "exit 1: error: unknown option '--safe-mode'")
  assert.equal(failureReason({ code: 1, stdout: '{"is_error":true,"result":"Not logged in"}' }), 'exit 1: Not logged in')
  assert.equal(failureReason({ killed: true, signal: 'SIGTERM' }), 'timed out after 60s')
  assert.equal(failureReason({ code: 'ENOENT' }), 'ENOENT')
  assert.ok(!failureReason({ code: 1, stderr: 'bad sk-ant-oat01-abc_DEF-123' }).includes('abc_DEF'))
})

test('renews a lapsed idle account with /usage, on the newest Claude Code, in a clean directory', async () => {
  const m = machine({ onRun: renewed })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.length, 1)
  assert.equal(m.runs[0].file, NEW)
  assert.deepEqual(m.runs[0].args, renewArgs('usage'))
  assert.equal(m.runs[0].cwd, '/tmp/clean')
  assert.equal(m.runs[0].env?.CLAUDE_CONFIG_DIR, '/acct/a')
  assert.deepEqual(m.logs, [
    `renew: using ${NEW} (2.1.333)`,
    `renew Account A: ok (/usage, no quota used, valid until ${new Date(fresh.expiresAt!).toISOString()})`
  ])
})

test('picks the newest install even when an older one comes first', async () => {
  const m = machine({ onRun: renewed, versions: { [NEW]: '2.1.193 (Claude Code)', '/usr/local/bin/claude': '2.2.0 (Claude Code)' } })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs[0].file, '/usr/local/bin/claude')
  assert.equal(m.logs[0], 'renew: using /usr/local/bin/claude (2.2.0)')
})

test('CLAUDE_CLI_COMMAND wins when it runs', async () => {
  const custom = '/custom/claude'
  const m = machine({
    onRun: renewed,
    env: { HOME: '/home/u', PATH: '', CLAUDE_CLI_COMMAND: custom },
    versions: { [custom]: '2.1.100 (Claude Code)', [NEW]: '2.1.333 (Claude Code)' }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs[0].file, custom)
})

test('falls back to one minimal model call when /usage leaves the token lapsed', async () => {
  const m = machine({
    onRun: (call, mm) => {
      if (call.args.includes('--model')) mm.expiry = fresh
      return '{"result":"/usage isn\'t available in this environment."}'
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage'), renewArgs('model')])
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: ok \(minimal model call, valid until /)
})

test('a failed renewal logs which Claude Code ran, its version and why, then waits ten minutes', async () => {
  const m = machine({
    onRun: (call) => {
      if (call.args.includes('--model')) throw { code: 1, stderr: 'API Error: 500' }
      return '{"result":"/usage isn\'t available in this environment."}'
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(
    m.logs[m.logs.length - 1],
    `renew Account A: token lapsed and not renewed; retrying in 10 min (${NEW} 2.1.333; ` +
      "/usage: exit 0, token unchanged: /usage isn't available in this environment.; model call: exit 1: API Error: 500)"
  )
  // Within the pause nothing runs.
  m.now += 9 * 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.length, 2)
  // After it, /usage is tried again, but the model call waits out its 7 hours.
  m.now += 2 * 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs.map((r) => r.args.includes('--model')), [false, true, false])
  assert.match(m.logs[m.logs.length - 1], /model call: skipped, one was made in the last 7 h\)$/)
  m.now += 7 * hour
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.filter((r) => r.args.includes('--model')).length, 2)
})

test('says so when no Claude Code is installed', async () => {
  const m = machine({ versions: {} })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.length, 0)
  assert.deepEqual(m.logs, ['renew Account A: no claude command found (set CLAUDE_CLI_COMMAND); retrying in 10 min'])
})

test('leaves an account in use alone until its token has actually lapsed', async () => {
  const soon: Expiry = { expiresAt: t0 + 3 * 60_000, signInExpiresAt: t0 + 20 * day }
  const busy = machine({ expiry: soon, live: true, onRun: renewed })
  await busy.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.equal(busy.runs.length, 0)
  assert.equal(busy.versionChecks.length, 0)

  const idle = machine({ expiry: soon, live: false, onRun: renewed })
  await idle.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.equal(idle.runs.length, 1)

  // A session left open but idle does not renew by itself: once lapsed, step in.
  const open = machine({ expiry: lapsed, live: true, onRun: renewed })
  await open.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(open.runs.length, 1)
})

test('does nothing for a token with hours left, or one renewed while waiting in line', async () => {
  const ok = machine({ expiry: fresh })
  await ok.renewer.renewIfDue('/acct/a', 'Account A', fresh)
  assert.equal(ok.versionChecks.length, 0)

  // The caller saw a lapsed token, but the keychain already holds a fresh one.
  const raced = machine({ expiry: fresh })
  await raced.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(raced.runs.length, 0)
  assert.deepEqual(raced.logs, [])
})

test('renewals run one at a time', async () => {
  let running = 0
  let most = 0
  const m = machine({})
  const expiries = new Map<string, Expiry>([['/acct/a', lapsed], ['/acct/b', lapsed]])
  const renewer = makeRenewer({
    async exec(_file, args, opts) {
      if (args[0] === '--version') return '2.1.333 (Claude Code)'
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running--
      expiries.set(opts.env!.CLAUDE_CONFIG_DIR!, fresh)
      return ''
    },
    expiry: async (home) => expiries.get(home) ?? null,
    hasLiveSession: async () => false,
    workDir: async () => '/tmp/clean',
    env: () => ({ HOME: '/home/u', PATH: '' }),
    log: (line) => m.logs.push(line),
    now: () => t0
  })
  await Promise.all([renewer.renewIfDue('/acct/a', 'Account A', lapsed), renewer.renewIfDue('/acct/b', 'Account B', lapsed)])
  assert.equal(most, 1)
  assert.equal(m.logs.filter((l) => / ok /.test(l)).length, 2)
})

test('renews ahead of time only inside the window in which Claude Code itself renews', () => {
  assert.ok(RENEW_BEFORE_MS < CLAUDE_RENEWS_WITHIN_MS)
  assert.ok(RENEW_BEFORE_MS >= 2 * 60_000)
})

/** Claude Code as 2.1.333 behaves: it renews only within five minutes of the expiry. */
const likeClaudeCode = (_call: Call, m: ReturnType<typeof machine>): string => {
  if (m.expiry!.expiresAt! - m.now <= CLAUDE_RENEWS_WITHIN_MS) m.expiry = { ...m.expiry!, expiresAt: m.now + 8 * hour }
  return '{"result":"Current session: 0% used"}'
}

test('an idle account is renewed ahead of time at the first go, without a model call', async () => {
  const start: Expiry = { expiresAt: t0 + 10 * 60_000, signInExpiresAt: t0 + 20 * day }
  const m = machine({ expiry: start, onRun: likeClaudeCode })
  // One refresh a minute, from ten minutes before the token lapses.
  for (let minute = 0; minute < 12; minute++) {
    await m.renewer.renewIfDue('/acct/a', 'Account A', m.expiry!)
    assert.ok(m.expiry!.expiresAt! > m.now, `usable at minute ${minute}`)
    m.now += 60_000
  }
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage')])
  assert.deepEqual(m.logs.slice(1), [
    `renew Account A: ok (/usage, no quota used, valid until ${new Date(t0 + 6 * 60_000 + 8 * hour).toISOString()})`
  ])
})

test('a token that Claude Code leaves alone ahead of time costs no model call and is not called lapsed', async () => {
  const soon: Expiry = { expiresAt: t0 + 3 * 60_000, signInExpiresAt: t0 + 20 * day }
  // A Claude Code that renews only once the token has lapsed.
  const m = machine({
    expiry: soon,
    onRun: (_call, mm) => {
      if (mm.expiry!.expiresAt! <= mm.now) mm.expiry = fresh
      return '{"result":"Current session: 0% used"}'
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage')])
  assert.equal(
    m.logs[m.logs.length - 1],
    `renew Account A: not renewed ahead of time, token still valid until ${new Date(soon.expiresAt!).toISOString()}; ` +
      `renewing once it lapses (${NEW} 2.1.333; /usage: exit 0, token unchanged: Current session: 0% used)`
  )
  assert.ok(!m.logs.some((l) => l.includes('lapsed and not renewed')))
  // Not tried again while that token is still valid.
  m.now += 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.equal(m.runs.length, 1)
  // The moment it has lapsed, it is renewed, with no ten-minute wait in between.
  m.now = soon.expiresAt! + 1000
  await m.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage'), renewArgs('usage')])
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: ok \(\/usage, no quota used/)
})

test('a run that leaves the same expiry in place does not count as renewed', async () => {
  // Lapsed, and both methods exit 0 without touching the token.
  const m = machine({ expiry: lapsed, onRun: () => '' })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.length, 2)
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: token lapsed and not renewed; retrying in 10 min/)
})

// --- options a newer or older Claude Code does not take ---

const unknown = (flag: string) => ({ code: 1, stderr: `error: unknown option '${flag}'\n` })

test('tells a refused option from any other failure', () => {
  assert.equal(refusedOption(unknown('--safe-mode')), '--safe-mode')
  assert.equal(refusedOption({ code: 1, stderr: "error: unknown option '--no-chrome'\n(Did you mean --chrome?)" }), '--no-chrome')
  assert.equal(refusedOption({ code: 1, stderr: "error: option '--tools <tools...>' argument missing" }), '--tools')
  assert.equal(refusedOption({ code: 1, stderr: 'error: unknown option' }), null)
  assert.equal(refusedOption({ code: 1, stderr: 'error: unknown option -x' }), '')
  assert.equal(refusedOption({ code: 1, stderr: 'API Error: 500 unknown option' }), null)
  assert.equal(refusedOption({ code: 1, stdout: '{"is_error":true,"result":"Not logged in"}' }), null)
  assert.equal(refusedOption({ killed: true, stderr: "error: unknown option '--safe-mode'" }), null)
})

test('the smallest runs keep only the prompt and the output format', () => {
  assert.deepEqual(renewArgs('usage', new Set(optionalFlags('usage'))), ['-p', '/usage', '--output-format', 'json'])
  assert.deepEqual(renewArgs('model', new Set(optionalFlags('model'))), ['-p', 'Reply with: ok', '--output-format', 'json'])
  const args = renewArgs('usage', new Set(['--tools']))
  assert.ok(!args.includes('--tools') && !args.includes(''))
  assert.ok(args.includes('--safe-mode'))
})

test('an option Claude Code no longer takes is left out, logged, and remembered', async () => {
  const gone = new Set(['--safe-mode', '--no-chrome'])
  const m = machine({
    onRun: (call, mm) => {
      const bad = call.args.find((a) => gone.has(a))
      if (bad) throw unknown(bad)
      return renewed(call, mm)
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  // Refused twice, each time over one option; the third run goes through, in the clean directory.
  assert.equal(m.runs.length, 3)
  assert.deepEqual(m.runs[2].args, ['-p', '/usage', '--strict-mcp-config', '--no-session-persistence', '--tools', '', '--output-format', 'json'])
  assert.equal(m.runs[2].cwd, '/tmp/clean')
  assert.deepEqual(m.logs.slice(1), [
    `renew: ${NEW} 2.1.333 refused an option (exit 1: error: unknown option '--safe-mode'); running /usage without --safe-mode`,
    `renew: ${NEW} 2.1.333 refused an option (exit 1: error: unknown option '--no-chrome'); running /usage without --safe-mode --no-chrome`,
    `renew Account A: ok (/usage, no quota used, valid until ${new Date(fresh.expiresAt!).toISOString()})`
  ])
  // The next renewal starts from the arguments that worked.
  m.expiry = lapsed
  m.now += hour
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.length, 4)
  assert.deepEqual(m.runs[3].args, m.runs[2].args)
})

test('a refusal that names none of our options falls back to the smallest run', async () => {
  const m = machine({
    onRun: (call, mm) => {
      if (call.args.length > 4) throw { code: 1, stderr: 'error: unknown option -x' }
      return renewed(call, mm)
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage'), ['-p', '/usage', '--output-format', 'json']])
  assert.match(m.logs[1], /running \/usage without --safe-mode --strict-mcp-config --no-session-persistence --tools --no-chrome$/)
})

test('when even the smallest run is refused it gives up and says why', async () => {
  const m = machine({ onRun: () => { throw unknown('--output-format') } })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  // /usage: full, then smallest; the model call the same.
  assert.equal(m.runs.length, 4)
  assert.match(m.logs[m.logs.length - 1], /token lapsed and not renewed; .*\/usage: exit 1: error: unknown option '--output-format'; model call: exit 1: error: unknown option '--output-format'\)$/)
})

test('a failure that is not about options is not retried with fewer of them', async () => {
  const m = machine({ onRun: () => { throw { code: 1, stderr: 'API Error: 500' } } })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage'), renewArgs('model')])
})

test('the model call drops its own options the same way', async () => {
  const m = machine({
    onRun: (call, mm) => {
      const model = call.args[1] !== '/usage'
      if (!model) return ''
      if (call.args.includes('--system-prompt')) throw unknown('--system-prompt')
      return renewed(call, mm)
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  const last = m.runs[m.runs.length - 1].args
  assert.ok(!last.includes('--system-prompt'))
  assert.equal(last.filter((a) => a === 'Reply with: ok').length, 1)
  assert.equal(last[last.indexOf('--model') + 1], 'haiku')
  assert.match(m.logs[m.logs.length - 2], /running the model call without --system-prompt$/)
})

test('a new Claude Code version is tried with every option again', async () => {
  const versions: Record<string, string> = { [NEW]: '2.1.333 (Claude Code)' }
  const m = machine({
    versions,
    onRun: (call, mm) => {
      if (versions[NEW].startsWith('2.1.333') && call.args.includes('--safe-mode')) throw unknown('--safe-mode')
      return renewed(call, mm)
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  versions[NEW] = '2.1.400 (Claude Code)'
  m.expiry = lapsed
  m.now += hour
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs[m.runs.length - 1].args, renewArgs('usage'))
})

// --- the history ---

test('every outcome is recorded: renewed, left alone ahead of time, failed', async () => {
  const good = machine({ onRun: renewed })
  await good.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(good.records, [
    { at: t0, team: 'Account A', result: 'ok', method: 'usage', claude: `${NEW} 2.1.333`, validUntil: fresh.expiresAt! }
  ])

  const soon: Expiry = { expiresAt: t0 + 3 * 60_000, signInExpiresAt: t0 + 20 * day }
  const early = machine({ expiry: soon, onRun: () => '' })
  await early.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.deepEqual(early.records, [
    { at: t0, team: 'Account A', result: 'not-yet', reason: '/usage: exit 0, token unchanged', claude: `${NEW} 2.1.333`, validUntil: soon.expiresAt! }
  ])

  const bad = machine({ onRun: () => { throw { code: 1, stderr: 'API Error: 500 sk-ant-oat01-abc_DEF' } } })
  await bad.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(bad.records.length, 1)
  assert.equal(bad.records[0].result, 'failed')
  assert.equal(bad.records[0].reason, '/usage: exit 1: API Error: 500 [redacted]; model call: exit 1: API Error: 500 [redacted]')
  assert.ok(!JSON.stringify(bad.records).includes('abc_DEF'))

  const none = machine({ versions: {} })
  await none.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(none.records, [{ at: t0, team: 'Account A', result: 'failed', reason: 'no claude command found' }])
})

// --- a network that is not up (just after a wake, a VPN still reconnecting) ---

const up: Probe = { status: 401, requestId: true }
const blocked: Probe = { status: 403, requestId: false }
const BLOCKED_SAYS = "API Error: Request blocked before it reached Anthropic's API (HTTP 403)"

test('tells a network that is not up from an answer of Anthropic', () => {
  assert.match(networkDown({ error: 'ENETUNREACH' })!, /no reply from api\.anthropic\.com \(ENETUNREACH\)/)
  assert.match(networkDown({ error: 'TimeoutError' })!, /no reply/)
  assert.match(networkDown(blocked)!, /HTTP 403 without a request id/)
  // A 403 with a request id is Anthropic's own answer: the network is fine.
  assert.equal(networkDown({ status: 403, requestId: true }), null)
  assert.equal(networkDown(up), null)
  assert.equal(networkDown({ status: 500, requestId: false }), null)
  assert.ok(saysNetworkDown(BLOCKED_SAYS))
  assert.ok(saysNetworkDown('exit 1: API Error: Connection error.'))
  assert.ok(!saysNetworkDown('exit 1: API Error: 500'))
  assert.ok(!saysNetworkDown('exit 1: Not logged in'))
})

test('with the network down it makes no model call, and a minute later asks the API before starting Claude Code', async () => {
  const m = machine({ onRun: () => '{"result":"You are currently using your subscription"}', probe: () => ({ error: 'ENETUNREACH' }) })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage')])
  assert.equal(
    m.logs[m.logs.length - 1],
    `renew Account A: network not ready; retrying in 1 min (no reply from api.anthropic.com (ENETUNREACH); ${NEW} 2.1.333; ` +
      '/usage: exit 0, token unchanged: You are currently using your subscription)'
  )
  assert.deepEqual(m.records, [
    { at: t0, team: 'Account A', result: 'network', reason: 'network not ready: no reply from api.anthropic.com (ENETUNREACH)', claude: `${NEW} 2.1.333` }
  ])
  // Nothing within the minute; after it, the API first: it still does not answer, so no Claude Code.
  m.now += 59_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.runs.length, 1)
  assert.equal(m.probes, 1)
  m.now += 1_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs.map((r) => r.args), [renewArgs('usage')])
  assert.equal(m.probes, 2)
  assert.equal(m.logs[m.logs.length - 1], 'renew Account A: network not ready; retrying in 1 min (no reply from api.anthropic.com (ENETUNREACH); Claude Code not started)')
  assert.deepEqual(m.records[1], { at: t0 + 60_000, team: 'Account A', result: 'network', reason: 'network not ready: no reply from api.anthropic.com (ENETUNREACH)' })
})

test('a 403 without a request id is the network; with one it is not', async () => {
  const proxy = machine({ onRun: () => '', probe: () => blocked })
  await proxy.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(proxy.runs.length, 1)
  assert.match(proxy.logs[proxy.logs.length - 1], /^renew Account A: network not ready; retrying in 1 min \(HTTP 403 without a request id/)

  // Anthropic itself said 403: the network is up, so the model call is made and a failure is a failure.
  const refused = machine({ onRun: () => '', probe: () => ({ status: 403, requestId: true }) })
  await refused.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(refused.runs.map((r) => r.args), [renewArgs('usage'), renewArgs('model')])
  assert.match(refused.logs[refused.logs.length - 1], /^renew Account A: token lapsed and not renewed; retrying in 10 min/)
  assert.equal(refused.records[0].result, 'failed')
})

test('once the network is back /usage renews, and the model call was never spent', async () => {
  let online = false
  const m = machine({
    probe: () => (online ? up : { error: 'ENETUNREACH' }),
    onRun: (call, mm) => (online ? renewed(call, mm) : '')
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  m.now += 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  online = true
  m.now += 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.ok(m.runs.every((r) => !r.args.includes('--model')))
  // The first try ran /usage; the second asked the API only; the third asked it, then /usage renewed.
  assert.equal(m.runs.length, 2)
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: ok \(\/usage, no quota used/)
  assert.deepEqual(m.records.map((r) => r.result), ['network', 'network', 'ok'])
  assert.equal(m.probes, 3)
  // Back to normal: the next renewal runs /usage without asking first.
  m.expiry = lapsed
  m.now += hour
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.probes, 3)
  assert.equal(m.runs.length, 3)
})

test('a model call that never reached Anthropic counts as the network and keeps its turn', async () => {
  // The probe got through, then the model call was blocked: the network dropped in between.
  let blockedNow = true
  const m = machine({
    probe: () => up,
    onRun: (call, mm) => {
      if (!call.args.includes('--model')) return ''
      if (blockedNow) throw { code: 1, stderr: BLOCKED_SAYS }
      return renewed(call, mm)
    }
  })
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: network not ready; retrying in 1 min \(the model call did not reach Anthropic; /)
  assert.equal(m.records[0].result, 'network')
  // A minute later the model call is allowed again, not held back for seven hours.
  blockedNow = false
  m.now += 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: ok \(minimal model call/)
})

test('after ten tries in a row with the network down it falls back to every ten minutes', async () => {
  const m = machine({ onRun: () => '', probe: () => ({ error: 'ETIMEDOUT' }) })
  for (let i = 1; i <= 9; i++) {
    await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
    assert.equal(m.probes, i)
    assert.match(m.logs[m.logs.length - 1], /network not ready; retrying in 1 min /)
    m.now += 60_000
  }
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.probes, 10)
  assert.match(m.logs[m.logs.length - 1], /^renew Account A: network not ready; retrying in 10 min \(10 tries in a row\) /)
  // One minute on: nothing. Ten minutes on: the eleventh try, still at the slow pace.
  m.now += 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.probes, 10)
  m.now += 9 * 60_000
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(m.probes, 11)
  assert.match(m.logs[m.logs.length - 1], /retrying in 10 min \(11 tries in a row\)/)
  // Claude Code ran once, at the first try: after that the API was asked first and never answered.
  assert.equal(m.runs.length, 1)
  assert.ok(m.runs.every((r) => !r.args.includes('--model')))
})

test('a renewal in between starts the count of network tries over', async () => {
  let online = false
  const m = machine({ probe: () => (online ? up : { error: 'ETIMEDOUT' }), onRun: (call, mm) => (online ? renewed(call, mm) : '') })
  for (let i = 0; i < 9; i++) {
    await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
    m.now += 60_000
  }
  online = true
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  online = false
  m.expiry = lapsed
  m.now += hour
  await m.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.match(m.logs[m.logs.length - 1], /network not ready; retrying in 1 min /)
})

test('a token still valid ahead of time is not a network matter', async () => {
  const soon: Expiry = { expiresAt: t0 + 3 * 60_000, signInExpiresAt: t0 + 20 * day }
  const m = machine({ expiry: soon, onRun: () => '', probe: () => ({ error: 'ENETUNREACH' }) })
  await m.renewer.renewIfDue('/acct/a', 'Account A', soon)
  assert.equal(m.probes, 0)
  assert.equal(m.records[0].result, 'not-yet')
})

/** Two accounts, A and B, both lapsed, over one machine: `onRun` sees the account's config dir. */
function twoAccounts(options: { probe: () => Probe; onRun?: (home: string) => Promise<string> | string }) {
  const m = { now: t0, logs: [] as string[], records: [] as RenewRecord[], runs: [] as string[], probes: 0 }
  const expiries = new Map<string, Expiry>([['/acct/a', lapsed], ['/acct/b', lapsed]])
  const renewer = makeRenewer({
    async exec(_file, args, opts) {
      if (args[0] === '--version') return '2.1.333 (Claude Code)'
      m.runs.push(opts.env!.CLAUDE_CONFIG_DIR!)
      return options.onRun ? await options.onRun(opts.env!.CLAUDE_CONFIG_DIR!) : ''
    },
    expiry: async (home) => expiries.get(home) ?? null,
    hasLiveSession: async () => false,
    workDir: async () => '/tmp/clean',
    env: () => ({ HOME: '/home/u', PATH: '' }),
    log: (line) => m.logs.push(line),
    probe: async () => (m.probes++, options.probe()),
    record: (entry) => m.records.push(entry),
    now: () => m.now
  })
  return { m, renewer }
}

test('with the API not answering, one account finds out and the others do not each start Claude Code', async () => {
  const { m, renewer } = twoAccounts({ probe: () => ({ error: 'TimeoutError' }) })
  await renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  await renewer.renewIfDue('/acct/b', 'Account B', lapsed)
  assert.deepEqual(m.runs, ['/acct/a'], 'Account B waits out the same pause')
  assert.equal(m.probes, 1)
  assert.match(m.logs[m.logs.length - 1], /^renew: Anthropic's API did not answer a moment ago; no renewal until 2026-12-02T00:01:00\.000Z$/)
  // Said once per pause, not for every account and every refresh.
  await renewer.renewIfDue('/acct/b', 'Account B', lapsed)
  assert.equal(m.logs.filter((l) => l.includes('did not answer a moment ago')).length, 1)
  // After the pause the API is asked first; still down, so no Claude Code for anyone.
  m.now += 60_000
  await renewer.renewIfDue('/acct/b', 'Account B', lapsed)
  assert.deepEqual(m.runs, ['/acct/a'])
  assert.equal(m.probes, 2)
})

test('a usage read that got no reply makes the next renewal ask the API first', async () => {
  const { m, renewer } = twoAccounts({ probe: () => ({ error: 'ENOTFOUND' }) })
  renewer.noteNetwork(false)
  await renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.deepEqual(m.runs, [], 'no Claude Code while api.anthropic.com does not answer (DNS)')
  assert.equal(m.records[0].result, 'network')
  assert.match(m.records[0].reason!, /no reply from api\.anthropic\.com \(ENOTFOUND\)/)
  // A reply to a usage read clears it: the next renewal goes straight to /usage.
  const back = twoAccounts({ probe: () => up })
  back.renewer.noteNetwork(false)
  back.renewer.noteNetwork(true)
  await back.renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  // Asked only after /usage, then the model call, left it lapsed: not before starting Claude Code.
  assert.equal(back.m.probes, 2)
  assert.deepEqual(back.m.runs, ['/acct/a', '/acct/a'])
})

test('a renewal already queued or running for an account is the one waited for, never a second', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const { m, renewer } = twoAccounts({ probe: () => up, onRun: async () => (await gate, '') })
  const first = renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  const again = renewer.renewIfDue('/acct/a', 'Account A', lapsed)
  assert.equal(again, first)
  await new Promise((resolve) => setTimeout(resolve, 5))
  release()
  await Promise.all([first, again])
  assert.equal(m.runs.filter((r) => r === '/acct/a').length, 2, '/usage and the model call of one renewal, not two renewals')
})
