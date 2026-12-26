// What the worker does with an error nothing caught, and how it remembers the last one.
//
// Orca's plugin host ends the worker on any uncaught exception or unhandled promise rejection
// (exit 1), and logs only "worker exited unexpectedly"; the error itself is never written down.
// After three such restarts in one run of the worker Orca marks the plugin errored and drops every
// event until someone runs `orca plugin restart`. So, inside Orca's host only, the worker takes
// over both handlers: an error is logged and kept under `lastError` (storage) and the worker goes
// on. Only a burst of uncaught exceptions still ends it (through Orca's own handler, after the
// record is written under `lastCrash`, which the next start logs and the panel shows for a day),
// as a fresh start is then the safer course.
//
// The record holds the time, the error's first line, a short stack (file names and lines only) and
// what the worker was doing; never a token, an email address or a home folder's name.

/** Uncaught exceptions within EXCEPTION_BURST_MS that end the worker. */
export const EXCEPTION_BURST = 5
export const EXCEPTION_BURST_MS = 10 * 60_000
/** How long the panel says that the worker last ended on an error. */
export const CRASH_SHOWN_MS = 24 * 60 * 60_000
/** The longest the record's write may hold up the exit. */
export const CRASH_WRITE_MS = 1_500

/** Where the worker can be when something fails; the panel words each one. */
export type StepName = 'startup' | 'refresh' | 'renew' | 'event' | 'move' | 'update'

export type CrashRecord = {
  at: number
  /** 'exception': thrown where nothing caught it; 'rejection': a promise nobody caught. */
  kind: 'exception' | 'rejection'
  /** True when the worker ended over it; false when it went on. */
  exited: boolean
  /** The error's first line, scrubbed. */
  message: string
  /** Up to STACK_FRAMES frames as `file:line:col`, without folders. */
  stack: string[]
  /** What was under way, oldest first, and for how long. */
  steps: { step: StepName; forMs: number }[]
  /** This copy's version, when known. */
  version: string | null
}

const STACK_FRAMES = 6
const MESSAGE_MAX = 240

/** Text without secrets or names: Anthropic keys and tokens, bearer tokens, email addresses, long
 *  opaque strings, and home folders (`~`). */
export function scrubSecrets(text: string): string {
  return text
    .replace(/sk-ant-[\w-]+/g, '[redacted]')
    .replace(/\b(Bearer|token|accessToken|refreshToken)(["':=\s]+)[\w.~+/=-]{8,}/gi, '$1$2[redacted]')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/[A-Za-z0-9_+/=-]{40,}/g, '[redacted]')
    .replace(/\/(?:Users|home)\/[^/\s'"):]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s'"):]+/gi, '~')
}

function firstLine(error: unknown): string {
  const e = error as { name?: unknown; message?: unknown }
  const message = typeof e?.message === 'string' ? e.message : String(error)
  const name = typeof e?.name === 'string' && e.name !== 'Error' && !message.startsWith(e.name) ? `${e.name}: ` : ''
  const line = scrubSecrets(`${name}${message}`.split('\n')[0]?.trim() ?? '')
  return line.length > MESSAGE_MAX ? `${line.slice(0, MESSAGE_MAX - 1)}…` : line || 'unknown error'
}

/** `file:line:col` of each frame, at most STACK_FRAMES, folders left out. */
export function shortStack(error: unknown): string[] {
  const stack = (error as { stack?: unknown })?.stack
  if (typeof stack !== 'string') return []
  const frames: string[] = []
  for (const line of stack.split('\n').slice(1)) {
    const m = /([^\s/\\()]+:\d+:\d+)\)?\s*$/.exec(line.trim())
    if (!m) continue
    const fn = /^at\s+(?:async\s+)?([\w$.<>[\]]+)\s+\(/.exec(line.trim())?.[1]
    frames.push(scrubSecrets(fn ? `${fn} ${m[1]}` : m[1]))
    if (frames.length >= STACK_FRAMES) break
  }
  return frames
}

export function crashOf(
  error: unknown,
  kind: CrashRecord['kind'],
  exited: boolean,
  steps: CrashRecord['steps'],
  version: string | null,
  at: number
): CrashRecord {
  return { at, kind, exited, message: firstLine(error), stack: shortStack(error), steps, version }
}

/** A stored record as this version reads it; null when there is none or it is not one. */
export function storedCrash(value: unknown): CrashRecord | null {
  const v = value as Partial<CrashRecord> | null
  if (!v || typeof v !== 'object' || typeof v.at !== 'number' || typeof v.message !== 'string') return null
  return {
    at: v.at,
    kind: v.kind === 'rejection' ? 'rejection' : 'exception',
    exited: v.exited === true,
    message: v.message,
    stack: Array.isArray(v.stack) ? v.stack.filter((f): f is string => typeof f === 'string').slice(0, STACK_FRAMES) : [],
    steps: Array.isArray(v.steps) ? v.steps.filter((s) => s && typeof s.step === 'string' && typeof s.forMs === 'number') : [],
    version: typeof v.version === 'string' ? v.version : null
  }
}

/** The record the panel shows: the worker ended on it within CRASH_SHOWN_MS. */
export function shownCrash(record: CrashRecord | null, now: number): CrashRecord | null {
  return record && record.exited && now - record.at >= 0 && now - record.at < CRASH_SHOWN_MS ? record : null
}

function forText(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`
}

/** The steps for the log: "refresh (26 min) > renew (26 min)". */
export function stepsText(steps: CrashRecord['steps']): string {
  return steps.length ? steps.map((s) => `${s.step} (${forText(s.forMs)})`).join(' > ') : 'nothing under way'
}

/** One line for the log. */
export function crashLine(record: CrashRecord): string {
  const where = record.stack[0] ? ` at ${record.stack[0]}` : ''
  return `${record.kind === 'rejection' ? 'unhandled rejection' : 'uncaught exception'}: ${record.message}${where}; doing: ${stepsText(record.steps)}`
}

// ---- what is under way ---------------------------------------------------------------------------

/** The steps under way, for a record of what the worker was doing. */
export function makeSteps(now: () => number = () => Date.now()) {
  const running = new Map<number, { step: StepName; since: number }>()
  let next = 0
  return {
    /** Marks `step` under way until the returned function is called. */
    begin(step: StepName): () => void {
      const id = next++
      running.set(id, { step, since: now() })
      return () => {
        running.delete(id)
      }
    },
    /** Oldest first, at most four, one entry per step name. */
    list(at: number = now()): CrashRecord['steps'] {
      const seen = new Set<StepName>()
      const out: CrashRecord['steps'] = []
      for (const { step, since } of [...running.values()].sort((a, b) => a.since - b.since)) {
        if (seen.has(step)) continue
        seen.add(step)
        out.push({ step, forMs: Math.max(0, at - since) })
        if (out.length >= 4) break
      }
      return out
    }
  }
}

/** One tracker for the whole worker: the backend marks renewals in it too. */
export const steps = makeSteps()

// ---- the guard over Node's process ---------------------------------------------------------------

type Listener = (...args: any[]) => void

/** What the guard needs of Node's `process`. */
export type ProcessLike = {
  argv: readonly string[]
  listeners(event: string): Listener[]
  on(event: string, listener: Listener): unknown
  removeListener(event: string, listener: Listener): unknown
}

/** What to do with one error: go on, or end the worker through Orca's handler once `ready` (the
 *  record's write, given CRASH_WRITE_MS at most) settles. */
export type Verdict = { exit: false } | { exit: true; ready: Promise<unknown> }

/** Whether this process is Orca's plugin host (`plugin-host-entry.js`). Only there is the guard
 *  put in: a test runner keeps its own handlers. */
export function inOrcaHost(proc: ProcessLike): boolean {
  return /[\\/]plugin-host-entry\.js$/.test(proc.argv[1] ?? '')
}

/** Whether the uncaught exception at `now` ends the worker: EXCEPTION_BURST of them within
 *  EXCEPTION_BURST_MS. `times` holds the earlier ones and gets this one. */
export function burst(times: number[], now: number): boolean {
  times.push(now)
  while (times.length > 0 && now - times[0] > EXCEPTION_BURST_MS) times.shift()
  return times.length >= EXCEPTION_BURST
}

/**
 * Takes over the process's `uncaughtException` and `unhandledRejection` handlers (Orca's end the
 * worker): `decide` hears each error, and the worker ends only when it says so, through Orca's own
 * handler once the record is written. Returns a function that puts Orca's handlers back; a no-op
 * outside Orca's host.
 */
export function guardProcess(proc: ProcessLike, decide: (error: unknown, kind: CrashRecord['kind']) => Verdict): () => void {
  if (!inOrcaHost(proc)) return () => {}
  const events = { exception: 'uncaughtException', rejection: 'unhandledRejection' } as const
  const theirs = { exception: proc.listeners(events.exception), rejection: proc.listeners(events.rejection) }
  const ours: Record<CrashRecord['kind'], Listener> = {
    exception: (error: unknown) => handle(error, 'exception'),
    rejection: (reason: unknown) => handle(reason, 'rejection')
  }
  let ending = false
  function handle(error: unknown, kind: CrashRecord['kind']): void {
    if (ending) return
    let verdict: Verdict
    try {
      verdict = decide(error, kind)
    } catch {
      // Deciding failed: go on rather than end over it.
      return
    }
    if (!verdict.exit) return
    ending = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, CRASH_WRITE_MS)
    })
    void Promise.race([verdict.ready.catch(() => undefined), late]).then(() => {
      clearTimeout(timer)
      // Orca's handler reports it and ends the process; without one, nothing ends it.
      for (const listener of theirs.exception) listener(error)
    })
  }
  for (const kind of ['exception', 'rejection'] as const) {
    for (const listener of theirs[kind]) proc.removeListener(events[kind], listener)
    proc.on(events[kind], ours[kind])
  }
  return () => {
    for (const kind of ['exception', 'rejection'] as const) {
      proc.removeListener(events[kind], ours[kind])
      for (const listener of theirs[kind]) proc.on(events[kind], listener)
    }
  }
}
