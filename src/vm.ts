// What the panel and the status bar say, worked out once from the worker's snapshot: the three
// lines on top (mode, headline, why), the accounts in their fixed order, and the recent switches.
// Pure functions, so tests read them in Node; src/view.ts turns them into markup.
import { tr } from './i18n'
import type { Snapshot, UsageRow } from './protocol'
import type { SwitchRecord } from './quiet'
import {
  activeRules,
  activeStage,
  clock,
  comesBack,
  creditsSpent,
  creditsUsable,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  fableOutReason,
  fableQuota,
  MODES,
  modeName,
  modeOf,
  nearLeave,
  pct,
  quotaExhausted,
  runsOnCredits,
  stageName,
  type Rules,
  type Stage
} from './scoring'

/** The rules the snapshot's rows were judged by: those of the active stage (the worker ranks the
 *  rows the same way). */
export function snapshotActiveRules(data: Snapshot): Rules {
  return activeRules(liveRows(data), liveCurrentId(data), data.rules ?? DEFAULT_RULES)
}

/** The accounts switching counts: every one the person has not disabled in the panel. */
export function liveRows(data: Snapshot): UsageRow[] {
  return data.rows.filter((row) => !row.disabled)
}

/** The default as the rules see it: null when it is a disabled account (or none is managed). */
export function liveCurrentId(data: Snapshot): string | null {
  return data.rows.some((row) => row.id === data.currentId && row.disabled) ? null : data.currentId
}

/** The disabled accounts' names, "Team 3, Team 2" / "Team 3、Team 2"; '' when none is. */
export function disabledNames(data: Snapshot): string {
  return data.rows
    .filter((row) => row.disabled)
    .map((row) => displayTeam(row.team))
    .join(tr(', ', '、'))
}

/** The account the panel recommends: the best candidate (the rows come ranked, best first). While
 *  the default pays with usage credits, it is: paying accounts are not swapped for one another. */
export function recommendedRow(data: Snapshot): UsageRow | null {
  const best = data.rows.find((row) => !row.skip) ?? null
  const current = data.rows.find((row) => row.id === data.currentId && !row.skip && !row.error)
  if (best && current && activeStage(liveRows(data), liveCurrentId(data), data.rules ?? DEFAULT_RULES) === 'paid' && creditsUsable(current)) return current
  return best
}

/** The account switching would move to next: the recommended one when it is not the current
 *  default, else the best other candidate. Null when no other account can be picked. */
export function nextRow(data: Snapshot): UsageRow | null {
  const recommended = recommendedRow(data)
  if (recommended && recommended.id !== data.currentId) return recommended
  return data.rows.find((row) => !row.skip && !row.error && row.id !== data.currentId) ?? null
}

/** The account a switch that can wait is waiting for, while auto-switch is on; else null. */
function waitingFor(data: Snapshot): NonNullable<Snapshot['waiting']> | null {
  return data.autoSwitch !== false && data.waiting ? data.waiting : null
}

// ---- time --------------------------------------------------------------------------------------

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad = (n: number) => String(n).padStart(2, '0')
const hm = (at: number) => `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`

/** The clock time alone, "00:39": enough for a 5h reset, which is never more than five hours away. */
export const timeOfDay = hm
const dayStart = (ms: number) => new Date(new Date(ms).toDateString()).getTime()
const daysFrom = (at: number, now: number) => Math.round((dayStart(at) - dayStart(now)) / 86_400_000)

/** A reset short enough for a narrow tile: "21:40" today, else "tmrw" / "明天" or the weekday. */
export function shortWhen(at: number | null, now: number): string {
  if (at === null) return '—'
  const days = daysFrom(at, now)
  if (days <= 0) return hm(at)
  if (days === 1) return tr('tmrw', '明天')
  return tr(WEEKDAYS_EN[new Date(at).getDay()], WEEKDAYS_ZH[new Date(at).getDay()])
}

/** A reset in a wide tile: like shortWhen with the time, "tmrw 11:20" / "明天 11:20", "Sun 17:20". */
export function tileWhen(at: number | null, now: number): string {
  if (at === null) return '—'
  const days = daysFrom(at, now)
  return days <= 0 ? hm(at) : `${shortWhen(at, now)} ${hm(at)}`
}

/** A moment in the past: "15:19" today, "yest. 21:07" / "昨天 21:07", the weekday this week, else the date. */
export function pastWhen(at: number, now: number): string {
  const days = daysFrom(at, now)
  if (days >= 0) return hm(at)
  if (days === -1) return tr(`yest. ${hm(at)}`, `昨天 ${hm(at)}`)
  const date = new Date(at)
  if (days > -7) return `${tr(WEEKDAYS_EN[date.getDay()], WEEKDAYS_ZH[date.getDay()])} ${hm(at)}`
  return `${date.getMonth() + 1}/${date.getDate()}`
}

/** The day of a past moment, for a heading over that day's lines: "Today" / "今天", "Yesterday" /
 *  "昨天", the weekday this week, else "12/3". */
export function dayLabel(at: number, now: number): string {
  const days = daysFrom(at, now)
  if (days >= 0) return tr('Today', '今天')
  if (days === -1) return tr('Yesterday', '昨天')
  const date = new Date(at)
  if (days > -7) return tr(WEEKDAYS_EN[date.getDay()], WEEKDAYS_ZH[date.getDay()])
  return `${date.getMonth() + 1}/${date.getDate()}`
}

// ---- the three lines on top --------------------------------------------------------------------

/** 'fresh': switched in the last few minutes. 'none': no stage has an account. 'paying': on usage
 *  credits. 'waiting': a better account waits for idle chats. 'near': the current account is about
 *  to be left. 'down': a Fable mode moved down to Opus. 'next' / 'only': calm, with or without
 *  another account to go to. 'system' / 'nodata': the default is not a managed account or has no
 *  numbers. 'disabled': the default is an account the person disabled, about to be left or kept
 *  until an enabled one has room. 'paused': nothing switches (no account is enabled, or the list of
 *  disabled accounts is not known). */
export type StatusKind = 'fresh' | 'none' | 'paying' | 'waiting' | 'near' | 'down' | 'next' | 'only' | 'system' | 'nodata' | 'disabled' | 'paused'

export type PanelStatus = {
  kind: StatusKind
  /** "Fable first · switching by Fable". */
  mode: string
  headline: string
  /** One line on why; may contain `money` once, drawn in the money colour. */
  sub: string
  money: string | null
  /** An amber dot before the headline: something happens soon. */
  dot: boolean
  /** "Switch now" for a switch that waits: the account it waits for. */
  switchNowId: string | null
}

/** A switch shown as just made for this long. */
export const FRESH_MS = 10 * 60_000

/** The default-account switches, newest first ('continue' records are one chat, not the default). */
export function recentSwitches(data: Snapshot): SwitchRecord[] {
  const list = (data.switches ?? []).filter((s) => s.kind !== 'continue')
  if (list.length === 0 && data.lastFailover) {
    // Snapshots from before the history was kept still name their last automatic switch.
    const f = data.lastFailover
    return [{ at: f.at, from: f.from, to: f.to, reason: f.reason, kind: 'must' }]
  }
  return [...list].sort((a, b) => b.at - a.at)
}

export function kindLabel(kind: SwitchRecord['kind']): string {
  return kind === 'must' ? tr('had to', '必须换') : kind === 'idle' ? tr('when idle', '空闲时换') : kind === 'manual' ? tr('by hand', '手动换') : tr('continued', '接着跑')
}

/** What comes back for a stage: Fable, or the 5h/7d quota the Opus stage runs on. */
function backName(stage: Stage): string {
  return stage === 'fable' ? 'Fable' : tr('5h/7d', '5h/7d 额度')
}

/** Why no account can serve this stage now, in a few words. */
function stageOutWhy(rows: readonly UsageRow[], rules: Rules, stage: Stage, someDisabled = false): string {
  if (stage === 'paid') return tr('no usage credits can pay', '没有能付费的用量额度')
  if (stage === 'opus') return someDisabled ? tr('every enabled 5h/7d is used up', '启用的号 5h/7d 都用完了') : tr('every 5h/7d is used up', '所有号的 5h/7d 都用完了')
  const why = fableOutReason(rows, rules)
  return why === 'noPlan' ? tr('no plan has Fable', '套餐都不含 Fable') : why === 'busy' ? tr('no account can run Fable now', '暂时没有号能跑 Fable') : tr('every Fable is used up', 'Fable 都用完了')
}

/** The earliest comeback among `stages`: when, which account, and what comes back. */
function firstBack(data: Snapshot, stages: readonly Stage[], now: number): { at: number; team: string; stage: Stage } | null {
  const rules = data.rules ?? DEFAULT_RULES
  let back: { at: number; team: string; stage: Stage } | null = null
  for (const stage of stages) {
    const next = comesBack(liveRows(data), rules, stage, now)
    if (next && (!back || next.at < back.at)) back = { ...next, stage }
  }
  return back
}

/** The mode line, headline and reason at the top of the panel; the status bar says the same. */
export function panelStatus(data: Snapshot, now: number): PanelStatus {
  const rules = data.rules ?? DEFAULT_RULES
  const mode = modeOf(rules)
  const stages = MODES[mode]
  const live = liveRows(data)
  const off = disabledNames(data)
  const found = activeStage(live, liveCurrentId(data), rules)
  const active = snapshotActiveRules(data)
  const cur = data.rows.find((row) => row.id === data.currentId) ?? null
  const curName = cur ? displayTeam(cur.team) : tr('the system sign-in', '系统登录')
  const auto = data.autoSwitch !== false
  const next = nextRow(data)
  const nextName = next ? displayTeam(next.team) : ''
  const paying = found === 'paid' && !!cur && !cur.error && creditsUsable(cur)
  const leave = effectiveRules(rules)
  const sep = ' · '

  const modeLine = `${modeName(mode)} · ${
    found === null ? tr('no stage has an account', '每一级都没有号') : paying ? tr('paying with usage credits now', '现在花用量额度') : tr(`switching by ${stageName(found)}`, `现在按 ${stageName(found)} 换`)
  }`
  const out = (kind: StatusKind, headline: string, sub: string, extra: Partial<PanelStatus> = {}): PanelStatus => ({
    kind,
    mode: modeLine,
    headline,
    sub: auto || !sub ? sub : `${tr('Auto-switch is off, suggestions only', '自动换号已关，只给建议')}${sep}${sub}`,
    money: null,
    dot: false,
    switchNowId: null,
    ...extra
  })
  const higher = found ? stages.slice(0, stages.indexOf(found)) : stages
  /** What disabling decides holds whatever auto-switch says, so no "suggestions only" before it. */
  const plain = (kind: StatusKind, headline: string, sub: string, extra: Partial<PanelStatus> = {}): PanelStatus => ({ ...out(kind, headline, ''), sub, ...extra })

  if (data.disabledProblem) {
    return plain(
      'paused',
      tr('Switching is paused: the list of disabled accounts cannot be read', '读不到禁用名单，先不换号'),
      data.disabledProblem === 'corrupt'
        ? tr('What is stored is not a list. Nothing switches until you start it over below.', '存下来的名单读不出来；在下面重建名单之前，插件不会换号')
        : tr('It is read again at every refresh, and switching goes on once it is read.', '每次刷新都会再读一次，读到了就继续换号')
    )
  }
  if (data.rows.length > 0 && live.length === 0) {
    return plain('paused', tr('No account is enabled', '没有启用的号'), tr('Nothing switches. Enable an account below to go on.', '插件不会换号；在下面启用一个号就恢复'))
  }
  if (cur?.disabled) {
    // With the master switch off the plugin does not leave it on its own.
    if (data.autoSwitch === false) {
      return plain(
        'disabled',
        tr(`${curName} is disabled; auto-switch is off, so staying on it`, `${curName} 已禁用；自动换号关着，先留在它上面`),
        tr('To leave it, set another account as default', '要换走就把别的号设为默认'),
        { dot: true }
      )
    }
    // The default is a disabled account: left at once when an enabled one can be picked.
    if (next) return plain('disabled', tr(`${curName} is disabled: switching to ${nextName}`, `${curName} 已禁用，马上换到 ${nextName}`), '', { dot: true })
    const back = firstBack(data, stages, now)
    const sub = [
      tr(`staying on ${curName} for now`, `先留在 ${curName}`),
      back ? tr(`leaving it when ${displayTeam(back.team)} is back, ${clock(back.at, now)}`, `${clock(back.at, now)} ${displayTeam(back.team)} 恢复后换走`) : tr('leaving it once an enabled account has room', '等启用的号有额度就换走')
    ].join(sep)
    return plain('disabled', tr(`${curName} is disabled, but no enabled account has room`, `${curName} 已禁用，但启用的号都没有额度`), sub, { dot: true })
  }

  if (found === null) {
    const back = firstBack(data, stages, now)
    const stay = cur ? tr(`staying on ${curName}`, `先留在 ${curName}`) : ''
    // Said outright, so quota showing on a disabled account does not read as a fault.
    const notUsed = off ? tr(`${off} disabled, not switched to`, `${off} 已禁用，不会切过去`) : ''
    const sub = back
      ? [tr(`${displayTeam(back.team)} is back first, ${clock(back.at, now)}`, `最早 ${clock(back.at, now)} ${displayTeam(back.team)} 恢复`), back.team !== cur?.team ? stay : '', notUsed].filter(Boolean).join(sep)
      : [stages.map((stage) => stageOutWhy(live, rules, stage, !!off)).join(tr('; ', '；')), stay, notUsed].filter(Boolean).join(sep)
    return out('none', off ? tr('Every enabled account is used up', '启用的号都用满了') : tr('No account to switch to', '没有能换的号'), sub)
  }

  if (found === 'paid') {
    const back = firstBack(data, higher, now)
    const backText = back ? tr(`back on plan quota when ${displayTeam(back.team)} returns, ${clock(back.at, now)}`, `${clock(back.at, now)} ${displayTeam(back.team)} 恢复后换回`) : ''
    if (paying && cur) {
      const spent = cur.credits ? creditsSpent(cur.credits) : '—'
      const money = spent.split(' / ')[0]
      return out('paying', tr('Plan quota is used up: paying with usage credits', '套餐额度都用完了，在花用量额度'), [tr(`${curName} ${spent} this month`, `${curName} 本月 ${spent}`), backText].filter(Boolean).join(sep), { money })
    }
    const sub = next ? [tr(`next ${nextName}`, `下一个 ${nextName}`), next.credits ? tr(`${creditsSpent(next.credits)} this month`, `本月 ${creditsSpent(next.credits)}`) : '', backText].filter(Boolean).join(sep) : backText
    return out('paying', tr('Plan quota is used up: usage credits next', '套餐额度都用完了，要改花用量额度'), sub, { dot: true })
  }

  // A switch waiting for idle chats comes before "just switched": it offers Switch now.
  const waiting = waitingFor(data)
  if (waiting && waiting.toId !== data.currentId) {
    const minutes = Math.max(0, Math.round((now - waiting.since) / 60_000))
    return out(
      'waiting',
      tr(`${displayTeam(waiting.to)} fits better: switching once chats are idle`, `${displayTeam(waiting.to)} 更合适，等聊天空闲再换`),
      tr(
        `Waiting ${minutes} min. Switches once every chat on this computer has been idle for an hour, so open chats need not reread.`,
        `已等 ${minutes} 分钟。本机聊天都空闲满 1 小时就换，免得正在聊的会话重读一遍`
      ),
      { switchNowId: waiting.toId }
    )
  }

  const fresh = recentSwitches(data)[0]
  if (fresh && cur && now - fresh.at < FRESH_MS && displayTeam(fresh.to) === displayTeam(cur.team)) {
    const why = fresh.kind === 'manual' ? tr(`from ${displayTeam(fresh.from)}`, `从 ${displayTeam(fresh.from)} 换过来`) : `${displayTeam(fresh.from)} ${fresh.reason}`
    return out('fresh', tr(`Switched to ${curName} at ${pastWhen(fresh.at, now)}`, `${pastWhen(fresh.at, now)} 换到了 ${curName}`), `${kindLabel(fresh.kind)}${sep}${why}`)
  }

  if (!cur) return out('system', tr('Claude uses the system sign-in', 'Claude 用的是系统登录'), [tr('not a managed account', '不在托管账号里'), next ? tr(`next ${nextName}`, `下一个 ${nextName}`) : ''].filter(Boolean).join(sep))
  if (cur.error) return out('nodata', tr(`No numbers for ${curName}`, `读不到 ${curName} 的用量`), cur.error)

  const near = nearLeave(cur, active)
  if (near && next) {
    const used = near === '5h' ? cur.fiveHour : (fableQuota(cur)?.used ?? null)
    const at = near === '5h' ? leave.leaveFiveHour : leave.leaveSevenDay
    return out(
      'near',
      auto ? tr(`Switching to ${nextName} soon`, `马上换到 ${nextName}`) : tr(`Time to switch to ${nextName}`, `该换到 ${nextName} 了`),
      tr(`${curName}'s ${near} is at ${pct(used)}; leaves at ${at}%`, `${curName} 的 ${near} 已用 ${pct(used)}，到 ${at}% 就换`),
      { dot: true }
    )
  }

  // Sessions may still run Fable on the default: with its usage credits on, that costs money.
  const credits = runsOnCredits(cur, rules)
  const money = credits ? tr('costs money', '会花钱') : null
  const creditsNote = credits ? tr(`Fable on ${curName} ${money}`, `在 ${curName} 上跑 Fable ${money}`) : ''

  if (higher.length > 0) {
    const back = firstBack(data, higher, now)
    const headline =
      higher.includes('paid') && higher.includes('fable')
        ? tr('No Fable and no usage credits: switching by Opus', 'Fable 和用量额度都用不了，按 Opus 换')
        : higher.includes('fable')
          ? fableOutReason(live, rules) === 'noPlan'
            ? tr('No plan has Fable: switching by Opus', '套餐都不含 Fable，按 Opus 换')
            : fableOutReason(live, rules) === 'busy'
              ? tr('No account can run Fable now: switching by Opus', '暂时没有号能跑 Fable，先按 Opus 换')
              : tr('Fable is used up everywhere: switching by Opus', 'Fable 都用完了，先按 Opus 换')
          : tr(`${stageName(higher[0])} is out: switching by ${stageName(found)}`, `${stageName(higher[0])} 用不了，按 ${stageName(found)} 换`)
    const sub = [
      back ? tr(`${backName(back.stage)} back on ${displayTeam(back.team)} ${clock(back.at, now)}`, `${clock(back.at, now)} ${displayTeam(back.team)} 的 ${backName(back.stage)} 回来`) : '',
      next ? tr(`next ${nextName}`, `下一个 ${nextName}`) : '',
      creditsNote
    ]
      .filter(Boolean)
      .join(sep)
    return out('down', headline, sub, { money })
  }

  if (!next) {
    const after = stages[stages.indexOf(found) + 1]
    if (data.rows.length === 1) return out('only', tr(`${curName} is the only account`, `只有 ${curName} 一个号`), '')
    if (live.length === 1) return out('only', tr(`${curName} is the only enabled account`, `只有 ${curName} 一个启用的号`), tr(`${off} disabled, not switched to`, `${off} 已禁用，不会切过去`))
    const sub = [after ? tr(`after its leave threshold, switching goes by ${stageName(after)}`, `到切走线后改按 ${stageName(after)} 换`) : tr('after its leave threshold there is no account left', '到切走线后就没有能换的号了'), creditsNote].filter(Boolean).join(sep)
    return out('only', tr(`Only ${curName} can go on`, `只剩 ${curName} 还能用`), sub, { money })
  }

  const best = recommendedRow(data)?.id === cur.id
  const sub = [
    best ? tr(`${curName} fits best now; switching at 5h ${leave.leaveFiveHour}%`, `${curName} 现在最合适，5h 用到 ${leave.leaveFiveHour}% 再换`) : tr(`${curName} goes on until 5h ${leave.leaveFiveHour}%`, `${curName} 用到 5h ${leave.leaveFiveHour}% 再换`),
    creditsNote
  ]
    .filter(Boolean)
    .join(sep)
  return out('next', tr(`Next: ${nextName}`, `下一个 ${nextName}`), sub, { money })
}

// ---- the accounts ------------------------------------------------------------------------------

/** The accounts in a fixed order (by name), so a tile stays where it is when the numbers move;
 *  the disabled ones after the enabled ones. */
export function tileOrder(rows: readonly UsageRow[]): UsageRow[] {
  return [...rows].sort(
    (a, b) =>
      (a.disabled ? 1 : 0) - (b.disabled ? 1 : 0) ||
      displayTeam(a.team).localeCompare(displayTeam(b.team), undefined, { numeric: true, sensitivity: 'base' }) ||
      a.id.localeCompare(b.id)
  )
}

/** Whether the account cannot be used now: locked, or its 5h or 7d at the leave threshold. Its tile
 *  is drawn quieter; the current default's never is. */
export function isOff(row: UsageRow, data: Snapshot): boolean {
  if (row.id === data.currentId || row.error) return false
  return !!quotaExhausted(row, data.rules ?? DEFAULT_RULES)
}
