// When to tell the person that an account's quota cannot be read because its sign-in is not
// getting renewed, and the history of renewals kept for looking back. Pure rules; the worker
// owns the state and sends the notification.
import type { RenewRecord } from './renew'

/** Say so once an account has been unreadable for this long. */
export const UNRENEWED_AFTER_MS = 30 * 60_000
/** Remind about the same account at most this often. */
export const UNRENEWED_NOTICE_MS = 6 * 60 * 60_000
/** How many renewal outcomes are kept. */
export const RENEWALS_KEPT = 100

export type UnrenewedWatch = {
  /** Since when each account (by id) has been unreadable for want of a renewal. */
  since: Map<string, number>
  /** When each of them was last named in a notification. */
  noticedAt: Map<string, number>
}

export function newUnrenewedWatch(): UnrenewedWatch {
  return { since: new Map(), noticedAt: new Map() }
}

/** Takes in one refresh: `read` is every account read this time, with whether its sign-in went
 *  unrenewed; `known` is every account there is. Returns the accounts to name in one
 *  notification now, or none. An account that reads again is forgotten, so a later failure
 *  starts over. */
export function watchUnrenewed(
  watch: UnrenewedWatch,
  read: { id: string; unrenewed: boolean }[],
  known: Iterable<string>,
  now: number
): string[] {
  for (const { id, unrenewed } of read) {
    if (unrenewed) {
      if (!watch.since.has(id)) watch.since.set(id, now)
    } else {
      watch.since.delete(id)
      watch.noticedAt.delete(id)
    }
  }
  const ids = new Set(known)
  for (const id of [...watch.since.keys()]) {
    if (!ids.has(id)) {
      watch.since.delete(id)
      watch.noticedAt.delete(id)
    }
  }
  const overdue = [...watch.since].filter(([, since]) => now - since >= UNRENEWED_AFTER_MS).map(([id]) => id)
  const news = overdue.some((id) => now - (watch.noticedAt.get(id) ?? Number.NEGATIVE_INFINITY) >= UNRENEWED_NOTICE_MS)
  if (!news) return []
  for (const id of overdue) watch.noticedAt.set(id, now)
  return overdue
}

/** The history with one more outcome, oldest dropped past the limit. */
export function withRenewal(history: RenewRecord[], entry: RenewRecord): RenewRecord[] {
  return [...history, entry].slice(-RENEWALS_KEPT)
}

/** What was stored, kept only if it still looks like a history. */
export function storedRenewals(value: unknown): RenewRecord[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((e): e is RenewRecord => !!e && typeof e.at === 'number' && typeof e.team === 'string' && typeof e.result === 'string')
    .slice(-RENEWALS_KEPT)
}

/** Why the latest renewal of one of these accounts did not take, shortened for a notification,
 *  and whether it was the network that was not up rather than the renewal that failed. */
export function lastProblem(history: RenewRecord[], teams: string[]): { reason: string; network: boolean } | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]
    if ((entry.result === 'failed' || entry.result === 'network') && teams.includes(entry.team) && entry.reason) {
      const reason = entry.reason.length > 180 ? `${entry.reason.slice(0, 179)}…` : entry.reason
      return { reason, network: entry.result === 'network' }
    }
  }
  return null
}

/** The reason alone. */
export function lastFailure(history: RenewRecord[], teams: string[]): string | null {
  return lastProblem(history, teams)?.reason ?? null
}
