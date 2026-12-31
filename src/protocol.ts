// The panel <-> worker contract, declared once: src/panel.ts, src/view.ts and src/worker.ts read it.
import type { CrashRecord } from './crash'
import type { DisabledProblem } from './disabled'
import type { LanguageSetting } from './prefs'
import type { SwitchRecord } from './quiet'
import type { Mode, Ranked, Rules } from './scoring'
import type { UpdateView } from './update'

/** An account as ranked: its numbers, score, skip reason, and `disabled` when the person disabled it
 *  in the panel (never switched to; ranked after the enabled ones). */
export type UsageRow = Ranked

export type Failover = { at: number; from: string; to: string; reason: string }

export type Snapshot = {
  rows: UsageRow[]
  /** The selected managed account; for the system sign-in, its same-team twin. */
  currentId: string | null
  /** True when Claude uses its own sign-in rather than a managed account. */
  currentIsSystem: boolean
  refreshedAt: number | null
  refreshing: boolean
  /** The last automatic choice, for the panel to show. */
  lastDecision: string | null
  error: string | null
  /** The last automatic failover: the default ran out and was moved at once. */
  lastFailover?: Failover | null
  /** True while the current account is polled every minute (5h within 10 points of its leave threshold, or Fable within 5). */
  fastPolling?: boolean
  /** The master switch: false means the plugin never switches accounts on its own. */
  autoSwitch?: boolean
  /** The platform the worker runs on (platform.ts: macOS and Windows read sign-ins; stuck sessions are macOS only). */
  platform?: string
  /** The person's language setting and refresh interval (0 = manual only). Snapshots before 1.3.14
   *  also carry the panel style, which is no longer used. */
  prefs?: { language: LanguageSetting; refreshMinutes: number }
  /** The welcome card to show: 'first' for a new install (automatic switching waits for Got it),
   *  'again' when reopened from Settings, null once dismissed. */
  welcome?: 'first' | 'again' | null
  /** The thresholds the rows were judged by, for the panel's wording, with `mode` (the panel's switch
   *  mode, kept in the plugin's storage). Snapshots from 1.3.8 carry `needFable` instead. */
  rules?: Rules
  /** Another account is better by the switch gap, but the switch waits until every Claude session
   *  has been quiet for an hour, so open chats need not reread on the new account. `since`: when
   *  this wait began. Null or absent when nothing waits. */
  waiting?: { toId: string; to: string; since: number } | null
  /** "Continue stuck sessions on the new default" (kept in the plugin's storage, off by default):
   *  a Claude chat stopped at its account's limit while the default has room gets its process
   *  ended and a "Continue" message, so Orca resumes it on the default. */
  continueStuck?: boolean
  /** The latest switches (newest last), for the panel's "Recent switches". */
  switches?: SwitchRecord[]
  /** A newer release for a copy installed from its GitHub link, and what pressing Update did
   *  (update.ts); null or absent when there is nothing to say. */
  update?: UpdateView | null
  /** The error the worker last ended on, within the last day (crash.ts); null or absent when none. */
  lastCrash?: CrashRecord | null
  /** Why the list of disabled accounts is not known (disabled.ts): nothing switches meanwhile, and
   *  no row is marked. Null or absent when it is known. */
  disabledProblem?: DisabledProblem | null
}

declare module 'orca' {
  interface PluginRequests {
    /** The last snapshot, without refreshing. */
    'usage.get': { output: Snapshot }
    /** Refreshes every account now, then answers the new snapshot. */
    'usage.refresh': { output: Snapshot }
    /** Runs the scheduled poll now: only the current account while it is near its 5h limit. */
    'usage.poll': { output: Snapshot }
    /** The panel's language (Orca's locale), so worker text matches it. */
    'locale.set': { input: { locale: string }; output: Snapshot }
    /** Refreshes unless the data is younger than `maxAgeMs` (default 60 s); the panel calls it on open. */
    'usage.refreshIfStale': { input: { maxAgeMs?: number }; output: Snapshot }
    /** Changes the language or refresh interval (stored in the plugin's settings). */
    'prefs.set': { input: { language?: string; refreshMinutes?: number }; output: Snapshot }
    /** Turns all automatic switching on or off (the `autoSwitch` setting). */
    'autoSwitch.set': { input: { on: boolean }; output: Snapshot }
    /** Got it on the welcome card: hide it for good; automatic switching may act from now on. */
    'welcome.dismiss': { output: Snapshot }
    /** Settings → Show the welcome again. */
    'welcome.show': { output: Snapshot }
    /** Makes `id` the account new Claude sessions use. */
    'account.select': { input: { id: string }; output: Snapshot }
    /** Disable or Enable on an account's tile: a disabled account is never switched to (kept in the
     *  plugin's storage by team, so it holds after signing in again). Refused for the last enabled account. */
    'account.setDisabled': { input: { id: string; disabled: boolean }; output: Snapshot }
    /** The stored list of disabled accounts is not a list: start it over, every account enabled. */
    'disabled.reset': { output: Snapshot }
    /** The switch mode on the settings page: kept in the plugin's storage (not a setting), then
     *  every account is read again and the rules run. */
    'mode.set': { input: { mode: Mode }; output: Snapshot }
    /** Turns "Continue stuck sessions on the new default" on or off (kept in the plugin's storage). */
    'continueStuck.set': { input: { on: boolean }; output: Snapshot }
    /** Update on the panel: runs `orca plugin update` for this plugin (never with --approve) and
     *  answers at once; Orca restarts the plugin when it installs the new version. */
    'update.run': { output: Snapshot }
    /** "Don't remind me about this version". */
    'update.dismiss': { input: { version: string }; output: Snapshot }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a refresh or a selection. */
    'usage.changed': Snapshot
  }
}
