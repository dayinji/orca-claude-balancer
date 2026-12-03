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
  /** New sessions run Fable: while some account can run it on its plan quota, only such accounts
   *  are picked, and its weekly quota counts (with the 7-day candidate limit and leave threshold).
   *  The panel's own preference; on unless false. See activeRules for when it is set aside. */
  needFable?: boolean
}

export const DEFAULT_RULES: Rules = {
  fiveHourSkip: 80,
  sevenDaySkip: 95,
  switchMarginPercent: 30,
  leaveFiveHour: 95,
  leaveSevenDay: 100,
  needFable: true
}

/** Whether the rules ask for Fable (on unless switched off in the panel). */
export function needsFable(rules: Rules): boolean {
  return rules.needFable !== false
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

export function creditsUsable(row: Pick<AccountUsage, 'credits'>): boolean {
  return row.credits?.usable === true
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

/** Why an account may not become the new default, or null when it may. The current default is not
 *  left for this reason: only the leave threshold or the score gap do. */
export function skipReason(row: AccountUsage, rules: Rules): string | null {
  return quotaSkip(row, rules) ?? fableSkip(row, rules)
}

/** Quota left per hour until the window resets: bigger is better. */
function rate(used: number | null, resetsAt: number | null, now: number): number {
  const remaining = Math.max(0, 100 - (used ?? 0))
  const hours = resetsAt === null ? WEEK_HOURS : Math.max(0.5, (resetsAt - now) / HOUR)
  return remaining / hours
}

/** Remaining 7-day quota per hour left until the 7-day window resets: bigger is better. When Fable
 *  is needed, the smaller of that and the same for Fable's weekly quota (0 without one): a Fable
 *  session spends both, and whichever runs short first decides. */
export function score(row: AccountUsage, now: number, rules: Rules = DEFAULT_RULES): number {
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

export type Ranked = AccountUsage & { score: number; skip: string | null }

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

/** Whether the account may become the new default for Fable sessions: under its 5h/7d candidate
 *  limits, and its Fable quota under the 7d one (or not reported). */
export function fableCandidate(row: AccountUsage, rules: Rules): boolean {
  return !quotaSkip(row, rules) && fableSkip(row, { ...rules, needFable: true }) === null
}

/** Whether the current default can go on running Fable on its plan quota: it has numbers, is not
 *  locked or at its 5h/7d leave threshold, and its Fable is under the leave threshold. */
export function keepsFable(row: AccountUsage, rules: Rules): boolean {
  return !row.error && !quotaExhausted(row, rules) && canRunFable(row, { ...rules, needFable: true })
}

/** Where Fable stands across all accounts: 'off' (not needed), 'ok' (some account can take Fable
 *  sessions on its plan quota: a candidate, or the current default under its leave thresholds),
 *  'out' (none can: switching goes by 5h/7d alone until one can again). */
export type FableOutlook = 'off' | 'ok' | 'out'

export function fableOutlook(rows: readonly AccountUsage[], currentId: string | null, rules: Rules): FableOutlook {
  if (!needsFable(rules)) return 'off'
  const able = rows.some((row) => fableCandidate(row, rules) || (row.id === currentId && keepsFable(row, rules)))
  return able ? 'ok' : 'out'
}

/** The rules switching runs by now: as set while some account can run Fable on its plan quota (or
 *  Fable is not needed); otherwise the same with Fable left out, exactly as with "Sessions use
 *  Fable" off, so sessions keep moving by 5h/7d. Usage credits never stand in for plan quota. */
export function activeRules(rows: readonly AccountUsage[], currentId: string | null, rules: Rules): Rules {
  return fableOutlook(rows, currentId, rules) === 'out' ? { ...rules, needFable: false } : rules
}

/** While no account can run Fable on plan quota: the account whose Fable comes back first (its
 *  Fable, 5h and 7d all back under the candidate limits), and when. Null when none is known. */
export function fableComesBack(rows: readonly AccountUsage[], rules: Rules, now: number): { at: number; team: string } | null {
  let first: { at: number; team: string } | null = null
  for (const row of rows) {
    const quota = row.error || row.locked ? undefined : fableQuota(row)
    if (!quota) continue
    const waits: (number | null)[] = []
    if ((quota.used ?? 0) >= rules.sevenDaySkip) waits.push(quota.resetsAt)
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

export type Decision = { switchTo: Ranked | null; reason: string }

/** Whether to move new sessions from `currentId` to the best account. */
export function decide(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): Decision {
  const active = activeRules(rows, currentId, rules)
  const ranked = rank(rows, active, now)
  const best = ranked.find((row) => !row.skip) ?? null
  if (!best) {
    // With Fable on, no candidate means only the current default can still run Fable: it stays.
    return {
      switchTo: null,
      reason: needsFable(active)
        ? tr('no other account can run Fable; the current one keeps it', '没有别的账号能跑 Fable，留在当前账号')
        : tr('no candidate account', '没有可选的账号')
    }
  }
  if (best.id === currentId) return { switchTo: null, reason: tr('current account is already the best', '当前账号已是最优') }
  const current = ranked.find((row) => row.id === currentId)
  if (!current) return { switchTo: best, reason: tr('current account is not in the list', '当前账号不在列表里') }
  // Missing data (rate limit, network) says nothing about the account: wait for the next refresh.
  if (current.error) return { switchTo: null, reason: tr(`no data for the current account (${current.error})`, `当前账号没有数据（${current.error}）`) }
  // Over the candidate limit is no reason to leave: the current account keeps working up to its
  // leave threshold (failover). A locked one cannot work at all, so move even without failover.
  if (current.locked) return { switchTo: best, reason: tr(`current account is locked (${current.locked})`, `当前账号已锁定（${current.locked}）`) }
  // Likewise one that cannot run Fable on its plan while another can (the Fable rules are on).
  if (!canRunFable(current, active)) {
    return { switchTo: best, reason: tr(`current account cannot run Fable; ${displayTeam(best.team)} can`, `当前账号不能用 Fable，${displayTeam(best.team)} 能用`) }
  }
  const needed = current.score * (1 + rules.switchMarginPercent / 100)
  if (best.score >= needed) {
    const what = needsFable(active) && fableQuota(best) ? tr('score (7d and Fable)', '评分（7d 和 Fable）') : tr('score', '评分')
    return {
      switchTo: best,
      reason: tr(
        `${displayTeam(best.team)} ${what} ${best.score.toFixed(2)}, over ${rules.switchMarginPercent}% above the current ${current.score.toFixed(2)}`,
        `${displayTeam(best.team)} ${what} ${best.score.toFixed(2)}，比当前 ${current.score.toFixed(2)} 高出 ${rules.switchMarginPercent}% 以上`
      )
    }
  }
  return { switchTo: null, reason: tr(`gap under ${rules.switchMarginPercent}%`, `差距不到 ${rules.switchMarginPercent}%`) }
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

/** Why the current default must be left right now (切走阈值 reached, locked, or no Fable), or null. */
export function exhaustedReason(row: AccountUsage, rules: Rules = DEFAULT_RULES): string | null {
  return quotaExhausted(row, rules) ?? fableExhausted(row, rules)
}

/** Failover: the current default ran out, so move to the best other account at once, whatever
 *  the score gap. Null when the current account still has quota (or its numbers are missing).
 *  Judged by activeRules: while no account can run Fable on plan quota, only 5h/7d count. */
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

/** The rules, one sentence each: candidate limit, leave threshold, switch gap, and when Fable is
 *  needed, what happens once no account can run it on plan quota. Pass the rules as set. */
export function rulesLines(rules: Rules): string[] {
  const r = effectiveRules(rules)
  const fable = needsFable(r)
  const seven = r.leaveSevenDay >= 100 ? tr('its 7d is used up', '7d 用满') : tr(`7d reaches ${r.leaveSevenDay}%`, `7d 到 ${r.leaveSevenDay}%`)
  const fableLeave = r.leaveSevenDay >= 100 ? tr('its Fable is used up', 'Fable 用满') : tr(`Fable reaches ${r.leaveSevenDay}%`, `Fable 到 ${r.leaveSevenDay}%`)
  const lines = [
    tr(
      `Candidate limit: only accounts under ${r.fiveHourSkip}% of 5h and ${r.sevenDaySkip}% of 7d can become the new default${fable ? `; for Fable they also need their own Fable weekly quota, under ${r.sevenDaySkip}%` : ''}.`,
      `候选上限：5h < ${r.fiveHourSkip}% 且 7d < ${r.sevenDaySkip}% 的账号才会被选成新默认${fable ? `；要用 Fable 时，还得有 Fable 周额度且 Fable < ${r.sevenDaySkip}%` : ''}。`
    ),
    fable
      ? tr(
          `Leave threshold: the current default is left at once when its 5h reaches ${r.leaveFiveHour}%, ${seven}, or it is locked; also when ${fableLeave} or its plan has no Fable, as long as another account can run Fable (checked every minute from 5h ${fastPollFrom(r)}% or Fable ${fableFastPollFrom(r)}%).`,
          `切走阈值：当前账号 5h 到 ${r.leaveFiveHour}%、${seven}或被锁定时立即切走；${fableLeave}或套餐不含 Fable 时，只要还有别的账号能跑 Fable，也立即切走（5h ${fastPollFrom(r)}%、Fable ${fableFastPollFrom(r)}% 起每分钟检查）。`
        )
      : tr(
          `Leave threshold: the current default is left at once when its 5h reaches ${r.leaveFiveHour}%, ${seven}, or it is locked (checked every minute from ${fastPollFrom(r)}%).`,
          `切走阈值：当前账号 5h 到 ${r.leaveFiveHour}%、${seven}或被锁定时立即切走（5h ${fastPollFrom(r)}% 起每分钟检查）。`
        ),
    tr(
      `Switch gap: otherwise, switch only when another account scores ${r.switchMarginPercent}% higher.`,
      `切换门槛：其余时候，最优账号评分要比当前高 ${r.switchMarginPercent}% 才换。`
    )
  ]
  if (fable) {
    lines.push(
      tr(
        'When every account is out of Fable: while no account can run Fable on its plan quota, switching goes by 5h/7d alone, as with “Sessions use Fable” off, so other sessions keep balancing; once an account’s Fable comes back, the rules above apply again. Usage credits do not count: the plugin never switches to an account to pay for Fable. But if the default account has usage credits on, Fable sessions there cost real money, which Anthropic charges on its own and the plugin cannot stop. Not using Fable? Turn “Sessions use Fable” off on the settings page.',
        '所有账号 Fable 都用完时：没有账号能用套餐 Fable 了，就暂时按「要用 Fable」关掉时的规则走，只看 5h/7d 换号，其他会话照常均衡；有账号的 Fable 恢复后，自动回到上面的规则。用量额度不算能跑 Fable，插件不会为了用它而换号；但默认账号开着用量额度时，在它上面跑 Fable 会花真钱，这是 Anthropic 自动扣的，插件管不了。不用 Fable 的话，在设置页关掉「要用 Fable」。'
      )
    )
  }
  return lines
}

/** How the score is worked out, in plain words. */
export function scoreLine(rules: Rules): string {
  return needsFable(rules)
    ? tr(
        'Score = share of the 7-day quota left ÷ hours until it resets, and the same for Fable’s weekly quota; the smaller counts (whichever runs short first). Quota about to reset is used first.',
        '评分 = 7 天额度剩余 ÷ 距重置小时数，Fable 周额度也这样算一个，取小的那个（哪份先不够按哪份算）；快重置的额度先用。'
      )
    : tr(
        'Score = share of the 7-day quota left ÷ hours until it resets: quota that is about to reset is used first.',
        '评分 = 7 天额度剩余 ÷ 距重置的小时数：快重置的额度先用。'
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

/** The status bar tooltip: every account in one compact line each, under Orca's 256 limit. With
 *  Fable needed each line also carries Fable's use ("no" when the plan has none, "$" when the
 *  current default would pay for it with usage credits). Pass the rules as set. */
export function compactTooltip(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number,
  footer: string
): string {
  const fable = needsFable(rules)
  const lines = rank(rows, activeRules(rows, currentId, rules), now).map((row) => {
    const mark = row.id === currentId ? '●' : '·'
    let usage = row.error ? tr('no data', '无数据') : `${num(row.fiveHour)}/${num(row.sevenDay)}`
    if (fable && !row.error) {
      const quota = fableQuota(row)
      usage += `/${quota === undefined ? '—' : quota === null ? tr('no', '无') : num(quota.used)}${row.id === currentId && runsOnCredits(row, rules) ? '$' : ''}`
    }
    return `${mark}${shortTeam(row.team)} ${usage}${row.stale ? '*' : ''}${row.skip && !row.error ? '✕' : ''}`
  })
  const head = fable
    ? tr('5h/7d/Fable % (● now ✕ not pickable $ paid * old)', '5h/7d/Fable %（●当前 ✕不可选 $付费 *旧）')
    : tr('5h/7d % (● current ✕ over limit * old)', '5h/7d %（●当前 ✕超候选上限 *旧）')
  // Too long: drop the footer's lines, the rules summary first, before cutting an account off.
  const tail = footer ? footer.split('\n') : []
  for (let keep = tail.length; keep >= 0; keep--) {
    const text = [head, ...lines, ...tail.slice(tail.length - keep)].join('\n')
    if (text.length <= 256) return text
  }
  const text = [head, ...lines, footer].join('\n')
  return `${text.slice(0, 255)}…`
}

function num(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : String(Math.round(value))
}

/** Text Claude Code prints when an account hit its limit, or cannot run the model without usage
 *  credits ("Fable 5.2 requires usage credits. Switch to another model to continue."). */
const LIMIT_TEXT = /(usage limit reached|limit reached|hit your (usage |session |weekly )?limit|out of (extra )?usage|requires usage credits)/i

export function looksLimited(lines: readonly string[]): boolean {
  return lines.slice(-40).some((line) => LIMIT_TEXT.test(line))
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
