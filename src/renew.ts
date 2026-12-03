// Keeping an idle account's sign-in renewed. The plugin never reads or writes a refresh token
// and never calls the OAuth endpoint: it asks Claude Code for something that cannot be answered
// without a valid sign-in, and Claude Code renews the access token itself on the way (under its
// own lock, so a running session and this plugin cannot renew the same account twice).
// This file sees expiry times only, never a token.
import { execFile } from 'node:child_process'
import { mkdir, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'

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
 *  often lacks ~/.local/bin), then every PATH directory. */
export function claudeCandidates(env: Record<string, string | undefined>): string[] {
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

/** Nothing of the user's setup takes part: no hooks, plugins, MCP servers or CLAUDE.md
 *  (--safe-mode, --strict-mcp-config), no tools, and no transcript on disk. */
export function renewArgs(method: Method): string[] {
  const quiet = ['--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--tools', '', '--no-chrome']
  const out = ['--output-format', 'json']
  if (method === 'usage') return ['-p', '/usage', ...quiet, ...out]
  return ['-p', 'Reply with: ok', '--model', 'haiku', ...quiet, '--disable-slash-commands', '--system-prompt', 'Reply with: ok', ...out]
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
  /** The account's expiry times, read fresh from the keychain; null without a sign-in. */
  expiry(home: string): Promise<Expiry | null>
  /** Whether a Claude Code session of this account is running right now. */
  hasLiveSession(home: string): Promise<boolean>
  /** An empty directory to run Claude Code in, away from any project. */
  workDir(): Promise<string>
  env(): Record<string, string | undefined>
  log(line: string): void
  now(): number
}

export type Renewer = {
  /** Renews the account's access token if it is due. Resolves once Claude Code has had its go;
   *  the caller reads the credential again afterwards. */
  renewIfDue(home: string, team: string, credential: Expiry): Promise<void>
  /** Test hook: forget remembered failures and model calls. */
  reset(): void
}

export function makeRenewer(deps: RenewDeps): Renewer {
  const failedAt = new Map<string, number>()
  const modelCallAt = new Map<string, number>()
  /** The expiry an early renewal already failed to move, per account: not tried again until
   *  that token has lapsed. */
  const earlyFor = new Map<string, number>()
  /** Renewals run one at a time: each starts a Claude Code process. */
  let queue: Promise<unknown> = Promise.resolve()
  let lastPick = ''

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
      for (const file of claudeCandidates(env)) {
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

  /** One go at a method; null when it ran, else why it did not. */
  async function attempt(claude: Claude, home: string, method: Method): Promise<string | null> {
    try {
      const out = await deps.exec(claude.file, renewArgs(method), {
        env: claudeEnv(deps.env(), home),
        cwd: await deps.workDir(),
        timeoutMs: RUN_TIMEOUT_MS
      })
      const said = resultLine(out)
      return said ? `exit 0, token unchanged: ${said}` : 'exit 0, token unchanged'
    } catch (error) {
      return failureReason(error)
    }
  }

  async function renewNow(home: string, team: string): Promise<void> {
    const due = async (): Promise<Expiry | null> => {
      const fresh = await deps.expiry(home)
      return fresh && needsRenewal(fresh, deps.now()) ? fresh : null
    }
    const before = await due()
    // Someone else (a session that just started, an earlier job) may have renewed it meanwhile.
    if (!before) return
    const claude = await pickClaude()
    if (!claude) {
      failedAt.set(home, deps.now())
      deps.log(`renew ${team}: no claude command found (set CLAUDE_CLI_COMMAND); retrying in 10 min`)
      return
    }
    // Renewed means the expiry moved, not merely that the token still has time left.
    const ok = async (how: string): Promise<boolean> => {
      const fresh = await deps.expiry(home)
      if (!fresh || needsRenewal(fresh, deps.now()) || fresh.expiresAt === before.expiresAt) return false
      failedAt.delete(home)
      const until = fresh.expiresAt === null ? '' : `, valid until ${new Date(fresh.expiresAt).toISOString()}`
      deps.log(`renew ${team}: ok (${how}${until})`)
      return true
    }
    const tried: string[] = []
    tried.push(`/usage: ${await attempt(claude, home, 'usage')}`)
    if (await ok('/usage, no quota used')) return
    const now = deps.now()
    if (before.expiresAt !== null && before.expiresAt > now) {
      // Still valid: Claude Code saw no reason to renew yet, and a model call would not change
      // that. Leave it until the token lapses; then it has to renew.
      earlyFor.set(home, before.expiresAt)
      deps.log(
        `renew ${team}: not renewed ahead of time, token still valid until ${new Date(before.expiresAt).toISOString()}; ` +
          `renewing once it lapses (${claude.file} ${claude.version}; ${tried.join('; ')})`
      )
      return
    }
    if ((modelCallAt.get(home) ?? -Infinity) + MODEL_CALL_EVERY_MS <= deps.now()) {
      modelCallAt.set(home, deps.now())
      tried.push(`model call: ${await attempt(claude, home, 'model')}`)
      if (await ok('minimal model call')) return
    } else {
      tried.push('model call: skipped, one was made in the last 7 h')
    }
    failedAt.set(home, deps.now())
    deps.log(
      `renew ${team}: token lapsed and not renewed; retrying in 10 min (${claude.file} ${claude.version}; ${tried.join('; ')})`
    )
  }

  return {
    async renewIfDue(home, _team, credential) {
      const now = deps.now()
      if ((failedAt.get(home) ?? -Infinity) + RENEW_FAILED_PAUSE_MS > now) return
      if (!needsRenewal(credential, now)) return
      const lapsed = needsRenewal(credential, now, 0)
      if (!lapsed && earlyFor.get(home) === credential.expiresAt) return
      // An account in use renews itself with its next request: step in only once its token has
      // actually lapsed (a session left open and idle), never ahead of time.
      if (!lapsed && (await deps.hasLiveSession(home))) return
      const job = queue.then(() => renewNow(home, _team))
      queue = job.catch(() => undefined)
      await job.catch((error) => deps.log(`renew ${_team}: ${failureReason(error)}`))
    },
    reset() {
      failedAt.clear()
      modelCallAt.clear()
      earlyFor.clear()
      lastPick = ''
    }
  }
}

function exec(
  file: string,
  args: string[],
  options: { env?: Record<string, string | undefined>; cwd?: string; timeoutMs: number }
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: options.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        ...(options.env ? { env: options.env } : {}),
        ...(options.cwd ? { cwd: options.cwd } : {})
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(String(stdout))
        const failure: ExecFailure = { code: error.code, killed: error.killed, signal: error.signal, stdout: String(stdout), stderr: String(stderr) }
        reject(failure)
      }
    )
    // Claude Code waits on an open stdin before it starts a print-mode turn.
    child.stdin?.end()
  })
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

/** The renewer over the real machine; `expiry` and `log` come from the backend. */
export function realRenewer(expiry: RenewDeps['expiry'], log: RenewDeps['log']): Renewer {
  return makeRenewer({ exec, expiry, hasLiveSession, workDir, env: () => process.env, log, now: () => Date.now() })
}
