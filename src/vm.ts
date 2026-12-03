// One view model for every panel style: the numbers, states and wording each style draws, worked
// out once from the worker's snapshot. A style only decides how this looks, so a fix here reaches
// all of them. Classic (src/view.ts) predates it and reads the snapshot directly.
import { tr } from './i18n'
import type { Snapshot, UsageRow } from './protocol'
import {
  advice,
  clock,
  creditsSpent,
  creditsUsable,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  exhaustedReason,
  fableOutlook,
  fableQuota,
  fableSkip,
  fableState,
  mayLeaveForCredits,
  needsFable,
  pct,
  quotaSkip,
  rulesLines,
  runsOnCredits,
  scoreDetail,
  scoreLine,
  until,
  weekElapsed,
  type FableState,
  type Rules
} from './scoring'

export type Level = 'good' | 'warn' | 'full' | 'none'

/** Green while under half used, amber to 80%, red beyond or when the account is skipped. */
export function level(used: number | null, skipped = false): Level {
  if (skipped) return 'full'
  if (used === null) return 'none'
  if (used > 80) return 'full'
  if (used >= 50) return 'warn'
  return 'good'
}

export type AccountState = 'current' | 'recommended' | 'over' | 'locked' | 'nodata' | 'normal'

/** One account's Fable weekly quota as every style draws it, below the 7d line. */
export type FableCell = {
  /** Percent of the Fable allowance used / left; null when there is none or it is unknown. */
  used: number | null
  left: number | null
  /** Local reset time ('' when none), and the narrow form. */
  reset: string
  resetShort: string
  tone: Level
  /** The value column: "37% · 21:00", "not in plan", "credits only" or "—". */
  text: string
  state: FableState
}

/** The Fable line for one account. */
export function fableCell(row: UsageRow, rules: Rules, now: number): FableCell {
  const quota = row.error ? undefined : fableQuota(row)
  const state: FableState = row.error ? 'unknown' : fableState(row)
  const blank = { used: null, left: null, reset: '', resetShort: '' }
  if (quota === undefined) return { ...blank, tone: 'none', text: '—', state }
  if (quota === null) {
    return creditsUsable(row)
      ? { ...blank, tone: 'warn', text: tr('credits only', '只能用用量额度'), state }
      : { ...blank, tone: 'full', text: tr('not in plan', '不能用'), state }
  }
  const reset = clock(quota.resetsAt, now)
  const used = quota.used
  return {
    used,
    left: used === null ? null : Math.max(0, 100 - used),
    reset,
    resetShort: reset.replace(/^tomorrow /, 'tmrw '),
    tone: level(used, needsFable(rules) && (used ?? 0) >= rules.sevenDaySkip),
    text: `${pct(used)} · ${reset}`,
    state
  }
}

/** The account the panel recommends: the best candidate, except one that would pay for Fable with
 *  usage credits while the current account may not be left for it (the rules would not move). */
export function recommendedRow(data: Snapshot): UsageRow | null {
  const rules = data.rules ?? DEFAULT_RULES
  const best = data.rows.find((row) => !row.skip) ?? null
  if (!best?.onCredits) return best
  const current = data.rows.find((row) => row.id === data.currentId)
  if (current && current.id !== best.id && !current.error && !mayLeaveForCredits(current, rules)) return null
  return best
}

/** Why to move to the recommended account, in one clause. */
export function suggestionReason(data: Snapshot, recommended: UsageRow, now: number): string {
  const rules = data.rules ?? DEFAULT_RULES
  const current = data.rows.find((row) => row.id === data.currentId) ?? null
  const paying = recommended.onCredits
    ? tr('; it pays for Fable with usage credits (real money)', '；它会用用量额度跑 Fable（花真钱）')
    : ''
  if (current?.skip) return tr(`current account: ${current.skip}${paying}`, `当前账号${current.skip}${paying}`)
  if (recommended.onCredits) return tr('no plan Fable quota left anywhere; it pays with usage credits (real money)', '套餐 Fable 额度都用不了，它会用用量额度（花真钱）')
  const inTime = until(recommended.sevenDayResetsAt, now)
  const leftPct = pct(100 - (recommended.sevenDay ?? 0))
  const quota = needsFable(rules) ? fableQuota(recommended) : undefined
  const fable = quota ? tr(`, Fable ${pct(100 - (quota.used ?? 0))} left`, `、Fable 剩 ${pct(100 - (quota.used ?? 0))}`) : ''
  return tr(`resets in ${inTime} with ${leftPct} left${fable}; use it before it resets`, `${inTime}后重置、还剩 ${leftPct}${fable}，先用掉不浪费`)
}

/** What the panel says when Fable narrows the choice: only paying accounts are left, or none can
 *  run Fable. Null otherwise (or when Fable is not needed). */
export function fableNotice(data: Snapshot, now: number): { tone: 'warn' | 'full'; text: string } | null {
  const rules = data.rules ?? DEFAULT_RULES
  const outlook = fableOutlook(data.rows, rules)
  const current = data.rows.find((row) => row.id === data.currentId)
  if (outlook === 'credits') {
    const stays =
      current && !current.error && !runsOnCredits(current, rules) && !exhaustedReason(current, rules)
        ? tr(' The current account still has plan Fable quota, so it stays until that runs out.', '当前账号还有套餐 Fable 额度，先接着用到用完。')
        : ''
    return {
      tone: 'warn',
      text: tr(
        `No account can run Fable on its plan quota: only accounts with usage credits on are left (real money; most credits left first).${stays}`,
        `所有账号都不能用套餐额度跑 Fable 了：只剩开着用量额度的账号（花真钱，本月剩得多的先用）。${stays}`
      )
    }
  }
  if (outlook === 'none') {
    const resets = data.rows
      .filter((row) => !row.error && !quotaSkip(row, rules) && fableSkip(row, rules))
      .map((row) => fableQuota(row)?.resetsAt ?? null)
      .filter((at): at is number => at !== null && at > now)
    const back = resets.length ? clock(Math.min(...resets), now) : null
    return {
      tone: 'full',
      text: tr(
        `No account can run Fable: their plans have no Fable or its quota is used up, and usage credits are off or at their limit. Nothing switches${back ? `; the first Fable quota comes back ${back}` : ''}.`,
        `没有能跑 Fable 的账号：套餐不含 Fable 或 Fable 额度已满，用量额度也没开或已到上限，所以不换号${back ? `；最早 ${back} 有 Fable 额度恢复` : ''}。`
      )
    }
  }
  return null
}

/** The current account's Fable in a few words for summaries: "Fable 63% left", "no Fable", or ''. */
export function currentFable(row: UsageRow, rules: Rules): string {
  if (row.error || !needsFable(rules)) return ''
  if (runsOnCredits(row, rules)) return tr('Fable on usage credits', 'Fable 在用用量额度')
  const quota = fableQuota(row)
  if (quota === undefined) return ''
  if (quota === null) return tr('no Fable', '不能用 Fable')
  return tr(`Fable ${pct(100 - (quota.used ?? 0))} left`, `Fable 剩 ${pct(100 - (quota.used ?? 0))}`)
}

export type AccountVM = {
  id: string
  name: string
  /** Percent used; null when unknown. */
  f5: number | null
  f7: number | null
  /** Percent left; null when unknown. */
  left5: number | null
  left7: number | null
  /** Local time the 5h window comes back ('' when nothing is used), and the 7d reset. */
  back5: string
  reset7: string
  /** The same, short enough for narrow value columns ("tmrw 11:20"). */
  reset7Short: string
  /** "2d 3h" / "2天3小时" until the 7d reset. */
  in7: string
  /** How far the 7-day window has run, 0–100, or null. */
  cycle: number | null
  score: number
  state: AccountState
  current: boolean
  recommended: boolean
  /** Over the candidate limit (cannot become the new default); text says why. */
  over: string | null
  /** The current default over the candidate limit but under its leave threshold: it stays. */
  keepsGoing: boolean
  locked: string | null
  error: string | null
  stale: string | null
  tone5: Level
  tone7: Level
  /** The plain-words verdict, and the score explanation for a tooltip. */
  advice: string
  detail: string
  canSelect: boolean
  /** Its Fable weekly quota (the line under 7d). */
  fable: FableCell
  /** Sessions need Fable and it cannot run it at all: shown as "Cannot use Fable", never recommended. */
  noFable: boolean
  /** It would run Fable on usage credits (real money) if picked, or does now as the current default. */
  paying: boolean
  /** Usage credits spent this month ("$120.50 / $200") when they are on; null when off or unknown. */
  credits: string | null
}

export type ViewModel = {
  busy: boolean
  refreshing: boolean
  message: string | null
  autoSwitch: boolean
  headroom: string
  avgLeft: number
  usable: number
  total: number
  current: { name: string; f5: number | null; f7: number | null; left7: number | null; system: boolean; error: string | null; fable: string } | null
  suggestion: { id: string; name: string; in7: string; left7: number; reason: string } | null
  allFull: boolean
  /** Fable narrows the choice (only paying accounts, or none can run it): what to say, or null. */
  fableNotice: { tone: 'warn' | 'full'; text: string } | null
  /** Whether sessions need Fable (the settings page's preference). */
  needFable: boolean
  accounts: AccountVM[]
  rules: string[]
  updated: string
  polling: boolean
  lastDecision: string | null
  lastFailover: { at: string; from: string; to: string; reason: string } | null
  labels: Labels
}

/** Words every style shares, in the current language. */
export type Labels = ReturnType<typeof labels>

export function labels() {
  return {
    title: tr('Claude quota', 'Claude 额度'),
    autoSwitch: tr('Auto-switch', '自动切换'),
    on: tr('on', '开'),
    off: tr('off', '关'),
    failed: tr('Something went wrong', '出错了'),
    refresh: tr('Refresh', '刷新'),
    setDefault: tr('Set as default', '设为默认'),
    how: tr('How switching works', '换号规则'),
    current: tr('Current default', '当前默认'),
    recommended: tr('Recommended', '推荐'),
    overLimit: tr('Over limit', '超候选上限'),
    locked: tr('Locked', '已锁定'),
    noData: tr('No data', '暂无数据'),
    old: tr('Old data', '旧数据'),
    using: tr('Using', '现在用'),
    next: tr('Next', '下一个'),
    week: tr('Week', '周期'),
    left: tr('left', '剩'),
    resets: tr('resets', '重置'),
    back: tr('back', '恢复'),
    offHint: tr('Auto-switch is off: nothing switches on its own; use “Set as default” or turn it back on.', '自动切换已关闭：不会自动换号；可以点「设为默认」，或重新开启。'),
    allFull: tr('Every account is over its limit or has no data', '所有账号都满了或暂无数据'),
    headroom: tr('Weekly headroom', '本周总余量'),
    accountsWord: tr('accounts', '个账号'),
    lastSwitch: tr('Last automatic switch', '上次自动切换'),
    pollingNote: tr('near the leave threshold, checking every minute', '当前账号接近切走阈值，每分钟检查'),
    noFable: tr('Cannot use Fable', '不能用 Fable'),
    paying: tr('Usage credits', '用量额度')
  }
}

function accountVM(row: UsageRow, data: Snapshot, recommendedId: string | null, now: number, state: { refreshing: boolean }): AccountVM {
  const rules = data.rules ?? DEFAULT_RULES
  const current = row.id === data.currentId
  const recommended = row.id === recommendedId
  const known = !row.error && row.sevenDay !== null
  const skipped = row.skip !== null && !row.error
  const keepsGoing = current && skipped && !row.locked && !exhaustedReason(row, rules)
  const over = skipped && !row.locked ? row.skip : null
  const locked = row.locked ?? null
  const inTime = until(row.sevenDayResetsAt, now)
  const cyc = weekElapsed(row, now)
  return {
    id: row.id,
    name: displayTeam(row.team),
    f5: row.error ? null : row.fiveHour,
    f7: known ? row.sevenDay : null,
    left5: row.error || row.fiveHour === null ? null : Math.max(0, 100 - row.fiveHour),
    left7: known ? Math.max(0, 100 - (row.sevenDay ?? 0)) : null,
    back5: row.fiveHour && row.fiveHourResetsAt ? clock(row.fiveHourResetsAt, now) : '',
    reset7: clock(row.sevenDayResetsAt, now),
    reset7Short: clock(row.sevenDayResetsAt, now).replace(/^tomorrow /, 'tmrw '),
    in7: inTime,
    cycle: cyc === null ? null : Math.round(cyc),
    score: row.score,
    state: current ? 'current' : recommended ? 'recommended' : row.error ? 'nodata' : locked ? 'locked' : over ? 'over' : 'normal',
    current,
    recommended,
    over,
    keepsGoing,
    locked,
    error: row.error ?? null,
    stale: row.stale ?? null,
    tone5: level(row.error ? null : row.fiveHour, !row.error && (row.fiveHour ?? 0) >= rules.fiveHourSkip),
    tone7: level(known ? row.sevenDay : null, !!locked || (known && (row.sevenDay ?? 0) >= rules.sevenDaySkip)),
    advice: advice(row, recommended, now, rules, current),
    detail: scoreDetail(row, now, rules),
    canSelect: !current && !skipped && !row.error && !state.refreshing,
    fable: fableCell(row, rules, now),
    noFable: !row.error && needsFable(rules) && fableState(row) === 'none',
    paying: !row.error && (row.onCredits === true || (current && runsOnCredits(row, rules))),
    credits: !row.error && row.credits?.enabled ? creditsSpent(row.credits) : null
  }
}

export function buildVM(data: Snapshot, state: { busy: boolean; message: string | null }, now: number): ViewModel {
  const rules = data.rules ?? DEFAULT_RULES
  const recommended = recommendedRow(data)
  const notice = fableNotice(data, now)
  const accounts = data.rows.map((row) => accountVM(row, data, recommended?.id ?? null, now, { refreshing: data.refreshing }))
  const known = data.rows.filter((row) => !row.error && row.sevenDay !== null)
  const left = known.reduce((sum, row) => sum + Math.max(0, 100 - (row.sevenDay ?? 0)), 0)
  const currentRow = data.rows.find((row) => row.id === data.currentId) ?? null
  let suggestion: ViewModel['suggestion'] = null
  if (recommended && recommended.id !== data.currentId) {
    suggestion = {
      id: recommended.id,
      name: displayTeam(recommended.team),
      in7: until(recommended.sevenDayResetsAt, now),
      left7: Math.max(0, 100 - (recommended.sevenDay ?? 0)),
      reason: suggestionReason(data, recommended, now)
    }
  }
  const labelSet = labels()
  // The styles say allFull in one line; with Fable that line explains why nothing can take over.
  if (notice && !recommended) labelSet.allFull = notice.text
  const leave = effectiveRules(rules)
  return {
    busy: state.busy || data.refreshing,
    refreshing: data.refreshing,
    message: state.message,
    autoSwitch: data.autoSwitch !== false,
    headroom: (left / 100).toFixed(1),
    avgLeft: known.length ? Math.round(left / known.length) : 0,
    usable: data.rows.filter((row) => !row.skip).length,
    total: data.rows.length,
    current: currentRow
      ? {
          name: displayTeam(currentRow.team) + (data.currentIsSystem ? tr(' (system sign-in)', '（系统登录）') : ''),
          f5: currentRow.error ? null : currentRow.fiveHour,
          f7: currentRow.error ? null : currentRow.sevenDay,
          left7: currentRow.error || currentRow.sevenDay === null ? null : Math.max(0, 100 - currentRow.sevenDay),
          system: data.currentIsSystem,
          error: currentRow.error ?? null,
          fable: currentFable(currentRow, rules)
        }
      : null,
    suggestion,
    allFull: !recommended,
    fableNotice: notice,
    needFable: needsFable(rules),
    accounts,
    rules: [
      ...rulesLines(rules),
      `${scoreLine(rules)} ${tr(
        `Colours: green under 50% used, amber 50–80%, red above 80% or over the candidate limit. Leaving happens at 5h ${leave.leaveFiveHour}%.`,
        `颜色：绿 <50%、黄 50–80%、红 >80% 或超候选上限。5h 到 ${leave.leaveFiveHour}% 时切走。`
      )}`
    ],
    updated: data.refreshedAt ? tr(`Updated ${clock(data.refreshedAt, now)}`, `更新于 ${clock(data.refreshedAt, now)}`) : tr('Not refreshed yet', '尚未刷新'),
    polling: data.fastPolling === true,
    lastDecision: data.lastDecision,
    lastFailover: data.lastFailover
      ? { at: clock(data.lastFailover.at, now), from: displayTeam(data.lastFailover.from), to: displayTeam(data.lastFailover.to), reason: data.lastFailover.reason }
      : null,
    labels: labelSet
  }
}
