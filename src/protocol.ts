// The panel <-> worker contract, declared once: src/panel.ts, src/view.ts and src/worker.ts read it.
import type { LanguageSetting, StyleKey } from './prefs'
import type { AccountUsage, Rules } from './scoring'

export type UsageRow = AccountUsage & { score: number; skip: string | null }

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
  /** True while the current account is polled every minute (5h within 10 points of the leave threshold). */
  fastPolling?: boolean
  /** The master switch: false means the plugin never switches accounts on its own. */
  autoSwitch?: boolean
  /** The platform the worker runs on; only macOS (`darwin`) can read Claude's keychain sign-in. */
  platform?: string
  /** The person's panel style, language setting and refresh interval (0 = manual only). */
  prefs?: { style: StyleKey; language: LanguageSetting; refreshMinutes: number }
  /** The welcome card to show: 'first' for a new install (automatic switching waits for Got it),
   *  'again' when reopened from Settings, null once dismissed. */
  welcome?: 'first' | 'again' | null
  /** The skip thresholds the rows were judged by, for the panel's wording. */
  rules?: Rules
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
    /** Changes the panel style, language or refresh interval (stored in the plugin's settings). */
    'prefs.set': { input: { style?: string; language?: string; refreshMinutes?: number }; output: Snapshot }
    /** Turns all automatic switching on or off (the `autoSwitch` setting). */
    'autoSwitch.set': { input: { on: boolean }; output: Snapshot }
    /** Got it on the welcome card: hide it for good; automatic switching may act from now on. */
    'welcome.dismiss': { output: Snapshot }
    /** Settings → Show the welcome again. */
    'welcome.show': { output: Snapshot }
    /** Makes `id` the account new Claude sessions use. */
    'account.select': { input: { id: string }; output: Snapshot }
    /** 换号续聊 for the focused workspace, or the one named (for `orca plugin dev request`). */
    'session.switchAndResume': { input: { workspaceId?: string }; output: { message: string } }
    /** 换号续聊 for a session no terminal runs (one stopped by hand, or a Chat session whose id is
     *  known): no original terminal to stop. */
    'session.resumeById': { input: { workspaceId: string; sessionId: string }; output: { message: string } }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a refresh or a selection. */
    'usage.changed': Snapshot
  }
}
