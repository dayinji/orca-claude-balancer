// What the plugin decided about each Claude session that stopped on an error (or kept working on a
// used-up account): "Continue stuck sessions on the new default" (stuck.ts) and the out-of-quota
// notice. Kept in the plugin's storage (`decisions`, the last 50) so a stop can be looked into
// after the log (200 lines) has rolled over; the settings page lists them under "Stuck sessions".
// Pure rules and wording; the worker gathers the facts and owns the list. A record holds account
// display names (as the switch history does), percentages, a session title and the Claude session
// id, never a token or a path.
import { tr } from './i18n'
import { displayTeam, fableQuota, isFable, type AccountUsage } from './scoring'

/** How many decisions are kept. */
export const DECISIONS_KEPT = 50

/** At most this many of them are ordinary errors (see `isQuiet`), so a run of those never pushes
 *  a stop at the limit out of the list. */
export const QUIET_KEPT = 20

/** The same decision about the same session again within this long is one record, counted. */
export const MERGE_MS = 30 * 60_000

/** An account as it stood at the decision: its Orca display name and what it had used, in percent
 *  (Fable only for a session that runs Fable). */
export type AccountAt = { team: string; fiveHour: number | null; sevenDay: number | null; fable?: number | null }

/** 'stopped': the session's turn ended on an error. 'default-moved': the default account moved
 *  while the session waited for that. 'working': the session reported it is at work while the
 *  account it runs on is used up. 'background-finished': the session waited for background work,
 *  and the check every 30 seconds found Orca no longer reporting it at work. 'background-check':
 *  that check otherwise (moved it, dropped it, or, before 1.3.25, gave up after 30 minutes). 'went-on': while it
 *  waited, Orca reported a new turn, a turn that ended without an error, or a question for a
 *  person. 'turned-off': the person turned "Continue stuck sessions" off while it waited.
 *  'quota-check': it stopped on an error while its account read near full but not used up, and the
 *  plugin read that account again a while later (the usage numbers lag behind the limit). */
export type DecisionTrigger = 'stopped' | 'default-moved' | 'working' | 'background-finished' | 'background-check' | 'went-on' | 'turned-off' | 'quota-check'

export const DECISION_TRIGGERS: readonly DecisionTrigger[] = [
  'stopped',
  'default-moved',
  'working',
  'background-finished',
  'background-check',
  'went-on',
  'turned-off',
  'quota-check'
]

/** 'moved': its process was ended and Orca resumed it on the default. 'resumed': it waited, its
 *  process was gone (Orca cleared it away), and “Continue” made Orca start it on the default.
 *  'failed': a step of either failed (`reason`: the step; the detail of a session whose process was
 *  gone starts “its process was gone;”). 'skipped': left alone (`reason`: a StuckSkip, or 'still-out': it
 *  went on in name only and keeps waiting, its process still on the used-up account; 'near-full':
 *  its account read near full, not used up, and is read again in a while). 'unchecked':
 *  not looked into, as no account is used up or near it, so no stop can be the limit. 'error': its processes
 *  could not be listed (`reason` 'exception': something else went wrong). 'notice': it stopped at
 *  the limit and the plugin did not take it in hand (`notice` says whether the out-of-quota
 *  notification went out). 'not-limit': it ended on an error that is not the usage limit.
 *  'dropped': no longer waited for (`reason`: 'gone', 'expired', 'background': before 1.3.25, no
 *  longer checked every 30 seconds, as its background work still ran after 30 minutes;
 *  'continued': its process runs on an account with room; 'no-process': no process of it any more
 *  (before 1.3.21); 'not-orca': its process is not signed in to an Orca account; 'off': the switch
 *  was turned off; and, when its process was gone, why no “Continue” went to it: 'closed': Orca no
 *  longer lists it, 'task-closed': the task it ran as a worker is no longer open, 'busy': Orca lists
 *  it at work or asking a person, 'restarted': a process runs it again, 'cancelled': a turn of it
 *  was stopped while it waited, 'tried': it had its one already, 'unsure': the plugin cannot tell).
 *  'working-full': still at work while its account is used up. */
export type DecisionResult = 'moved' | 'resumed' | 'failed' | 'skipped' | 'unchecked' | 'error' | 'notice' | 'not-limit' | 'dropped' | 'working-full'

export const DECISION_RESULTS: readonly DecisionResult[] = [
  'moved',
  'resumed',
  'failed',
  'skipped',
  'unchecked',
  'error',
  'notice',
  'not-limit',
  'dropped',
  'working-full'
]

export type DecisionRecord = {
  /** When it was decided (the latest time, for merged repeats). */
  at: number
  /** The first time, when repeats were merged into this record. */
  since?: number
  /** How many times it was decided, when more than once. */
  times?: number
  /** Claude's session id (to find its transcript); not shown in the panel. */
  sessionId: string
  title: string
  /** An orchestration worker with its task open; null when Orca did not say. */
  worker: boolean | null
  trigger: DecisionTrigger
  /** The account its process runs on, when known. */
  account: AccountAt | null
  /** The default account then; null for Claude's own sign-in or when unknown. */
  defaultAccount: AccountAt | null
  /** The session's --model, when its process gives one. */
  model?: string
  result: DecisionResult
  reason?: string
  /** The plugin's own words, as its log line has them. */
  detail: string
  /** The out-of-quota notice for the same stop: sent; folded into the one notification already
   *  sent for that limit ('merged'); none as the person need not act ('none'; 1.3.25 on); or none
   *  because it was not the limit. */
  notice?: 'sent' | 'merged' | 'none' | 'not-limit'
  noticeWhy?: string
}

const DETAIL_MAX = 300

/** Text without anything that names a person: home folders become `~`. */
export function scrub(text: string): string {
  const clean = text.replace(/\/(?:Users|home)\/[^/\s'"]+/g, '~').replace(/\s+/g, ' ').trim()
  return clean.length > DETAIL_MAX ? `${clean.slice(0, DETAIL_MAX - 1)}…` : clean
}

/** An account as the record keeps it; Fable only for a Fable session. */
export function accountAt(row: AccountUsage | null | undefined, model?: string | null): AccountAt | null {
  if (!row) return null
  const out: AccountAt = { team: row.team, fiveHour: row.fiveHour ?? null, sevenDay: row.sevenDay ?? null }
  if (model && isFable(model)) {
    const quota = fableQuota(row)
    out.fable = quota ? (quota.used ?? null) : null
  }
  return out
}

function sameDecision(a: DecisionRecord, b: DecisionRecord): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.trigger === b.trigger &&
    a.result === b.result &&
    (a.reason ?? '') === (b.reason ?? '') &&
    (a.notice ?? '') === (b.notice ?? '')
  )
}

/** An ordinary error, nothing to do with a limit: no account was used up, the error was not the
 *  limit, or the session's own account still had quota. */
export function isQuiet(d: DecisionRecord): boolean {
  return d.result === 'unchecked' || d.result === 'not-limit' || (d.result === 'skipped' && d.reason === 'has-room')
}

/** The list with one more decision, the oldest dropped past the limit, and the oldest ordinary
 *  error dropped past QUIET_KEPT of them. The same decision about the same session as its latest
 *  record, within MERGE_MS of it, is folded into that record (counted, moved to the end, with the
 *  newer numbers), so the many reports of one stop or a run of errors in one session take one line.
 *  A move, a “Continue” after the process was gone, or a failed one is never folded. */
export function withDecision(history: readonly DecisionRecord[], entry: DecisionRecord): DecisionRecord[] {
  let next: DecisionRecord[] | null = null
  if (entry.result !== 'moved' && entry.result !== 'resumed' && entry.result !== 'failed') {
    let i = history.length - 1
    while (i >= 0 && history[i].sessionId !== entry.sessionId) i--
    const was = i >= 0 ? history[i] : null
    if (was && sameDecision(was, entry) && entry.at - was.at < MERGE_MS) {
      const merged: DecisionRecord = { ...entry, worker: entry.worker ?? was.worker, since: was.since ?? was.at, times: (was.times ?? 1) + 1 }
      next = [...history.slice(0, i), ...history.slice(i + 1), merged]
    }
  }
  next ??= [...history, entry]
  if (isQuiet(entry) && next.filter(isQuiet).length > QUIET_KEPT) {
    const oldest = next.findIndex(isQuiet)
    next.splice(oldest, 1)
  }
  return next.slice(-DECISIONS_KEPT)
}

const isNum = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v))

function isAccountAt(v: unknown): v is AccountAt {
  const a = v as AccountAt
  return !!a && typeof a === 'object' && typeof a.team === 'string' && isNum(a.fiveHour) && isNum(a.sevenDay)
}

/** What was stored, kept only where it still looks like a decision. */
export function storedDecisions(value: unknown): DecisionRecord[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((e): e is DecisionRecord => {
      const d = e as DecisionRecord
      return (
        !!d &&
        typeof d === 'object' &&
        typeof d.at === 'number' &&
        typeof d.sessionId === 'string' &&
        typeof d.title === 'string' &&
        typeof d.detail === 'string' &&
        DECISION_TRIGGERS.includes(d.trigger) &&
        DECISION_RESULTS.includes(d.result) &&
        (d.account === null || isAccountAt(d.account)) &&
        (d.defaultAccount === null || isAccountAt(d.defaultAccount))
      )
    })
    .slice(-DECISIONS_KEPT)
}

// ---- wording -----------------------------------------------------------------------------------

/** How a line is marked: 'moved' (blue), 'warn' (amber: a failed try, no process list, working
 *  on a used-up account), 'wait' (left for now, looked at again later), 'quiet' (nothing to do). */
export type DecisionTone = 'moved' | 'warn' | 'wait' | 'quiet'

export function decisionTone(d: DecisionRecord): DecisionTone {
  if (d.result === 'moved' || d.result === 'resumed') return 'moved'
  if (d.result === 'failed' || d.result === 'error' || d.result === 'working-full') return 'warn'
  if (d.result === 'dropped' && (d.reason === 'background' || d.reason === 'unsure')) return 'warn'
  if (
    d.result === 'skipped' &&
    (d.reason === 'same-account' ||
      d.reason === 'default-full' ||
      d.reason === 'default-disabled' ||
      d.reason === 'no-default' ||
      d.reason === 'background' ||
      d.reason === 'still-out' ||
      d.reason === 'near-full')
  ) {
    return 'wait'
  }
  if (d.result === 'notice') return 'wait'
  return 'quiet'
}

const name = (a: AccountAt | null, fallback: string) => (a ? displayTeam(a.team) : fallback)

/** What was decided, in one plain sentence (no numbers). */
export function decisionText(d: DecisionRecord): string {
  const acc = name(d.account, tr('its account', '它所在的号'))
  const def = name(d.defaultAccount, tr('the default', '默认号'))
  const sent = d.notice === 'sent' ? tr('; you got a notification', '；已发通知提醒你') : ''
  switch (d.result) {
    case 'moved':
      return tr(`Moved to ${def} and sent “Continue”`, `已换到 ${def}，替你发了「继续」`)
    case 'resumed':
      return tr(`Its process was gone; sent “Continue” and it went on, on ${def}`, `进程没了，替它发了「继续」，已在 ${def} 接着跑`)
    case 'failed':
      return d.reason === 'changed'
        ? tr('Not moved: its process changed first', '没换成：结束前它的进程变了')
        : d.reason === 'exit'
          ? tr('Not moved: its process did not exit', '没换成：它的进程没有退出')
          : d.reason === 'send'
            ? tr('Its process ended, but “Continue” was not sent', '进程已结束，但「继续」没发出去')
            : d.reason === 'wrong-account'
              ? tr(`Orca started it again, but not on ${def}`, `Orca 把它接起来了，但用的不是 ${def}`)
              : tr('Its process ended, but Orca did not start it again', '进程已结束，但 Orca 没把它接起来')
    case 'unchecked':
      return tr('Not looked into: no account is used up or near it', '没细查：没有哪个号用满或快满')
    case 'error':
      return d.reason === 'exception' ? tr('Something went wrong; see the note', '出错了，见记录') : tr('Could not list its processes', '读不到它的进程')
    case 'notice': {
      const stop = d.account ? tr(`Stopped at ${acc}’s limit`, `停在了 ${acc} 的上限`) : tr('Stopped at a usage limit', '撞上了额度上限')
      if (d.notice === 'merged') return `${stop}${tr('; covered by the one notification about this limit', '；算在这个上限的那一条通知里，没再单独提醒')}`
      if (d.notice === 'none') return `${stop}${tr('; no notification, nothing for you to do', '；不用你处理，没发通知')}`
      return `${stop}${tr('; you got a notification', '；已发通知提醒你')}`
    }
    case 'not-limit':
      return tr('Ended on an error, not the usage limit', '报错结束，不是额度上限')
    case 'dropped':
      switch (d.reason) {
        case 'expired':
          return tr('No longer waited for: 6 hours passed', '不再等它：已经过了 6 小时')
        case 'background':
          return tr('No longer checked: its background work still ran after 30 minutes', '不再定时看：后台跑了 30 分钟还没完')
        case 'continued':
          return tr(`No longer waited for: it went on, on ${acc}`, `不再等它：它已经在 ${acc} 上接着跑了`)
        case 'no-process':
          return tr('No longer waited for: no Claude process of it any more', '不再等它：它的 Claude 进程已经没了')
        case 'not-orca':
          return tr('No longer waited for: it now runs on a sign-in outside Orca', '不再等它：它现在用的不是 Orca 里的账号')
        case 'off':
          return tr('No longer waited for: the switch was turned off', '不再等它：开关关掉了')
        case 'closed':
          return tr('No “Continue”: its process is gone and Orca no longer lists it (closed, archived or stopped)', '没发「继续」：进程没了，Orca 也不再列出它（关掉、归档或被停掉了）')
        case 'task-closed':
          return tr('No “Continue”: its process is gone and its task is no longer open', '没发「继续」：进程没了，它的派发任务也已经结束')
        case 'busy':
          return tr('No “Continue”: its process is gone and Orca shows it at work or asking you', '没发「继续」：进程没了，Orca 显示它在工作或在等人')
        case 'restarted':
          return tr('No “Continue”: a new process already runs it', '没发「继续」：已经有新的进程在跑它')
        case 'cancelled':
          return tr('No “Continue”: a turn of it was stopped while it waited', '没发「继续」：等的时候它的一轮被停掉了')
        case 'tried':
          return tr('No “Continue”: it already had its one', '没发「继续」：已经替它补发过一次')
        case 'unsure':
          return tr('No “Continue”: its state was unclear; see the note', '没发「继续」：拿不准它的状态，见记录')
        default:
          return tr('No longer waited for: the session is gone', '不再等它：会话已经不在了')
      }
    case 'working-full':
      return tr(`Still working while ${acc} is used up; it may be waiting for the reset`, `还显示在工作，但 ${acc} 已用满；可能在等额度重置`)
    case 'skipped':
      break
  }
  switch (d.reason) {
    case 'same-account':
      return tr(`Waits: ${acc} is still the default${sent}`, `先等着：${acc} 还是默认号${sent}`)
    case 'default-full':
      return tr(`Waits: the default ${def} has no room either${sent}`, `先等着：默认号 ${def} 也没有额度${sent}`)
    case 'default-disabled':
      return tr(`Waits: the default ${def} is disabled, so nothing is moved onto it${sent}`, `先等着：默认号 ${def} 已禁用，不往它上面挪${sent}`)
    case 'no-default':
      return tr(`Waits: the default is Claude’s own sign-in${sent}`, `先等着：默认是 Claude 自己的登录${sent}`)
    case 'background':
      return tr('Waits: something of it still runs in the background; looked at every 30 s', '先等着：它还有后台的东西在跑，每 30 秒看一次')
    case 'still-out':
      return tr(`Still waits: its process is still on ${acc}, which is used up`, `继续等：它的进程还在用满了的 ${acc} 上`)
    case 'has-room':
      return tr(`Left alone: ${acc} still has quota, so not the limit`, `没动：${acc} 还有额度，不是撞上限`)
    case 'near-full':
      return tr(
        `Waits: ${acc} reads nearly used up and its numbers may lag; read again in a minute or two`,
        `先等着：${acc} 读数快满了，用量数字可能慢一拍，过一两分钟重读再看`
      )
    case 'not-orca':
      return tr(`Left alone: not signed in to an Orca account${sent}`, `没动：登录的不是 Orca 里的账号${sent}`)
    case 'no-process':
      return tr(`Left alone: no Claude process of it on this computer${sent}`, `没动：本机找不到它的 Claude 进程${sent}`)
    case 'many-processes':
      return tr(`Left alone: more than one process runs it${sent}`, `没动：有不止一个进程在跑它${sent}`)
    case 'tried':
      return tr(`Left alone: it already had its one try${sent}`, `没动：已经替它试过一次${sent}`)
    case 'gave-up':
      return tr(`Left alone: an earlier try failed${sent}`, `没动：之前试过一次没成功${sent}`)
    case 'not-chat':
      return tr(`Left alone: not an Orca chat${sent}`, `没动：不是 Orca 里的聊天${sent}`)
    case 'not-limit':
      return tr('Left alone: its turn did not end on an error', '没动：这一轮不是报错结束的')
    default:
      return tr(`Left alone${sent}`, `没动${sent}`)
  }
}

const left = (used: number | null | undefined) => (used === null || used === undefined ? '—' : `${Math.max(0, Math.round(100 - used))}%`)

/** What an account had left, as the rest of the panel says it: "left 5h 0% · 7d 60%". */
export function leftText(a: AccountAt): string {
  const fable = a.fable === undefined ? '' : ` · Fable ${left(a.fable)}`
  return tr(`left 5h ${left(a.fiveHour)} · 7d ${left(a.sevenDay)}${fable}`, `剩 5h ${left(a.fiveHour)} · 7d ${left(a.sevenDay)}${fable}`)
}

/** One row of an opened decision: a short label, its value, and numbers kept on one line. */
export type DetailRow = { label: string; value: string; numbers?: string; note?: boolean }

/** The rest, shown when a line is opened: why it was looked at, what kind of session, the two
 *  accounts with what they had left, the model, repeats, the notice, and the plugin's own note. */
export function decisionDetails(d: DecisionRecord, when: (at: number) => string): DetailRow[] {
  const rows: DetailRow[] = []
  const trigger =
    d.trigger === 'default-moved'
      ? tr('the default account moved', '默认号换了，再看一次')
      : d.trigger === 'working'
        ? tr('it reported it is at work', '它报告自己还在工作')
        : d.trigger === 'background-finished'
          ? tr('its background command or subagent finished', '它的后台命令或子 agent 跑完了')
          : d.trigger === 'background-check'
            ? tr('checked every 30 s while background work ran', '后台在跑时每 30 秒看一次')
            : d.trigger === 'went-on'
              ? tr('Orca reported it going on while it waited (a new turn, or one that ended well)', '等的时候 Orca 报它又有动静（新的一轮，或一轮正常结束）')
              : d.trigger === 'turned-off'
                ? tr('the switch was turned off', '开关被关掉了')
                : d.trigger === 'quota-check'
                  ? tr('it stopped while its account read nearly used up; the account was read again later', '停下时它的号读数快满了，过一会儿重读了用量')
                  : tr('its turn ended on an error', '这一轮报错结束')
  rows.push({ label: tr('Why now', '起因'), value: trigger })
  if (d.worker !== null) rows.push({ label: tr('Session', '会话'), value: d.worker ? tr('worker with its task open', '有派发任务的 worker') : tr('chat', '聊天') })
  if (d.account) rows.push({ label: tr('Its account', '它的号'), value: displayTeam(d.account.team), numbers: leftText(d.account) })
  if (d.defaultAccount) rows.push({ label: tr('Default', '默认号'), value: displayTeam(d.defaultAccount.team), numbers: leftText(d.defaultAccount) })
  if (d.model) rows.push({ label: tr('Model', '模型'), value: d.model })
  if (d.times && d.times > 1) rows.push({ label: tr('Repeats', '重复'), value: tr(`${d.times} times, first at ${when(d.since ?? d.at)}`, `共 ${d.times} 次，第一次 ${when(d.since ?? d.at)}`) })
  if (d.notice === 'sent' && d.result !== 'notice') rows.push({ label: tr('Notice', '提醒'), value: tr('sent', '已发') })
  if (d.notice === 'merged') {
    rows.push({ label: tr('Notice', '提醒'), value: tr('none of its own: one already went out about this limit', '没单独发：这个上限已经提醒过一次') })
  }
  if (d.notice === 'none') rows.push({ label: tr('Notice', '提醒'), value: tr(`none, nothing for you to do (${d.noticeWhy ?? ''})`, `没发，不用你处理（${d.noticeWhy ?? ''}）`) })
  if (d.notice === 'not-limit' && d.result !== 'not-limit') {
    rows.push({ label: tr('Notice', '提醒'), value: tr(`none, not the limit (${d.noticeWhy ?? ''})`, `没发，判断不是撞上限（${d.noticeWhy ?? ''}）`) })
  }
  rows.push({ label: tr('Note', '记录'), value: d.detail, note: true })
  return rows
}
