// One view model for every panel style: the numbers, states and wording each style draws, worked
// out once from the worker's snapshot. A style only decides how this looks, so a fix here reaches
// all of them. Classic (src/view.ts) predates it and reads the snapshot directly.
import { tr } from './i18n'
import type { Snapshot, UsageRow } from './protocol'
import {
  activeRules,
  activeStage,
  advice,
  clock,
  comesBack,
  creditsLeftText,
  creditsSpent,
  creditsUsable,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  exhaustedReason,
  fableOutReason,
  fableQuota,
  fableState,
  modeChain,
  modeName,
  modeOf,
  MODES,
  needsFable,
  paysNow,
  pct,
  rulesLines,
  runsOnCredits,
  scoreDetail,
  scoreLine,
  stageCandidate,
  stageName,
  stageOf,
  until,
  weekElapsed,
  type FableState,
  type Mode,
  type Rules,
  type Stage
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

/** The rules the snapshot's rows were judged by: those of the active stage (the worker ranks the
 *  rows the same way). */
export function snapshotActiveRules(data: Snapshot): Rules {
  return activeRules(data.rows, data.currentId, data.rules ?? DEFAULT_RULES)
}

/** The account the panel recommends: the best candidate (the rows come ranked, best first). While
 *  the default pays with usage credits, it is: paying accounts are not swapped for one another. */
export function recommendedRow(data: Snapshot): UsageRow | null {
  const best = data.rows.find((row) => !row.skip) ?? null
  const current = data.rows.find((row) => row.id === data.currentId && !row.skip && !row.error)
  if (best && current && stageOf(snapshotActiveRules(data)) === 'paid' && creditsUsable(current)) return current
  return best
}

/** The account a switch that can wait is waiting for, while auto-switch is on; else null. */
function waitingFor(data: Snapshot): NonNullable<Snapshot['waiting']> | null {
  return data.autoSwitch !== false && data.waiting ? data.waiting : null
}

/** "Team B fits better; it waits until chats are idle for an hour…", or '' when nothing waits. */
export function waitingLine(data: Snapshot): string {
  const waiting = waitingFor(data)
  if (!waiting) return ''
  const team = displayTeam(waiting.to)
  return tr(
    `${team} fits better; switching once chats are idle for an hour, so ongoing chats need not reread`,
    `${team} 更合适，等聊天都空闲 1 小时后再换，免得正在进行的聊天重读一遍`
  )
}

/** Why to move to the recommended account, in one clause. While a switch to it waits for idle
 *  chats, that wait instead. */
export function suggestionReason(data: Snapshot, recommended: UsageRow, now: number): string {
  if (waitingFor(data)?.toId === recommended.id) {
    return tr('switching once chats are idle for an hour, so ongoing chats need not reread', '等聊天都空闲 1 小时后再换，免得正在进行的聊天重读一遍')
  }
  const rules = data.rules ?? DEFAULT_RULES
  const active = snapshotActiveRules(data)
  const current = data.rows.find((row) => row.id === data.currentId) ?? null
  const paid = stageOf(active) === 'paid'
  // Usage credits are money: say so whenever the suggested account would spend them.
  const paying = paid
    ? tr(`; it pays with usage credits (real money), ${creditsLeftText(recommended)} left this month`, `；它会花用量额度（真钱），本月还剩 ${creditsLeftText(recommended)}`)
    : runsOnCredits(recommended, rules)
      ? tr('; it has usage credits on, so Fable there costs real money', '；它开着用量额度，在它上面跑 Fable 会花真钱')
      : ''
  if (current?.skip) return tr(`current account: ${current.skip}${paying}`, `当前账号${current.skip}${paying}`)
  if (paid) return paying.replace(/^；|^; /, '')
  const inTime = until(recommended.sevenDayResetsAt, now)
  const leftPct = pct(100 - (recommended.sevenDay ?? 0))
  const quota = needsFable(active) ? fableQuota(recommended) : undefined
  const fable = quota ? tr(`, Fable ${pct(100 - (quota.used ?? 0))} left`, `、Fable 剩 ${pct(100 - (quota.used ?? 0))}`) : ''
  return tr(`resets in ${inTime} with ${leftPct} left${fable}; use it before it resets${paying}`, `${inTime}后重置、还剩 ${leftPct}${fable}，先用掉不浪费${paying}`)
}

/** What comes back for a stage: Fable, or the 5h/7d quota the Opus stage runs on. */
function backName(stage: Stage): string {
  return stage === 'fable' ? 'Fable' : tr('5h/7d quota', '5h/7d 额度')
}

/** Why no account can serve this stage now, in a few words. */
function stageOutWhy(rows: readonly UsageRow[], rules: Rules, stage: Stage): string {
  if (stage === 'paid') return tr('no usage credits can pay (off or at their limit)', '没有能付费的用量额度（没开或到了上限）')
  if (stage === 'opus') return tr('every account’s 5h/7d is used up', '所有账号的 5h/7d 都用完了')
  const why = fableOutReason(rows, rules)
  return why === 'noPlan'
    ? tr('no plan has Fable', '所有账号的套餐都不含 Fable')
    : why === 'busy'
      ? tr('no account can run Fable right now', '暂时没有账号能跑 Fable')
      : tr('every account’s Fable is used up', '所有账号的 Fable 都用完了')
}

/** The line at the top of every style: the mode and the stage switching runs by now, and why when
 *  that is not the mode's first. `kind`: 'top' (first stage; 'warn' when only the current account
 *  still serves it), 'down' (an earlier stage has no account), 'paid' (paying with usage credits),
 *  'none' (no stage has an account: nothing switches). */
export type StageNotice = { kind: 'top' | 'down' | 'paid' | 'none'; tone: 'good' | 'warn' | 'full'; text: string; mode: string; stage: string | null }

export function stageNotice(data: Snapshot, now: number): StageNotice {
  const rules = data.rules ?? DEFAULT_RULES
  const mode = modeOf(rules)
  const stages = MODES[mode]
  const found = activeStage(data.rows, data.currentId, rules)
  const current = data.rows.find((row) => row.id === data.currentId && !row.error) ?? null
  const head = modeName(mode)
  const higher = found ? stages.slice(0, stages.indexOf(found)) : stages
  const sep = tr('; ', '；')
  const why = higher.map((stage) => stageOutWhy(data.rows, rules, stage)).join(sep)
  let back: { at: number; team: string; stage: Stage } | null = null
  for (const stage of higher) {
    const next = comesBack(data.rows, rules, stage, now)
    if (next && (!back || next.at < back.at)) back = { ...next, stage }
  }
  const backText = back
    ? tr(`; ${backName(back.stage)} comes back first on ${displayTeam(back.team)}, ${clock(back.at, now)}`, `，最早 ${clock(back.at, now)} ${displayTeam(back.team)} 恢复 ${backName(back.stage)}`)
    : ''
  const base = { mode: head, stage: found ? stageName(found) : null }
  if (!found) {
    return { ...base, kind: 'none', tone: 'full', text: tr(`${head} · no account to switch to: ${why}${backText}.`, `${head} · 没有能用的账号，不换号：${why}${backText}。`) }
  }
  if (found === 'paid') {
    const reason = why ? tr(` ${why[0].toUpperCase()}${why.slice(1)}${backText}.`, `${why}${backText}。`) : ''
    if (current && creditsUsable(current)) {
      const spent = current.credits ? creditsSpent(current.credits) : '—'
      return {
        ...base,
        kind: 'paid',
        tone: 'full',
        text: tr(`${head} · paying with usage credits (real money): ${displayTeam(current.team)}, ${spent} this month.${reason}`, `${head} · 正在花用量额度（真钱）：${displayTeam(current.team)}，本月 ${spent}。${reason}`)
      }
    }
    return { ...base, kind: 'paid', tone: 'full', text: tr(`${head} · switching to usage credits (real money).${reason}`, `${head} · 改用用量额度付费（真钱）。${reason}`) }
  }
  const by = tr(`${head} · switching by ${stageName(found)}`, `${head} · 现在按 ${stageName(found)} 换号`)
  if (higher.length > 0) {
    let text = `${by}${tr(': ', '：')}${why}${backText}${tr('.', '。')}`
    // Sessions may still run Fable on the default: if it has usage credits on, that costs money.
    const pays = found === 'opus' && !!current && runsOnCredits(current, rules)
    if (pays) {
      text += tr(
        ` Careful: ${displayTeam(current.team)} has usage credits on, so Fable sessions on it are charged by Anthropic on its own (${current.credits ? creditsSpent(current.credits) : '—'} this month); the plugin cannot stop that.`,
        `注意：${displayTeam(current.team)} 开着用量额度，在它上面跑 Fable 会由 Anthropic 自动扣用量额度（本月 ${current.credits ? creditsSpent(current.credits) : '—'}），插件管不了。`
      )
    }
    return { ...base, kind: 'down', tone: pays ? 'full' : 'warn', text }
  }
  // The first stage, served only by the current account (over its candidate limit, under its leave threshold).
  if (!data.rows.some((row) => stageCandidate(row, rules, found)) && current) {
    const next = stages[1]
    return {
      ...base,
      kind: 'top',
      tone: 'warn',
      text: tr(
        `${by}: only the current account still can; after its leave threshold, ${next ? `switching goes by ${stageName(next)}` : 'there is no account to switch to'}.`,
        `${by}：只剩当前账号还能用，到切走阈值后${next ? `改按 ${stageName(next)} 换号` : '就没有可换的账号了'}。`
      )
    }
  }
  return { ...base, kind: 'top', tone: 'good', text: by }
}

/** The current account's Fable in a few words for summaries: "Fable 63% left", "no Fable", or ''.
 *  Nothing while paying with usage credits: the line on top already says so. */
export function currentFable(row: UsageRow, rules: Rules, active?: Rules): string {
  if (row.error || !needsFable(rules) || (active && stageOf(active) === 'paid')) return ''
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
  /** The current default, and it spends usage credits (real money): it pays in the paid stage, or
   *  Fable sessions on it would be paid with them. */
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
  /** A switch that waits for idle chats, in one line; '' when nothing waits. Styles whose
   *  suggestion shows no reason show this instead. */
  waiting: string
  allFull: boolean
  /** The mode and the stage switching runs by now, for the top of the panel. */
  notice: StageNotice
  /** The switching mode (the settings page's preference) and its stages in words. */
  mode: Mode
  modeChain: string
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
    paying: tr('Paying', '用量付费')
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
  const paying = !row.error && current && paysNow(row, active, rules)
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
  const notice = stageNotice(data, now)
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
  // The styles say allFull in one line instead of the notice: then the notice says why.
  if (!recommended && data.rows.some((row) => !row.error)) labelSet.allFull = notice.text
  // Paying for every session in the paid stage; on plan quota only Fable sessions would pay.
  if (stageOf(active) !== 'paid') labelSet.paying = tr('Fable pays', 'Fable 付费')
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
          fable: currentFable(currentRow, rules, active)
        }
      : null,
    suggestion,
    waiting: waitingLine(data),
    allFull: !recommended,
    notice,
    mode: modeOf(rules),
    modeChain: modeChain(modeOf(rules)),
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
