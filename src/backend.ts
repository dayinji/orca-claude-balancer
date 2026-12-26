// Everything that reaches outside Orca's plugin API: the `orca account` CLI (the API has no
// account methods), `orca bot` for a bot chat's title (the API gives a chat none), each account's
// Claude sign-in (the macOS keychain, or `.credentials.json` on Windows), read only, and Anthropic's
// usage endpoint (renew.ts runs Claude Code). Tokens stay in local
// variables here and never leave this file: not in logs, storage, posts or notifications.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { steps } from './crash'
import { tr } from './i18n'
import { orcaCli } from './platform'
import { needsRenewal, realRenewer, type Expiry, type RenewRecord } from './renew'
import { runFile } from './run'
import type { AccountUsage, Credits, ModelQuota } from './scoring'
import { botChatsOf, botNamesOf, type BotChat } from './stuck'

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
  /** Where each renewal's outcome goes as it happens (the worker keeps the history). */
  onRenewal?(sink: (entry: RenewRecord) => void): void
  /** Every bot's chats on this computer, closed ones included (`orca bot list`, then `orca bot
   *  chats` for each bot), for their titles. */
  botChats?(): Promise<BotChat[]>
}

function run(file: string, args: string[], timeoutMs = 20_000, env?: Record<string, string | undefined>): Promise<string> {
  return runFile(file, args, { timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(env ? { env } : {}) })
}

async function orcaJson(args: string[]): Promise<any> {
  const out = await run(orcaCli(), [...args, '--json'])
  const parsed = JSON.parse(out)
  if (!parsed.ok) throw new Error(parsed.error?.message ?? 'orca CLI failed')
  return parsed.result
}

type Credential = Expiry & { token: string }

/** Claude Code's stored sign-in, `{ claudeAiOauth: { accessToken, expiresAt, … } }`, the same in
 *  the macOS keychain and in `.credentials.json`; null when it holds no access token. */
function credentialOf(raw: string): Credential | null {
  const oauth = JSON.parse(raw)?.claudeAiOauth
  const token = oauth?.accessToken
  if (typeof token !== 'string' || !token) return null
  return {
    token,
    expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null,
    signInExpiresAt: typeof oauth.refreshTokenExpiresAt === 'number' ? oauth.refreshTokenExpiresAt : null
  }
}

/** Where the sign-in is read from: the macOS keychain there, Claude Code's `.credentials.json`
 *  elsewhere (Windows). Tests pick one through `useCredentialSource`. */
let source: 'keychain' | 'file' = process.platform === 'darwin' ? 'keychain' : 'file'

/** Test hook: read sign-ins from the keychain or from `.credentials.json`. */
export function useCredentialSource(next: 'keychain' | 'file'): void {
  source = next
}

/** The account's sign-in, read only. Claude Code looks under the config dir itself and, for an
 *  older layout, its `.claude` folder; so does this. */
async function readCredential(home: string): Promise<Credential | null> {
  for (const dir of [home, `${home}/.claude`]) {
    try {
      let raw: string
      if (source === 'file') {
        raw = await readFile(`${dir}/.credentials.json`, 'utf8')
      } else {
        // Same lookup as Claude Code: the service is suffixed with sha256(config dir)[:8].
        const service = `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`
        raw = await run('security', ['find-generic-password', '-s', service, '-w'])
      }
      const credential = credentialOf(raw)
      if (credential) return credential
    } catch {
      // Not under this directory's name; try the next.
    }
  }
  return null
}

/** The account's expiry times without its token, as the renewer and tests see them. */
export async function signInExpiry(home: string): Promise<Expiry | null> {
  const credential = await readCredential(home)
  return credential && { expiresAt: credential.expiresAt, signInExpiresAt: credential.signInExpiresAt }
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

/** Where renewals are reported; the worker points it at orca.log. Never gets a token. */
let log: (line: string) => void = () => {}
export function setBackendLog(fn: (line: string) => void): void {
  log = fn
}

let renewalSink: (entry: RenewRecord) => void = () => {}

/** Renews idle accounts through Claude Code (see renew.ts). It is handed expiry times only. */
const renewer = realRenewer(
  signInExpiry,
  (line) => log(line),
  (entry) => renewalSink(entry)
)

/** Test hook: forget remembered renewal failures. */
export function resetRenewals(): void {
  renewer.reset()
}

/** The longest a usage read waits for its account's renewal (Claude Code's run, its deadline and
 *  the network check fit in it). Past it the read goes on with the sign-in as it is, and the
 *  renewal finishes in the background for the next refresh: one slow Claude Code must not hold up
 *  every account's numbers, failover included. */
export const RENEW_WAIT_MS = 75_000
let renewWaitMs = RENEW_WAIT_MS

/** Test hook: how long a usage read waits for a renewal. */
export function setRenewWait(ms: number): void {
  renewWaitMs = ms
}

/** The wait before the usage request is sent again after a network error. */
let networkRetryMs = 3000
/** Test hook: that wait. */
export function setNetworkRetry(ms: number): void {
  networkRetryMs = ms
}

/** `job`, or nothing once `ms` have passed (the job goes on). True when it ended in time; a failed
 *  job counts as ended (the usage read goes on with the credential it has). */
async function within(job: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([job.then(() => true, () => true), late])
  } finally {
    clearTimeout(timer)
  }
}

/** Lets go of an answer's body that will not be read, so its connection is freed now. */
function discard(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined)
  } catch {
    // Already read or gone.
  }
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

/** Per-model weekly quotas: the `limits[]` entries of kind `weekly_scoped` that name a model
 *  (`scope.model.display_name`, e.g. "Fable"). Undefined when the answer has no `limits` list, so
 *  "no Fable on this plan" is never guessed from a missing field. */
export function modelQuotas(body: any): ModelQuota[] | undefined {
  if (!Array.isArray(body?.limits)) return undefined
  const quotas: ModelQuota[] = []
  for (const limit of body.limits) {
    if (limit?.kind !== 'weekly_scoped') continue
    const model = limit.scope?.model
    const name = [model?.display_name, model?.id].find((v) => typeof v === 'string' && v.trim())
    if (!name) continue
    const used = typeof limit.percent === 'number' ? limit.percent : typeof limit.percent_precise === 'number' ? limit.percent_precise : null
    quotas.push({ model: name.trim(), used, resetsAt: time(limit.resets_at) })
  }
  return quotas
}

/** Usage credits from `extra_usage` (amounts in minor units), or `spend` when that is missing.
 *  Usable means on, under the monthly limit, and not marked unable to pay. */
export function credits(body: any): Credits | undefined {
  const extra = body?.extra_usage
  if (extra && typeof extra === 'object' && typeof extra.is_enabled === 'boolean') {
    const scale = 10 ** (typeof extra.decimal_places === 'number' ? extra.decimal_places : 2)
    const used = typeof extra.used_credits === 'number' ? extra.used_credits / scale : null
    const limit = typeof extra.monthly_limit === 'number' ? extra.monthly_limit / scale : null
    const reached = extra.spend_limit_reached === true || (limit !== null && used !== null && used >= limit)
    const blocked = extra.credits_can_pay === 'no' || extra.user_disabled === true || !!extra.disabled_reason
    const currency = typeof extra.currency === 'string' ? extra.currency : null
    return { enabled: extra.is_enabled, usable: extra.is_enabled && !reached && !blocked, used, limit, currency }
  }
  const spend = body?.spend
  if (spend && typeof spend === 'object' && typeof spend.enabled === 'boolean') {
    const amount = (v: any) => (typeof v?.amount_minor === 'number' ? v.amount_minor / 10 ** (typeof v.exponent === 'number' ? v.exponent : 2) : null)
    const used = amount(spend.used)
    const limit = amount(spend.limit)
    const reached = limit !== null && used !== null && used >= limit
    const currency = typeof spend.used?.currency === 'string' ? spend.used.currency : null
    return { enabled: spend.enabled, usable: spend.enabled && !reached && !spend.disabled_reason, used, limit, currency }
  }
  return undefined
}

/** The usage endpoint's answer as the plugin keeps it (never a token). */
export function readUsage(body: any): Pick<AccountUsage, 'fiveHour' | 'fiveHourResetsAt' | 'sevenDay' | 'sevenDayResetsAt' | 'locked' | 'modelQuotas' | 'credits'> {
  const quotas = modelQuotas(body)
  const pay = credits(body)
  return {
    fiveHour: typeof body.five_hour?.utilization === 'number' ? body.five_hour.utilization : null,
    fiveHourResetsAt: time(body.five_hour?.resets_at),
    sevenDay: typeof body.seven_day?.utilization === 'number' ? body.seven_day.utilization : null,
    sevenDayResetsAt: time(body.seven_day?.resets_at),
    ...lockedReason(body),
    ...(quotas ? { modelQuotas: quotas } : {}),
    ...(pay ? { credits: pay } : {})
  }
}

export const realBackend: Backend = {
  onRenewal(sink) {
    renewalSink = sink
  },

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

  async botChats() {
    const chats: BotChat[] = []
    let failed: unknown = null
    let answered = false
    for (const bot of botNamesOf(await orcaJson(['bot', 'list']))) {
      try {
        chats.push(...botChatsOf(bot, await orcaJson(['bot', 'chats', '--bot', bot, '--all'])))
        answered = true
      } catch (error) {
        // One bot that does not answer leaves the others' chats named.
        failed ??= error
      }
    }
    if (failed && !answered) throw failed
    return chats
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
    if (!credential) {
      const error =
        source === 'file'
          ? tr('no sign-in found in .credentials.json: log in to this account once', '.credentials.json 里没有找到登录凭据：先用这个账号登录一次')
          : tr('no sign-in found in the keychain', '钥匙串里没有找到登录凭据')
      return { ...base, errorKind: 'auth', error }
    }
    if (needsRenewal(credential, now)) {
      // An idle account's access token lapses after a few hours; have Claude Code renew it.
      const end = steps.begin('renew')
      const renewal = renewer.renewIfDue(account.home, account.team, credential)
      renewal.then(end, end)
      if (!(await within(renewal, renewWaitMs))) {
        log(`renew ${account.team}: still running after ${Math.round(renewWaitMs / 1000)}s; reading usage without waiting for it`)
      }
      credential = (await readCredential(account.home)) ?? credential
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
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, networkRetryMs))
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
    // Whether Anthropic's API answers at all: a renewal asks it first while it does not.
    renewer.noteNetwork(!!response)
    if (!response) return { ...base, ...signIn, errorKind: 'network', error: tr('network request failed', '网络请求失败') }
    if (response.status !== 200) discard(response)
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
    let body: any
    try {
      body = await response.json()
    } catch (error) {
      // The connection dropped or timed out while the answer was arriving, or it was not JSON:
      // this account has no numbers this time, the others still do.
      const name = (error as { name?: unknown })?.name
      return name === 'SyntaxError'
        ? { ...base, ...signIn, errorKind: 'http', error: tr('usage endpoint returned an unreadable answer', '用量接口返回的内容读不了') }
        : { ...base, ...signIn, errorKind: 'network', error: tr('network request failed', '网络请求失败') }
    }
    return { ...base, ...signIn, ...readUsage(body) }
  }
}
