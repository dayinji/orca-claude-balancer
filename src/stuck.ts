// "Continue stuck sessions on the new default" (off unless turned on in the panel's settings): a
// Claude chat that stopped at its account's usage limit keeps that account as long as its process
// lives, because Orca restarts a chat on the current default only once it owes no work (a worker
// with its task open, a background command, a queued message...). Ending that process and sending
// the chat one message makes Orca resume the same conversation on the current default.
//
// This file holds the rules (which process, whether to act) and the steps, with every outside
// effect behind `StuckIo` so tests can drive them; procs.ts is the real `StuckIo`.
import { tr } from './i18n'
import {
  activeRules,
  creditsUsable,
  displayTeam,
  fableQuota,
  fableSkip,
  isFable,
  skipReason,
  withStage,
  type AccountUsage,
  type Rules
} from './scoring'

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

/** A process as `ps` lists it. `started` (its start time) tells a reused pid apart. */
export type Proc = { pid: number; ppid: number; started: string; command: string }

/** A Claude process Orca's chat runtime runs for a session. */
export type ChatProcess = Proc & {
  sessionId: string
  /** Its CLAUDE_CONFIG_DIR, the Orca account's home it signed in with; null when unset. */
  configDir: string | null
  /** Its --model, when given. */
  model: string | null
  /** Bash-tool shells still running under it. Once its turn is over, these are background commands. */
  shells: number
  /** What is known of those shells (classifyShell); one missing from here counts as 'unknown'. */
  background?: Shell[]
}

/** A shell Claude Code runs a Bash command or a Monitor in, once the turn is over:
 *  - 'command': a background Bash command writing to its output file. It keeps running when
 *    Claude's process is killed outright (SIGKILL), and the new process can read that file.
 *  - 'wait': a plain `sleep`, there only to wake the session later. Cheap to start again.
 *  - 'monitor': a Monitor, whose output goes straight to Claude's process; it cannot outlive it
 *    usefully, and the agent starts it again if it still needs it.
 *  - 'unknown': its output could not be looked up. */
export type ShellKind = 'command' | 'wait' | 'monitor' | 'unknown'

export type Shell = Proc & {
  kind: ShellKind
  /** The command it runs (what Claude Code passed to `eval`), on one line. */
  script: string
  /** Where its output goes, for a 'command'. */
  output: string | null
}

/** Everything outside the plugin API the steps need: processes and the `orca` CLI. */
export type StuckIo = {
  /** Claude processes Orca's chat runtime runs for `sessionId` on this computer. */
  find(sessionId: string): Promise<ChatProcess[]>
  /** SIGTERM `proc`, only if its pid is still that same process (start time, command and config
   *  dir unchanged). False when it is not, and nothing was sent. */
  terminate(proc: ChatProcess): Promise<boolean>
  /** SIGKILL `proc`, with the same check. Claude then ends nothing of its own on the way out, so
   *  its background commands keep running (each runs in a process group of its own). */
  kill(proc: ChatProcess): Promise<boolean>
  /** SIGTERM the process group of `shell` (its own: Claude Code starts each shell as a group
   *  leader), only if its pid is still that same shell leading that group. False when not. */
  stop(shell: Shell): Promise<boolean>
  /** Whether `proc` (that pid with that start time) still runs. */
  alive(proc: Proc): Promise<boolean>
  /** Sends `text` to the chat as a message, by its Orca session id (`orca agent send`). */
  send(orcaSessionId: string, text: string): Promise<void>
  sleep(ms: number): Promise<void>
  /** Runs `fn` once after `ms`; the function it returns cancels that. */
  later(ms: number, fn: () => void): () => void
  /** Where there is no `ps` (Windows): which of `homes` (account config dirs) a live Claude Code
   *  process runs `sessionId` from, by Claude Code's own `<home>/sessions/<pid>.json`. */
  sessionHomes?(sessionId: string, homes: readonly string[]): Promise<string[]>
}

/** How long the steps wait: for the process to exit after SIGTERM, and for Orca to start it again. */
export const EXIT_WAIT_MS = 20_000
export const RESUME_WAIT_MS = 90_000
const POLL_MS = 1_000

/** At or past this percent the account is out (the usage endpoint rounds, so 99 counts). */
const FULL = 99

/** At or past these percents an account that is not out yet may already be at its limit: the
 *  usage endpoint lags behind the limit itself. On 12-10 sessions stopped at a 5-hour limit while
 *  the endpoint still read 90% (it read 100% 9 seconds later) and 98% (for about 3 minutes). A
 *  weekly window (7d, Fable) moves about a fifth as fast, so it is near only much closer to full. */
export const NEAR_FIVE_HOUR = 85
export const NEAR_WEEKLY = 95

const PANE_PREFIX = 'structured-agent-session-'

/** The Orca session id in a chat's pane key (`structured-agent-session-<id>:<tab>`), or null for
 *  a terminal pane or anything else. */
export function orcaSessionOf(paneKey: string): string | null {
  if (!paneKey.startsWith(PANE_PREFIX)) return null
  const id = paneKey.slice(PANE_PREFIX.length).split(':')[0]
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null
}

/** `ps -A -ww -o pid=,ppid=,lstart=,command=` (run with LC_ALL=C), one process per line. */
export function parsePs(text: string): Proc[] {
  const out: Proc[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s+(.+)$/.exec(line)
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), started: m[3].replace(/ +/g, ' '), command: m[4].trimEnd() })
  }
  return out
}

function words(command: string): string[] {
  return command.split(/\s+/).filter(Boolean)
}

function baseName(path: string | undefined): string {
  return (path ?? '').split('/').pop() ?? ''
}

/** The value of `--name=value` or `--name value` among the arguments, or null. */
function flag(args: readonly string[], name: string): string | null {
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1)
    if (args[i] === name && i + 1 < args.length) return args[i + 1]
  }
  return null
}

/** The session a Claude command line runs: its --resume or --session-id. */
export function sessionOf(command: string): string | null {
  const args = words(command)
  return flag(args, '--resume') ?? flag(args, '--session-id')
}

/** Is `proc` a Claude process Orca's chat runtime started: the `claude` executable speaking
 *  stream-json, whose parent is Orca's `orca-provider-exec` launcher. Terminal sessions, Claude
 *  started outside Orca and the launcher itself all fail this. */
export function isChatClaude(proc: Proc, parent: Proc | undefined): boolean {
  const args = words(proc.command)
  if (baseName(args[0]) !== 'claude') return false
  if (flag(args, '--input-format') !== 'stream-json' || flag(args, '--output-format') !== 'stream-json') return false
  return !!parent && baseName(words(parent.command)[0]) === 'orca-provider-exec'
}

/** Orca chat processes running `sessionId`. */
export function chatProcessesOf(procs: readonly Proc[], sessionId: string): Proc[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  return procs.filter((p) => sessionOf(p.command) === sessionId && isChatClaude(p, byPid.get(p.ppid)))
}

/** Bash-tool shells running under `pid` (Claude Code starts each from a shell snapshot). */
export function shellsUnder(procs: readonly Proc[], pid: number): number {
  return shellProcsUnder(procs, pid).length
}

export function shellProcsUnder(procs: readonly Proc[], pid: number): Proc[] {
  return procs.filter((p) => p.ppid === pid && p.command.includes('/shell-snapshots/snapshot-'))
}

/** The command a Claude Code shell runs: `… && eval '<command>' < /dev/null && pwd -P >| …`,
 *  unquoted, on one line. The whole command line when it does not look like that. */
export function scriptOf(command: string): string {
  const start = command.indexOf("eval '")
  if (start < 0) return command.replace(/\s+/g, ' ').trim()
  const body = command.slice(start + 6)
  const end = body.lastIndexOf("' < /dev/null")
  const quoted = end >= 0 ? body.slice(0, end) : body
  return quoted
    .replace(/'"'"'/g, "'")
    .replace(/'\\''/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** A plain wait: `sleep 300`, maybe followed by an `echo`. */
export function isWait(script: string): boolean {
  return /^sleep\s+\d+(?:\.\d+)?[smhd]?(?:\s*(?:;|&&)\s*echo\b[^;&|<>`$()]*)?;?$/.test(script.trim())
}

/** Where each process's standard output goes, from `lsof -a -p <pids> -d 1 -Fptn`: 'REG' with a
 *  path for a file, 'unix', 'PIPE', … for the rest. */
export function parseLsof(text: string): Map<number, { type: string; name: string }> {
  const out = new Map<number, { type: string; name: string }>()
  let pid: number | null = null
  let fd: string | null = null
  let type = ''
  for (const line of text.split('\n')) {
    const tag = line[0]
    const value = line.slice(1)
    if (tag === 'p') {
      pid = Number(value)
      fd = null
    } else if (tag === 'f') {
      fd = value
      type = ''
    } else if (tag === 't') type = value
    else if (tag === 'n' && pid !== null && fd === '1') out.set(pid, { type, name: value })
  }
  return out
}

/** What a shell under a Claude process is (Shell), from its command and where its output goes
 *  (null when that could not be looked up). */
export function classifyShell(proc: Proc, stdout: { type: string; name: string } | null | undefined): Shell {
  const script = scriptOf(proc.command)
  const base = { ...proc, script, output: null }
  if (isWait(script)) return { ...base, kind: 'wait' }
  if (!stdout) return { ...base, kind: 'unknown' }
  if (stdout.type === 'REG' && stdout.name.startsWith('/')) return { ...base, kind: 'command', output: stdout.name }
  if (stdout.type === 'unix' || stdout.type === 'PIPE' || stdout.type === 'FIFO') return { ...base, kind: 'monitor' }
  return { ...base, kind: 'unknown' }
}

/** The shells of `proc`, every one not described counted as 'unknown'. */
export function shellsOf(proc: ChatProcess): { known: Shell[]; unknown: number } {
  const known = (proc.background ?? []).filter((s) => s.kind !== 'unknown')
  return { known, unknown: Math.max(0, proc.shells - known.length) }
}

/** CLAUDE_CONFIG_DIR from `ps eww -o command= -p <pid>` (the command, then its environment);
 *  `command` is the plain command line, so nothing in the arguments is mistaken for it. */
export function configDirOf(withEnv: string, command: string): string | null {
  const env = withEnv.startsWith(command) ? withEnv.slice(command.length) : null
  if (env === null) return null
  // A value runs until the next ` NAME=`; paths may hold spaces ("Application Support").
  const m = / CLAUDE_CONFIG_DIR=(.+?)(?= [A-Za-z_][A-Za-z0-9_]*=|\s*$)/.exec(env)
  return m ? m[1] : null
}

/** Is the account out for a session on `model`: 5h or 7d used up, locked, or (for a Fable
 *  session) its Fable weekly quota used up. Unknown numbers do not count as out. */
export function outOfQuota(row: AccountUsage, model: string | null): boolean {
  if (row.locked) return true
  if ((row.fiveHour ?? 0) >= FULL || (row.sevenDay ?? 0) >= FULL) return true
  return !!model && isFable(model) && (fableQuota(row)?.used ?? 0) >= FULL
}

/** Not out of quota for a session on `model`, but close enough that a stop on an error may be the
 *  limit with the numbers lagging behind: 5h at NEAR_FIVE_HOUR or more, 7d (or Fable, for a Fable
 *  session) at NEAR_WEEKLY or more. Unknown numbers are not near. */
export function nearFull(row: AccountUsage, model: string | null): boolean {
  if (outOfQuota(row, model)) return false
  if ((row.fiveHour ?? 0) >= NEAR_FIVE_HOUR || (row.sevenDay ?? 0) >= NEAR_WEEKLY) return true
  return !!model && isFable(model) && (fableQuota(row)?.used ?? 0) >= NEAR_WEEKLY
}

/** What an account had used, for the log and the history: "5h 98%, 7d 77%". */
function usedText(row: AccountUsage): string {
  return `5h ${row.fiveHour ?? '?'}%, 7d ${row.sevenDay ?? '?'}%`
}

/** Out of quota for a session on `model` (outOfQuota), counting a window as used up only until its
 *  reset time, as the numbers may be a few minutes old. */
export function stillOut(row: AccountUsage, model: string | null, now: number): boolean {
  if (row.locked) return true
  const before = (at: number | null | undefined) => at === null || at === undefined || at > now
  if ((row.fiveHour ?? 0) >= FULL && before(row.fiveHourResetsAt)) return true
  if ((row.sevenDay ?? 0) >= FULL && before(row.sevenDayResetsAt)) return true
  const fable = model && isFable(model) ? fableQuota(row) : null
  return !!fable && (fable.used ?? 0) >= FULL && before(fable.resetsAt)
}

/** The account the session's Orca chat processes signed in with, or null when there is no such
 *  process, they disagree, or it is not an Orca account (Claude's own sign-in). */
export function processAccount(
  procs: readonly ChatProcess[],
  accountByHome: ReadonlyMap<string, string>,
  rows: readonly AccountUsage[]
): AccountUsage | null {
  return accountOfHomes(procs.map((p) => p.configDir), accountByHome, rows)
}

/** The one account the given config dirs (of a session's processes) belong to; null when there
 *  are none, one is not an Orca account, or they belong to more than one. */
export function accountOfHomes(
  homes: readonly (string | null)[],
  accountByHome: ReadonlyMap<string, string>,
  rows: readonly AccountUsage[]
): AccountUsage | null {
  const ids = new Set(homes.map((home) => (home ? accountByHome.get(home) : undefined)))
  if (ids.size !== 1) return null
  const [id] = ids
  return (id && rows.find((r) => r.id === id)) || null
}

/** Whether a turn that ended on an error ended at the usage limit, for the out-of-quota notice.
 *  `out` is the full account to name, null when only the terminal's text says so. `near`: not
 *  the limit by the numbers, but the account reads near its 5-hour limit (nearFull), so the
 *  numbers may lag; the stop is looked at again with new ones. */
export type LimitStop = { limit: true; out: AccountUsage | null } | { limit: false; why: string; near?: AccountUsage }

/** Orca records why a turn stopped (its journal has `usageLimitReached`, with the reset time), but
 *  its plugin API does not pass that on: a stop arrives as main agent done, outcome failure, the
 *  same for every error, and neither `agents.list` nor `orca agent read` says more. So: Claude in a
 *  terminal stopped at the limit when its terminal shows Claude's limit message; a chat or worker
 *  did when the account its process runs on is out of 5-hour quota, or, with no process to go by,
 *  when the default it started on is. Anything else (a network or API error) is not the limit,
 *  though one on an account near its 5-hour limit is marked `near`. */
export function limitStop(input: {
  terminal: boolean
  /** The terminal shows a usage-limit message (terminals only). */
  shown: boolean
  /** The account of the session's process (processAccount); null when there is none to go by. */
  account: AccountUsage | null
  /** The default when the session stopped. */
  before: AccountUsage | null
}): LimitStop {
  const full = (row: AccountUsage | null): boolean => !!row && (row.fiveHour ?? 0) >= FULL
  if (input.terminal) {
    if (!input.shown) return { limit: false, why: 'its terminal shows no usage-limit message' }
    return { limit: true, out: full(input.before) ? input.before : null }
  }
  const row = input.account ?? input.before
  if (!row) return { limit: false, why: 'no account to go by' }
  if (!full(row)) {
    const why = `${input.account ? 'its account' : 'the default'} ${row.team} has 5h left (${row.fiveHour ?? '?'}% used)`
    return (row.fiveHour ?? 0) >= NEAR_FIVE_HOUR && !row.locked ? { limit: false, why, near: row } : { limit: false, why }
  }
  return { limit: true, out: row }
}

/** Why the default cannot take the session (over its candidate limit, locked, no numbers, no
 *  Fable left for a Fable session), or null when it can. */
export function noRoomReason(rows: readonly AccountUsage[], defaultId: string, rules: Rules, model: string | null): string | null {
  const row = rows.find((r) => r.id === defaultId)
  if (!row) return tr('no numbers for it', '没有它的用量数据')
  const why = skipReason(row, activeRules(rows, defaultId, rules))
  if (why) return why
  return model && isFable(model) ? fableSkip(row, withStage(rules, 'fable')) : null
}

/** What the session's stop looked like and where things stand. */
export type StuckInput = {
  /** The person turned "Continue stuck sessions" on. */
  enabled: boolean
  /** The chat's Orca session id (null: a terminal session, or a pane that is not a chat). */
  orcaSessionId: string | null
  /** The main agent: 'done' once its turn ended; with outcome 'failure' when it ended on an error
   *  (a usage limit is one). */
  lead: AgentState
  outcome: string | null
  /** The whole session: 'working' while a background command or subagent of the ended turn runs. */
  state: AgentState
  procs: readonly ChatProcess[]
  /** Account id by its Claude config dir (each Orca account's home). */
  accountByHome: ReadonlyMap<string, string>
  rows: readonly AccountUsage[]
  /** The current default (a managed account), or null for Claude's own sign-in. */
  defaultId: string | null
  rules: Rules
  /** Process ids of this session that already had their one try. */
  tried: ReadonlySet<number>
  /** An earlier try for this session failed: no more tries. */
  gaveUp: boolean
  /** The accounts the person disabled (disabled.ts): no session is moved onto one. Null when that
   *  list could not be read: then nothing is moved. Left out: none is disabled. */
  disabled?: ReadonlySet<string> | null
}

export type StuckSkip =
  | 'off'
  | 'not-chat'
  | 'not-limit'
  | 'no-process'
  | 'many-processes'
  | 'not-orca'
  | 'has-room'
  | 'near-full'
  | 'tried'
  | 'gave-up'
  | 'no-default'
  | 'same-account'
  | 'default-full'
  | 'default-disabled'
  | 'background'

/** Why no session may be moved onto the default for the person's disabling (the default is
 *  disabled, or the list of disabled accounts could not be read), or null when it may. */
export function disabledReason(team: string, defaultId: string, disabled: ReadonlySet<string> | null | undefined): string | null {
  if (disabled === null) return 'the list of disabled accounts could not be read, so nothing is moved until it is'
  if (disabled?.has(defaultId)) return `the default ${team} is disabled in the panel, so no session is moved onto it`
  return null
}

/** The accounts the rules count: all of them but the disabled ones. */
function countable(rows: readonly AccountUsage[], disabled: ReadonlySet<string> | null | undefined): readonly AccountUsage[] {
  return disabled && disabled.size > 0 ? rows.filter((r) => !disabled.has(r.id)) : rows
}

/** What a move does with the session's background work: shells to stop first (Monitors and
 *  waits), commands to leave running (then Claude's process is killed outright, so they live on),
 *  and whether subagents of the ended turn may still run (they end with the process). */
export type MovePlan = { stop: Shell[]; keep: Shell[]; subagents: boolean }

export type StuckVerdict =
  | ({ act: true; proc: ChatProcess; from: AccountUsage; to: AccountUsage } & MovePlan)
  | { act: false; skip: StuckSkip; detail: string; proc?: ChatProcess; from?: AccountUsage }

/** Whether to end the session's process now so Orca resumes it on the default. Acts only when the
 *  person turned it on; the turn ended on an error (not running, not asking a person); exactly one
 *  Orca chat process runs the session, signed in to an Orca account that is out of quota and is
 *  not the default; that process has not had its try; and the default has room. An account that is
 *  not out but reads near full is 'near-full', not 'has-room': the numbers may lag behind the limit,
 *  and the worker looks at the stop again once they catch up. What still runs
 *  of the ended turn does not hold it back: Monitors and waits are stopped (the agent is told to
 *  start them again if it needs them), background commands are left running, and subagents end
 *  with the process, as they cannot reach the model on a used-up account anyway. It waits only
 *  for shells it cannot tell apart, and for subagents that might still get somewhere (the account
 *  is out of Fable only, or has usage credits that can pay). */
export function stuckVerdict(input: StuckInput): StuckVerdict {
  const skip = (s: StuckSkip, detail: string, extra: { proc?: ChatProcess; from?: AccountUsage } = {}): StuckVerdict => ({
    act: false,
    skip: s,
    detail,
    ...extra
  })
  if (!input.enabled) return skip('off', 'turned off')
  if (!input.orcaSessionId) return skip('not-chat', 'not an Orca chat (terminal or remote)')
  if (input.lead !== 'done' || input.outcome !== 'failure') {
    return skip('not-limit', `turn ${input.lead}${input.outcome ? ` (${input.outcome})` : ''}, not ended on an error`)
  }
  if (input.procs.length === 0) return skip('no-process', 'no Orca chat process for this session on this computer')
  if (input.procs.length > 1) return skip('many-processes', `${input.procs.length} processes run this session`)
  const proc = input.procs[0]
  const fromId = proc.configDir ? input.accountByHome.get(proc.configDir) : undefined
  const from = fromId ? input.rows.find((r) => r.id === fromId) : undefined
  if (!fromId || !from) return skip('not-orca', `pid ${proc.pid} is not signed in to an Orca account`, { proc })
  if (!outOfQuota(from, proc.model)) {
    if (nearFull(from, proc.model)) {
      return skip('near-full', `${from.team} reads near full (${usedText(from)}), not used up; its numbers may lag behind the limit`, { proc, from })
    }
    return skip('has-room', `${from.team} still has quota`, { proc, from })
  }
  if (input.gaveUp) return skip('gave-up', 'an earlier try failed', { proc, from })
  if (input.tried.has(proc.pid)) return skip('tried', `pid ${proc.pid} already had its try`, { proc, from })
  if (!input.defaultId) return skip('no-default', 'the default is Claude’s own sign-in', { proc, from })
  if (fromId === input.defaultId) return skip('same-account', `${from.team} is still the default`, { proc, from })
  const to = input.rows.find((r) => r.id === input.defaultId)
  const off = disabledReason(to?.team ?? input.defaultId, input.defaultId, input.disabled)
  if (off) return skip('default-disabled', off, { proc, from })
  const noRoom = noRoomReason(countable(input.rows, input.disabled), input.defaultId, input.rules, proc.model)
  if (!to || noRoom) return skip('default-full', `the default ${to?.team ?? input.defaultId}: ${noRoom}`, { proc, from })
  const { known, unknown } = shellsOf(proc)
  if (unknown > 0) {
    return skip('background', `${unknown} background shell(s) whose output could not be looked up, so whether they can outlive the process is not known`, { proc, from })
  }
  if (input.state === 'blocked' || input.state === 'waiting') {
    return skip('background', `session ${input.state}: something of it asks for a person`, { proc, from })
  }
  const subagents = input.state === 'working'
  if (subagents && !outOfQuota(from, null)) {
    return skip('background', `session still ${input.state}, and only ${from.team}'s Fable quota is used up: its subagents may still get somewhere on another model`, { proc, from })
  }
  if (subagents && creditsUsable(from)) {
    return skip('background', `session still ${input.state}, and ${from.team} has usage credits that can pay: its subagents may still get somewhere`, { proc, from })
  }
  return {
    act: true,
    proc,
    from,
    to,
    stop: known.filter((s) => s.kind === 'monitor' || s.kind === 'wait'),
    keep: known.filter((s) => s.kind === 'command'),
    subagents
  }
}

/** A chat session that stopped on an error, as its status reported it. */
export type StoppedSession = {
  sessionId: string
  orcaSessionId: string | null
  workspaceId: string | null
  title: string
  lead: AgentState
  outcome: string | null
  state: AgentState
}

/** A session left stuck: its stop as reported, when it was first left, why it waits (a StuckSkip,
 *  or 'no-home'), and for background work since when it has waited for that. (1.3.24 and before
 *  also kept `bgCapped`, when the check every 30 seconds gave up on it; that check no longer gives
 *  up, and the field is dropped.) Also what is needed should its process be gone later
 *  (goneVerdict): whether Orca listed it as a worker with its task open when it first waited
 *  (null: Orca did not say), the account its process ran on and its model, and whether a turn of it
 *  was stopped (cancelled or interrupted) while it waited. */
export type Waiting = StoppedSession & {
  at: number
  skip: string
  bgSince?: number
  worker?: boolean | null
  fromId?: string
  model?: string
  cancelled?: boolean
}

/** Only the stop's own fields, without what waiting added. */
export function stoppedOf(s: StoppedSession): StoppedSession {
  return { sessionId: s.sessionId, orcaSessionId: s.orcaSessionId, workspaceId: s.workspaceId, title: s.title, lead: s.lead, outcome: s.outcome, state: s.state }
}

/** At most this many waiting sessions are kept in storage. */
export const WAITING_KEPT = 100

const AGENT_STATES: readonly string[] = ['working', 'blocked', 'waiting', 'done']
const strOrNull = (v: unknown) => v === null || typeof v === 'string'

/** The waiting sessions as stored (so a restart of the plugin does not lose them), kept only where
 *  each still looks like one. */
export function storedWaiting(value: unknown): Waiting[] {
  if (!Array.isArray(value)) return []
  const out: Waiting[] = []
  for (const e of value) {
    const w = e as Waiting
    if (
      !w ||
      typeof w !== 'object' ||
      typeof w.sessionId !== 'string' ||
      !w.sessionId ||
      !strOrNull(w.orcaSessionId) ||
      !strOrNull(w.workspaceId) ||
      typeof w.title !== 'string' ||
      !AGENT_STATES.includes(w.lead) ||
      !strOrNull(w.outcome) ||
      !AGENT_STATES.includes(w.state) ||
      typeof w.at !== 'number' ||
      !Number.isFinite(w.at) ||
      typeof w.skip !== 'string'
    ) {
      continue
    }
    out.push({
      ...stoppedOf(w),
      at: w.at,
      skip: w.skip,
      ...(typeof w.bgSince === 'number' && Number.isFinite(w.bgSince) ? { bgSince: w.bgSince } : {}),
      ...(typeof w.worker === 'boolean' || w.worker === null ? { worker: w.worker } : {}),
      ...(typeof w.fromId === 'string' && w.fromId ? { fromId: w.fromId } : {}),
      ...(typeof w.model === 'string' && w.model ? { model: w.model } : {}),
      ...(w.cancelled === true ? { cancelled: true } : {})
    })
  }
  return out.slice(-WAITING_KEPT)
}

/** What a status that is not a stop on an error says about a session waiting at the limit:
 *  'keep' while its process still runs on the used-up account (a turn there cannot reach the
 *  model, whatever Orca reports), 'drop' once it plainly no longer waits there. */
export type WentOnVerdict =
  | { keep: true; reason: 'still-out' | 'many-processes'; detail: string; proc?: ChatProcess; from?: AccountUsage }
  | { keep: false; reason: 'continued' | 'no-process' | 'not-orca'; detail: string; proc?: ChatProcess; from?: AccountUsage }

/** A session left waiting (stuck at a used-up account's limit) got a status that its turn went on:
 *  a new turn, a turn that ended without an error, or a question for a person. That alone does not
 *  mean it went on. A subagent's report arriving after the stop starts a turn that Claude ends at
 *  once, with no request, while its account is used up, and Orca reports that as a turn that ended
 *  well. So its process decides: no process of it any more, or one signed in to a sign-in Orca does
 *  not manage, or one whose account has room (or usage credits that can pay): it no longer waits.
 *  Its process still on a used-up account: it keeps waiting. */
export function wentOnVerdict(input: {
  procs: readonly ChatProcess[]
  accountByHome: ReadonlyMap<string, string>
  rows: readonly AccountUsage[]
  now: number
}): WentOnVerdict {
  if (input.procs.length === 0) {
    return { keep: false, reason: 'no-process', detail: 'no Orca chat process for this session on this computer any more' }
  }
  if (input.procs.length > 1) {
    return { keep: true, reason: 'many-processes', detail: `${input.procs.length} processes run this session` }
  }
  const proc = input.procs[0]
  const fromId = proc.configDir ? input.accountByHome.get(proc.configDir) : undefined
  const from = fromId ? input.rows.find((r) => r.id === fromId) : undefined
  if (!from) return { keep: false, reason: 'not-orca', detail: `pid ${proc.pid} is not signed in to an Orca account`, proc }
  if (stillOut(from, proc.model, input.now) && !creditsUsable(from)) {
    return { keep: true, reason: 'still-out', detail: `pid ${proc.pid} still runs on ${from.team}, which is used up, so no turn there reaches the model`, proc, from }
  }
  const room = creditsUsable(from) && stillOut(from, proc.model, input.now) ? 'usage credits that can pay' : 'room'
  return { keep: false, reason: 'continued', detail: `pid ${proc.pid} runs on ${from.team}, which has ${room}`, proc, from }
}

/** How long a session's name may be in logs, the history and notices. */
const NAME_MAX = 60

/** A name for a session: its own title, else Orca's (its terminal's, or its task's), else its
 *  workspace's folder after "Claude session". Orca's listing gives a chat no title of its own: a
 *  bot chat's comes from `orca bot chats` (botChatName), passed in as `own`. */
export function sessionName(own: string | undefined, listed: { title: string | null; task?: { title: string } | null } | undefined, workspaceId: string | null): string {
  const clip = (text: string) => {
    const line = text.replace(/\s+/g, ' ').trim()
    return line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1)}…` : line
  }
  const name = own?.trim() || listed?.title?.trim() || listed?.task?.title?.trim()
  if (name) return clip(name)
  const path = workspaceId?.split('::').pop() ?? ''
  const folder = path.startsWith('/') ? path.replace(/\/+$/, '').split('/').pop() : ''
  return folder ? `${tr('Claude session', 'Claude 会话')} · ${clip(folder)}` : tr('Claude session', 'Claude 会话')
}

/** Whether `name` is the fallback sessionName gives a session it found no title for ("Claude
 *  session", alone or after its folder), in either language. */
export function isFallbackName(name: string): boolean {
  return ['Claude session', 'Claude 会话'].some((plain) => name === plain || name.startsWith(`${plain} · `))
}

/** A bot's chat as `orca bot chats` lists it: its id (the chat's Orca session id), its title (null
 *  while it has none), its bot, and whether it is the bot's Home chat. */
export type BotChat = { id: string; title: string | null; bot: string; home: boolean }

/** The bots in `orca bot list --json`'s result, by name. */
export function botNamesOf(result: unknown): string[] {
  const bots = (result as { bots?: unknown } | null)?.bots
  if (!Array.isArray(bots)) return []
  return bots.map((b) => (b as { name?: unknown } | null)?.name).filter((name): name is string => typeof name === 'string' && name.trim() !== '')
}

/** The chats in `orca bot chats --bot <bot> --json`'s result; only the id, title and Home mark are
 *  kept (what it was last asked and said is not). Anything that does not look like a chat is left out. */
export function botChatsOf(bot: string, result: unknown): BotChat[] {
  const chats = (result as { chats?: unknown } | null)?.chats
  if (!Array.isArray(chats)) return []
  const out: BotChat[] = []
  for (const c of chats) {
    const chat = c as { id?: unknown; title?: unknown; home?: unknown } | null
    if (!chat || typeof chat.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(chat.id)) continue
    const title = typeof chat.title === 'string' && chat.title.trim() ? chat.title : null
    out.push({ id: chat.id.toLowerCase(), title, bot, home: chat.home === true })
  }
  return out
}

/** What a bot chat is called: its title in Orca. Orca names a Home chat with no title of its own
 *  "Home", the same for every bot, so that one goes by its bot ("Helper · Home"). Null for any other
 *  chat with no title yet (sessionName's fallback then names it). */
export function botChatName(chat: BotChat): string | null {
  const title = chat.title?.trim() || null
  if (chat.home && (!title || title === 'Home')) return `${chat.bot} · Home`
  return title
}

/** Mainagent outcomes that mean its turn was stopped, by a person or by Orca, not that it ended. */
export function stoppedOutcome(outcome: string | null | undefined): boolean {
  return outcome === 'cancellation' || outcome === 'interruption'
}

/** The session as Orca lists it now (`agents.list` of its workspace): not listed (its pane is
 *  closed: the chat was closed or archived, or its coordinator stopped the worker), or listed with
 *  its state and whether its task is open. */
export type GoneListing = { listed: false } | { listed: true; state: AgentState; task: boolean }

/** What to do about a waiting session whose Claude process is gone: send it “Continue” so that Orca
 *  starts it again on the default, keep waiting for the default to move, or let it go (`reason` says
 *  why, for the decision history). */
export type GoneVerdict =
  | { kind: 'send'; detail: string }
  | { kind: 'wait'; skip: 'no-default' | 'default-full' | 'default-disabled'; detail: string }
  | { kind: 'drop'; reason: 'tried' | 'cancelled' | 'unsure' | 'restarted' | 'closed' | 'busy' | 'task-closed'; detail: string }

/** The checks that need nothing but what the plugin already knows: one “Continue” per session, a
 *  turn stopped while it waited, a chat to send to. Null when none of them stops it. */
export function goneEarly(session: Waiting, tried: boolean): GoneVerdict | null {
  if (tried) return { kind: 'drop', reason: 'tried', detail: 'its process is gone; it already had its one “Continue” (or a try that failed)' }
  if (session.cancelled) {
    return { kind: 'drop', reason: 'cancelled', detail: 'its process is gone, and a turn of it was stopped (cancelled or interrupted) while it waited; no “Continue”' }
  }
  if (!session.orcaSessionId) return { kind: 'drop', reason: 'unsure', detail: 'its process is gone, and it is not an Orca chat to send “Continue” to' }
  return null
}

/** A session left waiting at the limit (stuck at a used-up account, or held by background work) has
 *  no Claude process any more. Orca ends the process of a chat that owes no work when the default
 *  account moves or after it has been idle a while, and leaves the chat open; such a chat starts
 *  again on the default with its next message, so “Continue” is sent once. But a process also ends
 *  when its coordinator stops a worker, when a person closes or archives the chat, or stops it. So
 *  this looks again after Orca has settled: still no process of it (none started it again); Orca
 *  still lists it (its pane is open), as done (not at work, not asking a person); a worker (as Orca
 *  listed it when it first waited) still has its task open; and the default is an Orca account with
 *  room. When the plugin cannot tell (Orca could not be asked, or it is not known whether it was a
 *  worker and Orca lists no task), it sends nothing. `listing` is null when Orca could not be asked. */
export function goneVerdict(input: {
  session: Waiting
  tried: boolean
  procs: readonly ChatProcess[]
  listing: GoneListing | null
  rows: readonly AccountUsage[]
  defaultId: string | null
  rules: Rules
  /** As in StuckInput: the disabled accounts, null when the list could not be read. */
  disabled?: ReadonlySet<string> | null
}): GoneVerdict {
  const early = goneEarly(input.session, input.tried)
  if (early) return early
  const { session, procs, listing } = input
  if (procs.length > 0) {
    return { kind: 'drop', reason: 'restarted', detail: `a process runs it again (pid ${procs.map((p) => p.pid).join(', ')}); no “Continue”` }
  }
  if (!listing) return { kind: 'drop', reason: 'unsure', detail: 'its process is gone, and Orca could not be asked whether it is still open; no “Continue”' }
  if (!listing.listed) {
    return {
      kind: 'drop',
      reason: 'closed',
      detail: 'its process is gone, and Orca no longer lists it (closed, archived, or a worker its coordinator stopped); no “Continue”'
    }
  }
  if (listing.state !== 'done') {
    return { kind: 'drop', reason: 'busy', detail: `its process is gone, and Orca lists it as ${listing.state}; no “Continue”` }
  }
  if (!listing.task && session.worker === true) {
    return { kind: 'drop', reason: 'task-closed', detail: 'its process is gone, and the task it ran as a worker is no longer open (stopped, done or cancelled); no “Continue”' }
  }
  if (!listing.task && session.worker !== false) {
    return { kind: 'drop', reason: 'unsure', detail: 'its process is gone, Orca lists no task for it, and whether it was a worker is not known; no “Continue”' }
  }
  const what = listing.task ? 'a worker with its task open' : 'an open chat'
  if (!input.defaultId) return { kind: 'wait', skip: 'no-default', detail: `its process is gone (Orca lists it as ${what}), but the default is Claude’s own sign-in; waits for the default to move` }
  const to = input.rows.find((r) => r.id === input.defaultId)
  const off = disabledReason(to?.team ?? input.defaultId, input.defaultId, input.disabled)
  if (off) return { kind: 'wait', skip: 'default-disabled', detail: `its process is gone (Orca lists it as ${what}), but ${off}; waits for the default to move` }
  const noRoom = noRoomReason(countable(input.rows, input.disabled), input.defaultId, input.rules, session.model ?? null)
  if (!to || noRoom) {
    return { kind: 'wait', skip: 'default-full', detail: `its process is gone (Orca lists it as ${what}), but the default ${to?.team ?? input.defaultId}: ${noRoom}; waits for the default to move` }
  }
  return { kind: 'send', detail: `its process is gone and Orca lists it as ${what}, done; “Continue” goes to it on ${to.team}` }
}

export type MoveResult =
  | { ok: true; pid: number; stopped: Shell[] }
  | { ok: false; step: 'changed' | 'exit' | 'send' | 'resume' | 'wrong-account'; detail: string; stopped: Shell[] }

/** The steps: stop the shells in `stop` (SIGTERM to each one's process group, after checking it is
 *  still that shell), end the process (after checking it is still the same one: SIGTERM, or SIGKILL
 *  when background commands in `keep` must outlive it), wait until it has exited, send the chat
 *  `text`, then wait for Orca to start it again signed in to `toHome`. */
export async function moveSession(
  io: StuckIo,
  plan: { proc: ChatProcess; orcaSessionId: string; toHome: string; text: string; stop?: readonly Shell[]; keep?: readonly Shell[] },
  waits: { exitMs?: number; resumeMs?: number; pollMs?: number } = {}
): Promise<MoveResult> {
  const { proc } = plan
  const pollMs = waits.pollMs ?? POLL_MS
  const stopped: Shell[] = []
  for (const shell of plan.stop ?? []) if (await io.stop(shell)) stopped.push(shell)
  const keep = (plan.keep ?? []).length > 0
  if (!(await (keep ? io.kill(proc) : io.terminate(proc)))) {
    return { ok: false, step: 'changed', detail: `pid ${proc.pid} is no longer the same process`, stopped }
  }
  const exitBy = Date.now() + (waits.exitMs ?? EXIT_WAIT_MS)
  while (await io.alive(proc)) {
    if (Date.now() >= exitBy) return { ok: false, step: 'exit', detail: `pid ${proc.pid} did not exit after ${keep ? 'SIGKILL' : 'SIGTERM'}`, stopped }
    await io.sleep(pollMs)
  }
  return { ...(await sendAndWatch(io, { ...plan, sessionId: proc.sessionId, oldPid: proc.pid }, { ...waits, pollMs })), stopped }
}

export type ResumeResult = { ok: true; pid: number } | { ok: false; step: 'send' | 'resume' | 'wrong-account'; detail: string }

/** For a session whose process is already gone (goneVerdict): send the chat `text`, then wait for
 *  Orca to start it again signed in to `toHome`. Nothing is ended. */
export async function resumeSession(
  io: StuckIo,
  plan: { sessionId: string; orcaSessionId: string; toHome: string; text: string },
  waits: { resumeMs?: number; pollMs?: number } = {}
): Promise<ResumeResult> {
  return await sendAndWatch(io, { ...plan, oldPid: null }, waits)
}

/** Sends `text`, then waits for a process of the session other than `oldPid` signed in to `toHome`. */
async function sendAndWatch(
  io: StuckIo,
  plan: { sessionId: string; orcaSessionId: string; toHome: string; text: string; oldPid: number | null },
  waits: { resumeMs?: number; pollMs?: number }
): Promise<ResumeResult> {
  const pollMs = waits.pollMs ?? POLL_MS
  try {
    await io.send(plan.orcaSessionId, plan.text)
  } catch (error) {
    return { ok: false, step: 'send', detail: error instanceof Error ? error.message : String(error) }
  }
  const resumeBy = Date.now() + (waits.resumeMs ?? RESUME_WAIT_MS)
  for (;;) {
    const next = (await io.find(plan.sessionId)).filter((p) => p.pid !== plan.oldPid)
    const moved = next.find((p) => p.configDir === plan.toHome)
    if (moved) return { ok: true, pid: moved.pid }
    if (next.length > 0) {
      return { ok: false, step: 'wrong-account', detail: `Orca started it again on ${next[0].configDir ?? 'no config dir'}` }
    }
    if (Date.now() >= resumeBy) return { ok: false, step: 'resume', detail: 'Orca did not start the chat again' }
    await io.sleep(pollMs)
  }
}

/** What is sent to a session whose process was gone: “Continue”, and that what it ran in the
 *  background ended with that process. */
export function resumeText(): string {
  return tr(
    'Continue. Your previous process has ended, and the background commands or subagents it ran ended with it; start them again if you still need them.',
    '继续。你之前的进程已经结束，在后台跑的命令或子 agent 也随之停了；还需要的话请重新启动。'
  )
}

const SCRIPT_SHOWN = 120

/** A shell's command as the continue message shows it: one line, at most SCRIPT_SHOWN characters. */
export function shortScript(script: string): string {
  const line = script.replace(/\s+/g, ' ').trim()
  return line.length > SCRIPT_SHOWN ? `${line.slice(0, SCRIPT_SHOWN - 1)}…` : line
}

/** What is sent to a session that was moved: “Continue”, and when background work of it was
 *  stopped or left running, what and how to pick it up again. The commands left running keep
 *  writing to their output files, but the new process is not told when they finish. */
export function continueText(input: { keep: readonly Shell[]; stopped: readonly Shell[]; subagents: boolean }): string {
  const { keep, stopped, subagents } = input
  if (keep.length === 0 && stopped.length === 0 && !subagents) return tr('Continue', '继续')
  const lines = [
    tr('Continue.', '继续。'),
    tr(
      'You stopped at the usage limit; the plugin ended your old process and resumed you on another account.',
      '你停在了额度上限，插件结束了旧进程，在另一个账号上把你接了起来。'
    )
  ]
  if (keep.length > 0) {
    lines.push(
      tr(
        'These background commands were left running, but you will not be told when they finish (check with `kill -0 <pid>`, read the output with `tail`):',
        '下面这些后台命令没有停，还在跑，但跑完不会再通知你（用 `kill -0 <pid>` 看是否还在跑，用 `tail` 看输出）：'
      )
    )
    for (const shell of keep) lines.push(`- pid ${shell.pid}: ${shortScript(shell.script)} → ${shell.output}`)
  }
  if (stopped.length > 0 || subagents) {
    lines.push(tr('These background tasks were stopped; start them again if you still need them:', '下面这些后台任务已经停掉，还需要的话请重新启动：'))
    for (const shell of stopped) lines.push(`- ${shell.kind === 'monitor' ? 'Monitor: ' : ''}${shortScript(shell.script)}`)
    if (subagents) lines.push(tr('- subagents still running then, if any', '- 当时还在跑的子 agent（如果有）'))
  }
  return lines.join('\n')
}

/** The out-of-quota episode an account is in: its id and when the window it used up resets, so
 *  that the many sessions stopping at one limit come to one notification. */
export function limitEpisode(row: AccountUsage | null | undefined, now: number): string {
  if (!row) return `none:${Math.floor(now / (30 * 60_000))}`
  const at =
    (row.fiveHour ?? 0) >= FULL ? row.fiveHourResetsAt : (row.sevenDay ?? 0) >= FULL ? row.sevenDayResetsAt : fableQuota(row)?.resetsAt
  // Rounded to 10 minutes: two reads of one window may differ by a little.
  return `${row.id}:${at ? Math.round(at / 600_000) : `h${Math.floor(now / (5 * 60 * 60_000))}`}`
}

/** The one line every notification about a limit ends with: later ones go to the panel only. */
export function noticeTail(): string {
  return tr(
    ' Other sessions that stop at this limit are listed in the panel (Settings → Stuck sessions), without another notification.',
    '同一个上限下再停下的会话会记在面板里（设置 → 停在上限的会话），不再另发通知。'
  )
}

/** The notification when every account is used up and there is nothing to switch to. */
export function allUsedNotice(input: { from: string; reason: string; disabled?: readonly string[] }): { title: string; body: string } {
  const from = displayTeam(input.from)
  const off = (input.disabled ?? []).map(displayTeam)
  if (off.length > 0) {
    // Some account may still show quota: say that it is disabled, so this does not read as a fault.
    const names = off.join(tr(', ', '、'))
    return {
      title: tr('Every enabled Claude account is used up', '启用的 Claude 账号都用满了'),
      body:
        tr(
          `${from}: ${input.reason}, and no other enabled account has room. ${names} ${off.length > 1 ? 'are' : 'is'} disabled in the panel, so the plugin does not switch to ${off.length > 1 ? 'them' : 'it'}. Sessions that stop now wait for a reset; the panel shows when each account resets.`,
          `${from} ${input.reason}，其余启用的号也都没有余量。${names} 在面板里禁用了，所以插件不会切过去。现在停下的会话只能等额度重置，面板里能看到每个号什么时候重置。`
        ) + noticeTail()
    }
  }
  return {
    title: tr('Every Claude account is used up', 'Claude 所有账号额度都满了'),
    body:
      tr(
        `${from}: ${input.reason}, and no other account has room. Sessions that stop now wait for a reset; the panel shows when each account resets.`,
        `${from} ${input.reason}，其余账号也都没有余量。现在停下的会话只能等额度重置，面板里能看到每个号什么时候重置。`
      ) + noticeTail()
  }
}

/** The notification after “Continue” to a session whose process was gone did not work. `from`:
 *  the used-up account it waited on, null when not known. */
export function resumeFailedNotice(
  result: Extract<ResumeResult, { ok: false }>,
  input: { title: string; from: string | null; to: string }
): { title: string; body: string } {
  const to = displayTeam(input.to)
  const from = input.from ? displayTeam(input.from) : null
  const limit = tr(`It stopped at the usage limit of ${from ?? 'its account'}`, `它停在了${from ? ` ${from} ` : '所在账号'}的额度上限`)
  const what =
    result.step === 'send'
      ? tr('“Continue” could not be sent', '「继续」没发出去')
      : result.step === 'wrong-account'
        ? tr(`Orca started it again, but not on ${to}`, `Orca 把它接起来了，但用的不是 ${to}`)
        : tr('Orca did not start it again after “Continue”', '发了「继续」，但 Orca 没有把它接起来')
  return {
    title: tr(`Could not continue ${input.title} on ${to}`, `没能让 ${input.title} 在 ${to} 接着跑`),
    body:
      tr(
        `${limit}, and its process ended later; ${what}. The plugin will not try again for it: open the chat and send a message.`,
        `${limit}，后来它的进程结束了；${what}。插件不会再为它重试：请打开这个会话发一条消息。`
      ) + noticeTail()
  }
}

/** The notification after a move that did not work. */
export function moveFailedNotice(
  result: Extract<MoveResult, { ok: false }>,
  input: { title: string; from: string; to: string }
): { title: string; body: string } {
  const to = displayTeam(input.to)
  const from = displayTeam(input.from)
  const what =
    result.step === 'changed'
      ? tr('its process changed before it could be ended, so nothing was done', '结束前它的进程变了，所以没动它')
      : result.step === 'exit'
        ? tr('its process did not exit after being asked to', '请它的进程退出后，它没有退出')
        : result.step === 'send'
          ? tr('its process ended, but “Continue” could not be sent', '进程已结束，但「继续」没发出去')
          : result.step === 'wrong-account'
            ? tr(`Orca started it again, but not on ${to}`, `Orca 把它重新接起来了，但用的不是 ${to}`)
            : tr('its process ended, but Orca did not start it again', '进程已结束，但 Orca 没有把它接起来')
  return {
    title: tr(`Could not move ${input.title} to ${to}`, `没能把 ${input.title} 换到 ${to}`),
    body:
      tr(
        `It stopped at the usage limit of ${from}; ${what}. The plugin will not try again for it: open the chat and send a message, or use ⇆ Switch account in its "limit hit" bar.`,
        `它停在了 ${from} 的额度上限；${what}。插件不会再为它重试：请打开这个会话发一条消息，或在底部「已达上限」那一栏点 ⇆「切换账号」。`
      ) + noticeTail()
  }
}
