// Accounts the person disabled in the panel: kept for something else, so the plugin never makes one
// the default and never moves a session onto it. Their usage is still read and their sign-in still
// renewed, exactly as for any other account. Kept in the plugin's storage (`disabledAccounts`, a
// list of Orca account ids), not in its settings, so the manifest stays as it is. Pure rules; the
// worker owns the list.
import { tr } from './i18n'

export const DISABLED_KEY = 'disabledAccounts'

/** The stored list: empty when nothing was ever stored, null when what is there is not a list (it
 *  is then not known who is disabled, and nothing switches until the person starts the list over). */
export function storedDisabled(value: unknown): Set<string> | null {
  if (value === undefined || value === null) return new Set()
  if (!Array.isArray(value)) return null
  return new Set(value.filter((id): id is string => typeof id === 'string' && id !== ''))
}

/** Why the list is not known: 'unread' (the storage could not be read; read again at every
 *  refresh), 'corrupt' (it holds something that is not a list). */
export type DisabledProblem = 'unread' | 'corrupt'

/** Why `id` cannot be disabled now, or null when it can: it must be a listed account, and one
 *  account has to stay enabled. `ids`: every account Orca lists. */
export function cannotDisable(id: string, ids: readonly string[], disabled: ReadonlySet<string>): string | null {
  if (!ids.includes(id)) return tr('Orca no longer lists this account', 'Orca 里已经没有这个账号')
  if (disabled.has(id)) return null
  if (!ids.some((other) => other !== id && !disabled.has(other))) return lastEnabledReason()
  return null
}

/** Whether `id` is the only enabled account among `ids`. */
export function isLastEnabled(id: string, ids: readonly string[], disabled: ReadonlySet<string>): boolean {
  return !disabled.has(id) && ids.includes(id) && !ids.some((other) => other !== id && !disabled.has(other))
}

export function lastEnabledReason(): string {
  return tr('One account has to stay enabled: enable another one first', '至少要留一个启用的号：先启用别的号，才能禁用它')
}

/** Why an account may not be switched to (as the default, or for a session), or null when it may. */
export function refusal(id: string, disabled: ReadonlySet<string> | null): 'disabled' | 'unknown' | null {
  if (disabled === null) return 'unknown'
  return disabled.has(id) ? 'disabled' : null
}
