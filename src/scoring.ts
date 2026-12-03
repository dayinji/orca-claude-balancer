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
  /** New sessions run Fable: only accounts that can run it are picked, and its weekly quota counts
   *  (with the 7-day candidate limit and leave threshold). The panel's own preference; on unless false. */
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

/** What the account can do with Fable, whatever the rules: 'plan' on its own Fable quota, 'credits'
 *  only by paying with usage credits, 'none' not at all, 'unknown' when the endpoint did not say. */
export type FableState = 'plan' | 'credits' | 'none' | 'unknown'

export function fableState(row: Pick<AccountUsage, 'modelQuotas' | 'credits'>): FableState {
  const quota = fableQuota(row)
  if (quota === undefined) return 'unknown'
  if (quota && (quota.used ?? 0) < 100) return 'plan'
  return creditsUsable(row) ? 'credits' : 'none'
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
  if (quota === null) {
    return creditsUsable(row)
      ? tr('plan has no Fable (usage credits only)', '套餐不含 Fable（只能用用量额度）')
      : tr('cannot use Fable', '不能用 Fable')
  }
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

/** `onCredits`: a candidate only because it can pay for Fable with usage credits (see rank). */
export type Ranked = AccountUsage & { score: number; skip: string | null; onCredits?: boolean }

/** Whether the account could run Fable by paying with usage credits, its 5h/7d numbers allowing. */
function paysForFable(row: AccountUsage, rules: Rules): boolean {
  return !quotaSkip(row, rules) && fableSkip(row, rules) !== null && creditsUsable(row)
}

/** Credits left this month; unlimited counts as the most. */
function creditsLeft(row: AccountUsage): number {
  const { used, limit } = row.credits ?? { used: null, limit: null }
  return limit === null ? Number.POSITIVE_INFINITY : limit - (used ?? 0)
}

/** Every account with its score and skip reason, best first; skipped ones last. When Fable is
 *  needed and no account can run it on plan quota, accounts that can pay for it with usage credits
 *  (on, under their monthly limit) become candidates, marked `onCredits`, most credits left first. */
export function rank(rows: readonly AccountUsage[], rules: Rules, now: number): Ranked[] {
  let ranked: Ranked[] = rows.map((row) => ({ ...row, score: score(row, now, rules), skip: skipReason(row, rules), onCredits: false }))
  if (needsFable(rules) && !ranked.some((row) => !row.skip)) {
    ranked = ranked.map((row) => (paysForFable(row, rules) ? { ...row, skip: null, onCredits: true } : row))
  }
  return ranked.sort(
    (a, b) =>
      (a.skip ? 1 : 0) - (b.skip ? 1 : 0) ||
      (a.onCredits && b.onCredits ? creditsLeft(b) - creditsLeft(a) || b.score - a.score : b.score - a.score)
  )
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

/** Whether the account can run Fable at all right now: on its plan quota (under the leave
 *  threshold) or by paying with usage credits. True when Fable is not needed or unknown. */
export function canRunFable(row: AccountUsage, rules: Rules): boolean {
  if (!needsFable(rules)) return true
  const quota = fableQuota(row)
  if (quota === undefined) return true
  if (quota && (quota.used ?? 0) < effectiveRules(rules).leaveSevenDay) return true
  return creditsUsable(row)
}

/** Whether new sessions on this account would run Fable on usage credits (real money). */
export function runsOnCredits(row: AccountUsage, rules: Rules): boolean {
  if (!needsFable(rules) || !creditsUsable(row)) return false
  const quota = fableQuota(row)
  return quota === null || (!!quota && (quota.used ?? 0) >= effectiveRules(rules).leaveSevenDay)
}

/** Where Fable stands across all accounts, for the panel: 'off' (not needed), 'ok' (an account can
 *  run it on plan quota), 'credits' (only by paying with usage credits), 'none' (no account can run
 *  it, though some have 5h/7d quota left), 'full' (every account is out for other reasons). */
export type FableOutlook = 'off' | 'ok' | 'credits' | 'none' | 'full'

export function fableOutlook(rows: readonly Ranked[], rules: Rules): FableOutlook {
  if (!needsFable(rules)) return 'off'
  if (rows.some((row) => !row.skip && !row.onCredits)) return 'ok'
  if (rows.some((row) => !row.skip && row.onCredits)) return 'credits'
  return rows.some((row) => !quotaSkip(row, rules)) ? 'none' : 'full'
}

export type Decision = { switchTo: Ranked | null; reason: string }

/** Whether to move new sessions from `currentId` to the best account. */
export function decide(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): Decision {
  const ranked = rank(rows, rules, now)
  const best = ranked.find((row) => !row.skip) ?? null
  if (!best) {
    return {
      switchTo: null,
      reason: fableOutlook(ranked, rules) === 'none' ? tr('no account can run Fable', '没有能跑 Fable 的账号') : tr('no candidate account', '没有可选的账号')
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
  // Likewise one that cannot run Fable at all.
  if (!canRunFable(current, rules)) {
    return { switchTo: best, reason: tr(`current account cannot run Fable; ${displayTeam(best.team)} can`, `当前账号不能用 Fable，${displayTeam(best.team)} 能用`) }
  }
  // Paying for Fable is never "clearly better" than an account that still runs it.
  if (best.onCredits && !mayLeaveForCredits(current, rules)) {
    return { switchTo: null, reason: tr('only accounts that pay for Fable with usage credits are left', '其余账号只能用用量额度跑 Fable（付费），不换') }
  }
  const needed = current.score * (1 + rules.switchMarginPercent / 100)
  if (best.score >= needed) {
    const what = needsFable(rules) && fableQuota(best) ? tr('score (7d and Fable)', '评分（7d 和 Fable）') : tr('score', '评分')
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
 *  quota reached the 7d leave threshold. It may still pay with usage credits; failover then moves
 *  only to an account that runs Fable on plan quota. */
export function fableExhausted(row: AccountUsage, rules: Rules): string | null {
  if (row.error || !needsFable(rules)) return null
  const quota = fableQuota(row)
  if (quota === undefined) return null
  const paid = creditsUsable(row) ? tr(', would pay with usage credits', '，只能用用量额度付费') : ''
  if (quota === null) return creditsUsable(row) ? tr(`plan has no Fable${paid}`, `套餐不含 Fable${paid}`) : tr('cannot use Fable (plan has no Fable)', '不能用 Fable（套餐不含 Fable）')
  const { leaveSevenDay } = effectiveRules(rules)
  if ((quota.used ?? 0) < leaveSevenDay) return null
  return leaveSevenDay >= 100
    ? tr(`Fable used up${paid}`, `Fable 已用满${paid}`)
    : tr(`Fable at ${pct(quota.used)} (leave threshold ${leaveSevenDay}%)${paid}`, `Fable 已用 ${pct(quota.used)}（切走阈值 ${leaveSevenDay}%）${paid}`)
}

/** Why the current default must be left right now (切走阈值 reached, locked, or no Fable), or null. */
export function exhaustedReason(row: AccountUsage, rules: Rules = DEFAULT_RULES): string | null {
  return quotaExhausted(row, rules) ?? fableExhausted(row, rules)
}

/** Failover: the current default ran out, so move to the best other account at once, whatever
 *  the score gap. Null when the current account still has quota (or its numbers are missing).
 *  An account that pays for Fable with usage credits is not left for another that would pay too. */
export function failover(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): { switchTo: Ranked | null; reason: string } | null {
  const current = rows.find((row) => row.id === currentId)
  const reason = current ? exhaustedReason(current, rules) : null
  if (!current || !reason) return null
  let switchTo = pickBest(rows, rules, now, currentId)
  if (switchTo?.onCredits && !mayLeaveForCredits(current, rules)) switchTo = null
  return { switchTo, reason }
}

/** Whether the current account may be left for one that would pay for Fable with usage credits:
 *  only when it ran out by its 5h/7d numbers (or is locked) or cannot run Fable at all. Paying is
 *  never better than running Fable on plan quota, and one paying account is as good as another. */
export function mayLeaveForCredits(current: AccountUsage, rules: Rules): boolean {
  return quotaExhausted(current, rules) !== null || !canRunFable(current, rules)
}

/** Polling: every minute once the current account is within 10 points of its 5h leave threshold
 *  (or, when Fable is needed, within 5 points of the Fable one), otherwise the normal interval; a
 *  failed read doubles the fast delay (429 back-off). */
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
 *  needed, what happens once no account can run it on plan quota. */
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
          `Leave threshold: the current default is left at once when its 5h reaches ${r.leaveFiveHour}%, ${seven}, ${fableLeave}, its plan has no Fable, or it is locked (checked every minute from 5h ${fastPollFrom(r)}% or Fable ${fableFastPollFrom(r)}%).`,
          `切走阈值：当前账号 5h 到 ${r.leaveFiveHour}%、${seven}、${fableLeave}、套餐不含 Fable 或被锁定时立即切走（5h ${fastPollFrom(r)}%、Fable ${fableFastPollFrom(r)}% 起每分钟检查）。`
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
        'Usage credits: only when no account can run Fable on its plan quota does it fall back to accounts with usage credits on and under their monthly limit (real money; most credits left first). If no account can run Fable at all, nothing switches. Not using Fable? Turn “Sessions use Fable” off on the settings page.',
        '用量额度：只有所有账号都不能用套餐额度跑 Fable 时，才退到开着用量额度、还没到月上限的账号（花真钱，本月剩得多的先用）；一个能跑 Fable 的都没有就不换号。不用 Fable 的话，在设置页关掉「要用 Fable」。'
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
 *  Fable needed each line also carries Fable's use ("no" when the plan has none, "$" on credits). */
export function compactTooltip(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number,
  footer: string
): string {
  const fable = needsFable(rules)
  const lines = rank(rows, rules, now).map((row) => {
    const mark = row.id === currentId ? '●' : '·'
    let usage = row.error ? tr('no data', '无数据') : `${num(row.fiveHour)}/${num(row.sevenDay)}`
    if (fable && !row.error) {
      const quota = fableQuota(row)
      usage += `/${quota === undefined ? '—' : quota === null ? tr('no', '无') : num(quota.used)}${row.onCredits || (row.id === currentId && runsOnCredits(row, rules)) ? '$' : ''}`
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

/** One plain sentence on what to do with an account, in place of its score. */
export function advice(row: Ranked, recommended: boolean, now: number, rules: Rules, current = false): string {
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
  if (fable && (row.onCredits || (current && runsOnCredits(row, rules)))) {
    const spent = row.credits ? creditsSpent(row.credits) : '—'
    return current
      ? tr(`Running Fable on usage credits (real money): ${spent} this month`, `正在用用量额度跑 Fable（花真钱）：本月 ${spent}`)
      : tr(`No plan Fable quota left anywhere: would pay with usage credits (${spent} this month)`, `套餐 Fable 额度都用不了，只能用它的用量额度（花真钱，本月 ${spent}）`)
  }
  if (fable && fableSkip(row, rules)) {
    if (quota === null) {
      return creditsUsable(row)
        ? tr('Plan has no Fable: usage credits only, used only when every plan is out', '套餐不含 Fable，只能用用量额度：所有账号套餐额度都用完才会用它')
        : tr('Cannot use Fable: no Fable in its plan, usage credits off', '不能用 Fable：套餐不含 Fable，也没开用量额度')
    }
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

/** The score explained for a tooltip: which windows it took and the credits on the account. */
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
