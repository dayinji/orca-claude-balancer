// Accounts the person disabled in the panel: kept for something else, so the plugin never makes one
// the default and never moves a session onto it. Their usage is still read and their sign-in still
// renewed, exactly as for any other account.
//
// A mark belongs to the team (Orca's `organizationUuid`), because the quota does: signing in again
// (`orca account add`, then removing the old entry) gives the account a new Orca id, and the same
// team under a new id is still disabled. An account Orca gives no team for is marked by its id.
// Kept in the plugin's storage, not in its settings, so the manifest stays as it is:
// `disabledAccounts` is the list of account ids (all that 1.3.31 wrote, and still read by it),
// `disabledTeams` maps each disabled team to the ids seen for it. Pure rules; the worker owns them.
import { tr } from './i18n'

export const DISABLED_KEY = 'disabledAccounts'
export const DISABLED_TEAMS_KEY = 'disabledTeams'

/** What is disabled. `teams`: each disabled team, with the Orca account ids seen for it (kept so
 *  that 1.3.31 still holds them disabled, and to tell an account whose team Orca does not give at
 *  the moment). `ids`: accounts marked by id alone, which no team has been found for yet: an
 *  account Orca gives no team for, or an id 1.3.31 stored. An id is never in both. */
export type Marks = { ids: Set<string>; teams: Map<string, Set<string>> }

/** An account as Orca lists it, as far as the marks care. */
export type Listed = { id: string; organizationUuid: string | null }

const isId = (value: unknown): value is string => typeof value === 'string' && value !== ''

const copyOf = (marks: Marks): Marks => ({ ids: new Set(marks.ids), teams: new Map([...marks.teams].map(([team, seen]) => [team, new Set(seen)])) })

/** The stored marks: none when nothing was ever stored, null when what is there cannot be read as
 *  marks (it is then not known who is disabled, and nothing switches until the person starts the
 *  list over). `teams` is absent after an update from 1.3.31: its ids are all there is. The stored
 *  list of ids also holds every id seen for a team (marksToStore); those belong to their team. */
export function storedMarks(ids: unknown, teams: unknown): Marks | null {
  const marks: Marks = { ids: new Set(), teams: new Map() }
  if (ids !== undefined && ids !== null) {
    if (!Array.isArray(ids)) return null
    for (const id of ids) if (isId(id)) marks.ids.add(id)
  }
  if (teams !== undefined && teams !== null) {
    if (typeof teams !== 'object' || Array.isArray(teams)) return null
    for (const [team, seen] of Object.entries(teams)) {
      if (team === '') continue
      marks.teams.set(team, new Set(Array.isArray(seen) ? seen.filter(isId) : []))
    }
  }
  for (const seen of marks.teams.values()) for (const id of seen) marks.ids.delete(id)
  return marks
}

/** What to store for the marks: the ids (with every id seen for a disabled team, so that 1.3.31
 *  still holds them disabled), and the teams. */
export function marksToStore(marks: Marks): { ids: string[]; teams: Record<string, string[]> } {
  const ids = new Set(marks.ids)
  const teams: Record<string, string[]> = {}
  for (const [team, seen] of marks.teams) {
    teams[team] = [...seen]
    for (const id of seen) ids.add(id)
  }
  return { ids: [...ids], teams }
}

/** The disabled team an id was last seen under, if any. */
function teamOfMarked(id: string, marks: Marks): string | null {
  for (const [team, seen] of marks.teams) if (seen.has(id)) return team
  return null
}

/** Whether an account is disabled. `team`: its organizationUuid as Orca lists it now, null when
 *  Orca gives none or has not listed it.
 *  - With a team, the team decides: the account is disabled when its team is, under whichever Orca
 *    id, and enabled when it is not, even if the same entry used to be a disabled team's (signed in
 *    again as another team). Its id counts only while no team was found for it yet (learnMarks does
 *    that as soon as Orca lists it).
 *  - Without a team, the id decides: marked by id, or last seen under a disabled team. */
export function isOff(id: string, team: string | null, marks: Marks): boolean {
  if (team !== null) return marks.teams.has(team) || marks.ids.has(id)
  return marks.ids.has(id) || teamOfMarked(id, marks) !== null
}

/** The marks after Orca listed `accounts`, or null when nothing is new. Done before anything is
 *  picked from that list:
 *  - an id marked alone that now has a team marks that team (the list 1.3.31 stored had ids only);
 *  - an id seen under one team and listed under another now is that other team's: it is taken out
 *    of the first one's ids, and the other team is not disabled because of it;
 *  - every account of a disabled team is noted under it (the same team signed in again).
 *  No team's mark is ever taken away here: a team missing from the list (removed for now, a failed
 *  or empty read) stays disabled, with or without ids. */
export function learnMarks(marks: Marks, accounts: readonly Listed[]): Marks | null {
  let next: Marks | null = null
  const edit = (): Marks => (next ??= copyOf(marks))
  for (const { id, organizationUuid: team } of accounts) {
    if (!team || !(next ?? marks).ids.has(id)) continue
    const to = edit()
    to.ids.delete(id)
    to.teams.set(team, (to.teams.get(team) ?? new Set<string>()).add(id))
  }
  for (const { id, organizationUuid: team } of accounts) {
    if (!team) continue
    for (const [other, seen] of (next ?? marks).teams) {
      if (other !== team && seen.has(id)) edit().teams.get(other)!.delete(id)
    }
    const seen = (next ?? marks).teams.get(team)
    if (seen && !seen.has(id)) edit().teams.get(team)!.add(id)
  }
  return next
}

/** The marks after Disable (`off`) or Enable on account `id`. It counts for the whole team the
 *  account is in now: disabling marks the team and every listed account of it; enabling takes away
 *  the team and every id seen for it, whichever of its accounts was pressed. `teamOf`: each listed
 *  account's team. An account without a team is marked by its id. */
export function toggleMarks(marks: Marks, id: string, off: boolean, teamOf: ReadonlyMap<string, string | null>): Marks {
  const next = copyOf(marks)
  const team = teamOf.get(id) ?? teamOfMarked(id, marks)
  const mates = team ? [...teamOf].filter(([, other]) => other === team).map(([mate]) => mate) : []
  if (off) {
    if (!team) {
      next.ids.add(id)
      return next
    }
    const seen = next.teams.get(team) ?? new Set<string>()
    for (const mate of [id, ...mates]) {
      seen.add(mate)
      next.ids.delete(mate)
      for (const [other, theirs] of next.teams) if (other !== team) theirs.delete(mate)
    }
    next.teams.set(team, seen)
    return next
  }
  next.ids.delete(id)
  if (team) {
    for (const mate of mates) next.ids.delete(mate)
    next.teams.delete(team)
  }
  return next
}

/** The ids that are disabled among `ids` (every account known: listed now, or shown in the panel). */
export function disabledIds(marks: Marks, ids: Iterable<string>, teamOf: ReadonlyMap<string, string | null>): Set<string> {
  const out = new Set<string>()
  for (const id of ids) if (isOff(id, teamOf.get(id) ?? null, marks)) out.add(id)
  return out
}

/** Why the list is not known: 'unread' (the storage could not be read; read again at every
 *  refresh), 'corrupt' (it holds something that is not a list). */
export type DisabledProblem = 'unread' | 'corrupt'

/** What "one account" is for the rule that one stays enabled: its team, or itself without one.
 *  Two entries of one team are one. */
export function groupOf(id: string, teamOf: ReadonlyMap<string, string | null>): string {
  return teamOf.get(id) ?? id
}

/** Whether another team than `id`'s has an enabled account among `ids`. */
function otherEnabled(id: string, ids: readonly string[], disabled: ReadonlySet<string>, teamOf: ReadonlyMap<string, string | null>): boolean {
  const mine = groupOf(id, teamOf)
  return ids.some((other) => !disabled.has(other) && groupOf(other, teamOf) !== mine)
}

/** Why `id` cannot be disabled now, or null when it can: it must be a listed account, and one
 *  team has to stay enabled (disabling counts for every account of `id`'s team). `ids`: every
 *  account Orca lists; `disabled`: those of them that are disabled. */
export function cannotDisable(id: string, ids: readonly string[], disabled: ReadonlySet<string>, teamOf: ReadonlyMap<string, string | null> = new Map()): string | null {
  if (!ids.includes(id)) return tr('Orca no longer lists this account', 'Orca 里已经没有这个账号')
  if (disabled.has(id)) return null
  if (!otherEnabled(id, ids, disabled, teamOf)) return lastEnabledReason()
  return null
}

/** Whether `id` is of the only enabled team among `ids`. */
export function isLastEnabled(id: string, ids: readonly string[], disabled: ReadonlySet<string>, teamOf: ReadonlyMap<string, string | null> = new Map()): boolean {
  return !disabled.has(id) && ids.includes(id) && !otherEnabled(id, ids, disabled, teamOf)
}

export function lastEnabledReason(): string {
  return tr('One account has to stay enabled: enable another one first', '至少要留一个启用的号：先启用别的号，才能禁用它')
}
