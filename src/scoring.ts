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
}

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
}

export const DEFAULT_RULES: Rules = {
  fiveHourSkip: 80,
  sevenDaySkip: 95,
  switchMarginPercent: 30,
  leaveFiveHour: 95,
  leaveSevenDay: 100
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

/** Why an account may not become the new default (over its 候选上限), or null when it may. The
 *  current default is not left for this reason: only the leave threshold or the score gap do. */
export function skipReason(row: AccountUsage, rules: Rules): string | null {
  if (row.error) return row.error
  if (row.locked) return tr(`locked (${row.locked})`, `已锁定（${row.locked}）`)
  if (row.fiveHour === null) return tr('no usage data', '没有用量数据')
  if (row.fiveHour >= rules.fiveHourSkip) return tr(`5h at ${pct(row.fiveHour)}`, `5h 已用 ${pct(row.fiveHour)}`)
  if ((row.sevenDay ?? 0) >= rules.sevenDaySkip) return tr(`7d at ${pct(row.sevenDay)}`, `7d 已用 ${pct(row.sevenDay)}`)
  return null
}

/** Remaining 7-day quota per hour left until the 7-day window resets: bigger is better. */
export function score(row: AccountUsage, now: number): number {
  const remaining = Math.max(0, 100 - (row.sevenDay ?? 0))
  const hours =
    row.sevenDayResetsAt === null ? WEEK_HOURS : Math.max(0.5, (row.sevenDayResetsAt - now) / HOUR)
  return remaining / hours
}

export type Ranked = AccountUsage & { score: number; skip: string | null }

/** Every account with its score and skip reason, best first; skipped ones last. */
export function rank(rows: readonly AccountUsage[], rules: Rules, now: number): Ranked[] {
  return rows
    .map((row) => ({ ...row, score: score(row, now), skip: skipReason(row, rules) }))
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

export type Decision = { switchTo: Ranked | null; reason: string }

/** Whether to move new sessions from `currentId` to the best account. */
export function decide(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): Decision {
  const best = pickBest(rows, rules, now)
  if (!best) return { switchTo: null, reason: 'no candidate account' }
  if (best.id === currentId) return { switchTo: null, reason: 'current account is already the best' }
  const current = rank(rows, rules, now).find((row) => row.id === currentId)
  if (!current) return { switchTo: best, reason: 'current account is not in the list' }
  // Missing data (rate limit, network) says nothing about the account: wait for the next refresh.
  if (current.error) return { switchTo: null, reason: `no data for the current account (${current.error})` }
  // Over the candidate limit is no reason to leave: the current account keeps working up to its
  // leave threshold (failover). A locked one cannot work at all, so move even without failover.
  if (current.locked) return { switchTo: best, reason: `current account is locked (${current.locked})` }
  const needed = current.score * (1 + rules.switchMarginPercent / 100)
  if (best.score >= needed) {
    return {
      switchTo: best,
      reason: `${best.team} scores ${best.score.toFixed(2)}, over ${rules.switchMarginPercent}% above the current ${current.score.toFixed(2)}`
    }
  }
  return { switchTo: null, reason: `gap under ${rules.switchMarginPercent}%` }
}

/** Why the current default must be left right now (切走阈值 reached, or locked), or null. */
export function exhaustedReason(row: AccountUsage, rules: Rules = DEFAULT_RULES): string | null {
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

/** Failover: the current default ran out, so move to the best other account at once, whatever
 *  the score gap. Null when the current account still has quota (or its numbers are missing). */
export function failover(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number
): { switchTo: Ranked | null; reason: string } | null {
  const current = rows.find((row) => row.id === currentId)
  const reason = current ? exhaustedReason(current, rules) : null
  if (!reason) return null
  return { switchTo: pickBest(rows, rules, now, currentId), reason }
}

/** Polling: every minute once the current account is within 10 points of its 5h leave
 *  threshold, otherwise the normal interval; a failed read doubles the fast delay (429 back-off). */
export function nextPoll(
  row: AccountUsage | undefined,
  baseMs: number,
  previousFastMs: number | null,
  rules: Rules = DEFAULT_RULES
): { delayMs: number; fast: boolean } {
  const known = row && !row.error ? row : undefined
  const from = fastPollFrom(rules)
  if (!known || (known.fiveHour ?? 0) < from || exhaustedReason(known, rules)) return { delayMs: baseMs, fast: false }
  const delayMs = known.stale ? Math.min(baseMs, (previousFastMs ?? 60_000) * 2) : 60_000
  return { delayMs, fast: true }
}

/** The 5h use from which the current account is checked every minute. */
export function fastPollFrom(rules: Rules): number {
  return Math.max(0, effectiveRules(rules).leaveFiveHour - 10)
}

/** The three rules in plain words, for the panel and tooltips. */
export function rulesText(rules: Rules): string {
  const r = effectiveRules(rules)
  return rulesLines(rules).join(' ')
}

/** The three rules, one sentence each: candidate limit, leave threshold, switch gap. */
export function rulesLines(rules: Rules): string[] {
  const r = effectiveRules(rules)
  const seven = r.leaveSevenDay >= 100 ? tr('its 7d is used up', '7d 用满') : tr(`7d reaches ${r.leaveSevenDay}%`, `7d 到 ${r.leaveSevenDay}%`)
  return [
    tr(
      `Candidate limit: only accounts under ${r.fiveHourSkip}% of 5h and ${r.sevenDaySkip}% of 7d can become the new default.`,
      `候选上限：5h < ${r.fiveHourSkip}% 且 7d < ${r.sevenDaySkip}% 的账号才会被选成新默认。`
    ),
    tr(
      `Leave threshold: the current default is left at once when its 5h reaches ${r.leaveFiveHour}%, ${seven}, or it is locked (checked every minute from ${fastPollFrom(r)}%).`,
      `切走阈值：当前账号 5h 到 ${r.leaveFiveHour}%、${seven}或被锁定时立即切走（5h ${fastPollFrom(r)}% 起每分钟检查）。`
    ),
    tr(
      `Switch gap: otherwise, switch only when another account scores ${r.switchMarginPercent}% higher.`,
      `切换门槛：其余时候，最优账号评分要比当前高 ${r.switchMarginPercent}% 才换。`
    )
  ]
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

/** The status bar tooltip: every account in one compact line each, under Orca's 256 limit. */
export function compactTooltip(
  rows: readonly AccountUsage[],
  currentId: string | null,
  rules: Rules,
  now: number,
  footer: string
): string {
  const lines = rank(rows, rules, now).map((row) => {
    const mark = row.id === currentId ? '●' : '·'
    const usage = row.error ? tr('no data', '无数据') : `${pct(row.fiveHour)}/${pct(row.sevenDay)}`
    return `${mark}${shortTeam(row.team)} ${usage}${row.stale ? '*' : ''}${row.skip && !row.error ? '✕' : ''}`
  })
  const text = [tr('5h/7d (● current ✕ over limit * old)', '5h/7d（●当前 ✕超候选上限 *旧）'), ...lines, footer].join('\n')
  return text.length <= 256 ? text : `${text.slice(0, 255)}…`
}

/** Text Claude Code prints when an account hit its limit. */
const LIMIT_TEXT = /(usage limit reached|limit reached|hit your (usage |session |weekly )?limit|out of (extra )?usage)/i

export function looksLimited(lines: readonly string[]): boolean {
  return lines.slice(-40).some((line) => LIMIT_TEXT.test(line))
}

/** A Claude Code dialog waiting for a choice: trust, managed settings, permission prompts. */
const DIALOG_TEXT = /(Enter to confirm|Esc to (exit|cancel)|trust (this folder|these settings)|require[s]? approval)/i
/** Claude Code's idle input footer. */
const READY_TEXT = /(\? for shortcuts|shift\+tab to cycle|bypass permissions on)/i

/** Whether Claude Code in a terminal can take a prompt now; reads the newest output last. */
export function promptState(lines: readonly string[]): 'ready' | 'dialog' | 'starting' {
  let ready = -1
  let dialog = -1
  lines.forEach((line, index) => {
    if (READY_TEXT.test(line)) ready = index
    if (DIALOG_TEXT.test(line)) dialog = index
  })
  if (dialog > ready) return 'dialog'
  return ready >= 0 ? 'ready' : 'starting'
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
  if (current && row.skip && !row.locked && !exhaustedReason(row, rules)) {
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
  const left = pct(100 - (row.sevenDay ?? 0))
  const inTime = until(row.sevenDayResetsAt, now)
  return recommended
    ? tr(`Use first: resets in ${inTime}, ${left} left`, `优先用：${inTime}后重置，还剩 ${left}`)
    : tr(`Resets in ${inTime}, ${left} left`, `${inTime}后重置，还剩 ${left}`)
}
