// Everything that reaches outside Orca's plugin API: the `orca account` CLI (the API has no
// account methods), the macOS keychain and Anthropic's usage endpoint. Tokens stay in local
// variables here and never leave this file: not in logs, storage, posts or notifications.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tr } from './i18n'
import type { AccountUsage } from './scoring'

export type Account = { id: string; team: string; home: string; organizationUuid: string | null }

export type AccountList = {
  accounts: Account[]
  /** The selected managed account, or null when Claude uses its own (system) sign-in. */
  selectedId: string | null
  /** For the system sign-in: the managed account of the same team, whose usage it shares. */
  systemTwinId: string | null
}

export type Backend = {
  listAccounts(): Promise<AccountList>
  selectAccount(id: string): Promise<void>
  usage(account: Account): Promise<AccountUsage>
}

const ORCA_FALLBACK = '/Applications/Orca.app/Contents/Resources/bin/orca'

function run(file: string, args: string[], timeoutMs = 20_000, env?: Record<string, string | undefined>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(env ? { env } : {}) }, (error, stdout) => {
      if (error) reject(error)
      else resolve(String(stdout))
    })
  })
}

function orcaCli(): string {
  return process.env.ORCA_CLI_COMMAND || ORCA_FALLBACK
}

async function orcaJson(args: string[]): Promise<any> {
  const out = await run(orcaCli(), [...args, '--json'])
  const parsed = JSON.parse(out)
  if (!parsed.ok) throw new Error(parsed.error?.message ?? 'orca CLI failed')
  return parsed.result
}

type Credential = {
  token: string
  /** When the access token lapses (a few hours after Claude Code last renewed it). */
  expiresAt: number | null
  /** When the sign-in itself lapses (about 30 days after logging in; renewing does not move it). */
  signInExpiresAt: number | null
}

async function readCredential(home: string): Promise<Credential | null> {
  // Same lookup as Claude Code: the service is suffixed with sha256(config dir)[:8].
  for (const dir of [home, `${home}/.claude`]) {
    const service = `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`
    try {
      const raw = await run('security', ['find-generic-password', '-s', service, '-w'])
      const oauth = JSON.parse(raw)?.claudeAiOauth
      const token = oauth?.accessToken
      if (typeof token === 'string' && token) {
        return {
          token,
          expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
          signInExpiresAt: typeof oauth.refreshTokenExpiresAt === 'number' ? oauth.refreshTokenExpiresAt : null
        }
      }
    } catch {
      // Not under this directory's name; try the next.
    }
  }
  return null
}

/** Claude Code's own client id for the usage endpoint. A request without it (Node's default
 *  `node`) is held to a far stricter per-account limit: measured 2026-12-02, the same token
 *  got 429 + Retry-After 2226s as `node` and an immediate answer as `claude-code/2.1.0`. */
export const USAGE_USER_AGENT = 'claude-code/2.1.0'

/** Wait after a 429 without a usable Retry-After, and the longest wait honoured. */
const DEFAULT_RETRY_MS = 10 * 60_000
const MAX_RETRY_MS = 24 * 60 * 60_000

/** Retry-After as delta-seconds or an HTTP date, in ms from `now`; the default when missing
 *  or unreadable, capped at a day. */
export function retryAfterMs(header: string | null, now = Date.now()): number {
  const value = header?.trim() ?? ''
  let ms = NaN
  if (/^\d+$/.test(value)) ms = Number(value) * 1000
  else if (value) ms = Date.parse(value) - now
  if (!Number.isFinite(ms) || ms <= 0) ms = DEFAULT_RETRY_MS
  return Math.min(ms, MAX_RETRY_MS)
}

/** Until when each account (by home) must not be asked again after a 429. Every read counts
 *  against the limit, so asking before then only pushes the window further out. */
const rateLimitedUntil = new Map<string, number>()

/** Test hook: forget every remembered Retry-After. */
export function resetRateLimits(): void {
  rateLimitedUntil.clear()
}

/** Renew an access token this close to lapsing, before reading usage with it. */
const RENEW_BEFORE_MS = 10 * 60_000
/** After a renewal that did not take, leave the account alone this long. */
const RENEW_FAILED_PAUSE_MS = 10 * 60_000

/** Whether the access token should be renewed before use: lapsed or about to, while the
 *  sign-in itself still holds (past that only a new login helps). */
export function needsRenewal(credential: Pick<Credential, 'expiresAt' | 'signInExpiresAt'>, now = Date.now()): boolean {
  if (credential.expiresAt === null || credential.expiresAt - RENEW_BEFORE_MS > now) return false
  return credential.signInExpiresAt === null || credential.signInExpiresAt > now
}

/** Where Claude Code may be installed; the worker's PATH often lacks ~/.local/bin. */
function claudeCandidates(): string[] {
  const home = process.env.HOME
  return [
    process.env.CLAUDE_CLI_COMMAND,
    home ? `${home}/.local/bin/claude` : undefined,
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    'claude'
  ].filter((c): c is string => !!c)
}

const renewFailedAt = new Map<string, number>()

/** Where renewal failures are reported; the worker points it at orca.log. Never gets a token. */
let log: (line: string) => void = () => {}
export function setBackendLog(fn: (line: string) => void): void {
  log = fn
}

/** First line of a failed command, without anything that looks like a credential. */
function failureLine(error: unknown): string {
  const e = error as { code?: unknown; signal?: unknown; killed?: unknown; message?: unknown }
  const first = String(e?.message ?? error).split('\n')[0].replace(/sk-ant-[\w-]+/g, '[redacted]').slice(0, 200)
  return `${e?.killed ? 'timed out; ' : ''}code ${String(e?.code ?? '?')}: ${first}`
}
/** Renewals run one at a time: each starts a Claude Code process. */
let renewQueue: Promise<unknown> = Promise.resolve()

/** Let Claude Code renew one account's access token: `claude auth status` with that account's
 *  config dir refreshes a lapsed token and writes it back to the keychain itself. It calls no
 *  model, so it costs no quota, and the plugin never touches the refresh token. */
function renew(home: string, team: string): Promise<boolean> {
  const job = renewQueue.then(async () => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: home }
    for (const file of claudeCandidates()) {
      try {
        await run(file, ['auth', 'status'], 60_000, env)
        return true
      } catch (error) {
        if ((error as { code?: unknown })?.code === 'ENOENT') continue
        log(`renew ${team}: claude auth status failed (${failureLine(error)})`)
        return false
      }
    }
    log(`renew ${team}: no claude command found (set CLAUDE_CLI_COMMAND)`)
    return false
  })
  renewQueue = job.catch(() => undefined)
  return job
}

/** Test hook: forget remembered renewal failures. */
export function resetRenewals(): void {
  renewFailedAt.clear()
}

function minutesLeft(until: number, now = Date.now()): number {
  return Math.max(1, Math.ceil((until - now) / 60_000))
}

function rateLimitedError(until: number): string {
  const m = minutesLeft(until)
  return tr(`usage endpoint rate-limited (429), retrying in ${m} min`, `用量接口限流（429），约 ${m} 分钟后重试`)
}

function time(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/** The endpoint names a reason when a window is locked regardless of its percentage. */
function lockedReason(body: any): { locked?: string } {
  const reason = body.five_hour?.locked_reason ?? body.seven_day?.locked_reason
  return typeof reason === 'string' && reason ? { locked: reason } : {}
}

export const realBackend: Backend = {
  async listAccounts() {
    const result = await orcaJson(['account', 'list', '--agent', 'claude'])
    const accounts: Account[] = (result.accounts ?? []).map((a: any) => ({
      id: a.id,
      team: a.organizationName || a.email || a.id,
      home: a.home,
      organizationUuid: a.organizationUuid ?? null
    }))
    const selectedId = result.activeAccountIdsByRuntime?.host ?? result.activeAccountId ?? null
    const twin = accounts.find((a) => a.organizationUuid === result.systemDefaultOrganizationUuid)
    return { accounts, selectedId, systemTwinId: twin?.id ?? null }
  },

  async selectAccount(id) {
    await orcaJson(['account', 'select', '--agent', 'claude', '--account', id])
  },

  async usage(account) {
    const base: AccountUsage = {
      id: account.id,
      team: account.team,
      fiveHour: null,
      fiveHourResetsAt: null,
      sevenDay: null,
      sevenDayResetsAt: null
    }
    const now = Date.now()
    const blockedUntil = rateLimitedUntil.get(account.home) ?? 0
    if (blockedUntil > now) return { ...base, errorKind: 'rate', error: rateLimitedError(blockedUntil) }
    let credential = await readCredential(account.home)
    if (!credential) return { ...base, errorKind: 'auth', error: tr('no sign-in found in the keychain', '钥匙串里没有找到登录凭据') }
    if (needsRenewal(credential, now) && (renewFailedAt.get(account.home) ?? 0) + RENEW_FAILED_PAUSE_MS <= now) {
      // An idle account's access token lapses after a few hours; renew it the way Claude Code would.
      if (await renew(account.home, account.team)) credential = (await readCredential(account.home)) ?? credential
      if (needsRenewal(credential, Date.now())) {
        renewFailedAt.set(account.home, now)
        log(`renew ${account.team}: token still lapsed after renewing; retrying in 10 min`)
      } else {
        renewFailedAt.delete(account.home)
        log(`renew ${account.team}: ok`)
      }
    }
    const signIn = credential.signInExpiresAt === null ? {} : { signInExpiresAt: credential.signInExpiresAt }
    if (credential.signInExpiresAt !== null && credential.signInExpiresAt <= now) {
      return { ...base, ...signIn, errorKind: 'auth', error: tr('sign-in expired: log in again', '登录已过期：需要重新登录') }
    }
    if (credential.expiresAt !== null && credential.expiresAt <= now) {
      return { ...base, ...signIn, errorKind: 'expired', error: tr('sign-in not renewed yet: run Claude on this account once', '登录未续期：用这个账号跑一次 Claude 即可') }
    }
    let response: Response | null = null
    // One retry, for network errors only: a 429 is answered by waiting out its Retry-After.
    for (let attempt = 0; attempt < 2 && !response; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000))
      try {
        response = await fetch('https://api.anthropic.com/api/oauth/usage', {
          headers: {
            Authorization: `Bearer ${credential.token}`,
            'anthropic-beta': 'oauth-2025-04-20',
            'User-Agent': USAGE_USER_AGENT
          },
          signal: AbortSignal.timeout(20_000)
        })
      } catch {
        response = null
      }
    }
    if (!response) return { ...base, ...signIn, errorKind: 'network', error: tr('network request failed', '网络请求失败') }
    if (response.status === 429) {
      const until = Date.now() + retryAfterMs(response.headers.get('retry-after'))
      rateLimitedUntil.set(account.home, until)
      return { ...base, ...signIn, errorKind: 'rate', error: rateLimitedError(until) }
    }
    rateLimitedUntil.delete(account.home)
    if (response.status === 401) return { ...base, ...signIn, errorKind: 'expired', error: tr('sign-in expired', '登录已过期') }
    if (!response.ok) {
      return { ...base, ...signIn, errorKind: 'http', error: tr(`usage endpoint returned ${response.status}`, `用量接口返回 ${response.status}`) }
    }
    const body: any = await response.json()
    return {
      ...base,
      ...signIn,
      fiveHour: typeof body.five_hour?.utilization === 'number' ? body.five_hour.utilization : null,
      fiveHourResetsAt: time(body.five_hour?.resets_at),
      sevenDay: typeof body.seven_day?.utilization === 'number' ? body.seven_day.utilization : null,
      sevenDayResetsAt: time(body.seven_day?.resets_at),
      ...lockedReason(body)
    }
  }
}
