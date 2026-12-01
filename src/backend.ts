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

function run(file: string, args: string[], timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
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

async function readToken(home: string): Promise<string | null> {
  // Same lookup as Claude Code: the service is suffixed with sha256(config dir)[:8].
  for (const dir of [home, `${home}/.claude`]) {
    const service = `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`
    try {
      const raw = await run('security', ['find-generic-password', '-s', service, '-w'])
      const token = JSON.parse(raw)?.claudeAiOauth?.accessToken
      if (typeof token === 'string' && token) return token
    } catch {
      // Not under this directory's name; try the next.
    }
  }
  return null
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
    const token = await readToken(account.home)
    if (!token) return { ...base, errorKind: 'auth', error: tr('no sign-in found in the keychain', '钥匙串里没有找到登录凭据') }
    let response: Response | null = null
    // One retry: the endpoint rate-limits bursts, and all accounts are read at once.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000))
      try {
        response = await fetch('https://api.anthropic.com/api/oauth/usage', {
          headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
          signal: AbortSignal.timeout(20_000)
        })
      } catch {
        response = null
        continue
      }
      if (response.status !== 429) break
    }
    if (!response) return { ...base, errorKind: 'network', error: tr('network request failed', '网络请求失败') }
    if (response.status === 429) return { ...base, errorKind: 'rate', error: tr('usage endpoint rate-limited (429)', '用量接口限流（429）') }
    if (response.status === 401) return { ...base, errorKind: 'expired', error: tr('sign-in expired', '登录已过期') }
    if (!response.ok) {
      return { ...base, errorKind: 'http', error: tr(`usage endpoint returned ${response.status}`, `用量接口返回 ${response.status}`) }
    }
    const body: any = await response.json()
    return {
      ...base,
      fiveHour: typeof body.five_hour?.utilization === 'number' ? body.five_hour.utilization : null,
      fiveHourResetsAt: time(body.five_hour?.resets_at),
      sevenDay: typeof body.seven_day?.utilization === 'number' ? body.seven_day.utilization : null,
      sevenDayResetsAt: time(body.seven_day?.resets_at),
      ...lockedReason(body)
    }
  }
}
