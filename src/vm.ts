// One view model for every panel style: the numbers, states and wording each style draws, worked
// out once from the worker's snapshot. A style only decides how this looks, so a fix here reaches
// all of them. Classic (src/view.ts) predates it and reads the snapshot directly.
import { tr } from './i18n'
import type { Snapshot, UsageRow } from './protocol'
import {
  advice,
  clock,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  exhaustedReason,
  pct,
  rulesLines,
  until,
  weekElapsed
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
  current: { name: string; f5: number | null; f7: number | null; left7: number | null; system: boolean; error: string | null } | null
  suggestion: { id: string; name: string; in7: string; left7: number; reason: string } | null
  allFull: boolean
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
    pollingNote: tr('near the leave threshold, checking every minute', '当前账号接近切走阈值，每分钟检查')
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
    detail: row.error
      ? tr(`No data: ${row.error}`, `暂无数据：${row.error}`)
      : tr(
          `Score ${row.score.toFixed(2)} = ${pct(100 - (row.sevenDay ?? 0))} of 7d left ÷ ${inTime} to reset${row.stale ? `; latest read failed (${row.stale}), showing the previous one` : ''}`,
          `评分 ${row.score.toFixed(2)} = 7d 剩余 ${pct(100 - (row.sevenDay ?? 0))} ÷ ${inTime}${row.stale ? `；本次刷新失败（${row.stale}），沿用上次数据` : ''}`
        ),
    canSelect: !current && !skipped && !row.error && !state.refreshing
  }
}

export function buildVM(data: Snapshot, state: { busy: boolean; message: string | null }, now: number): ViewModel {
  const rules = data.rules ?? DEFAULT_RULES
  const recommendedRow = data.rows.find((row) => !row.skip) ?? null
  const accounts = data.rows.map((row) => accountVM(row, data, recommendedRow?.id ?? null, now, { refreshing: data.refreshing }))
  const known = data.rows.filter((row) => !row.error && row.sevenDay !== null)
  const left = known.reduce((sum, row) => sum + Math.max(0, 100 - (row.sevenDay ?? 0)), 0)
  const currentRow = data.rows.find((row) => row.id === data.currentId) ?? null
  let suggestion: ViewModel['suggestion'] = null
  if (recommendedRow && recommendedRow.id !== data.currentId) {
    const inTime = until(recommendedRow.sevenDayResetsAt, now)
    const leftPct = pct(100 - (recommendedRow.sevenDay ?? 0))
    suggestion = {
      id: recommendedRow.id,
      name: displayTeam(recommendedRow.team),
      in7: inTime,
      left7: Math.max(0, 100 - (recommendedRow.sevenDay ?? 0)),
      reason: currentRow?.skip
        ? tr(`current account: ${currentRow.skip}`, `当前账号${currentRow.skip}`)
        : tr(`resets in ${inTime} with ${leftPct} left; use it before it resets`, `${inTime}后重置、还剩 ${leftPct}，先用掉不浪费`)
    }
  }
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
          error: currentRow.error ?? null
        }
      : null,
    suggestion,
    allFull: !recommendedRow,
    accounts,
    rules: [
      ...rulesLines(rules),
      tr(
        `Score = share of the 7-day quota left ÷ hours until it resets. Colours: green under 50% used, amber 50–80%, red above 80% or over the candidate limit. Leaving happens at 5h ${leave.leaveFiveHour}%.`,
        `评分 = 7 天额度剩余 ÷ 距重置的小时数。颜色：绿 <50%、黄 50–80%、红 >80% 或超候选上限。5h 到 ${leave.leaveFiveHour}% 时切走。`
      )
    ],
    updated: data.refreshedAt ? tr(`Updated ${clock(data.refreshedAt, now)}`, `更新于 ${clock(data.refreshedAt, now)}`) : tr('Not refreshed yet', '尚未刷新'),
    polling: data.fastPolling === true,
    lastDecision: data.lastDecision,
    lastFailover: data.lastFailover
      ? { at: clock(data.lastFailover.at, now), from: displayTeam(data.lastFailover.from), to: displayTeam(data.lastFailover.to), reason: data.lastFailover.reason }
      : null,
    labels: labels()
  }
}
