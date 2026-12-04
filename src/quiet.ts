// When a switch that is not urgent may run, and the history of switches. Pure rules; the worker
// gathers the signals and owns the state.
//
// Each Claude team is its own organization. After the default changes, Orca moves every open chat
// to the new account on its next message, and there Claude can use neither its earlier thinking
// nor the prompt cache: it rereads the whole session. The prompt cache lasts an hour, so once
// every session has been quiet that long, a chat rereads wherever it goes on and moving it costs
// nothing extra. Switches that can wait therefore wait for that.
import type { AccountUsage } from './scoring'

/** How long every Claude session must have been quiet before a switch that can wait runs: the
 *  prompt cache's lifetime. */
export const QUIET_MS = 60 * 60_000

/** What last showed a Claude session at work: the worker starting (nothing before it is known),
 *  a session's status, or the default account's usage going up. */
export type ActivitySource = 'start' | 'session' | 'usage'

/** The latest sign of a Claude session at work, and what showed it. */
export type Activity = { at: number; source: ActivitySource }

/** Watching starts now: the hour before is unknown, so it counts as busy. */
export function startWatching(now: number): Activity {
  return { at: now, source: 'start' }
}

/** Takes in one more sign of work; an older one changes nothing. */
export function noteActivity(activity: Activity, at: number, source: ActivitySource): Activity {
  return at >= activity.at ? { at, source } : activity
}

/** How long every session has been quiet, as far as the worker can tell. */
export function quietFor(activity: Activity, now: number): number {
  return Math.max(0, now - activity.at)
}

/** Whether a switch that can wait may run now. */
export function isQuiet(activity: Activity, now: number): boolean {
  return quietFor(activity, now) >= QUIET_MS
}

/** One row of Orca's `agents.list`. */
export type ListedAgent = { agent: string | null; state: string; stateStartedAt: number }

/** The latest work `agents.list` shows: now for a Claude session at work, else when one last
 *  changed state (it started or finished a turn then). Other agents (Codex, …) do not count; one
 *  of unknown kind does. Null when the list has no Claude session. */
export function listedActivity(agents: readonly ListedAgent[], now: number): number | null {
  let latest: number | null = null
  for (const agent of agents) {
    if (agent.agent !== null && agent.agent !== 'claude') continue
    const at = agent.state === 'working' ? now : Math.min(now, agent.stateStartedAt)
    if (latest === null || at > latest) latest = at
  }
  return latest
}

/** A new 5h window counts as use when it already has use and its reset time moved on by more
 *  than this: a new window starts after the old one ends, so its reset is hours later, while the
 *  same window's reset time stays put. */
const NEW_WINDOW_MS = 2 * 60 * 60_000

/** Whether the account was used between two good readings: its 5h or 7d went up, or a new 5h
 *  window began and already has use. A failed or old reading says nothing. */
export function usageRose(before: AccountUsage | undefined, after: AccountUsage | undefined): boolean {
  if (!before || !after || before.id !== after.id) return false
  if (before.error || before.stale || after.error || after.stale) return false
  const up = (was: number | null, now: number | null) => was !== null && now !== null && now > was
  const newWindow =
    before.fiveHourResetsAt !== null &&
    after.fiveHourResetsAt !== null &&
    after.fiveHourResetsAt - before.fiveHourResetsAt > NEW_WINDOW_MS &&
    (after.fiveHour ?? 0) > 0
  return up(before.fiveHour, after.fiveHour) || up(before.sevenDay, after.sevenDay) || newWindow
}

/** 'must': the default had to move at once (out of quota, locked, no Fable, back from usage
 *  credits to plan quota). 'idle': another account was better by the switch gap, and the switch
 *  waited until every session was quiet. 'manual': Set as default, or Pick now. 'continue': not
 *  the default but one chat, stuck at the limit of `from`, whose process the plugin ended so that
 *  Orca resumed it on the default `to` ("Continue stuck sessions on the new default"); `reason`
 *  says which chat and how it went. */
export type SwitchKind = 'must' | 'idle' | 'manual' | 'continue'

export type SwitchRecord = { at: number; from: string; to: string; reason: string; kind: SwitchKind }

/** How many switches are kept. */
export const SWITCHES_KEPT = 50

/** The history with one more switch, oldest dropped past the limit. */
export function withSwitch(history: readonly SwitchRecord[], entry: SwitchRecord): SwitchRecord[] {
  return [...history, entry].slice(-SWITCHES_KEPT)
}

/** What was stored, kept only if it still looks like a history. */
export function storedSwitches(value: unknown): SwitchRecord[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (e): e is SwitchRecord =>
        !!e &&
        typeof e.at === 'number' &&
        typeof e.from === 'string' &&
        typeof e.to === 'string' &&
        typeof e.reason === 'string' &&
        (e.kind === 'must' || e.kind === 'idle' || e.kind === 'manual' || e.kind === 'continue')
    )
    .slice(-SWITCHES_KEPT)
}
