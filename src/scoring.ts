// Pure rules for picking an account: no I/O, so tests can drive them directly.
import { tr } from './i18n'

export type AccountUsage = {
  id: string
  team: string
  fiveHour: number | null
  fiveHourResetsAt: number | null
  sevenDay: number | null
  sevenDayResetsAt: number | null
  /** Why usage is missing (no credentials, expired token, network); never holds a token. */
  error?: string
  /** What kind of failure `error` is, so the panel can say how to fix it. */
  errorKind?: 'auth' | 'expired' | 'rate' | 'network' | 'http'
  /** Set when the usage endpoint reports a window locked (its `locked_reason`). */
  locked?: string
  /** When these numbers were read from the usage endpoint. */
  fetchedAt?: number
  /** Set when these numbers are carried over from an earlier refresh: why the new one failed. */
  stale?: string
  /** When the account's sign-in lapses and it must log in again (about 30 days after login). */
  signInExpiresAt?: number
  /** Weekly quotas of single models (the usage endpoint's `limits[]` of kind `weekly_scoped`), such as
   *  Fable's. An empty list: the plan has none. Undefined: the endpoint listed no limits, so unknown. */
  modelQuotas?: ModelQuota[]
  /** Usage credits ("extra usage"): real money that pays once plan quota runs out. Undefined when unknown. */
  credits?: Credits
}

/** One model's weekly quota: percent of its own allowance used, and when it resets. */
export type ModelQuota = { model: string; used: number | null; resetsAt: number | null }

/** Usage credits: whether they are on, whether they can still pay (on, under the monthly limit,
 *  not blocked), and this month's spend in currency units. */
export type Credits = { enabled: boolean; usable: boolean; used: number | null; limit: number | null; currency: string | null }

/** Warn this long before a sign-in lapses. */
export const SIGN_IN_WARN_MS = 3 * 24 * 60 * 60_000

/** Accounts whose sign-in lapses within SIGN_IN_WARN_MS (still valid now), soonest first. */
export function signInsExpiringSoon<T extends Pick<AccountUsage, 'signInExpiresAt'>>(rows: readonly T[], now = Date.now()): T[] {
  return rows
    .filter((row) => row.signInExpiresAt !== undefined && row.signInExpiresAt > now && row.signInExpiresAt - now <= SIGN_IN_WARN_MS)
    .sort((a, b) => a.signInExpiresAt! - b.signInExpiresAt!)
}

/** "in 2 days" / "in 5 hours" for a sign-in expiry. */
export function signInLeft(expiresAt: number, now = Date.now()): string {
  const hours = Math.max(1, Math.round((expiresAt - now) / 3_600_000))
  if (hours < 48) return tr(`in ${hours} h`, `${hours} 小时后`)
  const days = Math.round(hours / 24)
  return tr(`in ${days} days`, `${days} 天后`)
}

/** Where switching looks for an account: 'fable' runs Fable on plan quota (its weekly quota counts),
 *  'opus' goes by 5h/7d alone (Fable not counted), 'paid' pays with usage credits (real money). */
export type Stage = 'fable' | 'opus' | 'paid'

/** A switching mode: its stages, best first. Switching uses the first stage that has an account. */
export type Mode = 'fable-opus-paid' | 'fable-paid-opus' | 'opus-paid'

export const MODES: Record<Mode, readonly Stage[]> = {
  'fable-opus-paid': ['fable', 'opus', 'paid'],
  'fable-paid-opus': ['fable', 'paid', 'opus'],
  'opus-paid': ['opus', 'paid']
}
export const MODE_KEYS = Object.keys(MODES) as Mode[]
export const DEFAULT_MODE: Mode = 'fable-opus-paid'

export function isMode(value: unknown): value is Mode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODES, value)
}

/** The stored mode, or the one an earlier "Sessions use Fable" choice maps to: off → Opus first;
 *  on or never set → Fable first. */
export function storedMode(mode: unknown, needFable: unknown): Mode {
  if (isMode(mode)) return mode
  return needFable === false ? 'opus-paid' : DEFAULT_MODE
}

export type Rules = {
  /** 候选上限: an account may become the new default only while 5h use is below this percent. */
  fiveHourSkip: number
  /** 候选上限 for the 7-day window. */
  sevenDaySkip: number
  /** 切换门槛: with quota left, switch only when the best score beats the current by this much. */
  switchMarginPercent: number
  /** 切走阈值: leave the current default at once when its 5h use reaches this percent. */
  leaveFiveHour: number
  /** 切走阈值 for the 7-day window. */
  leaveSevenDay: number
  /** The switching mode: the panel's own preference, kept in the plugin's storage. */
  mode?: Mode
  /** The stage accounts are judged by right now (see activeRules); unset: the mode's first. */
  stage?: Stage
  /** Before 1.3.9, "Sessions use Fable": read only when `mode` is missing (false → Opus first). */
  needFable?: boolean
}

export const DEFAULT_RULES: Rules = {
  fiveHourSkip: 80,
  sevenDaySkip: 95,
  switchMarginPercent: 30,
  leaveFiveHour: 95,
  leaveSevenDay: 100
}

export function modeOf(rules: Rules): Mode {
  return rules.mode ?? storedMode(undefined, rules.needFable)
}

export function stagesOf(rules: Rules): readonly Stage[] {
  return MODES[modeOf(rules)]
}

/** The stage the rules judge by: the one set, else the mode's first. */
export function stageOf(rules: Rules): Stage {
  return rules.stage ?? stagesOf(rules)[0]
}

export function withStage(rules: Rules, stage: Stage): Rules {
  return { ...rules, stage }
}

/** Whether Fable counts: in the Fable stage. For the rules as set (no stage), whether the mode puts
 *  Fable first, that is, whether sessions run Fable. */
export function needsFable(rules: Rules): boolean {
  return stageOf(rules) === 'fable'
}

/** "Fable", "Opus", "usage credits". */
export function stageName(stage: Stage): string {
  return stage === 'fable' ? 'Fable' : stage === 'opus' ? 'Opus' : tr('usage credits', '用量付费')
}

/** The mode's short name: "Fable first", "Stick to Fable", "Opus first". */
export function modeName(mode: Mode): string {
  return mode === 'fable-opus-paid' ? tr('Fable first', 'Fable 优先') : mode === 'fable-paid-opus' ? tr('Stick to Fable', '坚持 Fable') : tr('Opus first', 'Opus 为主')
}

/** "Fable → Opus → usage credits". */
export function modeChain(mode: Mode): string {
  return MODES[mode].map(stageName).join(' → ')
}

/** Fable is told apart by the limit's model name ("Fable", "Fable 5.2"), never by a fixed id. */
export function isFable(model: string): boolean {
  return /\bfable\b/i.test(model)
}

/** The account's Fable weekly quota (the most used one if several are listed); null when its plan
 *  has none; undefined when the usage endpoint did not say. */
export function fableQuota(row: Pick<AccountUsage, 'modelQuotas'>): ModelQuota | null | undefined {
  if (!row.modelQuotas) return undefined
  const fable = row.modelQuotas.filter((quota) => isFable(quota.model))
  if (fable.length === 0) return null
  return fable.reduce((a, b) => ((b.used ?? 0) > (a.used ?? 0) ? b : a))
}

/** Whether the account's usage credits can pay now: on, under the monthly limit, able to pay, not
 *  turned off by the person (the backend works this out). */
export function creditsUsable(row: Pick<AccountUsage, 'credits'>): boolean {
  return row.credits?.usable === true
}

/** Usage credits left this month in currency units; no monthly limit counts as plenty (a million). */
export function creditsLeft(row: Pick<AccountUsage, 'credits'>): number {
  const credits = row.credits
  if (!credits) return 0
  return credits.limit === null ? 1_000_000 : Math.max(0, credits.limit - (credits.used ?? 0))
}

/** What the account can do with Fable on its plan, whatever the rules: 'plan' on its own Fable
 *  quota, 'none' not at all (none in the plan, or used up), 'unknown' when the endpoint did not say.
 *  Usage credits do not count: the plugin never picks an account to pay for Fable. */
export type FableState = 'plan' | 'none' | 'unknown'

export function fableState(row: Pick<AccountUsage, 'modelQuotas'>): FableState {
  const quota = fableQuota(row)
  if (quota === undefined) return 'unknown'
  return quota && (quota.used ?? 0) < 100 ? 'plan' : 'none'
}

/** "$120.50" for an amount of usage credits. */
export function money(amount: number | null, currency: string | null): string {
  if (amount === null) return '—'
  const text = Number.isInteger(amount) ? String(amount) : amount.toFixed(2)
  return !currency || currency === 'USD' ? `$${text}` : `${text} ${currency}`
}

/** "$120.50 / $200": usage credits spent this month, of the monthly limit. */
export function creditsSpent(credits: Credits): string {
  return `${money(credits.used ?? 0, credits.currency)}${credits.limit === null ? '' : ` / ${money(credits.limit, credits.currency)}`}`
}

/** "on, $120.50 / $200 this month", "at its limit, …", "off" or "unknown". */
export function creditsText(credits: Credits | undefined): string {
  if (!credits) return tr('unknown', '未知')
  if (!credits.enabled) return tr('off', '没开')
  const spent = creditsSpent(credits)
  return credits.usable ? tr(`on, ${spent} this month`, `开着，本月 ${spent}`) : tr(`at its limit or blocked, ${spent} this month`, `已到上限或不能付费，本月 ${spent}`)
}

/** A leave threshold below the candidate limit would leave an account that may still be picked
 *  back (ping-pong), so it is raised to the candidate limit. */
export function effectiveRules(rules: Rules): Rules {
  return {
    ...rules,
    leaveFiveHour: Math.max(rules.leaveFiveHour, rules.fiveHourSkip),
    leaveSevenDay: Math.max(rules.leaveSevenDay, rules.sevenDaySkip)
  }
}

const HOUR = 3_600_000
const WEEK_HOURS = 168

/** Why an account may not become the new default by its 5h/7d numbers (over its 候选上限, locked,
 *  no data), or null. Fable is judged separately (fableSkip). */
export function quotaSkip(row: AccountUsage, rules: Rules): string | null {
  if (row.error) return row.error
  if (row.locked) return tr(`locked (${row.locked})`, `已锁定（${row.locked}）`)
  if (row.fiveHour === null) return tr('no usage data', '没有用量数据')
  if (row.fiveHour >= rules.fiveHourSkip) return tr(`5h at ${pct(row.fiveHour)}`, `5h 已用 ${pct(row.fiveHour)}`)
  if ((row.sevenDay ?? 0) >= rules.sevenDaySkip) return tr(`7d at ${pct(row.sevenDay)}`, `7d 已用 ${pct(row.sevenDay)}`)
  return null
}

/** Why the account cannot take Fable sessions on its plan quota (none on the plan, or at the 7d
 *  candidate limit), or null: also when Fable is not needed or the endpoint did not say. */
export function fableSkip(row: AccountUsage, rules: Rules): string | null {
  if (!needsFable(rules)) return null
  const quota = fableQuota(row)
  if (quota === undefined) return null
  if (quota === null) return tr('cannot use Fable', '不能用 Fable')
  if ((quota.used ?? 0) >= rules.sevenDaySkip) return tr(`Fable at ${pct(quota.used)}`, `Fable 已用 ${pct(quota.used)}`)
  return null
}

/** Why the account's usage credits cannot pay, or null when they can. */
export function paidSkip(row: AccountUsage): string | null {
  if (creditsUsable(row)) return null
  if (!row.credits) return tr('usage credits unknown', '用量额度未知')
  if (!row.credits.enabled) return tr('usage credits off', '没开用量额度')
  return tr('usage credits at their limit or blocked', '用量额度已到上限或不能付费')
}

/** Why an account may not become the new default in the rules' stage, or null when it may: by its
 *  5h/7d (and in the Fable stage its Fable) numbers, or in the paid stage by its usage credits. The
 *  current default is not left for this reason: only the leave threshold or the score gap do. */
export function skipReason(row: AccountUsage, rules: Rules): string | null {
  if (stageOf(rules) === 'paid') {
    if (row.error) return row.error
    if (row.locked) return tr(`locked (${row.locked})`, `已锁定（${row.locked}）`)
    return paidSkip(row)
  }
  return quotaSkip(row, rules) ?? fableSkip(row, rules)
}

/** Quota left per hour until the window resets: bigger is better. */
function rate(used: number | null, resetsAt: number | null, now: number): number {
  const remaining = Math.max(0, 100 - (used ?? 0))
  const hours = resetsAt === null ? WEEK_HOURS : Math.max(0.5, (resetsAt - now) / HOUR)
  return remaining / hours
}

/** Remaining 7-day quota per hour left until the 7-day window resets: bigger is better. In the
 *  Fable stage, the smaller of that and the same for Fable's weekly quota (0 without one): a Fable
 *  session spends both, and whichever runs short first decides. In the paid stage, the usage
 *  credits left this month. */
export function score(row: AccountUsage, now: number, rules: Rules = DEFAULT_RULES): number {
  if (stageOf(rules) === 'paid') return creditsLeft(row)
  const week = rate(row.sevenDay, row.sevenDayResetsAt, now)
  if (!needsFable(rules)) return week
  const quota = fableQuota(row)
  if (quota === undefined) return week
  if (quota === null) return 0
  return Math.min(week, rate(quota.used, quota.resetsAt, now))
}

/** The Fable half of the score, for the panel's explanation; null when it does not apply. */
export function fableScore(row: AccountUsage, now: number): number | null {
  const quota = fableQuota(row)
  return quota ? rate(quota.used, quota.resetsAt, now) : null
}

/** `disabled`: the person disabled the account in the panel (disabled.ts). It is never picked, and
 *  it counts for nothing in the rules: its `skip` says so. `onlyEnabled`: it is of the last enabled
 *  team, so it cannot be disabled (one stays enabled; two entries of one team both carry it). Set
 *  by the worker, which knows the teams; the panel greys its Disable button by it. */
export type Ranked = AccountUsage & { score: number; skip: string | null; disabled?: boolean; onlyEnabled?: boolean }

/** The skip reason of a disabled account. */
export function disabledSkip(): string {
  return tr('disabled', '已禁用')
}

/** The accounts switching may use: every one the person has not disabled. */
export function enabledOf<T extends { id: string }>(rows: readonly T[], disabled: ReadonlySet<string>): T[] {
  return disabled.size === 0 ? [...rows] : rows.filter((row) => !disabled.has(row.id))
}

/** The current default as the rules see it: null when it is disabled (it serves no stage). */
export function enabledCurrent(currentId: string | null, disabled: ReadonlySet<string>): string | null {
  return currentId !== null && disabled.has(currentId) ? null : currentId
}

/** Every account ranked for the panel: the enabled ones under the rules that apply among them
 *  (activeRules), best first, then the disabled ones, marked and skipped. */
export function rankAccounts(rows: readonly AccountUsage[], disabled: ReadonlySet<string>, currentId: string | null, rules: Rules, now: number): Ranked[] {
  const live = enabledOf(rows, disabled)
  const active = activeRules(live, enabledCurrent(currentId, disabled), rules)
  const off = rank(rows.filter((row) => disabled.has(row.id)), active, now).map((row) => ({ ...row, skip: disabledSkip(), disabled: true }))
  return [...rank(live, active, now), ...off]
}

/** The default is a disabled account: where to move to, by the usual rules among the enabled
 *  accounts (the first stage of the mode with a candidate, its best one). Null when no enabled
 *  account can be picked now; `pays` when the one found is paid for with usage credits. */
export function leaveDisabled(rows: readonly AccountUsage[], disabled: ReadonlySet<string>, rules: Rules, now: number): { to: Ranked; pays: boolean } | null {
  const live = enabledOf(rows, disabled)
  const stage = activeStage(live, null, rules)
  if (!stage) return null
  const to = pickBest(live, withStage(rules, stage), now)
  return to ? { to, pays: stage === 'paid' } : null
}

/** Every account with its score and skip reason under exactly these rules, best first; skipped
 *  ones last. Callers that judge live accounts pass activeRules(...), so Fable counts only while
 *  some account can run it on plan quota. */
export function rank(rows: readonly AccountUsage[], rules: Rules, now: number): Ranked[] {
  return rows
    .map((row) => ({ ...row, score: score(row, now, rules), skip: skipReason(row, rules) }))
    .sort((a, b) => (a.skip ? 1 : 0) - (b.skip ? 1 : 0) || b.score - a.score)
}

/** The best account that is not skipped, optionally leaving one out. */
export function pickBest(
  rows: readonly AccountUsage[],
  rules: Rules,
  now: number,
  excludeId?: string | null
): Ranked | null {
  return rank(rows, rules, now).find((row) => !row.skip && row.id !== excludeId) ?? null
}

/** Whether the account can run Fable on its plan quota right now (its Fable under the leave
 *  threshold). True when Fable is not needed or unknown. Usage credits do not count. */
export function canRunFable(row: AccountUsage, rules: Rules): boolean {
  if (!needsFable(rules)) return true
  const quota = fableQuota(row)
  if (quota === undefined) return true
  return !!quota && (quota.used ?? 0) < effectiveRules(rules).leaveSevenDay
}

/** Whether Fable sessions on this account would be paid with usage credits (real money): Fable is
 *  wanted, its plan has none left, and its credits are on and can pay. Anthropic charges them by
 *  itself; the plugin can only say so. */
export function runsOnCredits(row: AccountUsage, rules: Rules): boolean {
  if (!needsFable(rules) || !creditsUsable(row)) return false
  const quota = fableQuota(row)
  return quota === null || (!!quota && (quota.used ?? 0) >= effectiveRules(rules).leaveSevenDay)
}

/** Whether the account may become the new default in this stage. */
export function stageCandidate(row: AccountUsage, rules: Rules, stage: Stage): boolean {
  return !skipReason(row, withStage(rules, stage))
}

/** Whether the current default can go on in this stage: it has numbers and has not reached the
 *  stage's leave threshold (5h/7d, its Fable in the Fable stage, its usage credits in the paid one). */
export function stageKeeps(row: AccountUsage, rules: Rules, stage: Stage): boolean {
  return !row.error && !exhaustedReason(row, withStage(rules, stage))
}

/** The stage switching runs by now: the first of the mode's stages with an account to use, that is
 *  a candidate, or the current default still under that stage's leave thresholds (so it is not
 *  dropped from a stage it can still serve). Null when no stage has one. */
export function activeStage(rows: readonly AccountUsage[], currentId: string | null, rules: Rules): Stage | null {
  for (const stage of stagesOf(rules)) {
    if (rows.some((row) => stageCandidate(row, rules, stage) || (row.id === currentId && stageKeeps(row, rules, stage)))) return stage
  }
  return null
}

/** The rules switching runs by now: those of the active stage. With no stage usable, those of the
 *  mode's first stage, under which no account can be picked, so nothing switches. */
export function activeRules(rows: readonly AccountUsage[], currentId: string | null, rules: Rules): Rules {
  return withStage(rules, activeStage(rows, currentId, rules) ?? stagesOf(rules)[0])
}

/** For a stage no account can serve now: the account that gets back into it first, and when (the
 *  latest of the resets it waits for: Fable, 5h and 7d over their candidate limits). Null when none
 *  is known; usage credits renew monthly on a day the usage endpoint does not give. */
export function comesBack(rows: readonly AccountUsage[], rules: Rules, stage: Stage, now: number): { at: number; team: string } | null {
  if (stage === 'paid') return null
  let first: { at: number; team: string } | null = null
  for (const row of rows) {
    if (row.error || row.locked) continue
    const waits: (number | null)[] = []
    if (stage === 'fable') {
      const quota = fableQuota(row)
      if (quota === null) continue
      if (quota && (quota.used ?? 0) >= rules.sevenDaySkip) waits.push(quota.resetsAt)
    }
    if ((row.fiveHour ?? 0) >= rules.fiveHourSkip) waits.push(row.fiveHourResetsAt)
    if ((row.sevenDay ?? 0) >= rules.sevenDaySkip) waits.push(row.sevenDayResetsAt)
    if (waits.some((at) => at === null)) continue
    const at = Math.max(now, ...(waits as number[]))
    if (!first || at < first.at) first = { at, team: row.team }
  }
  return first
}

/** Why no account can run Fable on plan quota, for wording: 'used' (every plan that has Fable used
 *  it up), 'noPlan' (no plan has Fable), 'busy' (some still have Fable but are over 5h/7d limits). */
export function fableOutReason(rows: readonly AccountUsage[], rules: Rules): 'used' | 'noPlan' | 'busy' {
  const known = rows.filter((row) => !row.error && fableQuota(row) !== undefined)
  if (known.length === 0) return 'busy'
  if (known.every((row) => fableQuota(row) === null)) return 'noPlan'
  const left = known.some((row) => {
    const quota = fableQuota(row)
    return !!quota && (quota.used ?? 0) < rules.sevenDaySkip && !row.locked
  })
  return left ? 'busy' : 'used'
}

/** `urgent`: the current default cannot go on (locked, no Fable in the Fable stage, usage credits
 *  that cannot pay, or it is not a managed account), so the switch runs at once. Otherwise another
 *  account is only better by the switch gap, and the switch can wait until every session is quiet. */
export type Decision = { switchTo: Ranked | null; reason: string; urgent: boolean }

/** Whether to move new sessions from `currentId` to the best account. */
export function decide(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): Decision {
  const found = activeStage(rows, currentId, rules)
  const stage = found ?? stagesOf(rules)[0]
  const active = withStage(rules, stage)
  const ranked = rank(rows, active, now)
  const best = ranked.find((row) => !row.skip) ?? null
  if (!best) {
    // A stage in use without a candidate: only the current default still serves it, so it stays.
    if (!found) return { switchTo: null, reason: tr('no candidate account', '没有可选的账号'), urgent: false }
    return {
      switchTo: null,
      urgent: false,
      reason:
        stage === 'fable'
          ? tr('no other account can run Fable; the current one keeps it', '没有别的账号能跑 Fable，留在当前账号')
          : stage === 'paid'
            ? tr('no other account can pay; the current one keeps paying', '没有别的账号能付费，留在当前账号')
            : tr('no other account has 5h/7d quota; the current one keeps going', '没有别的账号有 5h/7d 额度，留在当前账号')
    }
  }
  if (best.id === currentId) return { switchTo: null, reason: tr('current account is already the best', '当前账号已是最优'), urgent: false }
  const current = ranked.find((row) => row.id === currentId)
  if (!current) return { switchTo: best, reason: tr('current account is not in the list', '当前账号不在列表里'), urgent: true }
  // Missing data (rate limit, network) says nothing about the account: wait for the next refresh.
  if (current.error) return { switchTo: null, reason: tr(`no data for the current account (${current.error})`, `当前账号没有数据（${current.error}）`), urgent: false }
  // Over the candidate limit is no reason to leave: the current account keeps working up to its
  // leave threshold (failover). A locked one cannot work at all, so move even without failover.
  if (current.locked) return { switchTo: best, reason: tr(`current account is locked (${current.locked})`, `当前账号已锁定（${current.locked}）`), urgent: true }
  // Likewise one that cannot serve the stage at all: no Fable on its plan in the Fable stage...
  if (!canRunFable(current, active)) {
    return { switchTo: best, reason: tr(`current account cannot run Fable; ${displayTeam(best.team)} can`, `当前账号不能用 Fable，${displayTeam(best.team)} 能用`), urgent: true }
  }
  if (stage === 'paid') {
    // ...or usage credits that cannot pay. One paying account is as good as another: no ping-pong.
    if (!creditsUsable(current)) {
      return { switchTo: best, reason: tr(`current account cannot pay with usage credits; ${displayTeam(best.team)} can`, `当前账号的用量额度不能付费，${displayTeam(best.team)} 能`), urgent: true }
    }
    return { switchTo: null, reason: tr('the current account pays with usage credits; no switching between paying accounts', '当前账号在用用量额度付费，不在付费账号之间来回换'), urgent: false }
  }
  const needed = current.score * (1 + rules.switchMarginPercent / 100)
  if (best.score >= needed) {
    const what = needsFable(active) && fableQuota(best) ? tr('score (7d and Fable)', '评分（7d 和 Fable）') : tr('score', '评分')
    return {
      switchTo: best,
      urgent: false,
      reason: tr(
        `${displayTeam(best.team)} ${what} ${best.score.toFixed(2)}, over ${rules.switchMarginPercent}% above the current ${current.score.toFixed(2)}`,
        `${displayTeam(best.team)} ${what} ${best.score.toFixed(2)}，比当前 ${current.score.toFixed(2)} 高出 ${rules.switchMarginPercent}% 以上`
      )
    }
  }
  return { switchTo: null, reason: tr(`gap under ${rules.switchMarginPercent}%`, `差距不到 ${rules.switchMarginPercent}%`), urgent: false }
}

/** Why the current default must be left by its 5h/7d numbers (切走阈值 reached, or locked), or null. */
export function quotaExhausted(row: AccountUsage, rules: Rules): string | null {
  if (row.error) return null
  const { leaveFiveHour, leaveSevenDay } = effectiveRules(rules)
  if (row.locked) return tr(`locked (${row.locked})`, `已锁定（${row.locked}）`)
  if ((row.fiveHour ?? 0) >= leaveFiveHour) {
    return tr(`5h at ${pct(row.fiveHour)} (leave threshold ${leaveFiveHour}%)`, `5h 已用 ${pct(row.fiveHour)}（切走阈值 ${leaveFiveHour}%）`)
  }
  if ((row.sevenDay ?? 0) >= leaveSevenDay) {
    return leaveSevenDay >= 100
      ? tr('7d used up', '7d 已用满')
      : tr(`7d at ${pct(row.sevenDay)} (leave threshold ${leaveSevenDay}%)`, `7d 已用 ${pct(row.sevenDay)}（切走阈值 ${leaveSevenDay}%）`)
  }
  return null
}

/** Why the current default must be left for Fable's sake: its plan has no Fable, or its Fable
 *  quota reached the 7d leave threshold. Pass activeRules(...): while no account can run Fable on
 *  plan quota, Fable is no reason to leave. */
export function fableExhausted(row: AccountUsage, rules: Rules): string | null {
  if (row.error || !needsFable(rules)) return null
  const quota = fableQuota(row)
  if (quota === undefined) return null
  if (quota === null) return tr('cannot use Fable (plan has no Fable)', '不能用 Fable（套餐不含 Fable）')
  const { leaveSevenDay } = effectiveRules(rules)
  if ((quota.used ?? 0) < leaveSevenDay) return null
  return leaveSevenDay >= 100
    ? tr('Fable used up', 'Fable 已用满')
    : tr(`Fable at ${pct(quota.used)} (leave threshold ${leaveSevenDay}%)`, `Fable 已用 ${pct(quota.used)}（切走阈值 ${leaveSevenDay}%）`)
}

/** Why the current default must be left right now in the rules' stage (切走阈值 reached, locked,
 *  no Fable in the Fable stage, usage credits that cannot pay in the paid stage), or null. */
export function exhaustedReason(row: AccountUsage, rules: Rules = DEFAULT_RULES): string | null {
  if (stageOf(rules) === 'paid') {
    if (row.error) return null
    if (row.locked) return tr(`locked (${row.locked})`, `已锁定（${row.locked}）`)
    if (creditsUsable(row)) return null
    // Credits that were paying and stopped say so; otherwise the plan-quota reason it cannot go on.
    if (row.credits?.enabled) return paidSkip(row)
    const fable = stagesOf(rules).includes('fable') ? fableExhausted(row, withStage(rules, 'fable')) : null
    return quotaExhausted(row, rules) ?? fable ?? paidSkip(row)
  }
  return quotaExhausted(row, rules) ?? fableExhausted(row, rules)
}

/** Failover: the current default ran out, so move to the best other account at once, whatever
 *  the score gap. Null when the current account still has quota (or its numbers are missing).
 *  Judged by the active stage (activeRules): leaving a paying account for plan quota is at once. */
export function failover(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): { switchTo: Ranked | null; reason: string } | null {
  const current = rows.find((row) => row.id === currentId)
  const active = activeRules(rows, currentId, rules)
  const reason = current ? exhaustedReason(current, active) : null
  if (!current || !reason) return null
  return { switchTo: pickBest(rows, active, now, currentId), reason }
}

/** Polling: every minute once the current account is within 10 points of its 5h leave threshold
 *  (or, when Fable counts, within 5 points of the Fable one), otherwise the normal interval; a
 *  failed read doubles the fast delay (429 back-off). Pass activeRules(...). */
export function nextPoll(
  row: AccountUsage | undefined,
  baseMs: number,
  previousFastMs: number | null,
  rules: Rules = DEFAULT_RULES
): { delayMs: number; fast: boolean } {
  const known = row && !row.error ? row : undefined
  if (!known || !nearLeave(known, rules) || exhaustedReason(known, rules)) return { delayMs: baseMs, fast: false }
  const delayMs = known.stale ? Math.min(baseMs, (previousFastMs ?? 60_000) * 2) : 60_000
  return { delayMs, fast: true }
}

/** Which window brings the current account near its leave threshold: '5h', 'Fable', or null. */
export function nearLeave(row: AccountUsage, rules: Rules): '5h' | 'Fable' | null {
  if (stageOf(rules) === 'paid') return null
  if ((row.fiveHour ?? 0) >= fastPollFrom(rules)) return '5h'
  const quota = needsFable(rules) ? fableQuota(row) : undefined
  if (quota && (quota.used ?? 0) >= fableFastPollFrom(rules)) return 'Fable'
  return null
}

/** The 5h use from which the current account is checked every minute. */
export function fastPollFrom(rules: Rules): number {
  return Math.max(0, effectiveRules(rules).leaveFiveHour - 10)
}

/** The Fable use from which the current account is checked every minute: 5 points below its leave
 *  threshold (the 7d one), as a weekly quota moves slower than the 5h window. */
export function fableFastPollFrom(rules: Rules): number {
  return Math.max(0, effectiveRules(rules).leaveSevenDay - 5)
}

/** The rules in plain words, for the panel and tooltips. */
export function rulesText(rules: Rules): string {
  return rulesLines(rules).join(' ')
}

/** The rules, one sentence each: the mode and its stages, candidate limit, leave threshold, switch
 *  gap (and why it waits for idle sessions), usage credits. Pass the rules as set. */
export function rulesLines(rules: Rules): string[] {
  const r = effectiveRules(rules)
  const mode = modeOf(r)
  const fable = MODES[mode].includes('fable')
  const seven = r.leaveSevenDay >= 100 ? tr('its 7d is used up', '7d 用满') : tr(`7d reaches ${r.leaveSevenDay}%`, `7d 到 ${r.leaveSevenDay}%`)
  const fableLeave = r.leaveSevenDay >= 100 ? tr('its Fable is used up', 'Fable 用满') : tr(`its Fable reaches ${r.leaveSevenDay}%`, `Fable 到 ${r.leaveSevenDay}%`)
  const polls = fable ? tr(`5h ${fastPollFrom(r)}% or Fable ${fableFastPollFrom(r)}%`, `5h ${fastPollFrom(r)}%、Fable ${fableFastPollFrom(r)}%`) : `5h ${fastPollFrom(r)}%`
  return [
    tr(
      `Mode “${modeName(mode)}”: ${modeChain(mode)}. Switching uses the first stage that still has an account; once an earlier stage has one again, the next refresh goes back to it.`,
      `换号模式「${modeName(mode)}」：${modeChain(mode)}。按顺序用第一个还有账号可用的阶段；前面的阶段一恢复，下一次刷新就回去。`
    ),
    tr(
      `Candidate limit: only accounts under ${r.fiveHourSkip}% of 5h and ${r.sevenDaySkip}% of 7d can become the new default${fable ? `; in the Fable stage they also need their own Fable weekly quota, under ${r.sevenDaySkip}%` : ''}. In the paid stage, only usage credits that can still pay count.`,
      `候选上限：5h < ${r.fiveHourSkip}% 且 7d < ${r.sevenDaySkip}% 的账号才会被选成新默认${fable ? `；Fable 阶段还得有 Fable 周额度且 Fable < ${r.sevenDaySkip}%` : ''}。用量付费阶段只看用量额度还能不能付费。`
    ),
    tr(
      `Leave threshold: the current default is left at once when its 5h reaches ${r.leaveFiveHour}%, ${seven}, or it is locked${fable ? `; in the Fable stage also when ${fableLeave} or its plan has no Fable` : ''}; in the paid stage, when its usage credits stop paying. Going back from paying to plan quota is at once too (checked every minute from ${polls}).`,
      `切走阈值：当前账号 5h 到 ${r.leaveFiveHour}%、${seven}或被锁定时立即切走${fable ? `；Fable 阶段里${fableLeave}或套餐不含 Fable 也立即切走` : ''}；用量付费阶段里用量额度不能再付费时切走。从用量付费回到套餐额度也是立即换（${polls} 起每分钟检查）。`
    ),
    tr(
      `Switch gap: otherwise, switch only when another account scores ${r.switchMarginPercent}% higher, and only once every Claude session on this computer has been idle for an hour; paying accounts are not swapped for one another.`,
      `切换门槛：其余时候，最优账号评分要比当前高 ${r.switchMarginPercent}% 才换，而且要等本机所有 Claude 会话都空闲满 1 小时再换；付费账号之间不来回换。`
    ),
    tr(
      'Why it waits: each Claude team is its own organization. After a switch, open chats move to the new account on their next message, and there Claude cannot use its earlier thinking or the prompt cache, so it rereads the whole session (the chat says “Claude can’t use thinking from another organization”). That is Anthropic’s rule; the plugin cannot hide it. After an hour idle the cache has expired anyway, so switching then costs nothing extra.',
      '为什么要等：每个 Claude team 是一个单独的组织。换号后，开着的聊天在下一条消息时改用新号，在那边用不上之前的思考和提示缓存，要把整个会话重读一遍（聊天里会出现「Claude can’t use thinking from another organization」）。这是 Anthropic 的规则，插件去不掉。空闲满 1 小时后缓存本来就过期了，这时再换不多花额度。'
    ),
    tr(
      `Usage credits are real money: only the paid stage picks an account for them, the one with the most left this month first.${fable ? ' In the Opus stage, Fable sessions on a default account with usage credits on are still charged by Anthropic on its own; the plugin cannot stop that.' : ''}`,
      `用量额度是真钱：只有用量付费阶段才会为它选账号，本月剩得多的先用。${fable ? '在 Opus 阶段，如果默认账号开着用量额度，在它上面跑 Fable 仍会被 Anthropic 自动扣费，插件管不了。' : ''}`
    )
  ]
}

/** How the score is worked out, in plain words. Pass the rules as set. */
export function scoreLine(rules: Rules): string {
  return stagesOf(rules).includes('fable')
    ? tr(
        'Score = share of the 7-day quota left ÷ hours until it resets (in the Fable stage, the same for Fable’s weekly quota too, and the smaller counts); quota about to reset is used first. The paid stage ranks by usage credits left this month.',
        '评分 = 7 天额度剩余 ÷ 距重置小时数（Fable 阶段里 Fable 周额度也这样算一个，取小的那个）；快重置的额度先用。用量付费阶段按本月剩下的用量额度排。'
      )
    : tr(
        'Score = share of the 7-day quota left ÷ hours until it resets: quota that is about to reset is used first. The paid stage ranks by usage credits left this month.',
        '评分 = 7 天额度剩余 ÷ 距重置的小时数：快重置的额度先用。用量付费阶段按本月剩下的用量额度排。'
      )
}

export function pct(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${Math.round(value)}%`
}

/** "2d 3h" / "2天3小时", "45m" / "45分钟": time until `at`. */
export function until(at: number | null, now: number): string {
  if (at === null) return '—'
  const minutes = Math.max(0, Math.round((at - now) / 60_000))
  if (minutes < 60) return tr(`${minutes}m`, `${minutes}分钟`)
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return tr(`${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`, `${hours}小时${minutes % 60 ? `${minutes % 60}分` : ''}`)
  const days = Math.floor(hours / 24)
  return tr(`${days}d${hours % 24 ? ` ${hours % 24}h` : ''}`, `${days}天${hours % 24 ? `${hours % 24}小时` : ''}`)
}

/** A team name short enough for one tooltip line: no "Claude " prefix, at most 16 characters. */
export function shortTeam(team: string): string {
  const name = displayTeam(team)
  return name.length <= 16 ? name : `${name.slice(0, 15)}…`
}

/** The status bar tooltip: every account in one compact line each, under Orca's 256 limit (a
 *  disabled one last, marked ✕ like any account that cannot be picked). With
 *  Fable needed each line also carries what is left of Fable ("no" when the plan has none, "$" when the
 *  current default would pay for it with usage credits). Pass the rules as set. */
export function compactTooltip(
  rows: readonly (AccountUsage & { disabled?: boolean })[],
  currentId: string | null,
  rules: Rules,
  now: number,
  footer: string
): string {
  const fable = needsFable(rules)
  // Disabled accounts come last, marked not pickable; the rules run among the others.
  const off = new Set(rows.filter((row) => row.disabled).map((row) => row.id))
  const active = activeRules(enabledOf(rows, off), enabledCurrent(currentId, off), rules)
  const lines = rankAccounts(rows, off, currentId, rules, now).map((row) => {
    const mark = row.id === currentId ? '●' : '·'
    let usage = row.error ? tr('no data', '无数据') : `${left(row.fiveHour)}/${left(row.sevenDay)}`
    if (fable && !row.error) {
      const quota = fableQuota(row)
      usage += `/${quota === undefined ? '—' : quota === null ? tr('no', '无') : left(quota.used)}`
    }
    if (row.id === currentId && !row.error && paysNow(row, active, rules)) usage += '$'
    return `${mark}${shortTeam(row.team)} ${usage}${row.stale ? '*' : ''}${row.skip && !row.error ? '✕' : ''}`
  })
  const head = fable
    ? tr('Left 5h/7d/Fable % (● now ✕ not pickable $ paid * old)', '剩余 5h/7d/Fable %（●在用 ✕不可选 $付费 *旧）')
    : tr('Left 5h/7d % (● now ✕ not pickable * old)', '剩余 5h/7d %（●在用 ✕不可选 *旧）')
  // Too long: drop the footer's lines, the rules summary first, before cutting an account off.
  const tail = footer ? footer.split('\n') : []
  for (let keep = tail.length; keep >= 0; keep--) {
    const text = [head, ...lines, ...tail.slice(tail.length - keep)].join('\n')
    if (text.length <= 256) return text
  }
  const text = [head, ...lines, footer].join('\n')
  return `${text.slice(0, 255)}…`
}

/** What is left of a window, as a whole percent without the sign. */
function left(used: number | null | undefined): string {
  return used === null || used === undefined ? '—' : String(Math.max(0, Math.round(100 - used)))
}

/** Whether the current default spends usage credits: it pays in the paid stage, or Fable sessions
 *  on it would be paid with them (runsOnCredits) under a mode that runs Fable. */
export function paysNow(row: AccountUsage, active: Rules, rules: Rules): boolean {
  return stageOf(active) === 'paid' ? creditsUsable(row) : runsOnCredits(row, rules)
}

/** "$157.40" left this month, or "no limit". */
export function creditsLeftText(row: Pick<AccountUsage, 'credits'>): string {
  if (!row.credits) return '—'
  return row.credits.limit === null ? tr('no monthly limit', '不限额') : money(creditsLeft(row), row.credits.currency)
}

/** Text Claude Code prints when an account hit its limit ("You've hit your 5-hour limit · resets
 *  6:30pm", "…your weekly limit…"), or cannot run the model without usage credits ("Fable 5.2
 *  requires usage credits. Switch to another model to continue."). */
const LIMIT_TEXT = /(usage limit reached|limit reached|hit your ([\w-]+ )?limit|out of (extra )?usage|requires usage credits)/i

export function looksLimited(lines: readonly string[]): boolean {
  return lines.slice(-40).some((line) => LIMIT_TEXT.test(line))
}

/** The out-of-quota reminder's body. `out` is the full account the session stopped on (null when
 *  only the terminal's limit text says so); `moved` is the default when it has room, else `freest`
 *  is the best other account (null when none has room). A Claude process keeps the account it
 *  started with: Orca starts most Chat messages on the current default, but a process that stays
 *  open keeps the full one, and only the chat's own Switch account button moves it. A `worker`
 *  (an orchestration worker with its task still open) never moves: Orca keeps its process until
 *  the task ends, so it can only be handed off or wait for the reset. */
export function limitNotice(input: {
  title: string
  out: { team: string; fiveHour: number | null } | null
  moved: string | null
  freest: string | null
  worker?: boolean
  /** "Continue stuck sessions on the new default" is on: a worker is moved by the plugin. */
  continueOn?: boolean
}): string {
  const { title, out } = input
  const head = tr(
    `"${title}" stopped: ${out ? `${displayTeam(out.team)} has used ${pct(out.fiveHour)} of its 5h quota` : 'the terminal shows a usage-limit message'}.`,
    `「${title}」停下了，${out ? `${displayTeam(out.team)} 的 5 小时额度已用 ${pct(out.fiveHour)}` : '终端里出现了额度上限提示'}。`
  )
  const to = input.moved ?? input.freest
  if (!to) return `${head}${tr(' Every other account is over its limit too.', '其余账号也都超过了候选上限。')}`
  const name = displayTeam(to)
  if (input.worker && input.moved && input.continueOn) {
    return `${head}${tr(
      ` The default is now ${name}. "Continue stuck sessions on the new default" is on: once its turn has stopped, the plugin moves it to ${name} and continues it, and tells you if that fails.`,
      `默认号已换到 ${name}。「停在上限的会话换到新默认号接着跑」已开启：它的回合停下后，插件会把它换到 ${name} 接着跑，接不上会另发通知。`
    )}`
  }
  if (input.worker) {
    return `${head}${tr(
      ` ${input.moved ? `The default is now ${name}` : `The freest account is ${name}`}, but a worker running a task stays on its account: use Hand off to agent in the "limit hit" bar at the bottom of the chat, or continue after the limit resets.`,
      `${input.moved ? `默认号已换到 ${name}` : `现在最空闲的是 ${name}`}，但正在执行任务的 worker 不会跟着换号：在聊天底部「已达上限」那一栏点「交接给智能体」，或等额度重置后再继续。`
    )}`
  }
  const where = input.moved
    ? tr(` The default is now ${name}; the next message usually uses it.`, `默认号已换到 ${name}，一般下一条消息就会用它；`)
    : tr(
        ` The freest account is ${name}: set it as the default in the panel and the next message usually uses it.`,
        `现在最空闲的是 ${name}：在面板里把它设为默认，一般下一条消息就会用它；`
      )
  return `${head}${where}${tr(
    ` If the chat still says "limit hit", click ⇆ Switch account in that bar at its bottom and pick ${name}. In a terminal, restart Claude.`,
    `如果再发消息还是显示「已达上限」，就在聊天底部那一栏点 ⇆「切换账号」，选 ${name}；终端会话要重新启动 Claude。`
  )}`
}

/** The team name without a leading "Claude " (every account here is a Claude account):
 *  "Claude Extended 4" reads "Extended 4"; "Claude" alone stays. */
export function displayTeam(team: string): string {
  return team.replace(/^Claude[\s-]+(?=\S)/i, '')
}

/** Calm, warning or alert colour for a utilization percent. */
export function levelTone(value: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (value === null) return 'neutral'
  if (value > 80) return 'danger'
  if (value >= 50) return 'warning'
  return 'success'
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Local "19:00" today, "tomorrow 04:00" / "明天 04:00", or "Thu 04:00" / "周四 04:00" later. */
export function clock(at: number | null, now: number): string {
  if (at === null) return '—'
  const date = new Date(at)
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const dayStart = (ms: number) => new Date(new Date(ms).toDateString()).getTime()
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000)
  if (days <= 0) return hm
  if (days === 1) return tr(`tomorrow ${hm}`, `明天 ${hm}`)
  return `${tr(WEEKDAYS_EN[date.getDay()], WEEKDAYS_ZH[date.getDay()])} ${hm}`
}

/** How far the 7-day window has run, 0–100: the time side of "use it before it resets". */
export function weekElapsed(row: AccountUsage, now: number): number | null {
  if (row.sevenDayResetsAt === null) return null
  const left = (row.sevenDayResetsAt - now) / HOUR
  return Math.min(100, Math.max(0, ((WEEK_HOURS - left) / WEEK_HOURS) * 100))
}

/** One plain sentence on what to do with an account, in place of its score. `rules` are the ones
 *  switching runs by (activeRules); `paying`: the current default would pay for Fable with usage
 *  credits (runsOnCredits under the rules as set). */
export function advice(row: Ranked, recommended: boolean, now: number, rules: Rules, current = false, paying = false): string {
  if (row.error) return tr(`No data: ${row.error}`, `暂无数据：${row.error}`)
  if (stageOf(rules) === 'paid') {
    if (row.locked) return tr(`Locked (${row.locked})`, `已锁定（${row.locked}）`)
    const cannot = paidSkip(row)
    if (cannot) return tr(`Cannot pay: ${cannot}`, `不能付费：${cannot}`)
    const spent = row.credits ? creditsSpent(row.credits) : '—'
    if (current) return tr(`Paying with usage credits (real money): ${spent} this month`, `正在花用量额度（真钱）：本月 ${spent}`)
    const left = creditsLeftText(row)
    return recommended ? tr(`Pay here first: ${left} left this month`, `优先付费：本月还剩 ${left}`) : tr(`Usage credits: ${left} left this month`, `用量额度本月还剩 ${left}`)
  }
  const fable = needsFable(rules)
  const quota = fableQuota(row)
  if (current && row.skip && !row.locked && !exhaustedReason(row, rules)) {
    if (!quotaSkip(row, rules) && fableSkip(row, rules)) {
      const leave = effectiveRules(rules).leaveSevenDay
      return tr(`Fable over the candidate limit; stays until Fable reaches ${leave}%`, `Fable 已超候选上限，继续用到 Fable ${leave}% 再切走`)
    }
    const leave = effectiveRules(rules).leaveFiveHour
    return tr(`Over the candidate limit; stays until 5h reaches ${leave}%`, `已超候选上限，继续用到 5h ${leave}% 再切走`)
  }
  if (row.locked) return tr(`Locked (${row.locked})`, `已锁定（${row.locked}）`)
  if ((row.fiveHour ?? 0) >= rules.fiveHourSkip) {
    const back = clock(row.fiveHourResetsAt, now)
    return (row.fiveHour ?? 0) >= 99
      ? tr(`5h quota used up, back at ${back}`, `5 小时额度已满，${back} 恢复`)
      : tr(`5h at ${pct(row.fiveHour)}, resting until ${back}`, `5 小时已用 ${pct(row.fiveHour)}，先歇一会儿，${back} 恢复`)
  }
  if ((row.sevenDay ?? 0) >= rules.sevenDaySkip) {
    const reset = clock(row.sevenDayResetsAt, now)
    return tr(`Weekly quota used up, resets ${reset}`, `本周额度已满，${reset} 重置`)
  }
  if (current && paying) {
    const spent = row.credits ? creditsSpent(row.credits) : '—'
    return tr(`Fable sessions here pay with usage credits (real money): ${spent} this month`, `在这里跑 Fable 会花用量额度（真钱）：本月 ${spent}`)
  }
  if (fable && fableSkip(row, rules)) {
    if (quota === null) return tr('Cannot use Fable: no Fable in its plan', '不能用 Fable：套餐不含 Fable')
    const reset = clock(quota?.resetsAt ?? null, now)
    return (quota?.used ?? 0) >= 100
      ? tr(`Fable quota used up, resets ${reset}`, `Fable 额度已满，${reset} 重置`)
      : tr(`Fable at ${pct(quota?.used)}, resets ${reset}`, `Fable 已用 ${pct(quota?.used)}，${reset} 重置`)
  }
  const left = pct(100 - (row.sevenDay ?? 0))
  const inTime = until(row.sevenDayResetsAt, now)
  const fableLeft = fable && quota ? tr(` · Fable ${pct(100 - (quota.used ?? 0))} left`, ` · Fable 剩 ${pct(100 - (quota.used ?? 0))}`) : ''
  return recommended
    ? tr(`Use first: resets in ${inTime}, ${left} left${fableLeft}`, `优先用：${inTime}后重置，还剩 ${left}${fableLeft}`)
    : tr(`Resets in ${inTime}, ${left} left${fableLeft}`, `${inTime}后重置，还剩 ${left}${fableLeft}`)
}

/** The score explained for a tooltip: which windows it took and the credits on the account. Pass
 *  the rules the score was worked out by (activeRules). */
export function scoreDetail(row: Ranked, now: number, rules: Rules): string {
  if (row.error) return tr(`No data: ${row.error}`, `暂无数据：${row.error}`)
  if (stageOf(rules) === 'paid') {
    return tr(
      `Paid stage, ranked by usage credits left this month: ${creditsLeftText(row)} (usage credits ${creditsText(row.credits)})`,
      `用量付费阶段，按本月剩下的用量额度排：${creditsLeftText(row)}（用量额度${creditsText(row.credits)}）`
    )
  }
  const inTime = until(row.sevenDayResetsAt, now)
  const week = tr(`${pct(100 - (row.sevenDay ?? 0))} of 7d left ÷ ${inTime} to reset`, `7d 剩余 ${pct(100 - (row.sevenDay ?? 0))} ÷ ${inTime}`)
  const quota = fableQuota(row)
  let formula = week
  if (needsFable(rules) && quota) {
    const fable = tr(
      `${pct(100 - (quota.used ?? 0))} of Fable left ÷ ${until(quota.resetsAt, now)}`,
      `Fable 剩余 ${pct(100 - (quota.used ?? 0))} ÷ ${until(quota.resetsAt, now)}`
    )
    formula = tr(`the smaller of (${week}) and (${fable})`, `（${week}）和（${fable}）中小的`)
  } else if (needsFable(rules) && quota === null) {
    formula = tr('0: no Fable in its plan', '0：套餐不含 Fable')
  }
  const credits = row.credits ? tr(`; usage credits ${creditsText(row.credits)}`, `；用量额度${creditsText(row.credits)}`) : ''
  const stale = row.stale ? tr(`; latest read failed (${row.stale}), showing the previous one`, `；本次刷新失败（${row.stale}），沿用上次数据`) : ''
  return tr(`Score ${row.score.toFixed(2)} = ${formula}${credits}${stale}`, `评分 ${row.score.toFixed(2)} = ${formula}${credits}${stale}`)
}
