// Keeping an idle account's sign-in renewed. The plugin never reads or writes a refresh token
// and never calls the OAuth endpoint: it asks Claude Code for something that cannot be answered
// without a valid sign-in, and Claude Code renews the access token itself on the way (under its
// own lock, so a running session and this plugin cannot renew the same account twice).
// This file sees expiry times only, never a token.
import { mkdir, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { runFile, type RunFailure } from './run'

export type Expiry = {
  /** When the access token lapses (a few hours after Claude Code last renewed it). */
  expiresAt: number | null
  /** When the sign-in itself lapses (about 30 days after logging in; renewing does not move it). */
  signInExpiresAt: number | null
}

/** Claude Code renews a token only once it is within five minutes of lapsing (2.1.333: its
 *  expiry check is `now + 300000 >= expiresAt`); earlier than that it answers with the token it
 *  has and renews nothing. */
export const CLAUDE_RENEWS_WITHIN_MS = 5 * 60_000
/** Renew an idle account's access token this close to lapsing: inside Claude Code's own window,
 *  with a minute to spare. A refresh that comes too seldom to land in the window renews just
 *  after the token lapses instead, before that same refresh reads usage. */
export const RENEW_BEFORE_MS = 4 * 60_000
/** After a renewal that did not take, leave the account alone this long. */
export const RENEW_FAILED_PAUSE_MS = 10 * 60_000
/** The fallback model call runs at most this often per account (a token lasts about 8 hours). */
export const MODEL_CALL_EVERY_MS = 7 * 60 * 60_000
const RUN_TIMEOUT_MS = 60_000
/** While Anthropic's API cannot be reached (just after a wake, a VPN still reconnecting), try
 *  again this soon: no renewal method can work until it can, and none is at fault. */
export const NETWORK_RETRY_MS = 60_000
/** After this many such tries in a row, fall back to the usual pause. */
export const NETWORK_RETRIES = 10
/** After Anthropic's API was seen not answering (a usage read, a probe), this long the next
 *  renewal asks it first and starts no Claude Code while it still does not answer: Claude Code
 *  cannot renew then, and may sit waiting on the network itself. */
export const NETWORK_SUSPECT_MS = 30 * 60_000

/** What an unauthenticated request to Anthropic's API came to: a status and whether the reply
 *  carried Anthropic's `request-id`, or the error that kept it from getting any reply. */
export type Probe = { status: number; requestId: boolean } | { error: string }

/** Whether the API cannot be reached from this network right now, and how to say so; null when
 *  it can. Unreachable means no reply at all (no route, DNS, timeout) or a 403 that did not
 *  come from Anthropic: every reply of Anthropic's own carries a request id, a block by a proxy
 *  or by the network's exit does not. A 403 with a request id is Anthropic's answer, as is
 *  any other status. */
export function networkDown(probe: Probe): string | null {
  if ('error' in probe) return `no reply from api.anthropic.com (${firstLine(probe.error) || 'failed'})`
  if (probe.status === 403 && !probe.requestId) return 'HTTP 403 without a request id: blocked before it reached Anthropic'
  return null
}

/** Whether a failed run of Claude Code says the request never reached Anthropic. */
export function saysNetworkDown(reason: string): boolean {
  return /blocked before it reached Anthropic|from a network proxy, not Anthropic|ECONNREFUSED|ECONNRESET|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|EAI_AGAIN|Connection error|fetch failed|Unable to connect/i.test(
    reason
  )
}

/** Whether the access token should be renewed: lapsed, or within `leadMs` of lapsing, while the
 *  sign-in itself still holds (past that only a new login helps). */
export function needsRenewal(credential: Expiry, now = Date.now(), leadMs = RENEW_BEFORE_MS): boolean {
  if (credential.expiresAt === null || credential.expiresAt - leadMs > now) return false
  return credential.signInExpiresAt === null || credential.signInExpiresAt > now
}

export type Version = [number, number, number]

/** `2.1.333 (Claude Code)` -> [2, 1, 333]; null when the output names no version. */
export function parseVersion(output: string): Version | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(output)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

export type Claude = { file: string; version: string }

/** Where Claude Code may be installed, as full paths: the usual places first (the worker's PATH
 *  often lacks ~/.local/bin), then every PATH directory. On Windows: the native installer's
 *  `%USERPROFILE%\.local\bin\claude.exe`, the copies Orca runs its own sessions with (`bundled`),
 *  then `claude.exe` in every PATH directory (an npm `claude.cmd` cannot be run without a shell). */
export function claudeCandidates(env: Record<string, string | undefined>, platform = 'darwin', bundled: readonly string[] = []): string[] {
  if (platform === 'win32') {
    const home = env.USERPROFILE
    const all = [
      home ? `${home.replace(/[\\/]+$/, '')}\\.local\\bin\\claude.exe` : undefined,
      ...bundled,
      ...(env.PATH ?? env.Path ?? '')
        .split(';')
        .map((dir) => (/^([A-Za-z]:)?[\\/]/.test(dir) ? `${dir.replace(/[\\/]+$/, '')}\\claude.exe` : undefined))
    ].filter((c): c is string => !!c)
    return [...new Set(all)]
  }
  const home = env.HOME
  const all = [
    home ? `${home}/.local/bin/claude` : undefined,
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    ...(env.PATH ?? '').split(':').map((dir) => (dir.startsWith('/') ? `${dir.replace(/\/+$/, '')}/claude` : undefined))
  ].filter((c): c is string => !!c)
  return [...new Set(all)]
}

/** The two ways to make Claude Code use, and so renew, a sign-in.
 *  - `usage`: the local /usage command. It calls no model (0 tokens), but cannot print without a
 *    valid sign-in, so Claude Code renews first.
 *  - `model`: the smallest model call there is, for a Claude Code whose /usage does not renew. */
export type Method = 'usage' | 'model'

/** The options a run can do without, each with its value. They keep the user's setup out of
 *  it: no hooks, plugins, MCP servers or CLAUDE.md (--safe-mode, --strict-mcp-config), no tools,
 *  no transcript on disk; the model call also names the cheapest model and a one-line prompt. */
const QUIET: string[][] = [['--safe-mode'], ['--strict-mcp-config'], ['--no-session-persistence'], ['--tools', ''], ['--no-chrome']]
const OPTIONAL: Record<Method, string[][]> = {
  usage: QUIET,
  model: [['--model', 'haiku'], ...QUIET, ['--disable-slash-commands'], ['--system-prompt', 'Reply with: ok']]
}

/** The names of the options a method can be run without. */
export function optionalFlags(method: Method): string[] {
  return OPTIONAL[method].map((option) => option[0])
}

/** The arguments of a renewal run, without the optional flags in `dropped`. With all of them
 *  dropped it is the smallest run there is: `-p <prompt> --output-format json`. */
export function renewArgs(method: Method, dropped: ReadonlySet<string> = new Set()): string[] {
  const kept = OPTIONAL[method].filter((option) => !dropped.has(option[0])).flat()
  return ['-p', method === 'usage' ? '/usage' : 'Reply with: ok', ...kept, '--output-format', 'json']
}

/** Whether a run failed at reading its arguments, and over which option: the option's name,
 *  '' when Claude Code names none we can read, null when it failed for another reason.
 *  Claude Code reports these before it does anything else, as `error: unknown option '--x'` or
 *  `error: option '--x <value>' argument missing` on stderr, with exit code 1. */
export function refusedOption(error: unknown): string | null {
  const e = (error ?? {}) as ExecFailure
  if (e.killed || (e.code !== 1 && e.code !== 2)) return null
  for (const line of (e.stderr ?? '').split('\n')) {
    if (!/^\s*error: (unknown option|unknown argument|option) /i.test(line)) continue
    return /'(--[A-Za-z0-9-]+)/.exec(line)?.[1] ?? ''
  }
  return null
}

/** The environment for Claude Code: this account's config dir, and nothing that would make it
 *  sign in some other way (then the account's own token would not be renewed). */
export function claudeEnv(env: Record<string, string | undefined>, home: string): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env, CLAUDE_CONFIG_DIR: home }
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) {
    delete next[key]
  }
  return next
}

export type ExecFailure = { code?: string | number | null; killed?: boolean; signal?: string | null; stdout?: string; stderr?: string }

function redact(text: string): string {
  return text.replace(/sk-ant-[\w-]+/g, '[redacted]')
}

function firstLine(text: string | undefined): string {
  return redact((text ?? '').trim().split('\n')[0] ?? '').slice(0, 160)
}

/** What Claude Code itself said, when it answered in JSON. */
function resultLine(stdout: string | undefined): string {
  try {
    const result = JSON.parse(stdout ?? '')?.result
    return typeof result === 'string' ? firstLine(result) : ''
  } catch {
    return ''
  }
}

/** Why a run failed, for the log: timeout, missing file or exit code, and the first line it
 *  printed. Never a token. */
export function failureReason(error: unknown): string {
  const e = (error ?? {}) as ExecFailure & { message?: unknown }
  const said = firstLine(e.stderr) || resultLine(e.stdout) || firstLine(e.stdout)
  let what: string
  if (e.killed) what = `timed out after ${RUN_TIMEOUT_MS / 1000}s`
  else if (typeof e.code === 'number') what = `exit ${e.code}`
  else if (e.code) what = String(e.code)
  else if (e.signal) what = `killed by ${e.signal}`
  else what = firstLine(String(e.message ?? error)) || 'failed'
  return said ? `${what}: ${said}` : what
}

export type RenewDeps = {
  /** Runs a command; resolves with stdout, rejects with an ExecFailure. */
  exec(file: string, args: string[], options: { env?: Record<string, string | undefined>; cwd?: string; timeoutMs: number }): Promise<string>
  /** The account's expiry times, read fresh from where Claude Code keeps the sign-in (the macOS
   *  keychain, or `.credentials.json` on Windows); null without a sign-in. */
  expiry(home: string): Promise<Expiry | null>
  /** Whether a Claude Code session of this account is running right now. */
  hasLiveSession(home: string): Promise<boolean>
  /** An empty directory to run Claude Code in, away from any project. */
  workDir(): Promise<string>
  env(): Record<string, string | undefined>
  /** The system, for where Claude Code is installed (`process.platform`); macOS when missing. */
  platform?: string
  /** The Claude Codes Orca runs its own sessions with, as full paths; none when missing. */
  bundled?(): Promise<string[]>
  log(line: string): void
  /** Asks Anthropic's API something that needs no sign-in, to tell a network that is not up
   *  from a renewal that does not work. Without it the network is taken to be up. */
  probe?(): Promise<Probe>
  /** One line of the renewal history, as it happens. */
  record?(entry: RenewRecord): void
  now(): number
}

/** What one renewal came to. Kept by the worker so a failure can be looked up later; holds
 *  names, times and Claude Code's first line, never a token. */
export type RenewRecord = {
  at: number
  team: string
  /** `ok`: renewed. `not-yet`: asked ahead of time and Claude Code left the valid token alone.
   *  `failed`: the token has lapsed and is still not renewed.
   *  `network`: the token has lapsed and Anthropic's API could not be reached, so nothing
   *  could have renewed it; tried again shortly. */
  result: 'ok' | 'not-yet' | 'failed' | 'network'
  /** How it was renewed, when it was. */
  method?: Method
  /** What each method tried came to, when it was not renewed. */
  reason?: string
  /** The Claude Code used: path and version. */
  claude?: string
  /** When the token lapses now. */
  validUntil?: number
}

export type Renewer = {
  /** Renews the account's access token if it is due. Resolves once Claude Code has had its go;
   *  the caller reads the credential again afterwards. A renewal of the account already queued
   *  or running is the one waited for, never a second. */
  renewIfDue(home: string, team: string, credential: Expiry): Promise<void>
  /** Whether Anthropic's API just answered (any HTTP answer) or did not (no reply at all), as a
   *  usage read found. */
  noteNetwork(reachable: boolean): void
  /** Test hook: forget remembered failures and model calls. */
  reset(): void
}

export function makeRenewer(deps: RenewDeps): Renewer {
  /** Until when each account is left alone after a renewal that did not take. */
  const pausedUntil = new Map<string, number>()
  /** How many times in a row the network was not up when an account was due. */
  const networkTries = new Map<string, number>()
  const modelCallAt = new Map<string, number>()
  /** The expiry an early renewal already failed to move, per account: not tried again until
   *  that token has lapsed. */
  const earlyFor = new Map<string, number>()
  /** Renewals run one at a time: each starts a Claude Code process. */
  let queue: Promise<unknown> = Promise.resolve()
  let lastPick = ''
  /** The optional flags this Claude Code refused, per file, version and method: left out from
   *  then on. A new version has a new key, so it is tried with all of them again. */
  const droppedFor = new Map<string, Set<string>>()
  /** The renewal queued or running for each account. */
  const pending = new Map<string, Promise<void>>()
  /** Until when no account is renewed: Anthropic's API did not answer (shared by every account,
   *  so an outage costs one try, not one per account), and the pause the log last named. */
  let networkDownUntil = 0
  let networkDownLogged = 0
  /** When Anthropic's API was last seen not answering; null once it answered again. */
  let unreachableAt: number | null = null

  /** The newest Claude Code installed: an old one may not renew at all. CLAUDE_CLI_COMMAND,
   *  when set and runnable, wins. */
  async function pickClaude(): Promise<Claude | null> {
    const env = deps.env()
    const versionOf = async (file: string): Promise<Version | null> => {
      try {
        return parseVersion(await deps.exec(file, ['--version'], { timeoutMs: 15_000 }))
      } catch {
        return null
      }
    }
    let best: { file: string; version: Version } | null = null
    const forced = env.CLAUDE_CLI_COMMAND
    if (forced) {
      const version = await versionOf(forced)
      if (version) best = { file: forced, version }
    }
    if (!best) {
      const bundled = (await deps.bundled?.().catch(() => [])) ?? []
      for (const file of claudeCandidates(env, deps.platform, bundled)) {
        const version = await versionOf(file)
        if (version && (!best || compareVersions(version, best.version) > 0)) best = { file, version }
      }
    }
    if (!best) return null
    const picked = { file: best.file, version: best.version.join('.') }
    const label = `${picked.file} (${picked.version})`
    if (label !== lastPick) {
      lastPick = label
      deps.log(`renew: using ${label}`)
    }
    return picked
  }

  /** One go at a method: what it came to, for the log. An option this Claude Code does not
   *  take is left out and the run repeated, down to the smallest run. */
  async function attempt(claude: Claude, home: string, method: Method): Promise<string> {
    const key = `${claude.file} ${claude.version} ${method}`
    const all = optionalFlags(method)
    let dropped = droppedFor.get(key) ?? new Set<string>()
    for (;;) {
      try {
        const out = await deps.exec(claude.file, renewArgs(method, dropped), {
          env: claudeEnv(deps.env(), home),
          cwd: await deps.workDir(),
          timeoutMs: RUN_TIMEOUT_MS
        })
        const said = resultLine(out)
        return said ? `exit 0, token unchanged: ${said}` : 'exit 0, token unchanged'
      } catch (error) {
        const flag = refusedOption(error)
        // Not about an option, or even the smallest run is refused: nothing left to drop.
        if (flag === null || dropped.size === all.length) return failureReason(error)
        // Drop the option it names; if it names none of ours, drop them all.
        const next = flag && all.includes(flag) && !dropped.has(flag) ? new Set([...dropped, flag]) : new Set(all)
        const what = method === 'usage' ? '/usage' : 'the model call'
        deps.log(
          `renew: ${claude.file} ${claude.version} refused an option (${failureReason(error)}); ` +
            `running ${what} without ${all.filter((name) => next.has(name)).join(' ')}`
        )
        dropped = next
        droppedFor.set(key, dropped)
      }
    }
  }

  /** Whether Anthropic's API cannot be reached right now, and how to say so; null when it can (or
   *  there is no way to ask). */
  async function down(): Promise<string | null> {
    if (!deps.probe) return null
    let unreachable: string | null
    try {
      unreachable = networkDown(await deps.probe())
    } catch (error) {
      unreachable = networkDown({ error: String((error as { message?: unknown })?.message ?? error) })
    }
    unreachableAt = unreachable ? deps.now() : null
    return unreachable
  }

  async function renewNow(home: string, team: string): Promise<void> {
    const due = async (): Promise<Expiry | null> => {
      const fresh = await deps.expiry(home)
      return fresh && needsRenewal(fresh, deps.now()) ? fresh : null
    }
    /** The network is not up: no method is at fault and a model call could not get through
     *  either. Try again in a minute (every account: the pause is shared); after ten such minutes
     *  in a row, at the usual pace. `using` is null when Claude Code was not started. A token still
     *  valid is left for then without a record: only a lapsed one is the network's doing. */
    const notReady = (why: string, before: Expiry, using: string | null, tried: string[]): void => {
      const tries = (networkTries.get(home) ?? 0) + 1
      networkTries.set(home, tries)
      const slow = tries >= NETWORK_RETRIES
      const until = deps.now() + (slow ? RENEW_FAILED_PAUSE_MS : NETWORK_RETRY_MS)
      pausedUntil.set(home, until)
      networkDownUntil = Math.max(networkDownUntil, until)
      const ran = using ? `${using}; ${tried.join('; ')}` : 'Claude Code not started'
      deps.log(`renew ${team}: network not ready; retrying in ${slow ? `10 min (${tries} tries in a row)` : '1 min'} (${why}; ${ran})`)
      if (before.expiresAt !== null && before.expiresAt <= deps.now()) {
        deps.record?.({ at: deps.now(), team, result: 'network', reason: `network not ready: ${why}`, ...(using ? { claude: using } : {}) })
      }
    }
    const before = await due()
    // Someone else (a session that just started, an earlier job) may have renewed it meanwhile.
    if (!before) return
    if (unreachableAt !== null && deps.now() - unreachableAt < NETWORK_SUSPECT_MS) {
      // Anthropic's API did not answer a moment ago: ask it before starting Claude Code.
      const unreachable = await down()
      if (unreachable) return notReady(unreachable, before, null, [])
    }
    const claude = await pickClaude()
    if (!claude) {
      pausedUntil.set(home, deps.now() + RENEW_FAILED_PAUSE_MS)
      deps.log(`renew ${team}: no claude command found (set CLAUDE_CLI_COMMAND); retrying in 10 min`)
      if (before.expiresAt !== null && before.expiresAt <= deps.now()) {
        deps.record?.({ at: deps.now(), team, result: 'failed', reason: 'no claude command found' })
      }
      return
    }
    // Renewed means the expiry moved, not merely that the token still has time left.
    const using = `${claude.file} ${claude.version}`
    const ok = async (method: Method): Promise<boolean> => {
      const how = method === 'usage' ? '/usage, no quota used' : 'minimal model call'
      const fresh = await deps.expiry(home)
      if (!fresh || needsRenewal(fresh, deps.now()) || fresh.expiresAt === before.expiresAt) return false
      pausedUntil.delete(home)
      networkTries.delete(home)
      networkDownUntil = 0
      unreachableAt = null
      const until = fresh.expiresAt === null ? '' : `, valid until ${new Date(fresh.expiresAt).toISOString()}`
      deps.log(`renew ${team}: ok (${how}${until})`)
      deps.record?.({ at: deps.now(), team, result: 'ok', method, claude: using, ...(fresh.expiresAt === null ? {} : { validUntil: fresh.expiresAt }) })
      return true
    }
    const tried: string[] = []
    tried.push(`/usage: ${await attempt(claude, home, 'usage')}`)
    if (await ok('usage')) return
    const now = deps.now()
    if (before.expiresAt !== null && before.expiresAt > now) {
      // Still valid: Claude Code saw no reason to renew yet, and a model call would not change
      // that. Leave it until the token lapses; then it has to renew.
      earlyFor.set(home, before.expiresAt)
      deps.log(
        `renew ${team}: not renewed ahead of time, token still valid until ${new Date(before.expiresAt).toISOString()}; ` +
          `renewing once it lapses (${using}; ${tried.join('; ')})`
      )
      deps.record?.({ at: now, team, result: 'not-yet', reason: tried.join('; '), claude: using, validUntil: before.expiresAt })
      return
    }
    const unreachable = await down()
    if (unreachable) return notReady(unreachable, before, using, tried)
    const lastModelCall = modelCallAt.get(home)
    if ((lastModelCall ?? -Infinity) + MODEL_CALL_EVERY_MS <= deps.now()) {
      modelCallAt.set(home, deps.now())
      const came = await attempt(claude, home, 'model')
      tried.push(`model call: ${came}`)
      if (await ok('model')) return
      const why = saysNetworkDown(came) ? 'the model call did not reach Anthropic' : await down()
      if (why) {
        // It never got through, so it does not count as this account's model call.
        if (lastModelCall === undefined) modelCallAt.delete(home)
        else modelCallAt.set(home, lastModelCall)
        return notReady(why, before, using, tried)
      }
    } else {
      tried.push('model call: skipped, one was made in the last 7 h')
    }
    networkTries.delete(home)
    pausedUntil.set(home, deps.now() + RENEW_FAILED_PAUSE_MS)
    deps.log(
      `renew ${team}: token lapsed and not renewed; retrying in 10 min (${using}; ${tried.join('; ')})`
    )
    deps.record?.({ at: deps.now(), team, result: 'failed', reason: tried.join('; '), claude: using })
  }

  return {
    renewIfDue(home, team, credential) {
      const running = pending.get(home)
      if (running) return running
      const now = deps.now()
      if ((pausedUntil.get(home) ?? -Infinity) > now) return Promise.resolve()
      if (!needsRenewal(credential, now)) return Promise.resolve()
      if (networkDownUntil > now) {
        if (networkDownLogged !== networkDownUntil) {
          networkDownLogged = networkDownUntil
          deps.log(`renew: Anthropic's API did not answer a moment ago; no renewal until ${new Date(networkDownUntil).toISOString()}`)
        }
        return Promise.resolve()
      }
      const lapsed = needsRenewal(credential, now, 0)
      if (!lapsed && earlyFor.get(home) === credential.expiresAt) return Promise.resolve()
      const job = (async () => {
        // An account in use renews itself with its next request: step in only once its token has
        // actually lapsed (a session left open and idle), never ahead of time.
        if (!lapsed && (await deps.hasLiveSession(home))) return
        const run = queue.then(() => renewNow(home, team))
        queue = run.catch(() => undefined)
        await run.catch((error) => deps.log(`renew ${team}: ${failureReason(error)}`))
      })().finally(() => pending.delete(home))
      pending.set(home, job)
      return job
    },
    noteNetwork(reachable) {
      unreachableAt = reachable ? null : deps.now()
    },
    reset() {
      pausedUntil.clear()
      networkTries.clear()
      modelCallAt.clear()
      earlyFor.clear()
      lastPick = ''
      droppedFor.clear()
      networkDownUntil = 0
      networkDownLogged = 0
      unreachableAt = null
    }
  }
}

async function exec(
  file: string,
  args: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string; timeoutMs: number }
): Promise<string> {
  try {
    // Claude Code waits on an open stdin before it starts a print-mode turn.
    return await runFile(file, args, { timeoutMs: options.timeoutMs, maxBuffer: 4 * 1024 * 1024, env: options.env, cwd: options.cwd, closeStdin: true })
  } catch (error) {
    const e = error as RunFailure
    const failure: ExecFailure = { code: e.code, killed: e.killed, signal: e.signal, stdout: e.stdout, stderr: e.stderr }
    throw failure
  }
}

/** Claude Code lists its running sessions as <config dir>/sessions/<pid>.json. */
async function hasLiveSession(home: string): Promise<boolean> {
  let names: string[]
  try {
    names = await readdir(`${home}/sessions`)
  } catch {
    return false
  }
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name)
    if (!m) continue
    try {
      process.kill(Number(m[1]), 0)
      return true
    } catch (error) {
      // EPERM: the process exists but is not ours to signal.
      if ((error as { code?: unknown })?.code === 'EPERM') return true
    }
  }
  return false
}

async function workDir(): Promise<string> {
  const dir = `${tmpdir().replace(/\/+$/, '')}/claude-balancer-renew`
  await mkdir(dir, { recursive: true })
  return dir
}

/** The Claude Codes Orca installs for its own sessions on Windows, one folder per version:
 *  `<Orca's data dir>\agent-runtimes\claude\<version>\claude.exe`. Elsewhere none. */
async function bundled(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const data = process.env.ORCA_USER_DATA_PATH || (process.env.APPDATA ? `${process.env.APPDATA}\\orca` : '')
  if (!data) return []
  const dir = `${data.replace(/[\\/]+$/, '')}\\agent-runtimes\\claude`
  try {
    return (await readdir(dir)).filter((name) => /^\d+\.\d+\.\d+/.test(name)).map((name) => `${dir}\\${name}\\claude.exe`)
  } catch {
    return []
  }
}

/** One request without a sign-in to the endpoint the plugin already reads usage from: Anthropic
 *  answers it 401 with a request id; a network that is not up answers nothing, or 403 without. */
async function probe(): Promise<Probe> {
  try {
    const response = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { 'User-Agent': 'claude-code/2.1.0' },
      signal: AbortSignal.timeout(10_000)
    })
    const answer = { status: response.status, requestId: !!response.headers.get('request-id') }
    // Only the status and headers matter: let go of the body now.
    void response.body?.cancel().catch(() => undefined)
    return answer
  } catch (error) {
    const e = error as { name?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } }
    return { error: String(e?.cause?.code ?? e?.cause?.message ?? e?.name ?? e?.message ?? 'failed') }
  }
}

/** The renewer over the real machine; `expiry` and `log` come from the backend. */
export function realRenewer(expiry: RenewDeps['expiry'], log: RenewDeps['log'], record?: RenewDeps['record']): Renewer {
  return makeRenewer({
    exec,
    expiry,
    hasLiveSession,
    workDir,
    probe,
    env: () => process.env,
    platform: process.platform,
    bundled,
    log,
    record,
    now: () => Date.now()
  })
}
