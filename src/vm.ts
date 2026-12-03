// One view model for every panel style: the numbers, states and wording each style draws, worked
// out once from the worker's snapshot. A style only decides how this looks, so a fix here reaches
// all of them. Classic (src/view.ts) predates it and reads the snapshot directly.
import { tr } from './i18n'
import type { Snapshot, UsageRow } from './protocol'
import {
  activeRules,
  advice,
  clock,
  creditsSpent,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  exhaustedReason,
  fableCandidate,
  fableComesBack,
  fableOutlook,
  fableOutReason,
  fableQuota,
  fableState,
  keepsFable,
  needsFable,
  pct,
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
  /** The value column: "37% · 21:00", "not in plan" or "—". */
  text: string
  state: FableState
}

/** The Fable line for one account. */
export function fableCell(row: UsageRow, rules: Rules, now: number): FableCell {
  const quota = row.error ? undefined : fableQuota(row)
  const state: FableState = row.error ? 'unknown' : fableState(row)
  const blank = { used: null, left: null, reset: '', resetShort: '' }
  if (quota === undefined) return { ...blank, tone: 'none', text: '—', state }
  if (quota === null) return { ...blank, tone: 'full', text: tr('not in plan', '不能用'), state }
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

/** The rules the snapshot's rows were judged by: as set, or without Fable while no account can run
 *  it on plan quota (the worker ranks the rows the same way). */
export function snapshotActiveRules(data: Snapshot): Rules {
  return activeRules(data.rows, data.currentId, data.rules ?? DEFAULT_RULES)
}

/** The account the panel recommends: the best candidate (the rows come ranked, best first). */
export function recommendedRow(data: Snapshot): UsageRow | null {
  return data.rows.find((row) => !row.skip) ?? null
}

/** Why to move to the recommended account, in one clause. */
export function suggestionReason(data: Snapshot, recommended: UsageRow, now: number): string {
  const rules = data.rules ?? DEFAULT_RULES
  const active = snapshotActiveRules(data)
  const current = data.rows.find((row) => row.id === data.currentId) ?? null
  // Picked by 5h/7d alone while no plan has Fable left: say if Fable sessions there would cost money.
  const paying = runsOnCredits(recommended, rules)
    ? tr('; it has usage credits on, so Fable there costs real money', '；它开着用量额度，在它上面跑 Fable 会花真钱')
    : ''
  if (current?.skip) return tr(`current account: ${current.skip}${paying}`, `当前账号${current.skip}${paying}`)
  const inTime = until(recommended.sevenDayResetsAt, now)
  const leftPct = pct(100 - (recommended.sevenDay ?? 0))
  const quota = needsFable(active) ? fableQuota(recommended) : undefined
  const fable = quota ? tr(`, Fable ${pct(100 - (quota.used ?? 0))} left`, `、Fable 剩 ${pct(100 - (quota.used ?? 0))}`) : ''
  return tr(`resets in ${inTime} with ${leftPct} left${fable}; use it before it resets${paying}`, `${inTime}后重置、还剩 ${leftPct}${fable}，先用掉不浪费${paying}`)
}

/** What the panel says when Fable narrows the choice. 'out': no account can run Fable on its plan
 *  quota, so switching goes by 5h/7d alone until one can (and, if the default account has usage
 *  credits on, that Fable there costs real money). 'onlyCurrent': no other account can take Fable
 *  sessions, so the current one keeps them up to its leave threshold. Null otherwise. */
export type FableNotice = { kind: 'out' | 'onlyCurrent'; tone: 'warn' | 'full'; text: string }

export function fableNotice(data: Snapshot, now: number): FableNotice | null {
  const rules = data.rules ?? DEFAULT_RULES
  const outlook = fableOutlook(data.rows, data.currentId, rules)
  const current = data.rows.find((row) => row.id === data.currentId)
  if (outlook === 'off') return null
  if (outlook === 'ok') {
    if (data.rows.some((row) => fableCandidate(row, rules)) || !current || !keepsFable(current, rules)) return null
    return {
      kind: 'onlyCurrent',
      tone: 'warn',
      text: tr(
        'No other account can run Fable right now, so the current one keeps going up to its leave threshold; after that, switching goes by 5h/7d alone until Fable comes back.',
        '暂时没有别的账号能跑 Fable：当前账号先接着用到切走阈值，之后暂时只按 5h/7d 换号，等有账号的 Fable 恢复。'
      )
    }
  }
  const back = fableComesBack(data.rows, rules, now)
  const when = back
    ? tr(`; Fable comes back first on ${displayTeam(back.team)}, ${clock(back.at, now)}`, `；最早 ${clock(back.at, now)} ${displayTeam(back.team)} 恢复 Fable`)
    : ''
  const why = fableOutReason(data.rows, rules)
  let text =
    why === 'noPlan'
      ? tr('No account’s plan has Fable, so switching goes by 5h/7d alone.', '所有账号的套餐都不含 Fable，只按 5h/7d 换号。')
      : why === 'busy'
        ? tr(
            `No account can run Fable right now (used up, or over its 5h/7d candidate limit), so switching goes by 5h/7d alone for now${when}.`,
            `暂时没有账号能跑 Fable（Fable 用完，或 5h/7d 超了候选上限），先只按 5h/7d 换号${when}。`
          )
        : tr(`Every account’s Fable is used up, so switching goes by 5h/7d alone for now${when}.`, `所有账号的 Fable 都用完了，暂时只按 5h/7d 换号${when}。`)
  const pays = !!current && !current.error && runsOnCredits(current, rules)
  if (pays) {
    const name = displayTeam(current.team)
    const spent = current.credits ? creditsSpent(current.credits) : '—'
    text += tr(
      ` Careful: the default account ${name} has usage credits on, so Fable sessions on it cost real money (${spent} this month). Anthropic charges them on its own; the plugin cannot stop it. To avoid paying, run those sessions on another model.`,
      `注意：当前默认账号 ${name} 开着用量额度，在它上面跑 Fable 会花用量额度（真钱，本月 ${spent}）。这是 Anthropic 那边自动扣的，插件管不了；不想花钱，就先让会话换用别的模型。`
    )
  }
  return { kind: 'out', tone: pays ? 'full' : 'warn', text }
}

/** The current account's Fable in a few words for summaries: "Fable 63% left", "no Fable", or ''. */
export function currentFable(row: UsageRow, rules: Rules): string {
  if (row.error || !needsFable(rules)) return ''
  if (runsOnCredits(row, rules)) return tr('Fable would use usage credits', 'Fable 会花用量额度')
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
  /** The Fable rules are on and it cannot run Fable on its plan: shown as "Cannot use Fable", never recommended. */
  noFable: boolean
  /** The current default, and Fable sessions on it would be paid with usage credits (real money). */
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
  /** Fable narrows the choice (none can run it on plan quota, or only the current one): what to say, or null. */
  fableNotice: FableNotice | null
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
    paying: tr('Fable on usage credits', 'Fable 花用量额度')
  }
}

function accountVM(row: UsageRow, data: Snapshot, recommendedId: string | null, now: number, state: { refreshing: boolean; active: Rules }): AccountVM {
  const rules = data.rules ?? DEFAULT_RULES
  const { active } = state
  const current = row.id === data.currentId
  const recommended = row.id === recommendedId
  const known = !row.error && row.sevenDay !== null
  const skipped = row.skip !== null && !row.error
  const keepsGoing = current && skipped && !row.locked && !exhaustedReason(row, active)
  const paying = !row.error && current && runsOnCredits(row, rules)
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
    advice: advice(row, recommended, now, active, current, paying),
    detail: scoreDetail(row, now, active),
    canSelect: !current && !skipped && !row.error && !state.refreshing,
    fable: fableCell(row, rules, now),
    noFable: !row.error && needsFable(active) && fableState(row) === 'none',
    paying,
    credits: !row.error && row.credits?.enabled ? creditsSpent(row.credits) : null
  }
}

export function buildVM(data: Snapshot, state: { busy: boolean; message: string | null }, now: number): ViewModel {
  const rules = data.rules ?? DEFAULT_RULES
  const active = snapshotActiveRules(data)
  const recommended = recommendedRow(data)
  const notice = fableNotice(data, now)
  const accounts = data.rows.map((row) => accountVM(row, data, recommended?.id ?? null, now, { refreshing: data.refreshing, active }))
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
  if (notice && !recommended) {
    labelSet.allFull = notice.kind === 'out' ? `${notice.text} ${tr('Every account is over its limit or has no data, too.', '另外，所有账号都满了或暂无数据。')}` : notice.text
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
