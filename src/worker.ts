// The plugin's worker: refreshes every account's usage on a timer, keeps the status bar current,
// picks the default account for new Claude sessions, moves sessions stuck at a used-up account's
// limit, and notifies only when the person has to do something (at most once per limit). Orca
// keeps it running while the plugin is enabled because it owns a status bar item.
import type { OrcaWorkerApi } from 'orca/worker'
import { realBackend, setBackendLog, type Backend } from './backend'
import {
  burst,
  crashLine,
  crashOf,
  EXCEPTION_BURST,
  EXCEPTION_BURST_MS,
  guardProcess,
  shownCrash,
  steps,
  storedCrash,
  type CrashRecord,
  type ProcessLike,
  type StepName
} from './crash'
import { accountAt, scrub, storedDecisions, withDecision, DECISIONS_KEPT, type DecisionRecord, type DecisionTrigger } from './decisions'
import {
  cannotDisable,
  DISABLED_KEY,
  DISABLED_TEAMS_KEY,
  disabledIds,
  isLastEnabled,
  isOff,
  learnMarks,
  marksToStore,
  storedMarks,
  toggleMarks,
  type DisabledProblem,
  type Listed,
  type Marks
} from './disabled'
import { realStuckIo } from './procs'
import { getLang, langOf, setLang, tr, type Lang } from './i18n'
import { movesStuckSessions, readsSignIn } from './platform'
import { effectiveLang, normalizePrefs, REFRESH_CHOICES, type Prefs } from './prefs'
import type { Snapshot } from './protocol'
import {
  isQuiet,
  listedActivity,
  noteActivity,
  quietFor,
  startWatching,
  storedSwitches,
  SWITCHES_KEPT,
  usageRose,
  withSwitch,
  type Activity,
  type SwitchKind,
  type SwitchRecord
} from './quiet'
import type { RenewRecord } from './renew'
import { lastProblem, newUnrenewedWatch, storedRenewals, watchUnrenewed, withRenewal } from './renew-watch'
import {
  DEFAULT_RULES,
  activeRules,
  activeStage,
  canRunFable,
  creditsSpent,
  creditsUsable,
  decide,
  displayTeam,
  effectiveRules,
  enabledCurrent,
  enabledOf,
  exhaustedReason,
  fableFastPollFrom,
  fableOutReason,
  fableQuota,
  fastPollFrom,
  failover,
  nearLeave,
  nextPoll,
  looksLimited,
  MODES,
  modeName,
  modeOf,
  pct,
  pickBest,
  compactTooltip,
  rank,
  runsOnCredits,
  shortTeam,
  signInLeft,
  signInsExpiringSoon,
  stageName,
  storedMode,
  isMode,
  leaveDisabled,
  limitNotice,
  rankAccounts,
  type AccountUsage,
  type Mode,
  type Rules,
  type Stage
} from './scoring'
import {
  accountOfHomes,
  allUsedNotice,
  botChatName,
  continueText,
  goneEarly,
  goneVerdict,
  isFallbackName,
  limitEpisode,
  limitStop,
  moveFailedNotice,
  NEAR_FIVE_HOUR,
  nearFull,
  moveSession,
  noticeTail,
  orcaSessionOf,
  outOfQuota,
  processAccount,
  resumeFailedNotice,
  resumeSession,
  resumeText,
  sessionName,
  stillOut,
  stoppedOf,
  stoppedOutcome,
  storedWaiting,
  stuckVerdict,
  wentOnVerdict,
  WAITING_KEPT,
  type AgentState,
  type BotChat,
  type ChatProcess,
  type GoneListing,
  type GoneVerdict,
  type MoveResult,
  type ResumeResult,
  type StoppedSession,
  type StuckIo,
  type Waiting
} from './stuck'
import {
  afterCheck,
  afterOutcome,
  availableNotice,
  EMPTY_UPDATE,
  firstCheckAt,
  newer,
  offersUpdates,
  outcomeOf,
  pendingOnStart,
  PENDING_GRACE_MS,
  shouldNotify,
  storedUpdate,
  updatedNotice,
  updateView,
  UPDATE_KEY,
  type CheckResult,
  type Install,
  type UpdateIo,
  type UpdateState
} from './update'
import { realUpdateIo } from './update-io'
import { panelStatus, type PanelStatus } from './vm'

const STATUS_ITEM = 'usage'
const SNAPSHOT_KEY = 'snapshot'
const LOCALE_KEY = 'locale'
/** The first-open welcome card: 'pending' until Got it (auto-switch waits), 'again' when shown
 *  again from Settings (auto-switch does not wait), 'done' once dismissed. */
const WELCOME_KEY = 'welcome'
/** The last 100 renewal outcomes (time, account, result, method, reason); never a token. */
const RENEWALS_KEY = 'renewals'
/** The switch mode (Fable → Opus → usage credits, …): the panel's own preference, kept here rather
 *  than in the plugin's settings so the manifest stays as it is. */
const MODE_KEY = 'mode'
/** 1.3.8's "Sessions use Fable" (true/false). Read once to pick the mode when none is stored:
 *  off becomes Opus first, on or missing becomes Fable first. */
const LEGACY_FABLE_KEY = 'needFable'
/** The last 50 default-account switches (time, from, to, reason, kind), to see how often it moves. */
const SWITCHES_KEY = 'switches'
/** How many of the latest switches the snapshot carries for the panel ("Recent switches" shows 3). */
const SWITCHES_SHOWN = 6
/** "Continue stuck sessions on the new default" (stuck.ts): true only once the person turns it on
 *  in the panel's settings. Kept here rather than in the plugin's settings so the manifest stays
 *  as it is. */
const CONTINUE_KEY = 'continueStuck'
/** A session that stopped at the limit is looked at again when the default moves, for this long. */
const STUCK_KEPT_MS = 6 * 60 * 60_000
/** The sessions left waiting at the limit ("Continue stuck sessions"), kept so that a restart of
 *  the plugin (an update, a reload) does not drop them unseen. */
const WAITING_KEY = 'waiting'
/** The last 50 decisions about sessions that stopped on an error (decisions.ts): what "Continue
 *  stuck sessions" and the out-of-quota notice made of each, kept so a stop can be looked into
 *  after the log has rolled over. The settings page reads them from storage. */
const DECISIONS_KEY = 'decisions'
/** The last error nothing caught that ended the worker (crash.ts), and the last one it went on
 *  after (written down at most every ERROR_SAVE_EVERY_MS). */
const CRASH_KEY = 'lastCrash'
const ERROR_KEY = 'lastError'
const ERROR_SAVE_EVERY_MS = 60_000
/** A session at work is checked for running on a used-up account at most this often. */
const WORKING_CHECK_MS = 10 * 60_000
/** After a move, the same stop reported again finds the session on the default with room: that
 *  report is not a decision of its own for this long. */
const MOVE_ECHO_MS = 10 * 60_000
/** A session left for background work it cannot tell apart is looked at again this often, until
 *  that work is gone, its account has room again, or STUCK_KEPT_MS have passed: when the work ends
 *  under a chat whose turn is already over, Orca may report nothing new, so no stop event would
 *  bring it back. */
const BACKGROUND_CHECK_MS = 30_000
/** A waiting session found without a process is looked at again this long after (goneVerdict), so
 *  that Orca has closed its pane (a chat closed or archived, a worker stopped) or started it again. */
const GONE_SETTLE_MS = 15_000
/** A session that stopped on an error while its account read near full but not used up (stuck.ts
 *  nearFull) is looked at again this often, that account read again first, at most ROOM_CHECKS
 *  times: the usage endpoint lags behind the limit itself (12-10: 90% read 9 seconds before the
 *  same account read 100%; 98% read for about 3 minutes after its sessions stopped at the limit). */
const ROOM_CHECK_MS = 90_000
const ROOM_CHECKS = 4
/** An account near full is read again before a stop on it is decided, unless it was read within this long. */
const FRESH_MS = 10_000
/** A turn that ends without an error this soon after it began does not count as the session going
 *  on: a subagent's report after a stop at the limit starts a turn that Claude ends at once,
 *  without reaching the model, and Orca reports it as ended well (1.3.20). */
const INSTANT_TURN_MS = 5_000
/** How the decision history marks “Continue” sent to a session whose process was gone. */
const GONE_PREFIX = 'its process was gone; '
/** Bot chats' titles (`orca bot chats`) are read again after this long: several sessions stopping
 *  at one limit are named with one read, and a chat renamed since is named anew after it. */
const BOT_CHATS_MS = 60_000
/** Names wait at most this long in all for one read (about a second with a few bots), counted from
 *  its start: a slow `orca` never holds up a move. The read still lands, for the names after it. */
const BOT_CHATS_WAIT_MS = 5_000
type WelcomeState = 'pending' | 'again' | 'done'
/** Re-check the current account at most this often when an agent stops for a person. */
const LIMIT_CHECK_MS = 2 * 60_000
/** How long an account's last good numbers stand in when a refresh fails (e.g. 429). */
const STALE_MS = 60 * 60_000
/** Remind about one account's coming sign-in expiry at most this often. */
const SIGN_IN_NOTICE_MS = 24 * 60 * 60_000
/** A stored snapshot younger than this is shown at startup without refreshing. */
const STARTUP_FRESH_MS = 3 * 60_000
/** One report of a stop per session within this long; also how often to suggest a switch with
 *  auto-switch off. */
const LIMIT_NOTICE_MS = 30 * 60_000
/** Skips that the plugin resolves by itself once the default moves, as automatic failover does. */
const AUTO_WAITS: readonly string[] = ['same-account', 'default-full', 'default-disabled', 'background', 'no-home']
/** While the default is a disabled account that could not be left yet (no enabled account has
 *  room), every account is read again at least this often, so it is left soon after one has. */
const HELD_CHECK_MS = 5 * 60_000
/** No account is disabled: what the rules count while the list is not known (nothing switches then). */
const NONE_DISABLED: ReadonlySet<string> = new Set()
/** How long a new account without a team is not switched to while a team is disabled. */
const NO_TEAM_HOLD_MS = 10 * 60_000

/** Ask Orca which agent runs in a workspace's sessions at most this often per workspace. */
const KIND_LOOKUP_MS = 60_000
/** Workspaces whose agents are listed again before a switch that waited: those with a status
 *  change within this long, the most recent first, at most WORKSPACES_LISTED of them. */
const WORKSPACE_SEEN_MS = 24 * 60 * 60_000
const WORKSPACES_LISTED = 20
/** Forget which agent runs where past this many sessions (they come back on the next status). */
const KINDS_KEPT = 1000

type Settings = Rules & {
  /** The master switch: off means the plugin never runs `account select` on its own. */
  autoSwitch: boolean
  autoSelect: boolean
  autoFailover: boolean
  /** Minutes between full refreshes; 0 means manual only (fast polling still runs). */
  refreshMinutes: number
  prefs: Prefs
  notifyOnLimit: boolean
}

/** `currentOnly`: read only the current default (the fast poll). `accountId`: read only that
 *  account (before a stop on it is decided). Either way no auto-select runs. */
type RefreshOptions = { autoSelect?: boolean; currentOnly?: boolean; accountId?: string }

/** Tests swap the keychain, CLI and network for a fake through this global. */
function backend(): Backend {
  return (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend ?? realBackend
}

/** The system the worker runs on; tests pick one through this global. */
function platform(): string {
  return (globalThis as { __claudeBalancerPlatform?: string }).__claudeBalancerPlatform ?? process.platform
}

/** Tests swap processes and `orca agent send` for a fake through this global. */
function stuckIo(): StuckIo {
  return (globalThis as { __claudeBalancerStuckIo?: StuckIo }).__claudeBalancerStuckIo ?? realStuckIo
}

/** Tests swap GitHub, `orca plugin list` / `update` and the timer for a fake through this global. */
function updateIo(): UpdateIo {
  return (globalThis as { __claudeBalancerUpdateIo?: UpdateIo }).__claudeBalancerUpdateIo ?? realUpdateIo
}

/** Node's process, whose error handlers the worker takes over inside Orca's host (crash.ts); tests
 *  hand in a fake through this global. */
function processOf(): ProcessLike {
  return (globalThis as { __claudeBalancerProcess?: ProcessLike }).__claudeBalancerProcess ?? process
}

/** Orca ends a worker whose event handler runs past 5 minutes, or that has 64 events unanswered;
 *  each end counts towards Orca marking the plugin errored. So an event is answered within this
 *  long and whatever it still waits for (a refresh, a session's move) goes on without Orca
 *  waiting. Tests shorten it through this global. */
const EVENT_ANSWER_MS = 10_000
/** A late event is logged at most this often (a hung refresh makes every event late). */
const LATE_LOGGED_EVERY_MS = 60_000
function eventAnswerMs(): number {
  return (globalThis as { __claudeBalancerEventAnswerMs?: number }).__claudeBalancerEventAnswerMs ?? EVENT_ANSWER_MS
}

/** What one decision found, before the session's name, kind and time are added (decisions.ts). */
type DecisionPart = Pick<DecisionRecord, 'result' | 'detail'> &
  Partial<Pick<DecisionRecord, 'reason' | 'account' | 'defaultAccount' | 'model' | 'notice' | 'noticeWhy'>>

/** The session a decision is about, as its status named it. */
type DecisionSubject = { sessionId?: string; terminalId?: string; paneKey: string; orcaSessionId?: string | null; workspaceId: string | null; title?: string }

/** A session to name: as its status reported it, or as it was kept while it waited. */
type NameSubject = { workspaceId: string | null; terminalId?: string; sessionId?: string; paneKey?: string; orcaSessionId?: string | null; title?: string }

/** A session as Orca's `agents.list` gives it, for its name. */
type ListedName = { title: string | null; task?: { title: string } | null }

/** A stop on an error on an account that reads near full but not used up: the account (`byProcess`:
 *  the one the session's process runs on, else the default when it stopped, standing in for it) and
 *  the session's model. Its numbers may lag, so the stop is looked at again (RoomCheck). */
type NearFull = { id: string; byProcess: boolean; model: string | null }

/** What considering a session came to: whether "Continue stuck sessions" took it in hand (its own
 *  notice then stands for the out-of-quota one), what it decided, for the history, and whether its
 *  account reads near full. */
type Considered = { handled: boolean; part: DecisionPart | null; near?: NearFull }

/** The out-of-quota notice's side of a stop: sent; folded into the one already sent for this
 *  limit; none because the person need not act; or none because it was not the limit (`near`: by
 *  numbers that may lag). */
type NoticeOutcome = {
  notice: 'sent' | 'merged' | 'none' | 'not-limit'
  why: string
  account: AccountUsage | null
  before: AccountUsage | null
  near?: NearFull
}

/** A status Orca reported for a session, as the stop handling takes it. */
type StopPayload = {
  workspaceId: string | null
  terminalId?: string
  sessionId?: string
  paneKey: string
  title?: string
  state: AgentState
  receivedAt?: number
  mainAgent?: { state: AgentState; outcome?: string; stateStartedAt?: number }
}

/** A chat or worker that stopped on an error while its account read near full (NearFull), looked
 *  at again every ROOM_CHECK_MS. `stop`: the stop as last reported; `since`: when it first stopped;
 *  `checks`: looks so far; `dueAt`: the next. `latest`: what Orca reported of it since: the stop
 *  itself, a turn at work (since `workingAt`), or a turn that ended without an error at once after
 *  it began (INSTANT_TURN_MS), which does not mean it went on. `state`: the whole session's state
 *  in its latest report. In memory only: it lasts a few minutes. */
type RoomCheck = NearFull & {
  stop: StopPayload
  since: number
  checks: number
  dueAt: number
  latest: 'stop' | 'working' | 'ended'
  workingAt?: number
  state: AgentState
}

/** An account's numbers without what ranking adds (and without `onCredits`, which 1.3.8 snapshots
 *  still carry). */
function numbersOf(row: Snapshot['rows'][number]): AccountUsage {
  const { score: _score, skip: _skip, disabled: _disabled, onlyEnabled: _only, onCredits: _credits, ...numbers } = row as Snapshot['rows'][number] & { onCredits?: boolean }
  return numbers
}

function emptySnapshot(): Snapshot {
  return {
    rows: [],
    currentId: null,
    currentIsSystem: false,
    refreshedAt: null,
    refreshing: false,
    lastDecision: null,
    lastFailover: null,
    fastPolling: false,
    error: null
  }
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

let stopTimer: (() => void) | null = null
/** Cancels the check on sessions waiting for background work. */
let stopRecheck: (() => void) | null = null
/** Cancels the next look at sessions that stopped while their account read near full. */
let stopRoomChecks: (() => void) | null = null
/** Cancels the next release check. */
let stopUpdates: (() => void) | null = null
/** Gives the process's error handlers back to Orca (crash.ts). */
let stopGuard: (() => void) | null = null
/** `orca plugin list` is asked this many times, this far apart, before release checks stay off. */
const INSTALL_TRIES = 3
const INSTALL_RETRY_MS = 10 * 60_000
/** Bumped by each activate and by deactivate, so a startup that finishes late arms nothing. */
let generation = 0

export default function activate(orca: OrcaWorkerApi): void {
  setBackendLog((line) => orca.log(line))
  const mine = ++generation
  /** The last error that ended the worker, as stored (crash.ts); the panel shows it for a day. */
  let lastCrash: CrashRecord | null = null
  /** When the uncaught exceptions of this run came, and when one it went on after was last written. */
  const exceptionTimes: number[] = []
  let errorSavedAt = Number.NEGATIVE_INFINITY
  // First of all: an error nothing catches no longer ends the worker unseen (crash.ts).
  stopGuard?.()
  stopGuard = guardProcess(processOf(), (error, kind) => {
    const now = Date.now()
    const exit = kind === 'exception' && burst(exceptionTimes, now)
    const record = crashOf(error, kind, exit, steps.list(now), install?.version ?? null, now)
    orca.log(
      `${crashLine(record)}; ${exit ? `${EXCEPTION_BURST} within ${EXCEPTION_BURST_MS / 60_000} min, so the worker ends and Orca starts it again` : 'the worker goes on'}`
    )
    if (exit) return { exit: true, ready: orca.storage.set(CRASH_KEY, record) }
    if (now - errorSavedAt >= ERROR_SAVE_EVERY_MS) {
      errorSavedAt = now
      orca.storage.set(ERROR_KEY, record).catch(() => undefined)
    }
    return { exit: false }
  })

  /** Runs `promise` without waiting for it; a failure is logged, never left uncaught. */
  function quietly(what: string, promise: Promise<unknown>): void {
    promise.catch((error) => orca.log(`${what} failed: ${error instanceof Error ? error.message : String(error)}`))
  }

  /** `run()` marked as `step` while it is under way, for the record of an error (crash.ts). */
  function marked<T>(step: StepName, run: () => Promise<T>): Promise<T> {
    const end = steps.begin(step)
    let job: Promise<T>
    try {
      job = run()
    } catch (error) {
      end()
      return Promise.reject(error)
    }
    return job.finally(end)
  }

  let lateLoggedAt = Number.NEGATIVE_INFINITY
  /** An event's work, answered to Orca within eventAnswerMs (EVENT_ANSWER_MS); the rest goes on
   *  and a failure is logged. */
  async function answerWithin(what: string, run: () => Promise<unknown>): Promise<void> {
    const job = marked('event', run).then(
      () => true,
      (error) => {
        orca.log(`${what} failed: ${error instanceof Error ? error.message : String(error)}`)
        return true
      }
    )
    const ms = eventAnswerMs()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms)
    })
    const done = await Promise.race([job, late])
    clearTimeout(timer)
    if (!done && Date.now() - lateLoggedAt >= LATE_LOGGED_EVERY_MS) {
      lateLoggedAt = Date.now()
      const under = steps.list().map((s) => s.step).filter((s) => s !== 'event')
      orca.log(`${what}: still at work after ${ms / 1000}s${under.length ? ` (waiting on: ${under.join(', ')})` : ''}; answered Orca, the rest goes on`)
    }
  }
  let snapshot = emptySnapshot()
  let inFlight: Promise<Snapshot> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let fastMs: number | null = null
  const noticeAt = new Map<string, number>()
  /** Until a new user presses Got it on the welcome card, automatic switching never moves the default. */
  let welcome: WelcomeState = 'done'
  /** Accounts whose quota cannot be read because their sign-in is not getting renewed. */
  const unrenewed = newUnrenewedWatch()
  /** The renewal history, kept in storage so it outlives the log. */
  let renewals: RenewRecord[] = []
  /** The switch mode (the panel's preference): which stages to go through, in which order. */
  let mode: Mode = storedMode(undefined, undefined)
  /** The stage the last refresh switched by, to log when it changes. */
  let stageWas: Stage | null | undefined = undefined
  /** The latest sign of a Claude session at work; starting counts as one (the hour before is unknown). */
  let activity: Activity = startWatching(Date.now())
  /** The agent (claude, codex, …) of each session Orca reported, by terminal or session id. */
  const agentKinds = new Map<string, string | null>()
  /** When each workspace last reported a status, and when its agents were last listed. */
  const workspaceSeenAt = new Map<string, number>()
  const workspaceListedAt = new Map<string, number>()
  /** The switch history, kept in storage. */
  let switches: SwitchRecord[] = []
  /** "Continue stuck sessions on the new default", off until the person turns it on. */
  let continueOn = false
  /** Each account's id by its Claude config dir (home), and back, from the last account list. */
  let accountByHome = new Map<string, string>()
  let homeById = new Map<string, string>()
  /** Whether the account list has been read since this start (a restart right after a refresh
   *  shows the stored snapshot and does not read it). */
  let homesListed = false
  /** Process ids of each session that had their one try, and sessions whose try failed. */
  const tried = new Map<string, Set<number>>()
  const gaveUp = new Set<string>()
  /** Sessions that had their one “Continue” after their process was gone (goneVerdict). */
  const resent = new Set<string>()
  /** Sessions that stopped at the limit and were left (their account was still the default, the
   *  default had no room, or a background command ran): looked at again when the default moves,
   *  and those left for background work also every BACKGROUND_CHECK_MS. */
  const stuck = new Map<string, Waiting>()
  /** The last write of the waiting sessions to storage. */
  let waitingSaved: Promise<unknown> = Promise.resolve()
  /** Sessions with a look at their process already queued after a status that they went on. */
  const wentOnQueued = new Set<string>()
  /** Cancels the armed check on sessions left for background work; null when none is armed. */
  let recheck: (() => void) | null = null
  let rechecking = false
  /** Sessions that stopped on an error while their account read near full, by Claude session id. */
  const roomChecks = new Map<string, RoomCheck>()
  /** Cancels the armed look at them, and when it is due; null when none is armed. */
  let roomTimer: (() => void) | null = null
  let roomTimerAt: number | null = null
  let roomChecking = false
  /** When each account was last read again before a stop was decided (freshen). */
  const freshenedAt = new Map<string, number>()
  /** One try at a time. */
  let moving: Promise<void> = Promise.resolve()
  /** The decision history, kept in storage. */
  let decisions: DecisionRecord[] = []
  /** When each session at work was last checked for running on a used-up account. */
  const workingCheckedAt = new Map<string, number>()
  /** Every bot's chats by Orca session id, as last read with `orca bot chats`, and when. */
  let botChats: { at: number; byId: Map<string, BotChat> } | null = null
  /** The read under way and when it started, so that several names asked for at once read once
   *  and wait for it BOT_CHATS_WAIT_MS at most in all. */
  let botChatsReading: { done: Promise<void>; since: number } | null = null
  /** The account each session was last moved to, and when (to tell a report of the same stop). */
  const movedTo = new Map<string, { id: string; at: number }>()
  /** New releases and Update (update.ts): what was found and done, kept in storage, and this copy
   *  of the plugin as Orca lists it (null until known, or when Orca's list cannot tell). */
  let update: UpdateState = { ...EMPTY_UPDATE }
  let install: Install | null = null
  /** Cancel the next release check, and the wait for an update begun before a restart. */
  let updateTimer: (() => void) | null = null
  let pendingTimer: (() => void) | null = null
  /** `orca plugin update` runs in this worker now. */
  let updateRunning = false
  let updateSaved: Promise<unknown> = Promise.resolve()
  /** What the person disabled in the panel (disabled.ts), as kept in storage: teams, and account
   *  ids. Null while it is not known (not read yet, the read failed, or it holds something else):
   *  then nothing switches, as any account might be a disabled one. */
  let marks: Marks | null = null
  /** The disabled accounts by Orca account id, worked out from `marks` for every account known
   *  (listed by Orca since this start, or in the snapshot): what the rules below count. Null with
   *  `marks`. Set again whenever the marks or the account list change (remark). */
  let disabled: Set<string> | null = null
  /** Each account's team (Orca's organizationUuid) as last listed; an id is in here once Orca
   *  listed it since this start. Never shrinks: an entry removed from Orca keeps its team. */
  const teamOf = new Map<string, string | null>()
  /** The ids in Orca's last account list that read. */
  let listedNow: ReadonlySet<string> = new Set()
  /** Accounts first listed without a team while a team was disabled: not switched to until then
   *  (NO_TEAM_HOLD_MS), in case Orca gives the team a moment later and it is a disabled one. */
  const heldUntil = new Map<string, number>()
  /** Marks learnt from an account list (learnMarks) that are not in storage yet. */
  let marksUnsaved = false
  let marksSaving: Promise<void> = Promise.resolve()
  let disabledProblem: DisabledProblem | null = 'unread'
  /** What was last logged about the list, so that a read failing at every refresh is logged once. */
  let disabledLogged = ''
  backend().onRenewal?.((entry) => {
    if (mine !== generation) return
    renewals = withRenewal(renewals, entry)
    void orca.storage
      .set(RENEWALS_KEY, renewals)
      .catch((error) => orca.log(`renewal history not saved: ${error instanceof Error ? error.message : String(error)}`))
  })

  /** Reads the list of disabled accounts while it is not known. A failed read leaves it unknown
   *  (never "none disabled"); the next refresh, toggle or switch reads again. */
  async function knowDisabled(): Promise<void> {
    if (marks !== null) return
    const say = (line: string) => {
      if (line !== disabledLogged) orca.log(line)
      disabledLogged = line
    }
    let ids: unknown
    let teams: unknown
    try {
      ids = await orca.storage.get(DISABLED_KEY)
      teams = await orca.storage.get(DISABLED_TEAMS_KEY)
    } catch (error) {
      if (marks !== null) return
      disabledProblem = 'unread'
      say(`disabled accounts: the list could not be read (${error instanceof Error ? error.message : String(error)}); nothing switches until it can`)
      return
    }
    // Set meanwhile (another read, or the person started the list over).
    if (marks !== null) return
    const read = storedMarks(ids, teams)
    if (!read) {
      disabledProblem = 'corrupt'
      say('disabled accounts: what is stored is not a list; nothing switches until the list is started over in the panel')
      return
    }
    marks = read
    disabledProblem = null
    // Accounts listed before the marks were read (knowHomes) count at once.
    learnAccounts([])
    say(`disabled accounts: ${offNames()}`)
  }

  /** The disabled accounts for the log: names where Orca listed them, else ids; never a team's id. */
  function offNames(): string {
    if (!marks) return 'not known'
    const names = new Set<string>()
    for (const id of new Set([...(disabled ?? []), ...marksToStore(marks).ids])) {
      names.add(snapshot.rows.find((row) => row.id === id)?.team ?? id)
    }
    const hidden = [...marks.teams.values()].filter((seen) => seen.size === 0).length
    return `${names.size === 0 ? 'none' : [...names].join(', ')}${hidden ? ` and ${hidden} team(s) not listed` : ''}`
  }

  /** Works out `disabled` again from the marks, for every account known. */
  function remark(): void {
    disabled = marks ? disabledIds(marks, new Set([...teamOf.keys(), ...snapshot.rows.map((row) => row.id), ...marksToStore(marks).ids]), teamOf) : null
  }

  /** Orca listed its accounts: before anything is picked among them, the disabled ones are told by
   *  team. An account of a disabled team is disabled whatever its Orca id (the team signed in again
   *  under a new one, with the plugin running or not); a disabled id that has a team marks the team
   *  (the list 1.3.31 stored). No wait in here, so the list just read is never used unmarked. What
   *  was learnt is stored afterwards; a failed write is tried again with the next list. */
  function learnAccounts(accounts: readonly (Listed & { team?: string })[], listed = false): void {
    if (listed) listedNow = new Set(accounts.map((a) => a.id))
    const fresh = accounts.filter((a) => !teamOf.has(a.id) && !snapshot.rows.some((row) => row.id === a.id))
    for (const a of accounts) teamOf.set(a.id, a.organizationUuid ?? null)
    holdNew(fresh)
    if (marks) {
      const listed = [...teamOf].map(([id, organizationUuid]) => ({ id, organizationUuid }))
      const learnt = learnMarks(marks, listed)
      if (learnt) {
        const was = disabled ?? new Set<string>()
        marks = learnt
        marksUnsaved = true
        remark()
        const fresh = [...(disabled ?? [])].filter((id) => !was.has(id) && teamOf.has(id))
        const name = (id: string) => accounts.find((a) => a.id === id)?.team ?? snapshot.rows.find((row) => row.id === id)?.team ?? id
        if (fresh.length > 0) orca.log(`disabled accounts: ${fresh.map(name).join(', ')} counted as disabled by team (same team as a disabled account, or signed in again under a new Orca id)`)
      }
    }
    remark()
    if (marksUnsaved) saveMarks()
  }

  /** Accounts the plugin has not seen before (not in a list since the start, not in the snapshot)
   *  and that Orca gives no team for: held back for a while when a team is disabled. Orca stores the
   *  team in the same write that adds the account, but takes it from Claude Code's own file and can
   *  fill it in at a later listing; an account that never gets a team is used as usual afterwards. */
  function holdNew(fresh: readonly (Listed & { team?: string })[]): void {
    for (const a of fresh) {
      if (a.organizationUuid || (marks !== null && marks.teams.size === 0)) continue
      heldUntil.set(a.id, Date.now() + NO_TEAM_HOLD_MS)
      orca.log(`new account ${a.team ?? a.id} has no team in Orca's list yet: not switched to for ${NO_TEAM_HOLD_MS / 60_000} min, in case it is a disabled team`)
    }
  }

  /** Stores the marks learnt from an account list, one write after the other. */
  function saveMarks(): void {
    marksSaving = marksSaving.then(async () => {
      if (!marksUnsaved || !marks || mine !== generation) return
      const stored = marksToStore(marks)
      marksUnsaved = false
      try {
        await orca.storage.set(DISABLED_KEY, stored.ids)
        await orca.storage.set(DISABLED_TEAMS_KEY, stored.teams)
      } catch (error) {
        marksUnsaved = true
        orca.log(`disabled accounts: what was learnt from the account list is not stored yet (${errorText(error)}); it counts meanwhile and is stored with the next list`)
      }
    })
  }

  /** The disabled accounts as the rules count them; none while the list is not known (nothing
   *  switches then, see mayUse). */
  function offSet(): ReadonlySet<string> {
    return disabled ?? NONE_DISABLED
  }

  /** The snapshot's accounts that switching may use, the default among them (null when it is
   *  disabled), and the rules that apply among them. */
  function liveRows(): AccountUsage[] {
    return enabledOf(snapshot.rows.map(numbersOf), offSet())
  }
  function liveCurrent(): string | null {
    return enabledCurrent(snapshot.currentId, offSet())
  }
  function liveRules(rules: Rules): Rules {
    return activeRules(liveRows(), liveCurrent(), rules)
  }

  /** Why account `id` may not be switched to right now, or null when it may. Asked with no wait
   *  before the switch itself, so a press on Disable a moment earlier counts.
   *  - 'unknown': the list of disabled accounts is not known.
   *  - 'disabled': by team, as Orca last listed this account, so the same team under a new Orca id
   *    is refused too.
   *  - 'unlisted': Orca's last account list does not have it (none was read since the start, or the
   *    account was removed): its team is not known, and it might be a disabled one.
   *  - 'held': a new account Orca gives no team for yet (see NO_TEAM_HOLD_MS). */
  function refusalOf(id: string): 'unknown' | 'disabled' | 'unlisted' | 'held' | null {
    if (marks === null) return 'unknown'
    if (isOff(id, teamOf.get(id) ?? null, marks)) return 'disabled'
    if (!listedNow.has(id)) return 'unlisted'
    if (isHeld(id, Date.now())) return 'held'
    return null
  }
  function mayUse(id: string): string | null {
    const why = refusalOf(id)
    if (why === 'unknown') return 'the list of disabled accounts is not known'
    if (why === 'disabled') return 'it is disabled in the panel'
    if (why === 'unlisted') return 'Orca does not list this account now, so its team is not known'
    if (why === 'held') return 'it is new and Orca gives no team for it yet; it might be a disabled team'
    return null
  }

  /** A new account without a team, while a team is disabled (or the marks are not known): not
   *  switched to for NO_TEAM_HOLD_MS after it was first listed. */
  function isHeld(id: string, now: number): boolean {
    return (teamOf.get(id) ?? null) === null && (heldUntil.get(id) ?? 0) > now
  }

  /** The one place the default account is changed (`orca account select`). Refuses a disabled
   *  account, whatever decided on it: false then, and nothing was changed. */
  async function switchDefault(id: string, what: string): Promise<boolean> {
    const why = mayUse(id)
    if (why) {
      orca.log(`switch refused: ${what}: ${why}`)
      return false
    }
    await backend().selectAccount(id)
    return true
  }

  /** The person's settings, with the leave thresholds raised to the candidate limits if below. */
  async function settings(): Promise<Settings> {
    const all = await orca.settings.get()
    const rules = effectiveRules({
      fiveHourSkip: num(all.fiveHourSkip, DEFAULT_RULES.fiveHourSkip),
      sevenDaySkip: num(all.sevenDaySkip, DEFAULT_RULES.sevenDaySkip),
      switchMarginPercent: num(all.switchMarginPercent, DEFAULT_RULES.switchMarginPercent),
      leaveFiveHour: num(all.leaveFiveHour, DEFAULT_RULES.leaveFiveHour),
      leaveSevenDay: num(all.leaveSevenDay, DEFAULT_RULES.leaveSevenDay),
      mode
    })
    return {
      ...rules,
      autoSwitch: all.autoSwitch !== false,
      autoSelect: all.autoSelect !== false,
      autoFailover: all.autoFailover !== false,
      refreshMinutes: Math.max(0, num(all.refreshMinutes, 10)),
      notifyOnLimit: all.notifyOnLimit !== false,
      prefs: normalizePrefs(all)
    }
  }

  function current(): Snapshot['rows'][number] | undefined {
    return snapshot.rows.find((row) => row.id === snapshot.currentId)
  }

  /** Orca's own language, as the panel last reported it; Auto follows it. */
  let orcaLang: Lang | null = null

  /** Applies the language setting (or, on Auto, Orca's locale) to everything the worker writes. */
  async function applyLanguage(): Promise<boolean> {
    const { prefs } = await settings()
    const next = effectiveLang(prefs.language, orcaLang ?? getLang())
    if (next === getLang()) return false
    setLang(next)
    return true
  }

  async function publish(next: Snapshot): Promise<Snapshot> {
    const rules = await settings()
    const defaultWas = snapshot.currentIsSystem ? null : snapshot.currentId
    // "One account stays enabled" goes by team, which the panel does not know: told per row.
    const ids = next.rows.map((row) => row.id)
    const off = offSet()
    snapshot = {
      ...next,
      rows: next.rows.map((row) => {
        const { onlyEnabled: _was, ...rest } = row
        return isLastEnabled(row.id, ids, off, teamOf) ? { ...rest, onlyEnabled: true } : rest
      }),
      prefs: { ...rules.prefs, refreshMinutes: rules.refreshMinutes },
      welcome: welcome === 'pending' ? 'first' : welcome === 'again' ? 'again' : null,
      continueStuck: continueOn,
      platform: platform(),
      switches: switches.slice(-SWITCHES_SHOWN),
      update: updateView(update, install, Date.now()),
      lastCrash: shownCrash(lastCrash, Date.now()),
      disabledProblem
    }
    next = snapshot
    orca.panels.post('usage.changed', snapshot)
    await orca.storage.set(SNAPSHOT_KEY, snapshot)
    await paintStatusBar()
    // The default moved: sessions left on the old one may go on now.
    if (!snapshot.currentIsSystem && snapshot.currentId && snapshot.currentId !== defaultWas) quietly('looking at waiting sessions', retryStuck())
    return snapshot
  }

  async function paintStatusBar(): Promise<void> {
    const rules = await settings()
    const row = current()
    const now = Date.now()
    const time = snapshot.refreshedAt
      ? new Date(snapshot.refreshedAt).toLocaleTimeString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })
      : null
    const when = time ? tr(`updated ${time}`, `${time} 更新`) : tr('not refreshed yet', '尚未刷新')
    // The same three lines as the top of the panel: the mode, what happens next, then the time.
    const status = snapshot.rows.length ? panelStatus(snapshot, now) : null
    const footer = [status?.mode, status?.headline, rules.autoSwitch ? '' : tr('Auto-switch is off', '自动换号已关'), `${when} · ${tr('click to refresh', '点一下刷新')}`]
      .filter(Boolean)
      .join('\n')
    const tooltip = compactTooltip(snapshot.rows, snapshot.currentId, rules, now, footer)
    let text = tr('Claude quota…', 'Claude 额度…')
    let tone: 'neutral' | 'accent' | 'warning' | 'danger' = 'neutral'
    if (snapshot.platform && !readsSignIn(snapshot.platform)) {
      text = tr('Claude quota: macOS and Windows only', 'Claude 额度：仅支持 macOS 和 Windows')
    } else if (snapshot.error && !row) {
      text = tr('Claude quota: error', 'Claude 额度：出错')
      tone = 'danger'
    } else if (row && status) {
      const name = `${displayTeam(row.team)}${snapshot.currentIsSystem ? tr(' (system)', '(系统)') : ''}`
      const bar = statusBarTail(row, rules, status)
      text = row.error ? `${name} ${tr('no data', '无数据')}` : `${name}${bar.text}`
      tone = row.error ? 'warning' : bar.tone
    } else if (snapshot.refreshedAt && snapshot.rows.length === 0) {
      text = tr('Claude quota: add accounts', 'Claude 额度：先添加账号')
    }
    try {
      await orca.host.call('statusBar.update', { id: STATUS_ITEM, text, tone, tooltip, icon: 'gauge' })
    } catch (error) {
      orca.log(`status bar update failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The status bar after the account name: what is left (" · left 5h 66% · 7d 59%"), or the one
   *  thing that matters more right now (just switched, no account, paying, waiting for idle). */
  function statusBarTail(row: Snapshot['rows'][number], rules: Settings, status: PanelStatus): { text: string; tone: 'neutral' | 'accent' | 'warning' | 'danger' } {
    if (status.kind === 'fresh') return { text: tr(' · just switched', ' · 刚换号'), tone: 'accent' }
    if (status.kind === 'none') return { text: tr(' · no account to switch to', ' · 没号可换'), tone: 'warning' }
    if (status.kind === 'paying') {
      return status.money
        ? { text: tr(` · paying ${status.money}`, ` · 付费中 ${status.money}`), tone: 'danger' }
        : { text: tr(' · usage credits next', ' · 要花用量额度'), tone: 'danger' }
    }
    if (status.kind === 'waiting' && snapshot.waiting) return { text: tr(` · after idle: ${shortTeam(snapshot.waiting.to)}`, ` · 空闲后换 ${shortTeam(snapshot.waiting.to)}`), tone: 'neutral' }
    const left = (used: number | null) => pct(used === null ? null : Math.max(0, 100 - used))
    if (status.kind === 'disabled') return rules.autoSwitch
      ? { text: tr(' · disabled, leaving it', ' · 已禁用，等着换走'), tone: 'warning' }
      : { text: tr(' · disabled, auto-switch off', ' · 已禁用，自动换号关着'), tone: 'warning' }
    if (status.kind === 'paused') return { text: tr(' · switching paused', ' · 暂停换号'), tone: 'warning' }
    const stage = activeStage(liveRows(), liveCurrent(), rules)
    const down = stage !== null && stage !== MODES[modeOf(rules)][0]
    const near = status.kind === 'near' && rules.autoSwitch
    const credits = runsOnCredits(row, rules)
    let text = tr(` · left 5h ${left(row.fiveHour)} · 7d ${left(row.sevenDay)}`, ` · 剩 5h ${left(row.fiveHour)} · 7d ${left(row.sevenDay)}`)
    if (down && stage) text += tr(` · ${stageName(stage)} stage`, ` · ${stageName(stage)} 档`)
    if (near) text += tr(' · switching soon', ' · 马上换')
    if (credits) text += tr(' · Fable pays credits', ' · Fable 花用量额度')
    const active = liveRules(rules)
    const tone =
      (row.fiveHour ?? 0) >= 99 || (row.sevenDay ?? 0) >= 99 || !canRunFable(row, active)
        ? 'danger'
        : down || near || credits || row.skip || row.stale
          ? 'warning'
          : 'neutral'
    return { text, tone }
  }

  /** Reads usage (every account, or only the current one on a fast poll) and, when allowed, moves
   *  the default: at once when it ran out (failover), else to a clearly better account. */
  function refresh(options: RefreshOptions = {}): Promise<Snapshot> {
    // Answer once the next poll is armed, so the snapshot says whether fast polling is on. A read of
    // one account before a stop is decided leaves the timer as it is, unless it moved the default.
    const defaultWas = snapshot.currentId
    inFlight ??= marked('refresh', () => doRefresh(options))
      .finally(async () => {
        inFlight = null
        if (options.accountId !== undefined && snapshot.currentId === defaultWas) return
        await schedule().catch((error) => orca.log(`schedule failed: ${error instanceof Error ? error.message : String(error)}`))
      })
      .then(() => snapshot)
    return inFlight
  }

  async function doRefresh(options: RefreshOptions): Promise<Snapshot> {
    if (!readsSignIn(platform())) {
      // Only the macOS keychain and Windows' .credentials.json are read; nothing to read elsewhere.
      return await publish({ ...snapshot, refreshing: false, refreshedAt: Date.now() })
    }
    snapshot = { ...snapshot, refreshing: true }
    orca.panels.post('usage.changed', snapshot)
    const rules = await settings()
    await knowDisabled()
    try {
      const list = await backend().listAccounts()
      // First of all: which of these accounts are disabled, by team. Nothing is picked before it.
      learnAccounts(list.accounts, true)
      accountByHome = new Map(list.accounts.map((a) => [a.home, a.id]))
      homeById = new Map(list.accounts.map((a) => [a.id, a.home]))
      homesListed = true
      const now = Date.now()
      let currentId = list.selectedId ?? list.systemTwinId
      let currentIsSystem = list.selectedId === null
      const previous = new Map(snapshot.rows.map((row) => [row.id, numbersOf(row)]))
      // A fast poll reads the current default, a read before a stop is decided reads that account.
      const partial = options.currentOnly === true || options.accountId !== undefined
      const only = options.accountId ?? currentId
      const fetchNow = partial ? list.accounts.filter((a) => a.id === only || !previous.has(a.id)) : list.accounts
      const read = await Promise.all(fetchNow.map((a) => backend().usage(a)))
      const fetched = new Map(read.map((u) => [u.id, carryOver(u, now)]))
      let usages: AccountUsage[] = list.accounts.map(
        (a) => fetched.get(a.id) ?? { ...previous.get(a.id)!, team: a.team }
      )
      let lastDecision = snapshot.lastDecision
      let lastFailover = snapshot.lastFailover ?? null
      // Disabled accounts are read like the others (above) and count for nothing below: every rule
      // runs among the enabled ones. `paused`: the list is not known, or no account is enabled.
      const off = offSet()
      const eligible = enabledOf(usages, off).filter((u) => !isHeld(u.id, now))
      const offTeams = usages.filter((u) => off.has(u.id)).map((u) => u.team)
      const curOff = currentId !== null && off.has(currentId)
      const paused = disabled === null || (usages.length > 0 && eligible.length === 0)

      // A manual "pick now" (options.autoSelect) still acts with the master switch off; the timer never does.
      // A new user's welcome card holds automatic switching until they press Got it.
      const mayAct = (rules.autoSwitch && welcome !== 'pending') || options.autoSelect === true
      const ranOut = !paused && !curOff && rules.autoFailover ? failover(eligible, currentId, rules, now) : null
      if (ranOut && !mayAct && welcome !== 'pending') {
        suggestOff(usages, currentId, ranOut.reason, ranOut.switchTo?.team ?? null)
      }
      const leave = !paused && curOff && mayAct ? leaveDisabled(usages, off, rules, now) : null
      if (((ranOut && mayAct) || leave) && partial && fetchNow.length < list.accounts.length) {
        // Pick the replacement from fresh numbers, not minute-old ones.
        return await doRefresh({ ...options, currentOnly: false, accountId: undefined })
      }
      // Moving to an account to pay with its usage credits says so: it is real money.
      const pays = activeStage(eligible, enabledCurrent(currentId, off), rules) === 'paid' ? tr(' (pays with usage credits: real money)', '（用量付费，花真钱）') : ''
      // The current default's usage went up since the last reading: a session is at work on it.
      if (currentId && usageRose(previous.get(currentId), fetched.get(currentId))) activity = noteActivity(activity, now, 'usage')
      // A switch that can wait and is waiting for every session to be quiet; kept over refreshes
      // that do not run auto-select (fast polls, the check when a session stops).
      const keepsWaiting = partial || options.autoSelect === false
      let waiting: Snapshot['waiting'] = mayAct && keepsWaiting ? (snapshot.waiting ?? null) : null
      if (waiting && (paused || curOff || off.has(waiting.toId))) waiting = null
      if (disabled === null) {
        lastDecision = tr('The list of disabled accounts could not be read, so nothing switches until it can', '读不到禁用名单，先不换号，读到了再继续')
      } else if (paused) {
        lastDecision = tr('No account is enabled, so nothing switches', '没有启用的号，不换号')
        orca.log('no account is enabled: nothing switches')
      } else if (curOff && !mayAct) {
        // Found on a refresh with the master switch off (or the welcome card still up): the plugin
        // does not move the default on its own, and sends nothing. The panel says how to leave it.
        const held = displayTeam(usages.find((u) => u.id === currentId)?.team ?? currentId!)
        lastDecision = rules.autoSwitch
          ? tr(
              `${held} is disabled; automatic switching has not started yet, so staying on it. To leave it, set another account as default.`,
              `${held} 已禁用；自动换号还没开始，先留在它上面，要换走就把别的号设为默认`
            )
          : tr(
              `${held} is disabled; auto-switch is off, so staying on it. To leave it, set another account as default.`,
              `${held} 已禁用；自动换号关着，先留在它上面，要换走就把别的号设为默认`
            )
        if (snapshot.lastDecision !== lastDecision) orca.log(`default ${held} is disabled, and automatic switching ${rules.autoSwitch ? 'has not started' : 'is off'}: staying on it`)
      } else if (curOff) {
        // The default is a disabled account and the plugin may act (auto-switch on, or "pick now"):
        // left for the best enabled one. Pressing Disable on the default leaves it at once in
        // applyDisabled, whatever the master switch says, because the person asked.
        const left = await leaveDefault(usages, currentId!, currentIsSystem, rules, now, true)
        lastDecision = left.decision
        if (left.failover) {
          lastFailover = left.failover
          currentId = left.id
          currentIsSystem = false
        }
      } else if (ranOut?.switchTo && mayAct && !(await switchDefault(ranOut.switchTo.id, `failover to ${ranOut.switchTo.team}`))) {
        // Disabled since it was picked: the next refresh picks among the accounts enabled then.
        lastDecision = tr(`${displayTeam(ranOut.switchTo.team)} was disabled just now, so not switched to`, `${displayTeam(ranOut.switchTo.team)} 刚被禁用，没有切过去`)
      } else if (ranOut?.switchTo && mayAct) {
        const from = usages.find((u) => u.id === currentId)?.team ?? tr('system sign-in', '系统账号')
        const to = ranOut.switchTo.team
        lastFailover = { at: now, from, to, reason: ranOut.reason }
        lastDecision = tr(`${displayTeam(from)}: ${ranOut.reason}; switched to ${displayTeam(to)}${pays}`, `${displayTeam(from)} ${ranOut.reason}，已自动切到 ${displayTeam(to)}${pays}`)
        waiting = null
        // Shown in the panel and kept in the switch history; no notification (nothing to do), unless
        // it now pays with usage credits: every plan's quota is used up and it costs real money.
        recordSwitch({ at: now, from, to, reason: ranOut.reason, kind: 'must' }, pays ? 'usage credits' : '')
        if (pays) {
          void needsYou(
            limitEpisode(usages.find((u) => u.id === currentId), now),
            {
              title: tr(`Claude default switched to ${displayTeam(to)}${pays}`, `Claude 默认账号已切到 ${displayTeam(to)}${pays}`),
              body: tr(
                `${displayTeam(from)}: ${ranOut.reason}. Every plan's quota is used up, so new sessions, and usually a chat's next message, now pay with ${displayTeam(to)}'s usage credits.`,
                `${displayTeam(from)} ${ranOut.reason}。套餐额度都用完了，新会话和聊天的下一条消息一般会改用 ${displayTeam(to)} 的用量额度（花真钱）。`
              )
            },
            `default moved to ${to}, paying with usage credits`
          )
        }
        currentId = ranOut.switchTo.id
        currentIsSystem = false
      } else if (ranOut && mayAct) {
        const from = displayTeam(usages.find((u) => u.id === currentId)?.team ?? tr('The current account', '当前账号'))
        const offNames = offTeams.map(displayTeam).join(tr(', ', '、'))
        lastDecision = offNames
          ? tr(
              `${from}: ${ranOut.reason}, but no enabled account to switch to in ${modeName(mode)} mode (${offNames} disabled)`,
              `${from} ${ranOut.reason}，但按「${modeName(mode)}」启用的号里没有可切换的（${offNames} 已禁用）`
            )
          : tr(
              `${from}: ${ranOut.reason}, but no account to switch to in ${modeName(mode)} mode`,
              `${from} ${ranOut.reason}，但按「${modeName(mode)}」没有可切换的账号`
            )
        orca.log(`failover: current account ${ranOut.reason}, but no ${offNames ? 'enabled ' : ''}candidate to switch to${offNames ? ` (disabled: ${offTeams.join(', ')})` : ''}`)
        // Nothing the plugin can do: the person may want to know, once for this limit.
        const row = usages.find((u) => u.id === currentId)
        if (rules.notifyOnLimit) {
          void needsYou(
            limitEpisode(row, now),
            allUsedNotice({ from: row?.team ?? tr('The current account', '当前账号'), reason: ranOut.reason, disabled: offTeams }),
            offTeams.length > 0 ? 'every enabled account is used up' : 'every account is used up'
          )
        }
        waiting = null
      } else if (!ranOut && mayAct && (options.autoSelect ?? rules.autoSelect) && !partial && eligible.length > 0) {
        const decision = decide(eligible, currentId, rules, now)
        // "Pick now" is the person asking: it never waits.
        const manual = options.autoSelect === true
        const from = usages.find((u) => u.id === currentId)?.team ?? tr('system sign-in', '系统账号')
        if (decision.switchTo && !decision.urgent && !manual && !(await sessionsQuiet(now))) {
          // Better only by the switch gap: moving every open chat now would make them reread on
          // the new account. Ask again on the next refresh.
          const to = decision.switchTo
          waiting = { toId: to.id, to: to.team, since: snapshot.waiting?.toId === to.id ? snapshot.waiting.since : now }
          orca.log(
            `auto-select: ${from} -> ${to.team} waits until every Claude session has been idle 60 min (${decision.reason}; ${activityText(now)})`
          )
        } else if (decision.switchTo && !(await switchDefault(decision.switchTo.id, `auto-select of ${decision.switchTo.team}`))) {
          lastDecision = tr(`${displayTeam(decision.switchTo.team)} was disabled just now, so not switched to`, `${displayTeam(decision.switchTo.team)} 刚被禁用，没有切过去`)
        } else if (decision.switchTo) {
          lastDecision = tr(
            `Switched to ${displayTeam(decision.switchTo.team)}${pays}: ${decision.reason}`,
            `已自动切到 ${displayTeam(decision.switchTo.team)}${pays}：${decision.reason}`
          )
          const kind: SwitchKind = manual ? 'manual' : decision.urgent ? 'must' : 'idle'
          const idle = kind === 'idle' ? `every Claude session idle ${Math.round(quietFor(activity, now) / 60_000)} min` : ''
          recordSwitch({ at: now, from, to: decision.switchTo.team, reason: decision.reason, kind }, idle)
          currentId = decision.switchTo.id
          currentIsSystem = false
        } else {
          orca.log(`auto-select: no switch (${decision.reason})`)
        }
      }
      orca.log(
        `${options.accountId !== undefined ? 'read again' : options.currentOnly ? 'fast poll' : 'refresh'}: ${[...fetched.values()]
          .map((u) =>
            u.error ? `${u.team} no data` : `${u.team} 5h ${pct(u.fiveHour)} 7d ${pct(u.sevenDay)}${fableLog(u)}${u.stale ? ' (old)' : ''}`
          )
          .join('; ')}`
      )
      // A disabled account is kept for something else, which needs its sign-in too: its sign-in
      // warnings go out like any other account's.
      const offNow = offSet()
      warnSignIns(usages, now)
      warnUnrenewed(read, list.accounts, now)
      logStage(activeStage(enabledOf(usages, offNow), enabledCurrent(currentId, offNow), rules))
      return await publish({
        rows: rankAccounts(usages, offNow, currentId, rules, now),
        currentId,
        currentIsSystem,
        refreshedAt: now,
        refreshing: false,
        lastDecision,
        lastFailover,
        fastPolling: snapshot.fastPolling ?? false,
        autoSwitch: rules.autoSwitch,
        error: null,
        rules: snapshotRules(rules),
        waiting
      })
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      orca.log(`refresh failed: ${message}`)
      return await publish({ ...snapshot, refreshing: false, error: message })
    }
  }

  /** The default is a disabled account: makes the best enabled one the default at once, by the
   *  usual rules among the enabled accounts (leaveDisabled). While none of them can be picked,
   *  nothing moves and `decision` says why; the next refresh looks again. `tell`: the person did
   *  not just press Disable on it in the panel (they picked it in Orca by hand, say), so they are
   *  told in a notification, at most once per LIMIT_NOTICE_MS for that account. Moving onto usage
   *  credits always says so: it is real money. */
  async function leaveDefault(
    usages: AccountUsage[],
    fromId: string,
    fromSystem: boolean,
    rules: Settings,
    now: number,
    tell: boolean
  ): Promise<{ id: string; decision: string; failover: NonNullable<Snapshot['lastFailover']> } | { id: null; decision: string; failover: null }> {
    const fromTeam = usages.find((u) => u.id === fromId)?.team ?? fromId
    const from = `${displayTeam(fromTeam)}${fromSystem ? tr(' (system sign-in)', '（系统登录）') : ''}`
    const leave = leaveDisabled(usages, offSet(), rules, now)
    if (!leave) {
      orca.log(`default ${fromTeam} is disabled, but no enabled account can be picked now: staying on it until one can`)
      return {
        id: null,
        failover: null,
        decision: tr(
          `${from} is disabled, but no enabled account has room now: staying on it until one does`,
          `${from} 已禁用，但启用的号现在都没有额度，先留在它上面，等有号恢复就换走`
        )
      }
    }
    const { to } = leave
    if (!(await switchDefault(to.id, `leaving the disabled default ${fromTeam} for ${to.team}`))) {
      return { id: null, failover: null, decision: tr(`${displayTeam(to.team)} was disabled just now, so not switched to`, `${displayTeam(to.team)} 刚被禁用，没有切过去`) }
    }
    const pays = leave.pays ? tr(' (pays with usage credits: real money)', '（用量付费，花真钱）') : ''
    const reason = tr('disabled', '已禁用')
    recordSwitch({ at: now, from: fromTeam, to: to.team, reason, kind: 'must' }, `the default was a disabled account${leave.pays ? ' · usage credits' : ''}`)
    const decision = tr(
      `${from} is disabled: switched to ${displayTeam(to.team)}${pays}. To use it, enable it in the panel first.`,
      `${from} 已禁用，已换到 ${displayTeam(to.team)}${pays}；要用它先在面板里启用。`
    )
    const key = `disabled:${fromId}`
    if ((tell || leave.pays) && now - (noticeAt.get(key) ?? 0) >= LIMIT_NOTICE_MS) {
      noticeAt.set(key, now)
      orca.log(`notification: default ${fromTeam} is disabled, moved to ${to.team}`)
      void notify(tr(`Claude default switched to ${displayTeam(to.team)}${pays}`, `Claude 默认账号已切到 ${displayTeam(to.team)}${pays}`), decision)
    }
    return { id: to.id, decision, failover: { at: now, from: fromTeam, to: to.team, reason } }
  }

  /** Whether every Claude session has been quiet for an hour: no status from one, and no rise in
   *  the default's usage, since then (nor since the worker started). Before saying yes, ask Orca
   *  once more what its sessions are doing, in case a status went unheard. */
  async function sessionsQuiet(now: number): Promise<boolean> {
    if (!isQuiet(activity, now)) return false
    const recent = [...workspaceSeenAt]
      .filter(([, at]) => now - at < WORKSPACE_SEEN_MS)
      .sort((a, b) => b[1] - a[1])
      .slice(0, WORKSPACES_LISTED)
      .map(([id]) => id)
    for (const workspaceId of [undefined, ...recent]) {
      try {
        const { agents } = await orca.host.call('agents.list', workspaceId ? { workspaceId } : undefined)
        const at = listedActivity(agents, now)
        if (at !== null) activity = noteActivity(activity, at, 'session')
      } catch {
        // The workspace may be gone.
      }
    }
    return isQuiet(activity, now)
  }

  /** "last activity 12 min ago (a session)" for the log. */
  function activityText(now: number): string {
    const minutes = Math.round(quietFor(activity, now) / 60_000)
    const what = activity.source === 'start' ? 'plugin start' : activity.source === 'usage' ? 'default account usage rose' : 'a Claude session'
    return `last activity ${minutes} min ago: ${what}`
  }

  /** A Claude session reported a status (working, waiting, done): it is at work now. Sessions of
   *  other agents do not count once their kind is known; Orca is asked at most once a minute per
   *  workspace which agent runs where. */
  async function noteSession(payload: { workspaceId: string | null; terminalId?: string; sessionId?: string }): Promise<void> {
    const now = Date.now()
    if (payload.workspaceId) workspaceSeenAt.set(payload.workspaceId, now)
    const key = payload.terminalId ?? payload.sessionId
    const kind = key ? agentKinds.get(key) : undefined
    if (kind && kind !== 'claude') return
    activity = noteActivity(activity, now, 'session')
    if (kind === undefined && key && payload.workspaceId) await learnKinds(payload.workspaceId, now)
  }

  async function learnKinds(workspaceId: string, now: number): Promise<void> {
    if (now - (workspaceListedAt.get(workspaceId) ?? Number.NEGATIVE_INFINITY) < KIND_LOOKUP_MS) return
    workspaceListedAt.set(workspaceId, now)
    try {
      const { agents } = await orca.host.call('agents.list', { workspaceId })
      if (agentKinds.size > KINDS_KEPT) agentKinds.clear()
      for (const agent of agents) {
        const key = agent.terminalId ?? agent.sessionId
        if (key) agentKinds.set(key, agent.agent)
      }
    } catch {
      // The workspace may be gone; its sessions keep counting as Claude.
    }
  }

  /** Keeps one switch in the history (storage) and logs it, with `note` after it in the log. */
  function recordSwitch(entry: SwitchRecord, note = ''): void {
    switches = withSwitch(switches, entry)
    orca.log(`switch [${entry.kind}]: ${entry.from} -> ${entry.to} (${entry.reason})${note ? ` · ${note}` : ''}`)
    void orca.storage
      .set(SWITCHES_KEY, switches)
      .catch((error) => orca.log(`switch history not saved: ${error instanceof Error ? error.message : String(error)}`))
  }

  /** Logs when the stage switching goes by changes (Fable, Opus, usage credits, or none). */
  function logStage(stage: Stage | null): void {
    if (stage === stageWas) return
    const name = (s: Stage | null | undefined) => (s === undefined ? 'start' : s === null ? 'none' : s)
    orca.log(`stage: ${name(stageWas)} -> ${name(stage)} (mode ${mode})`)
    stageWas = stage
  }

  /** " Fable 37%" (or "no Fable") for the refresh log line, plus the usage credits state. */
  function fableLog(u: AccountUsage): string {
    const quota = fableQuota(u)
    const fable = quota === undefined ? '' : quota === null ? ' no Fable' : ` Fable ${pct(quota.used)}`
    return `${fable}${u.credits?.usable ? ' credits on' : ''}`
  }

  /** A sign-in lapses about 30 days after login and renewing does not move it: say so a few days
   *  ahead, once a day per account, so nobody finds an account logged out mid-task. */
  function warnSignIns(usages: AccountUsage[], now: number): void {
    for (const row of signInsExpiringSoon(usages, now)) {
      const key = `signin:${row.id}`
      if (now - (noticeAt.get(key) ?? 0) < SIGN_IN_NOTICE_MS) continue
      noticeAt.set(key, now)
      const when = signInLeft(row.signInExpiresAt!, now)
      orca.log(`sign-in of ${row.team} lapses ${when}`)
      void notify(
        tr(`${displayTeam(row.team)} needs a new login ${when}`, `${displayTeam(row.team)} 的登录将在${when}到期`),
        tr(
          'Claude sign-ins last about 30 days. Log in again before then: orca account add --agent claude (then remove the old entry).',
          'Claude 登录大约 30 天到期。到期前重新登录一次：orca account add --agent claude（再删掉旧的那条）。'
        )
      )
    }
  }

  /** An account whose token lapsed and that Claude Code has not renewed shows no quota. After
   *  half an hour of that, say so: one notification for all such accounts, again after six hours
   *  if it lasts. (A sign-in that lapsed for good is `auth`, and warnSignIns covers it.) */
  function warnUnrenewed(read: AccountUsage[], accounts: { id: string; team: string }[], now: number): void {
    const due = watchUnrenewed(
      unrenewed,
      read.map((u) => ({ id: u.id, unrenewed: u.errorKind === 'expired' })),
      accounts.map((a) => a.id),
      now
    )
    if (due.length === 0) return
    const teams = accounts.filter((a) => due.includes(a.id)).map((a) => a.team)
    const names = teams.map(displayTeam).join(tr(', ', '、'))
    const problem = lastProblem(renewals, teams)
    const why = problem?.reason ?? null
    const many = teams.length > 1
    if (problem?.network) {
      // Nothing is wrong with the renewal: Anthropic's API cannot be reached from here.
      orca.log(`quota unreadable for 30 min, network not ready: ${teams.join(', ')} (${why})`)
      void notify(
        tr(`No quota for ${names}: network problem`, `${names} 读不到额度：网络问题`),
        tr(
          `Anthropic's API has not been reachable from this network for over 30 minutes, so ${many ? 'these sign-ins' : 'this sign-in'} could not be renewed (${why}). ` +
            'Check the network, VPN or proxy. The plugin keeps retrying and renews by itself once the network is back.',
          `这台电脑已经超过 30 分钟连不上 Anthropic 的接口，所以${many ? '这些账号' : '这个账号'}的登录没法续期（${why}）。` +
            '请检查网络、VPN 或代理。插件会继续重试，网络恢复后会自己续上。'
        )
      )
      return
    }
    orca.log(`quota unreadable for 30 min, sign-in not renewed: ${teams.join(', ')}${why ? ` (${why})` : ''}`)
    void notify(
      tr(`No quota for ${names}: sign-in not renewed`, `${names} 读不到额度：登录没续上`),
      tr(
        `Claude Code has not renewed ${many ? 'these sign-ins' : 'this sign-in'} for over 30 minutes${why ? ` (${why})` : ''}. ` +
          'Start Claude once on the account to renew it, and check that the claude command is installed and up to date. The plugin keeps retrying.',
        `Claude Code 已经超过 30 分钟没能续上${many ? '这些账号' : '这个账号'}的登录${why ? `（${why}）` : ''}。` +
          '用这个账号开一次 Claude 就能续上；另外检查本机的 claude 命令是否已安装、是否是最新版。插件会继续重试。'
      )
    )
  }

  /** Auto-switch is off but the current account ran out: say what to do instead, once a while. */
  function suggestOff(usages: AccountUsage[], currentId: string | null, reason: string, to: string | null): void {
    const key = `off:${currentId}`
    if (Date.now() - (noticeAt.get(key) ?? 0) < LIMIT_NOTICE_MS) return
    noticeAt.set(key, Date.now())
    const from = displayTeam(usages.find((u) => u.id === currentId)?.team ?? tr('The current account', '当前账号'))
    orca.log(`auto-switch is off: ${from} ${reason}, suggesting ${to ?? 'nothing'}`)
    void notify(
      tr(`${from} is out of quota`, `${from} 额度快用完了`),
      to
        ? tr(
            `${reason}. Auto-switch is off, so nothing changed. Suggestion: set ${displayTeam(to)} as the default in the Claude quota panel.`,
            `${reason}。自动切换已关闭，所以没有切换。建议：在「Claude 额度」面板里把 ${displayTeam(to)} 设为默认。`
          )
        : tr(`${reason}. Every other account is over its limit too.`, `${reason}。其余账号也都超过了候选上限。`)
    )
  }

  /** The rules part of the settings, as the snapshot carries it to the panel. */
  function snapshotRules(rules: Rules): Rules {
    return {
      fiveHourSkip: rules.fiveHourSkip,
      sevenDaySkip: rules.sevenDaySkip,
      switchMarginPercent: rules.switchMarginPercent,
      leaveFiveHour: rules.leaveFiveHour,
      leaveSevenDay: rules.leaveSevenDay,
      mode: modeOf(rules)
    }
  }

  /** A failed read keeps the account's last good numbers for a while, marked stale. */
  function carryOver(usage: AccountUsage, now: number): AccountUsage {
    if (!usage.error) return { ...usage, fetchedAt: now }
    const previous = snapshot.rows.find((row) => row.id === usage.id)
    if (!previous || previous.error || !previous.fetchedAt || now - previous.fetchedAt > STALE_MS) {
      return usage
    }
    const numbers = numbersOf(previous)
    const signIn = usage.signInExpiresAt === undefined ? {} : { signInExpiresAt: usage.signInExpiresAt }
    return { ...numbers, ...signIn, stale: usage.error }
  }

  /** Re-words what the worker wrote (skip reasons, status bar) after a language or pref change. */
  async function reword(): Promise<Snapshot> {
    const rules = await settings()
    return await publish({ ...snapshot, rows: rerank(snapshot.rows, snapshot.currentId, rules), rules: snapshotRules(rules) })
  }

  /** The rows ranked again by the rules that apply with `currentId` as the default. */
  function rerank(rows: Snapshot['rows'], currentId: string | null, rules: Rules): Snapshot['rows'] {
    return rankAccounts(rows.map(numbersOf), offSet(), currentId, rules, Date.now())
  }

  /** The switch mode on the settings page: stored, then everyone is read again so the new stages
   *  (and a failover the new mode calls for) run on fresh numbers. */
  async function setMode(next: Mode): Promise<Snapshot> {
    mode = next
    await orca.storage.set(MODE_KEY, next)
    orca.log(`switch mode: ${next} (${MODES[next].join(' -> ')})`)
    await reword()
    return await refresh()
  }

  /** The master switch, kept in the `autoSwitch` setting so Settings shows it too. */
  async function setAutoSwitch(on: boolean): Promise<Snapshot> {
    await orca.settings.set('autoSwitch', on)
    orca.log(`auto-switch ${on ? 'on' : 'off'}`)
    const next = await publish({ ...snapshot, autoSwitch: on })
    // Turned on while the default is a disabled account: leave it now, not at the next timed refresh.
    return on && next.currentId !== null && offSet().has(next.currentId) ? await refresh() : next
  }

  /** Got it on the welcome card: never show it again; auto-switch (if on) starts working now. */
  async function dismissWelcome(): Promise<Snapshot> {
    const first = welcome === 'pending'
    welcome = 'done'
    await orca.storage.set(WELCOME_KEY, welcome)
    orca.log(`welcome dismissed${first ? '; automatic switching may act from now on' : ''}`)
    const next = await publish(snapshot)
    // A first dismissal lets the rules run at once rather than at the next timed refresh.
    return first && (await settings()).autoSwitch && next.rows.length > 1 ? await refresh() : next
  }

  /** "Show the welcome again" in Settings: the card returns, without holding auto-switch. */
  async function showWelcome(): Promise<Snapshot> {
    if (welcome === 'done') welcome = 'again'
    await orca.storage.set(WELCOME_KEY, welcome)
    return await publish(snapshot)
  }

  async function select(id: string): Promise<Snapshot> {
    await loaded
    await knowDisabled()
    // The account's team has to be known before it is switched to (mayUse).
    if (!listedNow.has(id)) await knowHomes()
    const team = snapshot.rows.find((row) => row.id === id)?.team ?? id
    // "Set as default" and "Switch now" are refused for a disabled account, as every switch is.
    // Why, as it is at the switch: nothing waits between the two.
    const why = refusalOf(id)
    if (!(await switchDefault(id, `Set as default on ${team}`))) {
      const name = displayTeam(team)
      throw new Error(
        why === 'unknown'
          ? tr('The list of disabled accounts could not be read, so nothing switches yet. Try again in a moment.', '读不到禁用名单，暂时不换号，稍后再试。')
          : why === 'unlisted'
            ? tr(`Orca does not list ${name} right now, so it was not made the default. Refresh, then try again.`, `Orca 现在没有列出 ${name}，所以没有设为默认。刷新后再试。`)
            : why === 'held'
              ? tr(`${name} was just added and Orca has no team for it yet, so it was not made the default. Refresh in a few minutes, then try again.`, `${name} 刚加进来，Orca 还没给出它的团队，所以没有设为默认。过几分钟刷新后再试。`)
              : tr(`${name} is disabled. Enable it in the panel first.`, `${name} 已禁用，先在面板里启用，才能设为默认。`)
      )
    }
    const from = current()?.team ?? tr('system sign-in', '系统账号')
    if (id !== snapshot.currentId) recordSwitch({ at: Date.now(), from, to: team, reason: tr('Set as default', '手动设为默认'), kind: 'manual' })
    else orca.log(`manual select: ${team} (already the default)`)
    // Whether Fable counts can depend on the default (it may still run Fable), so rank again.
    return await publish({
      ...snapshot,
      rows: rerank(snapshot.rows, id, await settings()),
      currentId: id,
      currentIsSystem: false,
      lastDecision: tr(`Set ${displayTeam(team)} by hand`, `已手动切到 ${displayTeam(team)}`),
      waiting: null
    })
  }

  /** Disable or Enable on an account's tile. Disabled: the plugin never makes it the default and
   *  never moves a session onto it; its usage is still read and its sign-in still renewed. Counts
   *  from this call on (the list in memory is what every switch asks, changed before the write to
   *  storage; a write that fails undoes it and says so). Then, with the numbers the panel shows: a
   *  default that is now disabled is left at once for the best enabled account, and a switch that
   *  waited for a now disabled account is dropped. */
  async function setDisabled(id: string, off: boolean): Promise<Snapshot> {
    await knowDisabled()
    if (disabled === null) {
      throw new Error(
        disabledProblem === 'corrupt'
          ? tr('The stored list of disabled accounts cannot be read. Start it over with the button above the accounts first.', '存下来的禁用名单读不出来，先点账号上方的按钮重建名单。')
          : tr('The list of disabled accounts could not be read. Try again in a moment.', '读不到禁用名单，稍后再试。')
      )
    }
    const was = marks!
    const wasOff = disabled
    if (wasOff.has(id) === off) return snapshot
    const ids = snapshot.rows.map((row) => row.id)
    if (off) {
      const why = cannotDisable(id, ids, wasOff, teamOf)
      if (why) throw new Error(why)
    }
    // For the whole team: every account of it, under whichever Orca id.
    const next = toggleMarks(was, id, off, teamOf)
    marks = next
    remark()
    const stored = marksToStore(next)
    try {
      // The ids first: if the second write fails, the team is still disabled either way.
      await orca.storage.set(DISABLED_KEY, stored.ids)
      await orca.storage.set(DISABLED_TEAMS_KEY, stored.teams)
    } catch (error) {
      if (marks === next) {
        marks = was
        remark()
      }
      throw new Error(tr(`Could not save it, so nothing changed (${errorText(error)})`, `没存上，所以没有改（${errorText(error)}）`))
    }
    const team = snapshot.rows.find((row) => row.id === id)?.team ?? id
    const mates = ids.filter((other) => other !== id && wasOff.has(other) !== (disabled ?? wasOff).has(other)).length
    orca.log(`account ${off ? 'disabled' : 'enabled'}: ${team} (${id})${mates ? ` and ${mates} more of the same team` : ''}; disabled now: ${offNames()}`)
    return await applyDisabled(off && id === snapshot.currentId)
  }

  /** What is stored is not a list (the panel says so): the person starts it over with every
   *  account enabled, and switching goes on. */
  async function resetDisabled(): Promise<Snapshot> {
    await knowDisabled()
    if (marks !== null || disabledProblem !== 'corrupt') return await publish(snapshot)
    await orca.storage.set(DISABLED_KEY, [])
    await orca.storage.set(DISABLED_TEAMS_KEY, {})
    marks = { ids: new Set(), teams: new Map() }
    remark()
    disabledProblem = null
    disabledLogged = ''
    orca.log('disabled accounts: the list was started over by the person, every account enabled')
    return await applyDisabled()
  }

  /** The list of disabled accounts changed: with the numbers at hand (nothing is read), leaves a
   *  default that is disabled now (`asked`: the person just pressed Disable on the default, so it
   *  is left with the master switch off too; otherwise only when the plugin may act on its own), drops a switch that waited for a disabled account, and ranks the
   *  accounts again. After a refresh under way, which may have decided by the list as it was. */
  async function applyDisabled(asked = false): Promise<Snapshot> {
    if (inFlight) await inFlight.catch(() => undefined)
    const rules = await settings()
    const now = Date.now()
    const off = offSet()
    const usages = snapshot.rows.map(numbersOf)
    let { currentId, currentIsSystem, lastDecision } = snapshot
    let lastFailover = snapshot.lastFailover ?? null
    const mayAct = asked || (rules.autoSwitch && welcome !== 'pending')
    if (mayAct && disabled !== null && currentId !== null && off.has(currentId) && enabledOf(usages, off).length > 0) {
      const left = await leaveDefault(usages, currentId, currentIsSystem, rules, now, false)
      lastDecision = left.decision
      if (left.failover) {
        lastFailover = left.failover
        currentId = left.id
        currentIsSystem = false
      }
    }
    const waiting = snapshot.waiting && offSet().has(snapshot.waiting.toId) ? null : (snapshot.waiting ?? null)
    const next = await publish({ ...snapshot, rows: rankAccounts(usages, offSet(), currentId, rules, now), currentId, currentIsSystem, lastDecision, lastFailover, waiting })
    await schedule().catch((error) => orca.log(`schedule failed: ${errorText(error)}`))
    return next
  }

  /** Arms the next refresh: in a minute (current account only) while the current account is near
   *  its 5h (or Fable) leave threshold, else after the normal interval (every account). */
  async function schedule(): Promise<void> {
    const rules = await settings()
    if (mine !== generation) return
    if (timer) clearTimeout(timer)
    // An interval of 0 is manual only: no timed full refresh, but fast polling near the limit stays.
    const base = rules.refreshMinutes > 0 ? rules.refreshMinutes * 60_000 : Number.POSITIVE_INFINITY
    // While no account can run Fable on plan quota, the Fable threshold is no reason to hurry.
    const active = liveRules(rules)
    // A disabled default is not watched for its own limit: it waits to be left, and every account
    // is read again soon to see whether an enabled one has room by now.
    const held = snapshot.currentId !== null && offSet().has(snapshot.currentId) && rules.autoSwitch && welcome !== 'pending'
    const next = held ? { delayMs: Math.min(base, HELD_CHECK_MS), fast: false } : nextPoll(current(), base, fastMs, active)
    fastMs = next.fast ? next.delayMs : null
    if ((snapshot.fastPolling ?? false) !== next.fast) {
      snapshot = { ...snapshot, fastPolling: next.fast }
      const row = current()
      const near = row ? nearLeave(row, active) : null
      orca.log(
        next.fast
          ? near === 'Fable'
            ? `current account Fable >= ${fableFastPollFrom(rules)}%, checking every minute`
            : `current account 5h >= ${fastPollFrom(rules)}%, checking every minute`
          : 'back to the normal interval'
      )
      orca.panels.post('usage.changed', snapshot)
    }
    timer = Number.isFinite(next.delayMs) ? setTimeout(() => quietly('timed refresh', refresh({ currentOnly: next.fast })), next.delayMs) : null
    stopTimer = () => timer && clearTimeout(timer)
  }

  async function notify(title: string, body: string): Promise<void> {
    try {
      await orca.host.call('notifications.show', { title, body })
    } catch (error) {
      orca.log(`notification failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** A notification about a used-up account that the person has to act on, at most one per
   *  `episode` (limitEpisode: the account and the window it used up). Everything else about that
   *  limit (each stop, move or wait) is in the log and the panel. True when this call sent it. */
  async function needsYou(episode: string, notice: { title: string; body: string }, what: string): Promise<boolean> {
    const key = `limit:${episode}`
    if (noticeAt.has(key)) {
      orca.log(`no notification, one already went out for this limit: ${what}`)
      return false
    }
    noticeAt.set(key, Date.now())
    orca.log(`notification: ${what}`)
    await notify(notice.title, notice.body)
    return true
  }

  /** Orca's entry for the session in its workspace; undefined when not listed or not asked. */
  async function listedEntry(payload: { workspaceId: string | null; terminalId?: string; sessionId?: string }) {
    if (!payload.workspaceId) return undefined
    try {
      const { agents } = await orca.host.call('agents.list', { workspaceId: payload.workspaceId })
      return agents.find((a) => (payload.terminalId && a.terminalId === payload.terminalId) || (!!payload.sessionId && a.sessionId === payload.sessionId))
    } catch {
      return undefined
    }
  }

  /** The session's name (sessionName): its own title (a terminal's, as its status gave it), Orca's
   *  listing of it (a terminal's title, a worker's task), a bot chat's title (`orca bot chats`), or
   *  its workspace's folder. A name kept as the fallback (a session waiting since 1.3.25 or before)
   *  is looked up again. `listed`: its listing when already asked for (null: not listed). */
  async function nameOf(subject: NameSubject, listed?: ListedName | null): Promise<string> {
    const own = subject.title?.trim()
    if (own && !isFallbackName(own)) return sessionName(own, undefined, subject.workspaceId)
    const entry = listed === undefined ? await listedEntry(subject) : (listed ?? undefined)
    if (entry?.title?.trim() || entry?.task?.title?.trim()) return sessionName(undefined, entry, subject.workspaceId)
    // Orca lists a chat with no title of its own; only a bot's chats have one the CLI gives.
    const orcaId = subject.terminalId ? null : (subject.orcaSessionId ?? orcaSessionOf(subject.paneKey ?? ''))
    const chat = orcaId ? await botChatOf(orcaId) : null
    const name = chat ? botChatName(chat) : null
    return sessionName(name ?? own, entry, subject.workspaceId)
  }

  /** The bot chat with Orca session id `orcaSessionId`; null when no bot has it (any chat that is
   *  not a bot's), the chats could not be read, or not within BOT_CHATS_WAIT_MS. Read with `orca bot
   *  chats`, at most once every BOT_CHATS_MS: names are asked for in bursts (several sessions stop
   *  at one limit). */
  async function botChatOf(orcaSessionId: string): Promise<BotChat | null> {
    const source = backend()
    if (!source.botChats) return null
    if (!botChats || Date.now() - botChats.at >= BOT_CHATS_MS) {
      botChatsReading ??= {
        since: Date.now(),
        done: (async () => {
          try {
            const list = await source.botChats!()
            botChats = { at: Date.now(), byId: new Map(list.map((chat) => [chat.id, chat])) }
          } catch (error) {
            // Not asked again until BOT_CHATS_MS have passed; those sessions keep the fallback name.
            botChats = { at: Date.now(), byId: new Map() }
            orca.log(`bot chat titles: cannot read them (${error instanceof Error ? error.message : String(error)})`)
          } finally {
            botChatsReading = null
          }
        })()
      }
      const left = BOT_CHATS_WAIT_MS - (Date.now() - botChatsReading.since)
      if (left > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, left)
        })
        await Promise.race([botChatsReading.done, late])
        clearTimeout(timer)
      }
    }
    return botChats?.byId.get(orcaSessionId.toLowerCase()) ?? null
  }

  async function terminalLimited(terminalId: string): Promise<boolean> {
    try {
      const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: 60 })
      return looksLimited(lines)
    } catch {
      return false
    }
  }

  /** Orca's listing of the session: whether it runs Claude (one Orca does not list counts as
   *  Claude) and whether it is a worker running a dispatched task, which keeps its Claude process
   *  (and account) until the task ends. */
  async function listedAgent(payload: { workspaceId: string | null; terminalId?: string; sessionId?: string }): Promise<{ claude: boolean; worker: boolean }> {
    if (!payload.workspaceId) return { claude: true, worker: false }
    try {
      const { agents } = await orca.host.call('agents.list', { workspaceId: payload.workspaceId })
      const agent = agents.find(
        (a) => (payload.terminalId && a.terminalId === payload.terminalId) || (payload.sessionId && a.sessionId === payload.sessionId)
      )
      return { claude: !agent || agent.agent === 'claude', worker: !!agent?.task }
    } catch {
      // The workspace may be gone; fall through to the usage check.
      return { claude: true, worker: false }
    }
  }

  function snapshotStale(): boolean {
    return !snapshot.refreshedAt || Date.now() - snapshot.refreshedAt > LIMIT_CHECK_MS
  }

  /** Reads account `id` again before a stop on an error is decided, when its numbers may lag
   *  behind the limit: it reads near full for a session on `model` (stuck.ts nearFull), and it was
   *  not read in the last FRESH_MS. Sessions stopping together share one read. */
  async function freshen(id: string, model: string | null): Promise<void> {
    for (let i = 0; i < 3; i++) {
      const row = snapshot.rows.find((r) => r.id === id)
      if (!row || !nearFull(numbersOf(row), model)) return
      const now = Date.now()
      if (now - Math.max(row.fetchedAt ?? 0, freshenedAt.get(id) ?? 0) < FRESH_MS) return
      if (inFlight) {
        // A refresh under way may read it; look again once it is done.
        await inFlight.catch(() => undefined)
        continue
      }
      freshenedAt.set(id, now)
      orca.log(`read again: ${row.team} reads ${pct(row.fiveHour)} 5h, ${pct(row.sevenDay)} 7d, near full, before a stop on it is decided`)
      await refresh({ accountId: id, autoSelect: false }).catch(() => undefined)
      return
    }
  }

  /** The out-of-quota notice for one session that needs the person: `out` is the full account
   *  (null when only the terminal shows the limit). One report per session within LIMIT_NOTICE_MS
   *  (checked and marked with no wait in between, so two reports of one stop count once: null for
   *  the second), and one notification per limit (needsYou): 'merged' when one already went out. */
  async function sendLimitNotice(
    rules: Settings,
    input: { key: string; title: string; out: AccountUsage | null; worker: boolean; continueOn: boolean; note?: string }
  ): Promise<'sent' | 'merged' | null> {
    if (Date.now() - (noticeAt.get(input.key) ?? 0) < LIMIT_NOTICE_MS) return null
    noticeAt.set(input.key, Date.now())
    const { out } = input
    // A session that stopped on a disabled account (open since before it was disabled) needs the
    // person like any other: the notice is about the session, not about the account being full.
    const team = out ? displayTeam(out.team) : null
    const active = liveRules(rules)
    // Where to go on: the default if it has room (the plugin may just have moved it), else the
    // freest. Never a disabled account.
    const now = current()
    const moved = now && !now.disabled && !now.error && (now.fiveHour ?? 0) < 99 && !exhaustedReason(now, active) ? now.team : null
    const best = moved ? null : pickBest(liveRows(), active, Date.now(), snapshot.currentId)
    const what = `${team ? `${team} 5h ${pct(out?.fiveHour)}` : 'terminal shows the limit'}${moved ? `, default ${moved}` : ''}${input.note ? ` (${input.note})` : ''}`
    const sent = await needsYou(
      limitEpisode(out ?? (now ? numbersOf(now) : null), Date.now()),
      {
        title: team ? tr(`Claude quota full: ${team}`, `Claude 额度满了：${team}`) : tr('Claude hit a usage limit', 'Claude 到了额度上限'),
        body:
          limitNotice({
            title: input.title,
            out,
            moved,
            freest: best?.team ?? null,
            worker: input.worker,
            continueOn: input.continueOn
          }) + noticeTail()
      },
      `limit notice: ${what}`
    )
    if (sent) orca.log(`limit notice: ${what}`)
    return sent ? 'sent' : 'merged'
  }

  /** An agent stopped for a person: if the account is out of 5-hour quota, say what happens next. */
  async function onAgentWaiting(payload: {
    workspaceId: string | null
    terminalId?: string
    sessionId?: string
    state: string
    paneKey: string
    title?: string
  }): Promise<void> {
    if (payload.state !== 'blocked' && payload.state !== 'waiting') return
    const rules = await settings()
    if (!rules.notifyOnLimit) return
    const who = await listedAgent(payload)
    if (!who.claude) return
    const before = current()
    if (snapshotStale()) await refresh({ autoSelect: false })
    // The default when the session stopped: a failover in that refresh may have moved it since.
    const row = (before && snapshot.rows.find((r) => r.id === before.id)) || current()
    const full = (row?.fiveHour ?? 0) >= 99
    const shown = payload.terminalId ? await terminalLimited(payload.terminalId) : false
    if (!full && !shown) return
    // A chat or worker waiting for the person uses the new default with its next message: only
    // when the default has no room either (nothing to switch to) is there more to say. Claude in a
    // terminal keeps its account until restarted.
    const fresh = current()
    const roomy = !!fresh && !fresh.disabled && !fresh.error && (fresh.fiveHour ?? 0) < 99 && !exhaustedReason(fresh, liveRules(rules))
    const title = await nameOf(payload)
    if (!shown && roomy) {
      orca.log(`limit: ${title} waits for you on a used-up account; the default ${fresh!.team} has room, no notification`)
      return
    }
    await sendLimitNotice(rules, {
      key: payload.sessionId ?? payload.paneKey,
      title,
      out: full && row ? numbersOf(row) : null,
      worker: who.worker,
      continueOn
    })
  }

  /** A Claude session's turn ended on an error (Orca: main agent done, outcome failure). That is how
   *  a chat, a worker and Claude in a terminal (its StopFailure hook) stop at a usage limit, and
   *  none of them waits for a person, so onAgentWaiting never sees it. With "Continue stuck
   *  sessions" on, a chat goes to that first; when it takes the chat in hand, its own notice is
   *  the only one. Otherwise the out-of-quota notice, if the stop was the limit. What both made of
   *  the stop is kept as one decision. */
  async function onStopped(payload: StopPayload, again = false): Promise<void> {
    const chat = !!payload.sessionId && !payload.terminalId
    const lead = payload.mainAgent?.state ?? payload.state
    const outcome = payload.mainAgent?.outcome ?? null
    if (lead !== 'done' || outcome !== 'failure') {
      // A new turn, one that ended well, or a question: it may have gone on. Its process decides.
      if (chat) await roomReport(payload, lead, outcome)
      if (chat) await onWentOn(payload.sessionId!, outcome)
      return
    }
    // The switch is read from storage at startup.
    await loaded
    const trigger: DecisionTrigger = again ? 'quota-check' : 'stopped'
    // It stopped before while its account read near full: the account its process ran on then.
    const pending = chat ? roomChecks.get(payload.sessionId!) : undefined
    if (pending && !again) {
      pending.stop = payload
      pending.latest = 'stop'
      pending.state = payload.state
    }
    const hint = pending ? { id: pending.id, byProcess: pending.byProcess } : null
    let part: DecisionPart | null = null
    let near: NearFull | null = null
    if (chat && continueOn) {
      const taken = await continueStopped(payload, lead, outcome, again ? 'its account was read again' : 'it stopped', hint?.byProcess ? hint.id : null)
      part = taken.part
      near = taken.near ?? null
      if (taken.handled) {
        settleRoom(payload.sessionId!)
        if (part) await recordDecision(payload, trigger, part)
        return
      }
    }
    const notice = await onLimitStop(payload, part?.reason, hint)
    near ??= notice?.near ?? null
    if (part && notice) {
      part = {
        ...part,
        account: part.account ?? accountAt(notice.account),
        defaultAccount: part.defaultAccount ?? accountAt(notice.before),
        notice: notice.notice,
        ...(notice.notice !== 'sent' ? { noticeWhy: notice.why } : {})
      }
    } else if (notice) {
      part = {
        result: notice.notice === 'not-limit' ? 'not-limit' : 'notice',
        ...(notice.notice !== 'not-limit' ? { notice: notice.notice } : {}),
        ...(notice.notice === 'merged' || notice.notice === 'none' ? { noticeWhy: notice.why } : {}),
        detail: notice.why,
        account: accountAt(notice.account),
        defaultAccount: accountAt(notice.before)
      }
    }
    if (chat) {
      if (near && (!notice || notice.notice === 'not-limit')) part = await nearStop(payload, near, part, again)
      else settleRoom(payload.sessionId!)
    }
    if (part) await recordDecision(payload, trigger, part)
  }

  /** The stop of a waiting session as Orca reported it, for a look at it again (RoomCheck). */
  function stopOf(session: StoppedSession): StopPayload {
    return {
      workspaceId: session.workspaceId,
      sessionId: session.sessionId,
      paneKey: session.orcaSessionId ? `structured-agent-session-${session.orcaSessionId}:waiting` : '',
      title: session.title,
      state: session.state,
      mainAgent: { state: session.lead, ...(session.outcome ? { outcome: session.outcome } : {}) }
    }
  }

  /** The stop of a session is decided: no more looks at it with its account read again. */
  function settleRoom(sessionId: string): void {
    if (roomChecks.delete(sessionId)) armRoomCheck()
  }

  /** A stop on an error while its account reads near full, not used up (`near`), by numbers read
   *  just now: the usage endpoint lags behind the limit, so this may well be the limit. The session
   *  is looked at again in ROOM_CHECK_MS, that account read again first (runRoomChecks), at most
   *  ROOM_CHECKS times; after the last it was not the limit. What to keep as its decision: that it
   *  waits (when it first stopped, and repeats of that stop), the last look, or nothing (a look that
   *  changed nothing). */
  async function nearStop(payload: StopPayload, near: NearFull, part: DecisionPart | null, again: boolean): Promise<DecisionPart | null> {
    const sessionId = payload.sessionId!
    const was = roomChecks.get(sessionId)
    const row = snapshot.rows.find((r) => r.id === near.id)
    const team = row?.team ?? near.id
    const title = await nameOf(payload)
    const used = row ? `${pct(row.fiveHour)} 5h, ${pct(row.sevenDay)} 7d` : 'no numbers'
    const now = Date.now()
    if (was && was.checks >= ROOM_CHECKS) {
      settleRoom(sessionId)
      const minutes = Math.round((now - was.since) / 60_000)
      const after = `read again ${was.checks} times over ${minutes} min, ${team} still reads ${used}, not used up: not the limit`
      orca.log(`quota: ${title}: ${after}`)
      if (part?.result === 'skipped' && part.reason === 'near-full') return { ...part, reason: 'has-room', detail: after }
      return part ? { ...part, detail: `${part.detail}; ${after}` } : null
    }
    const entry: RoomCheck = {
      // Once its process was seen on the account, that stays known when it is gone later.
      id: was?.byProcess && !near.byProcess ? was.id : near.id,
      byProcess: near.byProcess || !!was?.byProcess,
      model: near.model ?? was?.model ?? null,
      stop: payload,
      since: was?.since ?? now,
      checks: was?.checks ?? 0,
      dueAt: was && !again ? was.dueAt : now + ROOM_CHECK_MS,
      latest: 'stop',
      state: payload.state
    }
    roomChecks.set(sessionId, entry)
    armRoomCheck()
    const detail = `${team} reads ${used}, near full but not used up, and its numbers may lag behind the limit; read again in ${Math.round(ROOM_CHECK_MS / 1000)} s (${entry.checks} of ${ROOM_CHECKS} looks so far)`
    orca.log(`quota: ${title}: ${detail}`)
    if (again) return null
    return {
      result: 'skipped',
      reason: 'near-full',
      detail,
      account: part?.account ?? accountAt(row, near.model),
      defaultAccount: part?.defaultAccount ?? (snapshot.currentIsSystem ? null : accountAt(current(), near.model)),
      ...(near.model ? { model: near.model } : {})
    }
  }

  /** Orca reported something other than a stop on an error for a session whose stop is to be
   *  looked at again (RoomCheck). A turn at work is noted (nothing is done to a running turn; its
   *  end is a report of its own). A turn that ended without an error at once after it began is
   *  what a subagent's report starts on a used-up account, so the stop still stands. A turn that
   *  ran and ended well, a question for a person, or a turn someone stopped: it went on, and is no
   *  longer looked at. */
  async function roomReport(payload: StopPayload, lead: AgentState, outcome: string | null): Promise<void> {
    const sessionId = payload.sessionId!
    const entry = roomChecks.get(sessionId)
    if (!entry) return
    entry.state = payload.state
    const at = payload.mainAgent?.stateStartedAt ?? payload.receivedAt ?? Date.now()
    if (lead === 'working') {
      if (entry.latest !== 'working') {
        entry.latest = 'working'
        entry.workingAt = at
      }
      return
    }
    let why: string
    if (lead === 'blocked' || lead === 'waiting') why = `it asks for a person (${lead})`
    else if (stoppedOutcome(outcome)) why = `a turn of it was stopped (${outcome})`
    else {
      // Ended at once (or with no turn seen to begin): Claude never reached the model.
      if (entry.latest !== 'working' || entry.workingAt === undefined || at - entry.workingAt < INSTANT_TURN_MS) {
        entry.latest = 'ended'
        return
      }
      why = `a turn of it ran ${Math.round((at - entry.workingAt) / 1000)} s and ended without an error`
    }
    settleRoom(sessionId)
    const title = await nameOf(payload)
    orca.log(`quota: ${title} went on (${why}); its account is no longer read again for it`)
    const row = snapshot.rows.find((r) => r.id === entry.id)
    await recordDecision(payload, 'went-on', {
      result: 'dropped',
      reason: stoppedOutcome(outcome) ? 'cancelled' : 'continued',
      detail: `${why}, while it waited for its account to be read again`,
      account: accountAt(row, entry.model),
      defaultAccount: snapshot.currentIsSystem ? null : accountAt(current(), entry.model),
      ...(entry.model ? { model: entry.model } : {})
    })
  }

  /** Arms the next look at the sessions whose account is to be read again, for when the first of
   *  them is due; cancels it once none is left. */
  function armRoomCheck(): void {
    if (mine !== generation || roomChecks.size === 0) {
      roomTimer?.()
      roomTimer = null
      roomTimerAt = null
      return
    }
    const due = Math.min(...[...roomChecks.values()].map((e) => e.dueAt))
    if (roomTimer && roomTimerAt !== null && roomTimerAt <= due) return
    roomTimer?.()
    roomTimerAt = due
    roomTimer = stuckIo().later(Math.max(1_000, due - Date.now()), () => {
      roomTimer = null
      roomTimerAt = null
      if (mine !== generation) return
      void runRoomChecks()
        .catch((error) => orca.log(`quota: looking again failed (${error instanceof Error ? error.message : String(error)})`))
        .finally(armRoomCheck)
    })
  }
  stopRoomChecks = () => {
    roomTimer?.()
    roomTimer = null
    roomTimerAt = null
  }

  /** Looks again at each session that is due (RoomCheck): its stop is decided anew, as when it
   *  was first reported, with its account read again first. While a turn of it is at work nothing
   *  is decided; that look still counts. */
  async function runRoomChecks(): Promise<void> {
    if (roomChecking) return
    roomChecking = true
    try {
      for (const [sessionId, entry] of [...roomChecks]) {
        // Due within a few seconds counts as due: one timer serves sessions that stopped together.
        if (roomChecks.get(sessionId) !== entry || entry.dueAt > Date.now() + 5_000) continue
        entry.checks++
        entry.dueAt = Date.now() + ROOM_CHECK_MS
        if (entry.latest === 'working') {
          const title = await nameOf(entry.stop)
          if (entry.checks < ROOM_CHECKS) {
            orca.log(`quota: ${title}: a turn of it is at work; looked again later`)
            continue
          }
          settleRoom(sessionId)
          orca.log(`quota: ${title}: a turn of it has been at work since; its account is no longer read again for it`)
          await recordDecision(entry.stop, 'quota-check', {
            result: 'dropped',
            reason: 'continued',
            detail: `a turn of it has been at work since it stopped; ${entry.checks} looks, no longer read again`,
            account: accountAt(snapshot.rows.find((r) => r.id === entry.id), entry.model),
            defaultAccount: snapshot.currentIsSystem ? null : accountAt(current(), entry.model),
            ...(entry.model ? { model: entry.model } : {})
          })
          continue
        }
        await onStopped({ ...entry.stop, state: entry.state }, true)
      }
    } finally {
      roomChecking = false
    }
  }

  /** "Continue stuck sessions": a chat whose turn ended on an error, stuck at its account's limit
   *  while the default has room, is moved there (stuck.ts). `handled` when that took the chat in
   *  hand (moved it, tried to, or left it for a background command, each with its own notice);
   *  `part`: what it decided, if anything. */
  async function continueStopped(
    payload: { workspaceId: string | null; sessionId?: string; paneKey: string; title?: string; state: AgentState },
    lead: AgentState,
    outcome: string,
    trigger: string,
    ranOn: string | null
  ): Promise<Considered> {
    if (snapshotStale()) await refresh({ autoSelect: false })
    // No account is out of quota or near it (for any model): no session can be stuck at a limit,
    // so no `ps`.
    if (!snapshot.rows.some((row) => outOfQuota(row, 'fable') || nearFull(numbersOf(row), 'fable'))) {
      return {
        handled: false,
        part: {
          result: 'unchecked',
          detail: `no account is used up or near it (5h under ${NEAR_FIVE_HOUR}%, 7d and Fable under 95%, none locked), so its process was not looked up`,
          defaultAccount: snapshot.currentIsSystem ? null : accountAt(current())
        }
      }
    }
    return await consider(
      {
        sessionId: payload.sessionId!,
        orcaSessionId: orcaSessionOf(payload.paneKey),
        workspaceId: payload.workspaceId,
        title: await nameOf(payload),
        lead,
        outcome,
        state: payload.state
      },
      trigger,
      ranOn
    )
  }

  /** The out-of-quota notice for a turn that ended on an error, when that error was the usage
   *  limit (stuck.ts limitStop): a chat or worker by the account its process runs on, Claude in a
   *  terminal by its terminal's text. A network or API error gets no notice. Only a stop the person
   *  has to act on gets one, and only the first for that limit (needsYou): Claude in a terminal
   *  (it keeps its account until restarted), any session while "Continue stuck sessions" is off,
   *  and one the plugin will not move by itself (`skip`: what "Continue stuck sessions" made of it;
   *  a wait for the default to move needs nobody while automatic failover is on). Says what it
   *  made of the stop, or null when it did not look (notice off, already reported, another agent). */
  async function onLimitStop(
    payload: {
      workspaceId: string | null
      terminalId?: string
      sessionId?: string
      paneKey: string
      title?: string
    },
    skip?: string,
    hint?: { id: string; byProcess: boolean } | null
  ): Promise<NoticeOutcome | null> {
    const rules = await settings()
    if (!rules.notifyOnLimit) return null
    const key = payload.sessionId ?? payload.paneKey
    if (Date.now() - (noticeAt.get(key) ?? 0) < LIMIT_NOTICE_MS) return null
    // The default when the session stopped (for a stop looked at again, the one when it first stopped).
    const before = (hint && !hint.byProcess ? snapshot.rows.find((r) => r.id === hint.id) : undefined) ?? current()
    if (snapshotStale()) await refresh({ autoSelect: false })
    // The default when the session stopped: a failover in that refresh may have moved it since.
    let was = (before && snapshot.rows.find((r) => r.id === before.id)) || current()
    let account: AccountUsage | null = null
    let fromProcess = false
    let shown = false
    if (payload.terminalId) shown = await terminalLimited(payload.terminalId)
    else if (payload.sessionId && (hint || snapshot.rows.some((row) => (row.fiveHour ?? 0) >= NEAR_FIVE_HOUR))) {
      // Only when some account is out of 5-hour quota or near it: otherwise no stop is the limit, so no `ps`.
      // Where there is no `ps` (Windows), Claude Code's own list of running sessions says.
      try {
        if (movesStuckSessions(platform())) {
          account = processAccount(await stuckIo().find(payload.sessionId), accountByHome, snapshot.rows.map(numbersOf))
        } else {
          await knowHomes()
          const homes = (await stuckIo().sessionHomes?.(payload.sessionId, [...accountByHome.keys()])) ?? []
          account = accountOfHomes(homes, accountByHome, snapshot.rows.map(numbersOf))
        }
      } catch (error) {
        orca.log(`limit notice: cannot list processes (${error instanceof Error ? error.message : String(error)})`)
      }
      fromProcess = !!account
      // Its process is gone, but it was seen on an account when it first stopped near the limit.
      if (!account && hint?.byProcess) {
        const row = snapshot.rows.find((r) => r.id === hint.id)
        if (row) account = numbersOf(row)
        fromProcess = !!account
      }
    }
    // The account that decides, read again first when its numbers may lag behind the limit.
    const judge = payload.terminalId ? null : (account ?? (was ? numbersOf(was) : null))
    if (judge) {
      await freshen(judge.id, null)
      const row = (id: string) => snapshot.rows.find((r) => r.id === id)
      const fresh = account ? row(account.id) : undefined
      if (fresh) account = numbersOf(fresh)
      if (was) was = row(was.id) ?? was
    }
    const wasRow = was ? numbersOf(was) : null
    const verdict = limitStop({ terminal: !!payload.terminalId, shown, account, before: wasRow })
    const title = await nameOf(payload)
    if (!verdict.limit) {
      orca.log(`limit notice: none for ${title}, its turn ended on an error but not at the limit (${verdict.why})`)
      const near = verdict.near ? { id: verdict.near.id, byProcess: fromProcess && verdict.near.id === account?.id, model: null } : undefined
      return { notice: 'not-limit', why: verdict.why, account, before: snapshot.currentIsSystem ? null : wasRow, ...(near ? { near } : {}) }
    }
    const who = await listedAgent(payload)
    if (!who.claude) return null
    const why = verdict.out ? `${verdict.out.team} is out of 5h quota (${pct(verdict.out.fiveHour)} used)` : 'its terminal shows a usage-limit message'
    const stopBefore = snapshot.currentIsSystem ? null : wasRow
    const selfHeals = !payload.terminalId && continueOn && !!skip && AUTO_WAITS.includes(skip) && rules.autoSwitch && rules.autoFailover
    if (selfHeals) {
      // Logged and kept as a decision, never twice for one stop.
      noticeAt.set(key, Date.now())
      orca.log(`limit: ${title} waits (${skip}); the plugin moves it once the default has room, no notification`)
      return { notice: 'none', why: `${why}; the plugin moves it once the default has room (${skip})`, account: account ?? verdict.out, before: stopBefore }
    }
    // "Continue stuck sessions" already had its say: the 1.3.10 wording, without its promise.
    const sent = await sendLimitNotice(rules, { key, title, out: verdict.out, worker: who.worker, continueOn: false, note: 'turn ended on an error' })
    if (!sent) return null
    if (sent === 'merged') return { notice: 'merged', why: `${why}; a notification about this limit already went out`, account: account ?? verdict.out, before: stopBefore }
    return { notice: 'sent', why, account: account ?? verdict.out, before: stopBefore }
  }

  /** The default moved: look again at the sessions left stuck on another account. */
  async function retryStuck(): Promise<void> {
    if (!continueOn || stuck.size === 0) return
    const now = Date.now()
    for (const [sessionId, session] of [...stuck]) {
      const subject = { sessionId, paneKey: '', orcaSessionId: session.orcaSessionId, workspaceId: session.workspaceId, title: session.title }
      if (now - session.at > STUCK_KEPT_MS) {
        forget(sessionId)
        await recordDecision(subject, 'default-moved', { result: 'dropped', reason: 'expired', detail: 'waited 6 hours for the default to move; no longer looked at' })
        continue
      }
      // Its status now: 'done' once nothing of its turn runs (no turn, background command or subagent).
      let state: AgentState | null = null
      if (session.workspaceId) {
        try {
          const { agents } = await orca.host.call('agents.list', { workspaceId: session.workspaceId })
          state = agents.find((a) => a.sessionId === sessionId)?.state ?? null
        } catch {
          // The workspace may be gone.
        }
      }
      if (state === null) {
        forget(sessionId)
        await recordDecision(subject, 'default-moved', { result: 'dropped', reason: 'gone', detail: 'Orca no longer lists the session' })
        continue
      }
      const { part, near } = await consider({ ...stoppedOf(session), state }, 'the default moved')
      const kept = near ? await nearStop(stopOf(session), near, part, false) : part
      if (kept) await recordDecision(subject, 'default-moved', kept)
    }
  }

  /** Orca reported a session left waiting as going on: a new turn, a turn that ended without an
   *  error, or a question for a person. That is not proof: a subagent's report arriving after the
   *  stop starts a turn that Claude ends at once, without a request, while its account is used up,
   *  and Orca reports it as ended well (stuck.ts wentOnVerdict). So its process is looked at, after
   *  any decision already under way for it: still on the used-up account, it keeps waiting (and is
   *  still checked as before); gone, or on an account with room, it is no longer waited for. Each
   *  is kept as a decision. */
  async function onWentOn(sessionId: string, outcome: string | null): Promise<void> {
    if (!continueOn || !stuck.has(sessionId)) return
    // A turn of it was stopped (cancelled or interrupted) while it waited: someone stopped it, so
    // should its process be gone later, it gets no “Continue” (goneVerdict). Kept with it in storage.
    const was = stuck.get(sessionId)!
    if (stoppedOutcome(outcome) && !was.cancelled) {
      orca.log(`continue: ${was.title}: a turn of it was stopped (${outcome}) while it waited`)
      wait(sessionId, { ...was, cancelled: true })
    }
    if (wentOnQueued.has(sessionId)) return
    wentOnQueued.add(sessionId)
    const run = moving.then(() => {
      wentOnQueued.delete(sessionId)
      return wentOnNow(sessionId)
    })
    moving = run.then(
      () => undefined,
      (error) => {
        wentOnQueued.delete(sessionId)
        orca.log(`continue: ${error instanceof Error ? error.message : String(error)}`)
      }
    )
    await run.catch(() => undefined)
  }

  async function wentOnNow(sessionId: string): Promise<void> {
    const session = stuck.get(sessionId)
    if (!continueOn || !session) return
    const subject = { sessionId, paneKey: '', orcaSessionId: session.orcaSessionId, workspaceId: session.workspaceId, title: session.title }
    await knowHomes()
    // An account list that could not be read leaves every process unmatched: it keeps waiting.
    if (!homesListed) return
    const defaultAccount = snapshot.currentIsSystem ? null : current()
    let procs: ChatProcess[]
    try {
      procs = await stuckIo().find(sessionId)
    } catch (error) {
      // It keeps waiting; the checks look again.
      const message = error instanceof Error ? error.message : String(error)
      orca.log(`continue: ${session.title}: cannot list processes (${message}); still waits`)
      await recordDecision(subject, 'went-on', { result: 'error', detail: `cannot list processes (${message}); still waits`, defaultAccount: accountAt(defaultAccount) })
      return
    }
    // A decision about it may have come in while the process list was read.
    if (stuck.get(sessionId) !== session) return
    const verdict = wentOnVerdict({ procs, accountByHome, rows: snapshot.rows.map(numbersOf), now: Date.now() })
    if (!verdict.keep && verdict.reason === 'no-process') {
      // Gone while it waited: “Continue” once, if Orca only cleared its process away (resumeGone).
      const { part } = await resumeGone(session, 'Orca reported it going on')
      if (part) await recordDecision(subject, 'went-on', part)
      return
    }
    const model = verdict.proc?.model ?? null
    const numbers = { account: accountAt(verdict.from ?? null, model), defaultAccount: accountAt(defaultAccount, model), ...(model ? { model } : {}) }
    if (verdict.keep) {
      orca.log(`continue: ${session.title} still waits (${session.skip}), though Orca reports it going on (${verdict.reason}: ${verdict.detail})`)
      if (verdict.reason === 'still-out') {
        await recordDecision(subject, 'went-on', { result: 'skipped', reason: 'still-out', detail: `${verdict.detail}; still waits (${session.skip})`, ...numbers })
      }
      return
    }
    forget(sessionId)
    orca.log(`continue: ${session.title} no longer waited for (${verdict.reason}: ${verdict.detail})`)
    await recordDecision(subject, 'went-on', { result: 'dropped', reason: verdict.reason, detail: verdict.detail, ...numbers })
  }

  /** Reads which account each Claude home belongs to, when this start has not yet (the `orca
   *  account` CLI only; no usage is read). Without it no process could be matched to its account. */
  async function knowHomes(): Promise<void> {
    if (homesListed) return
    try {
      const list = await backend().listAccounts()
      learnAccounts(list.accounts, true)
      if (homesListed) return
      accountByHome = new Map(list.accounts.map((a) => [a.home, a.id]))
      homeById = new Map(list.accounts.map((a) => [a.id, a.home]))
      homesListed = true
    } catch (error) {
      orca.log(`continue: cannot list accounts (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  /** Leaves the session waiting as `entry`, kept in storage. */
  function wait(sessionId: string, entry: Waiting): void {
    // A name found since (renameWaiting) outlives a copy of the session made before it.
    const was = stuck.get(sessionId)
    if (was && isFallbackName(entry.title) && !isFallbackName(was.title)) entry = { ...entry, title: was.title }
    stuck.set(sessionId, entry)
    saveWaiting()
    armRecheck()
  }

  /** No longer stuck; the background check stops once nothing waits for it. */
  function forget(sessionId: string): void {
    if (stuck.delete(sessionId)) saveWaiting()
    armRecheck()
  }

  /** Sessions kept waiting by 1.3.25 or before may carry the fallback name ("Claude session"), as
   *  a bot chat always did: each gets its name looked up once at start, so the log, the switch
   *  history and the decisions name it from then on. Renamed in place: a check under way on it
   *  still finds the same entry. */
  async function renameWaiting(): Promise<void> {
    let renamed = false
    for (const session of [...stuck.values()]) {
      if (!isFallbackName(session.title)) continue
      const title = await nameOf(session)
      // The entry as it is now: a check may have kept it anew meanwhile.
      const now = stuck.get(session.sessionId)
      if (!now || !isFallbackName(now.title) || isFallbackName(title)) continue
      now.title = title
      renamed = true
    }
    if (renamed) saveWaiting()
  }

  /** Keeps the waiting sessions in storage, one write after another, so the last one wins. */
  function saveWaiting(): void {
    if (mine !== generation) return
    const list = [...stuck.values()].slice(-WAITING_KEPT)
    waitingSaved = waitingSaved
      .then(() => orca.storage.set(WAITING_KEY, list))
      .catch((error) => orca.log(`waiting sessions not saved: ${error instanceof Error ? error.message : String(error)}`))
  }

  /** Arms the check in BACKGROUND_CHECK_MS while a session waits for its background work; cancels
   *  it once none does. */
  function armRecheck(): void {
    const waiting = mine === generation && continueOn && [...stuck.values()].some((s) => s.skip === 'background')
    if (!waiting) {
      recheck?.()
      recheck = null
      return
    }
    if (recheck) return
    recheck = stuckIo().later(BACKGROUND_CHECK_MS, () => {
      recheck = null
      if (mine !== generation) return
      void recheckBackground()
        .catch((error) => orca.log(`continue: background check failed (${error instanceof Error ? error.message : String(error)})`))
        .finally(armRecheck)
    })
  }
  stopRecheck = () => {
    recheck?.()
    recheck = null
  }

  /** The check on sessions left for background work it could not tell apart (stuckVerdict). When
   *  that work ends under a chat whose turn is over, Orca may report nothing (a shell finishing
   *  changes no status), so no stop event comes and the session would sit on its used-up account.
   *  Here each one is looked at again, its processes and the rest of stuckVerdict, every 30 seconds
   *  for as long as it waits: until it is moved, its account has room again, it is gone, or
   *  STUCK_KEPT_MS have passed since it stopped. */
  async function recheckBackground(): Promise<void> {
    if (!continueOn || rechecking) return
    rechecking = true
    try {
      for (const sessionId of [...stuck.keys()]) {
        const session = stuck.get(sessionId)
        if (!session || session.skip !== 'background') continue
        const subject = { sessionId, paneKey: '', orcaSessionId: session.orcaSessionId, workspaceId: session.workspaceId, title: session.title }
        if (Date.now() - session.at > STUCK_KEPT_MS) {
          forget(sessionId)
          await recordDecision(subject, 'background-check', { result: 'dropped', reason: 'expired', detail: 'waited 6 hours for its background work; no longer looked at' })
          continue
        }
        // Its status now; undefined when Orca could not be asked (asked again on the next check).
        let state: AgentState | null | undefined = session.state
        if (session.workspaceId) {
          try {
            const { agents } = await orca.host.call('agents.list', { workspaceId: session.workspaceId })
            state = agents.find((a) => a.sessionId === sessionId)?.state ?? null
          } catch {
            state = undefined
          }
        }
        // A status arrived meanwhile and decided about it.
        if (stuck.get(sessionId) !== session) continue
        if (state === null) {
          forget(sessionId)
          await recordDecision(subject, 'background-check', { result: 'dropped', reason: 'gone', detail: 'Orca no longer lists the session' })
          continue
        }
        if (state === undefined) continue
        const trigger = state === 'done' ? 'background finished' : 'background check'
        const { part, near } = await consider({ ...stoppedOf(session), state }, trigger)
        const kept = near ? await nearStop(stopOf(session), near, part, false) : part
        // Still held: it keeps waiting, as already kept.
        if (kept && !(kept.result === 'skipped' && kept.reason === 'background')) {
          await recordDecision(subject, state === 'done' ? 'background-finished' : 'background-check', kept)
        }
      }
    } finally {
      rechecking = false
    }
  }

  /** Whether Orca lists the session as an orchestration worker with its task open: null when Orca
   *  could not be asked or does not list it. */
  async function workerOf(session: StoppedSession): Promise<boolean | null> {
    const listing = await listingOf(session)
    return listing?.listed ? listing.task : null
  }

  /** The session as Orca lists it now in its workspace; null when Orca could not be asked. */
  async function listingOf(session: StoppedSession): Promise<GoneListing | null> {
    if (!session.workspaceId) return null
    try {
      const { agents } = await orca.host.call('agents.list', { workspaceId: session.workspaceId })
      const agent = agents.find((a) => a.sessionId === session.sessionId)
      return agent ? { listed: true, state: agent.state, task: !!agent.task } : { listed: false }
    } catch {
      return null
    }
  }

  /** A session left waiting has no Claude process any more (stuckVerdict or wentOnVerdict said
   *  'no-process'). It is no longer waited for on the used-up account. After GONE_SETTLE_MS, so
   *  that Orca has finished closing or restarting it, goneVerdict decides: “Continue” once, so that
   *  Orca starts it again on the default (when Orca only cleared away an idle process: the chat
   *  is still open and done, and a worker still has its task); wait for the default to move (the
   *  default has no room); or nothing (closed, archived, a worker its coordinator stopped, a turn
   *  stopped while it waited, started again already, or the plugin cannot tell). Run inside the one
   *  queue of tries. Every outcome is answered as a decision; its notice, when “Continue” went out,
   *  stands for the out-of-quota one. */
  async function resumeGone(session: Waiting, trigger: string): Promise<Considered> {
    const { sessionId, title } = session
    const model = session.model ?? null
    const numbers = (): Pick<DecisionPart, 'account' | 'defaultAccount' | 'model'> => {
      const from = session.fromId ? snapshot.rows.find((r) => r.id === session.fromId) : undefined
      return {
        account: accountAt(from, model),
        defaultAccount: accountAt(snapshot.currentIsSystem ? null : current(), model),
        ...(model ? { model } : {})
      }
    }
    const drop = (verdict: Extract<GoneVerdict, { kind: 'drop' }>): Considered => {
      forget(sessionId)
      orca.log(`continue: ${title} no longer waited for (${verdict.reason}: ${verdict.detail}; ${trigger})`)
      return { handled: true, part: { result: 'dropped', reason: verdict.reason, detail: verdict.detail, ...numbers() } }
    }
    const once = () => resent.has(sessionId) || gaveUp.has(sessionId)
    const early = goneEarly(session, once())
    if (early?.kind === 'drop') return drop(early)
    await stuckIo().sleep(GONE_SETTLE_MS)
    // Turned off meanwhile (kept as such), or a report about it changed what it waits as.
    const now = stuck.get(sessionId)
    if (!continueOn || !now) return { handled: true, part: null }
    let procs: ChatProcess[]
    try {
      procs = await stuckIo().find(sessionId)
    } catch (error) {
      return drop({ kind: 'drop', reason: 'unsure', detail: `its process is gone, and processes cannot be listed (${error instanceof Error ? error.message : String(error)}); no “Continue”` })
    }
    const listing = await listingOf(now)
    const defaultId = snapshot.currentIsSystem ? null : snapshot.currentId
    await knowDisabled()
    const verdict = goneVerdict({ session: now, tried: once(), procs, listing, rows: snapshot.rows, defaultId, rules: await settings(), disabled })
    if (verdict.kind === 'drop') return drop(verdict)
    if (verdict.kind === 'wait') {
      wait(sessionId, { ...now, skip: verdict.skip })
      orca.log(`continue: ${title} left alone (${verdict.skip}: ${verdict.detail}; ${trigger})`)
      return { handled: true, part: { result: 'skipped', reason: verdict.skip, detail: verdict.detail, ...numbers() } }
    }
    const to = snapshot.rows.find((r) => r.id === defaultId)!
    const toHome = homeById.get(to.id)
    if (!toHome) {
      wait(sessionId, { ...now, skip: 'no-home' })
      return { handled: true, part: { result: 'skipped', reason: 'no-home', detail: `its process is gone, but no Claude home is known for the default ${to.team}`, ...numbers() } }
    }
    // Asked again right before “Continue” goes out: the default may have been disabled just now.
    const refused = mayUse(to.id)
    if (refused) {
      wait(sessionId, { ...now, skip: 'default-disabled' })
      orca.log(`continue: ${title} left alone (default-disabled: the default ${to.team}: ${refused}; ${trigger})`)
      return { handled: true, part: { result: 'skipped', reason: 'default-disabled', detail: `its process is gone, but the default ${to.team}: ${refused}`, ...numbers() } }
    }
    const fromTeam = (now.fromId ? snapshot.rows.find((r) => r.id === now.fromId)?.team : undefined) ?? null
    resent.add(sessionId)
    forget(sessionId)
    // This stop is taken care of.
    noticeAt.set(sessionId, Date.now())
    orca.log(`continue: ${title}: ${verdict.detail} (${trigger})`)
    const result = await resumeSession(stuckIo(), { sessionId, orcaSessionId: now.orcaSessionId!, toHome, text: resumeText() })
    if (!result.ok) gaveUp.add(sessionId)
    else movedTo.set(sessionId, { id: to.id, at: Date.now() })
    recordSwitch(
      { at: Date.now(), from: fromTeam ?? '—', to: to.team, reason: `${title}: ${result.ok ? 'resumed after its process was gone' : `failed at ${result.step}`}`, kind: 'continue' },
      result.ok ? `sent “Continue”; Orca started pid ${result.pid}` : result.detail
    )
    if (!result.ok) {
      // The plugin gives up on it: the person has to continue it.
      const fromRow = now.fromId ? snapshot.rows.find((r) => r.id === now.fromId) : undefined
      await needsYou(limitEpisode(fromRow ? numbersOf(fromRow) : null, Date.now()), resumeFailedNotice(result, { title, from: fromTeam, to: to.team }), `could not continue ${title} (${result.step})`)
    }
    return {
      handled: true,
      part: { result: result.ok ? 'resumed' : 'failed', ...(result.ok ? {} : { reason: result.step }), detail: resumeDetail(result), ...numbers() }
    }
  }

  /** What “Continue” to a session whose process was gone did, for the history. */
  function resumeDetail(result: ResumeResult): string {
    if (result.ok) return `${GONE_PREFIX}sent “Continue”; Orca started it again as pid ${result.pid}`
    if (result.step === 'wrong-account') {
      const home = /^Orca started it again on (.*)$/.exec(result.detail)?.[1] ?? ''
      const id = accountByHome.get(home)
      const team = id ? snapshot.rows.find((r) => r.id === id)?.team : undefined
      return `${GONE_PREFIX}sent “Continue”, but Orca started it again on ${team ?? 'a sign-in that is not an Orca account'}`
    }
    return `${GONE_PREFIX}failed at ${result.step}: ${result.detail}`
  }

  /** Keeps one decision about a session in the history (storage), with its title and whether it
   *  is a worker, as Orca lists it. A session Orca lists as another agent (Codex, …) is not kept. */
  async function recordDecision(subject: DecisionSubject, trigger: DecisionTrigger, part: DecisionPart): Promise<void> {
    let worker: boolean | null = null
    let listed: ListedName | null = null
    if (subject.workspaceId) {
      try {
        const { agents } = await orca.host.call('agents.list', { workspaceId: subject.workspaceId })
        const agent = agents.find(
          (a) => (subject.terminalId && a.terminalId === subject.terminalId) || (!!subject.sessionId && a.sessionId === subject.sessionId)
        )
        if (agent && agent.agent && agent.agent !== 'claude') return
        if (agent) worker = !!agent.task
        listed = agent ?? null
      } catch {
        // The workspace may be gone: whether it is a worker stays unknown.
      }
    }
    const entry: DecisionRecord = {
      at: Date.now(),
      sessionId: subject.sessionId ?? subject.terminalId ?? subject.paneKey,
      title: await nameOf(subject, listed),
      worker,
      trigger,
      account: part.account ?? null,
      defaultAccount: part.defaultAccount ?? null,
      ...(part.model ? { model: part.model } : {}),
      result: part.result,
      ...(part.reason ? { reason: part.reason } : {}),
      detail: scrub(part.detail),
      ...(part.notice ? { notice: part.notice } : {}),
      ...(part.noticeWhy ? { noticeWhy: scrub(part.noticeWhy) } : {})
    }
    decisions = withDecision(decisions, entry)
    try {
      await orca.storage.set(DECISIONS_KEY, decisions)
    } catch (error) {
      orca.log(`decision history not saved: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** A chat or worker at work while the account its process runs on is used up cannot get far: it
   *  is most likely retrying or waiting for the reset, which Orca reports as plain working. Kept as
   *  a decision (nothing is done to a running turn), checked at most every WORKING_CHECK_MS per
   *  session, and only while some account is used up with no usage credits to go on with. */
  async function watchWorking(payload: {
    workspaceId: string | null
    terminalId?: string
    sessionId?: string
    paneKey: string
    title?: string
    state: AgentState
    mainAgent?: { state: AgentState }
  }): Promise<void> {
    if (!payload.sessionId || payload.terminalId || !movesStuckSessions(platform())) return
    if ((payload.mainAgent?.state ?? payload.state) !== 'working') return
    const now = Date.now()
    if (now - (workingCheckedAt.get(payload.sessionId) ?? Number.NEGATIVE_INFINITY) < WORKING_CHECK_MS) return
    // Before the stored snapshot is read there are no rows, so nothing is looked up.
    const rows = snapshot.rows.map(numbersOf)
    if (!rows.some((row) => stillOut(row, 'fable', now) && !creditsUsable(row))) return
    if (workingCheckedAt.size > KINDS_KEPT) workingCheckedAt.clear()
    workingCheckedAt.set(payload.sessionId, now)
    let procs: ChatProcess[]
    try {
      procs = await stuckIo().find(payload.sessionId)
    } catch {
      return
    }
    const account = processAccount(procs, accountByHome, rows)
    const model = procs[0]?.model ?? null
    if (!account || !stillOut(account, model, now) || creditsUsable(account)) return
    orca.log(`working on a used-up account: ${await nameOf(payload)} on ${account.team} (5h ${pct(account.fiveHour)}, 7d ${pct(account.sevenDay)})`)
    await recordDecision(payload, 'working', {
      result: 'working-full',
      detail: `reports working while ${account.team} is used up (5h ${pct(account.fiveHour)}, 7d ${pct(account.sevenDay)}${account.locked ? ', locked' : ''}); nothing is done to a running turn`,
      account: accountAt(account, model),
      defaultAccount: snapshot.currentIsSystem ? null : accountAt(current()),
      ...(model ? { model } : {})
    })
  }

  /** Runs one session through stuckVerdict, and the steps when it says to; one at a time. See
   *  considerNow for what it answers. */
  function consider(session: StoppedSession, trigger: string, ranOn: string | null = null): Promise<Considered> {
    const run = moving.then(() => marked('move', () => considerNow(session, trigger, ranOn)))
    moving = run.then(
      () => undefined,
      (error) => orca.log(`continue: ${error instanceof Error ? error.message : String(error)}`)
    )
    // Kept as a decision: the session may have been let go of before it failed.
    return run.catch(
      (error): Considered => ({
        handled: false,
        part: { result: 'error', reason: 'exception', detail: `continue failed: ${error instanceof Error ? error.message : String(error)}` }
      })
    )
  }

  /** `handled` when it took the session in hand: it moved the session or tried to, or left it alone
   *  for a background command (it tries again later); each comes with its own notice, which also
   *  stands for the out-of-quota notice of that session. `part`: what it decided, for the history
   *  (null when the switch is off, or for a report of a stop it has just moved). `ranOn`: the account
   *  its process ran on when it stopped before while that account read near full (RoomCheck), for
   *  when its process is gone now. */
  async function considerNow(session: StoppedSession, trigger: string, ranOn: string | null = null): Promise<Considered> {
    if (!continueOn) return { handled: false, part: null }
    const { sessionId, title } = session
    const wasWaiting = stuck.has(sessionId)
    await knowHomes()
    await knowDisabled()
    let procs: Awaited<ReturnType<StuckIo['find']>> = []
    try {
      procs = await stuckIo().find(sessionId)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      orca.log(`continue: ${title}: cannot list processes (${message})`)
      return { handled: false, part: { result: 'error', detail: `cannot list processes (${message})`, defaultAccount: snapshot.currentIsSystem ? null : accountAt(current()) } }
    }
    // The account it runs on (or ran on, its process gone now), read again first when it reads near
    // full: the usage numbers lag behind the limit.
    const runsOn = procs.length === 1 && procs[0].configDir ? accountByHome.get(procs[0].configDir) : undefined
    const ranModel = procs[0]?.model ?? roomChecks.get(sessionId)?.model ?? null
    if (runsOn) await freshen(runsOn, procs[0].model)
    else if (procs.length === 0 && ranOn) await freshen(ranOn, ranModel)
    // The default as it is now, after the process list (a refresh may have moved it meanwhile).
    const defaultId = snapshot.currentIsSystem ? null : snapshot.currentId
    const defaultRow = (): AccountUsage | null => (defaultId ? snapshot.rows.find((r) => r.id === defaultId) : undefined) ?? null
    const verdict = stuckVerdict({
      enabled: continueOn,
      orcaSessionId: session.orcaSessionId,
      lead: session.lead,
      outcome: session.outcome,
      state: session.state,
      procs,
      accountByHome,
      rows: snapshot.rows,
      defaultId,
      rules: await settings(),
      tried: tried.get(sessionId) ?? new Set(),
      gaveUp: gaveUp.has(sessionId),
      disabled
    })
    if (!verdict.act && verdict.skip === 'no-process' && wasWaiting) {
      // It waited, and its process is gone now: “Continue” once, if Orca only cleared it away.
      const was = stuck.get(sessionId)
      if (was) return await resumeGone(was, trigger)
    }
    const ranRow = ranOn ? snapshot.rows.find((r) => r.id === ranOn) : undefined
    // Its process is gone, and the account it ran on still reads near full: looked at again.
    const ranNear: NearFull | undefined =
      !verdict.act && verdict.skip === 'no-process' && !wasWaiting && ranRow && nearFull(numbersOf(ranRow), ranModel)
        ? { id: ranRow.id, byProcess: true, model: ranModel }
        : undefined
    if (!verdict.act && verdict.skip === 'no-process' && !wasWaiting && ranRow && outOfQuota(numbersOf(ranRow), ranModel)) {
      // It stopped while its account read near full, and that account now reads used up: it stopped
      // at the limit. Its process is gone since, as a waiting session's may be: “Continue” once, on
      // the same terms (resumeGone).
      orca.log(`continue: ${title} stopped at ${ranRow.team}'s limit (it now reads used up), and its process is gone (${trigger})`)
      const entry: Waiting = {
        ...stoppedOf(session),
        at: Date.now(),
        skip: 'no-process',
        worker: await workerOf(session),
        fromId: ranRow.id,
        ...(ranModel ? { model: ranModel } : {})
      }
      wait(sessionId, entry)
      return await resumeGone(entry, trigger)
    }
    if (!verdict.act) {
      const waits =
        verdict.skip === 'same-account' ||
        verdict.skip === 'default-full' ||
        verdict.skip === 'default-disabled' ||
        verdict.skip === 'no-default' ||
        verdict.skip === 'background'
      if (waits) {
        const was = stuck.get(sessionId)
        const now = Date.now()
        const bg = verdict.skip === 'background'
        const since = bg ? (was?.skip === 'background' ? was.bgSince : undefined) ?? now : undefined
        // Whether Orca lists it as a worker with its task open, asked once, when it first waits.
        const worker = was && was.worker !== undefined ? was.worker : await workerOf(session)
        const fromId = verdict.from?.id ?? was?.fromId
        const model = verdict.proc?.model ?? was?.model
        wait(sessionId, {
          ...stoppedOf(session),
          at: was?.at ?? now,
          skip: verdict.skip,
          ...(since !== undefined ? { bgSince: since } : {}),
          worker,
          ...(fromId ? { fromId } : {}),
          ...(model ? { model } : {}),
          ...(was?.cancelled ? { cancelled: true } : {})
        })
      } else forget(sessionId)
      orca.log(`continue: ${title} left alone (${verdict.skip}: ${verdict.detail}; ${trigger})`)
      const from = verdict.from ?? null
      const model = verdict.proc?.model ?? null
      const moved = movedTo.get(sessionId)
      // The same stop reported again after the move: the session now runs on the default, with room.
      // (One that waited is no longer waited for: that is kept.)
      const echo =
        (verdict.skip === 'has-room' || verdict.skip === 'near-full') && !wasWaiting && !!moved && moved.id === from?.id && Date.now() - moved.at < MOVE_ECHO_MS
      const part: DecisionPart | null = echo
        ? null
        : {
            result: 'skipped',
            reason: verdict.skip,
            detail: verdict.detail,
            account: accountAt(from, model),
            defaultAccount: accountAt(defaultRow(), model),
            ...(model ? { model } : {})
          }
      if (verdict.skip === 'background' && verdict.proc && verdict.from) {
        // Checked every 30 seconds and moved once it can be; nothing for the person to do.
        noticeAt.set(sessionId, Date.now())
        return { handled: true, part }
      }
      if (verdict.skip === 'near-full' && verdict.from && !echo) {
        return { handled: false, part, near: { id: verdict.from.id, byProcess: true, model } }
      }
      return { handled: false, part, ...(ranNear ? { near: ranNear } : {}) }
    }
    const { proc, from, to, stop, keep, subagents } = verdict
    const numbers = { account: accountAt(from, proc.model), defaultAccount: accountAt(to, proc.model) }
    const toHome = homeById.get(to.id)
    if (!toHome || !session.orcaSessionId) {
      // Waits for the default to move, not for its background work.
      const was = stuck.get(sessionId)
      if (was) wait(sessionId, { ...was, skip: 'no-home' })
      return { handled: false, part: { result: 'skipped', reason: 'no-home', detail: `no Claude home known for the default ${to.team}`, ...numbers } }
    }
    // Asked again right before the steps: the default may have been disabled just now. It waits
    // for the default to move, as it does when the default has no room.
    const refused = mayUse(to.id)
    if (refused) {
      wait(sessionId, {
        ...stoppedOf(session),
        at: stuck.get(sessionId)?.at ?? Date.now(),
        skip: 'default-disabled',
        worker: stuck.get(sessionId)?.worker ?? (await workerOf(session)),
        fromId: from.id,
        ...(proc.model ? { model: proc.model } : {})
      })
      orca.log(`continue: ${title} left alone (default-disabled: the default ${to.team}: ${refused}; ${trigger})`)
      return { handled: false, part: { result: 'skipped', reason: 'default-disabled', detail: `the default ${to.team}: ${refused}`, ...numbers, ...(proc.model ? { model: proc.model } : {}) } }
    }
    tried.set(sessionId, (tried.get(sessionId) ?? new Set<number>()).add(proc.pid))
    forget(sessionId)
    // This stop is taken care of: mark it now, as the steps take a while and the same stop may be
    // reported again meanwhile.
    noticeAt.set(sessionId, Date.now())
    const how = keep.length > 0 ? `SIGKILL, so ${keep.length} background command(s) keep running (pid ${keep.map((s) => s.pid).join(', ')})` : 'SIGTERM'
    const stopping = stop.length > 0 ? `; stopping ${stop.map((s) => `${s.kind} pid ${s.pid}`).join(', ')} first` : ''
    orca.log(
      `continue: ${title}: ending pid ${proc.pid} on ${from.team}${proc.model ? ` (${proc.model})` : ''} with ${how}${stopping}${subagents ? '; its subagents end with it' : ''}, to resume it on ${to.team} (${trigger})`
    )
    const text = continueText({ keep, stopped: stop, subagents })
    const result = await moveSession(stuckIo(), { proc, orcaSessionId: session.orcaSessionId, toHome, text, stop, keep })
    if (!result.ok) gaveUp.add(sessionId)
    else movedTo.set(sessionId, { id: to.id, at: Date.now() })
    recordSwitch(
      { at: Date.now(), from: from.team, to: to.team, reason: `${title}: ${result.ok ? 'resumed' : `failed at ${result.step}`}`, kind: 'continue' },
      result.ok ? `pid ${proc.pid} -> ${result.pid}` : result.detail
    )
    if (!result.ok) {
      // The plugin gives up on it: the person has to continue it.
      await needsYou(limitEpisode(from, Date.now()), moveFailedNotice(result, { title, from: from.team, to: to.team }), `could not move ${title} (${result.step})`)
    }
    return {
      handled: true,
      part: {
        result: result.ok ? 'moved' : 'failed',
        ...(result.ok ? {} : { reason: result.step }),
        detail: moveDetail(result, proc, { keep, stop, subagents }),
        ...numbers,
        ...(proc.model ? { model: proc.model } : {})
      }
    }
  }

  /** What a try did, for the history: process ids, or where it failed, with the account Orca
   *  restarted it on named rather than its folder. */
  function moveDetail(result: MoveResult, proc: ChatProcess, plan: { keep: readonly { pid: number }[]; stop: readonly { pid: number; kind: string }[]; subagents: boolean }): string {
    const stopped = result.stopped.length > 0 ? `stopped ${result.stopped.map((s) => `${s.kind} pid ${s.pid}`).join(', ')}; ` : ''
    const kept = plan.keep.length > 0 ? `; left ${plan.keep.length} background command(s) running (pid ${plan.keep.map((s) => s.pid).join(', ')})` : ''
    const subs = plan.subagents ? '; its subagents ended with it' : ''
    if (result.ok) return `${stopped}ended pid ${proc.pid} (${plan.keep.length > 0 ? 'SIGKILL' : 'SIGTERM'})${kept}${subs}, sent “Continue”; Orca resumed it as pid ${result.pid}`
    if (result.step === 'wrong-account') {
      const home = /^Orca started it again on (.*)$/.exec(result.detail)?.[1] ?? ''
      const id = accountByHome.get(home)
      const team = id ? snapshot.rows.find((r) => r.id === id)?.team : undefined
      return `failed at wrong-account: Orca started it again on ${team ?? 'a sign-in that is not an Orca account'}`
    }
    return `failed at ${result.step}: ${result.detail}`
  }

  // ---- new releases and Update (update.ts) ------------------------------------------------------

  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

  /** Keeps the update state in storage, one write after another, so the last one wins. */
  function saveUpdate(): Promise<unknown> {
    if (mine !== generation) return updateSaved
    const state = update
    updateSaved = updateSaved.then(() => orca.storage.set(UPDATE_KEY, state)).catch((error) => orca.log(`update state not saved: ${errorText(error)}`))
    return updateSaved
  }

  stopUpdates = () => {
    updateTimer?.()
    updateTimer = null
    pendingTimer?.()
    pendingTimer = null
  }

  /** The next release check, at `at`. Only a copy installed from a GitHub link checks. */
  function armUpdateCheck(at: number): void {
    updateTimer?.()
    updateTimer = null
    if (mine !== generation || !offersUpdates(install)) return
    updateTimer = updateIo().later(Math.max(0, at - Date.now()), () => {
      updateTimer = null
      if (mine !== generation) return
      void checkRelease().catch((error) => orca.log(`update check failed: ${errorText(error)}`))
    })
  }

  function checkWords(result: CheckResult, running: string): string {
    switch (result.kind) {
      case 'release':
        return result.release ? `latest release ${result.release.version}, running ${running}` : 'the latest release is not a version'
      case 'not-modified':
        return `no new release (running ${running})`
      case 'none':
        return 'nothing released yet'
      case 'limited':
        return "GitHub's rate limit"
      case 'error':
        return `no answer (${result.message})`
    }
  }

  /** Asks GitHub for the latest release; a newer one gets one notification, then the next check. */
  async function checkRelease(): Promise<void> {
    if (!offersUpdates(install)) return
    const here = install
    const result = await marked('update', () => updateIo().latest(here.repo, update.etag)).catch(
      (error): CheckResult => ({ kind: 'error', message: errorText(error) })
    )
    if (mine !== generation) return
    const now = Date.now()
    update = afterCheck(update, result, now, Math.random())
    orca.log(`update check: ${checkWords(result, here.version)}; next in ${Math.round(((update.nextAt ?? now) - now) / 60_000)} min`)
    if (shouldNotify(update, here.version)) {
      const version = update.latest!.version
      update = { ...update, notified: version }
      const notice = availableNotice(version)
      void notify(notice.title, notice.body)
    }
    await saveUpdate()
    await publish(snapshot)
    armUpdateCheck(update.nextAt ?? now + 60 * 60_000)
  }

  /** An update begun before a restart counts as running until PENDING_GRACE_MS after it began. */
  function armPendingExpiry(): void {
    pendingTimer?.()
    pendingTimer = null
    const pending = update.pending
    if (!pending || mine !== generation) return
    pendingTimer = updateIo().later(Math.max(0, pending.at + PENDING_GRACE_MS - Date.now()), () => {
      pendingTimer = null
      if (mine !== generation || update.pending !== pending || updateRunning) return
      orca.log(`update to ${pending.to} did not finish`)
      update = afterOutcome(update, { kind: 'failed', code: 'lost', message: '' }, Date.now())
      quietly('saving the update state', saveUpdate().then(() => publish(snapshot)))
    })
  }

  /** A start with an update pending: the new version says it is done; otherwise why not. */
  function settlePending(here: Install): void {
    const pending = update.pending
    if (!pending) return
    const now = Date.now()
    const verdict = pendingOnStart(pending, here, now)
    if (verdict === 'updated') {
      orca.log(`update: now running ${here.version} (updated from ${pending.from})`)
      update = { ...update, pending: null, result: null }
      const notice = updatedNotice(here.version)
      void notify(notice.title, notice.body)
    } else if (verdict === 'unchanged') {
      orca.log(`update: Orca put ${here.version} in place again instead of ${pending.to}`)
      update = afterOutcome(update, { kind: 'unchanged', reason: `Orca installed ${here.version} again.` }, now)
    } else if (verdict === 'lost') {
      orca.log(`update to ${pending.to} did not finish (begun ${Math.round((now - pending.at) / 60_000)} min ago)`)
      update = afterOutcome(update, { kind: 'failed', code: 'lost', message: '' }, now)
    } else armPendingExpiry()
  }

  /** After the start: which copy runs here, an update that brought it here, the first check. When
   *  Orca's list does not say (it may not answer yet right after Orca starts), asks again a few
   *  times. */
  async function startUpdates(attempt = 0): Promise<void> {
    install = await updateIo()
      .install()
      .catch(() => null)
    if (mine !== generation) return
    if (!install) {
      if (attempt < INSTALL_TRIES - 1) {
        updateTimer = updateIo().later(INSTALL_RETRY_MS, () => {
          updateTimer = null
          if (mine === generation) void startUpdates(attempt + 1).catch((error) => orca.log(`update check not started: ${errorText(error)}`))
        })
      } else orca.log('update check off: Orca does not say which installed copy runs here')
      return
    }
    const pendingWas = update.pending
    settlePending(install)
    if (update.pending !== pendingWas) await saveUpdate()
    if (offersUpdates(install)) armUpdateCheck(firstCheckAt(update, Date.now()))
    else orca.log(`update check off: installed as ${install.kind}${install.kind === 'marketplace' ? ', which Orca updates itself' : ''}`)
    if (offersUpdates(install) || update.pending !== pendingWas) await publish(snapshot)
  }

  /** Update pressed: keep where it goes, then run `orca plugin update`. Orca stops this worker when
   *  it replaces the plugin; the new version finds the record and says it is done. */
  async function startUpdate(): Promise<void> {
    if (!offersUpdates(install) || updateRunning) return
    const here = install
    const release = newer(update, here.version)
    const now = Date.now()
    if (!release || (update.pending && now - update.pending.at < PENDING_GRACE_MS)) return
    update = { ...update, pending: { from: here.version, to: release.version, at: now, fromHash: here.contentHash }, result: null }
    await saveUpdate()
    await publish(snapshot)
    orca.log(`update: ${here.version} -> ${release.version}: orca plugin update ${here.pluginKey}`)
    updateRunning = true
    void marked('update', () => updateIo().update(here.pluginKey))
      .then(async (run) => {
        updateRunning = false
        // Stopped meanwhile (Orca replaced the plugin): the new version takes it from here.
        if (mine !== generation) return
        const outcome = outcomeOf(run, here.pluginKey, here.version)
        const said = outcome.kind === 'failed' ? `failed: ${outcome.code} ${outcome.message}` : outcome.kind === 'unchanged' ? `unchanged: ${outcome.reason}` : outcome.kind
        orca.log(`update to ${release.version}: ${said}`)
        update = afterOutcome(update, outcome, Date.now())
        if (update.pending) armPendingExpiry()
        await saveUpdate()
        await publish(snapshot)
      })
      .catch((error) => {
        updateRunning = false
        orca.log(`update failed: ${errorText(error)}`)
      })
  }

  orca.panels.handle('update.run', async () => {
    await loaded
    await startUpdate()
    return snapshot
  })
  orca.panels.handle('update.dismiss', async ({ version }) => {
    await loaded
    if (typeof version === 'string' && version === update.latest?.version) {
      update = { ...update, dismissed: version }
      orca.log(`update: no more reminders about ${version}`)
      await saveUpdate()
    }
    return await publish(snapshot)
  })

  orca.panels.handle('usage.get', async () => {
    await loaded
    return snapshot
  })
  orca.panels.handle('usage.refresh', async () => {
    await loaded
    return await refresh()
  })
  orca.panels.handle('usage.poll', async () => {
    await loaded
    return await refresh({ currentOnly: snapshot.fastPolling === true })
  })
  orca.panels.handle('account.select', ({ id }) => select(id))
  orca.panels.handle('account.setDisabled', async ({ id, disabled: off }) => {
    await loaded
    return await setDisabled(id, off === true)
  })
  orca.panels.handle('disabled.reset', async () => {
    await loaded
    return await resetDisabled()
  })
  orca.panels.handle('mode.set', async ({ mode: next }) => {
    await loaded
    if (!isMode(next)) return snapshot
    return await setMode(next)
  })
  orca.panels.handle('autoSwitch.set', ({ on }) => setAutoSwitch(on))
  orca.panels.handle('continueStuck.set', async ({ on }) => {
    await loaded
    // Not on Windows yet (processes are read with `ps` and `lsof`): it stays off there.
    continueOn = on === true && movesStuckSessions(platform())
    await orca.storage.set(CONTINUE_KEY, continueOn)
    orca.log(`continue stuck sessions ${continueOn ? 'on' : 'off'}`)
    if (!continueOn && stuck.size > 0) {
      const left = [...stuck.values()]
      stuck.clear()
      saveWaiting()
      for (const session of left) {
        await recordDecision({ sessionId: session.sessionId, paneKey: '', orcaSessionId: session.orcaSessionId, workspaceId: session.workspaceId, title: session.title }, 'turned-off', {
          result: 'dropped',
          reason: 'off',
          detail: `Continue stuck sessions was turned off while it waited (${session.skip})`
        })
      }
    }
    armRecheck()
    return await publish(snapshot)
  })
  orca.panels.handle('welcome.dismiss', async () => {
    await loaded
    return await dismissWelcome()
  })
  orca.panels.handle('welcome.show', async () => {
    await loaded
    return await showWelcome()
  })
  orca.panels.handle('locale.set', async ({ locale }) => {
    await loaded
    orcaLang = langOf(locale)
    await orca.storage.set(LOCALE_KEY, orcaLang)
    if (await applyLanguage()) await reword()
    return snapshot
  })
  // Opening the panel refreshes, unless the data is fresh enough (avoids 429 on quick toggles).
  orca.panels.handle('usage.refreshIfStale', async ({ maxAgeMs }) => {
    await loaded
    const age = snapshot.refreshedAt ? Date.now() - snapshot.refreshedAt : Number.POSITIVE_INFINITY
    if (age < Math.max(10_000, maxAgeMs ?? 60_000) || inFlight) return inFlight ?? snapshot
    return refresh()
  })
  orca.panels.handle('prefs.set', async (input) => {
    await loaded
    if (input.language !== undefined) await orca.settings.set('language', normalizePrefs({ language: input.language }).language)
    if (input.refreshMinutes !== undefined && (REFRESH_CHOICES as readonly number[]).includes(input.refreshMinutes)) {
      await orca.settings.set('refreshMinutes', input.refreshMinutes)
      await schedule()
    }
    await applyLanguage()
    return await reword()
  })
  orca.commands.register('claude-balancer.refresh', async () => {
    const next = await refresh()
    const row = next.rows.find((r) => r.id === next.currentId)
    return row
      ? `${displayTeam(row.team)}: 5h ${pct(row.fiveHour)} · 7d ${pct(row.sevenDay)}`
      : (next.error ?? tr('Refreshed', '已刷新'))
  })
  orca.commands.register('claude-balancer.pickNow', async () => {
    const next = await refresh({ autoSelect: true })
    return next.lastDecision ?? tr('The current account is already the best', '当前账号已是最优')
  })
  orca.commands.register('claude-balancer.autoSwitchOn', async () => {
    await setAutoSwitch(true)
    return tr('Auto-switch is on', '自动切换已开启')
  })
  orca.commands.register('claude-balancer.autoSwitchOff', async () => {
    await setAutoSwitch(false)
    return tr('Auto-switch is off: the plugin will only suggest switches', '自动切换已关闭：插件只给建议，不会自己切换')
  })
  orca.events.on('agent.status.changed', (payload) =>
    answerWithin('agent.status.changed', () => Promise.all([noteSession(payload), onAgentWaiting(payload), onStopped(payload), watchWorking(payload)]))
  )
  orca.settings.onDidChange(({ key }) => {
    if (key === 'language') {
      quietly('applying the language', applyLanguage().then(() => reword()))
    } else if (key === 'refreshMinutes') {
      quietly('rescheduling', schedule().then(() => reword()))
    } else if (key === 'leaveFiveHour' || key === 'fiveHourSkip') quietly('rescheduling', schedule())
    else if (key === 'autoSwitch') {
      quietly('showing auto-switch', settings().then((rules) => publish({ ...snapshot, autoSwitch: rules.autoSwitch })))
    } else quietly('painting the status bar', paintStatusBar())
  })

  // The last snapshot answers panels at once after a restart, before the first refresh lands.
  const loaded = Promise.all([
    orca.storage.get(SNAPSHOT_KEY),
    orca.storage.get(LOCALE_KEY),
    orca.storage.get(WELCOME_KEY),
    orca.storage.get(RENEWALS_KEY),
    orca.storage.get(MODE_KEY),
    orca.storage.get(LEGACY_FABLE_KEY),
    orca.storage.get(SWITCHES_KEY),
    orca.storage.get(CONTINUE_KEY),
    orca.storage.get(DECISIONS_KEY),
    orca.storage.get(WAITING_KEY),
    orca.storage.get(UPDATE_KEY),
    orca.storage.get(CRASH_KEY)
  ]).then(
    async ([stored, locale, seen, history, storedModeKey, legacyFable, switchHistory, continueStored, decisionHistory, waitingStored, updateStored, crashStored]) => {
      lastCrash = storedCrash(crashStored)
      const shown = shownCrash(lastCrash, Date.now())
      if (shown) orca.log(`last abnormal exit: ${new Date(shown.at).toISOString()}, ${crashLine(shown)}${shown.version ? ` (${shown.version})` : ''}`)
      mode = storedMode(storedModeKey, legacyFable)
      // Read on its own: a failed read holds switching, it does not stop the start.
      await knowDisabled()
      update = storedUpdate(updateStored)
      continueOn = continueStored === true && movesStuckSessions(platform())
      // The sessions the plugin waited for before it restarted (none can be left before this read:
      // each stop waits for it). Their times carry over, so the 30-minute and 6-hour limits hold.
      if (continueOn) for (const session of storedWaiting(waitingStored)) stuck.set(session.sessionId, session)
      else if (storedWaiting(waitingStored).length > 0) saveWaiting()
      // Switches made before this read come after the stored ones.
      switches = [...storedSwitches(switchHistory), ...switches].slice(-SWITCHES_KEPT)
      // So do decisions (none can be made before this read: each needs the snapshot's rows or waits for it).
      decisions = [...storedDecisions(decisionHistory), ...decisions].slice(-DECISIONS_KEPT)
      // One “Continue” per session whose process was gone, across restarts too.
      for (const d of decisions) if (d.result === 'resumed' || (d.result === 'failed' && d.detail.startsWith(GONE_PREFIX))) resent.add(d.sessionId)
      // Outcomes that arrived before this read come after the stored ones.
      renewals = [...storedRenewals(history), ...renewals].slice(-100)
      if (locale === 'en' || locale === 'zh') orcaLang = locale
      await applyLanguage()
      const last = stored as Snapshot | null
      // The update line is worked out again once this copy is known (startUpdates).
      if (last && Array.isArray(last.rows)) snapshot = { ...last, refreshing: false, continueStuck: continueOn, update: null }
      if (seen === 'pending' || seen === 'again' || seen === 'done') welcome = seen
      else {
        // First start of this version: a stored snapshot means an upgrade from 1.1 or older, whose
        // person already uses the plugin, so no welcome; otherwise it is a new install.
        welcome = last && Array.isArray(last.rows) ? 'done' : 'pending'
        await orca.storage.set(WELCOME_KEY, welcome)
      }
      snapshot = {
        ...snapshot,
        // The marks as the list says now, whatever the stored snapshot carried.
        rows: snapshot.rows.map((row) => {
          const { disabled: _was, onlyEnabled: _only, ...rest } = row
          return offSet().has(row.id) ? { ...rest, disabled: true } : rest
        }),
        welcome: welcome === 'pending' ? 'first' : welcome === 'again' ? 'again' : null,
        switches: switches.slice(-SWITCHES_SHOWN),
        lastCrash: shown,
        disabledProblem
      }
    }
  )
  const startup = steps.begin('startup')
  void (async () => {
    await loaded
    void startUpdates().catch((error) => orca.log(`update check not started: ${errorText(error)}`))
    // Sessions restored from storage that wait for background work are checked again.
    armRecheck()
    void renameWaiting().catch((error) => orca.log(`waiting sessions not renamed: ${errorText(error)}`))
    await paintStatusBar()
    // A restart (reload, settings save) right after a refresh would only earn a 429.
    if (!snapshot.refreshedAt || Date.now() - snapshot.refreshedAt > STARTUP_FRESH_MS) await refresh()
    else await schedule()
  })()
    .catch((error) => orca.log(`startup failed: ${error instanceof Error ? error.message : String(error)}`))
    .finally(startup)
}

export function deactivate(): void {
  generation++
  stopGuard?.()
  stopGuard = null
  stopTimer?.()
  stopTimer = null
  stopRecheck?.()
  stopRecheck = null
  stopRoomChecks?.()
  stopRoomChecks = null
  stopUpdates?.()
  stopUpdates = null
}
