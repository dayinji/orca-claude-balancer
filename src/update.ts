// New releases for people who installed the plugin from its GitHub link. Orca updates a plugin
// installed from its plugin directory by itself; one installed from a Git link moves only when
// someone runs `orca plugin update`, and Orca's settings have no button for it. So the worker asks
// GitHub for the latest release now and then, says once per version that there is one, and runs
// `orca plugin update` when the person presses Update on the panel. It never passes --approve: a
// release that asks for more access waits for the person. Pure rules; GitHub and the CLI come in
// through UpdateIo (update-io.ts).
import { tr } from './i18n'

const MIN = 60_000
const H = 60 * MIN

/** Where the update state is kept in the plugin's storage. */
export const UPDATE_KEY = 'update'
/** A release check this often, plus up to CHECK_JITTER_MS so installs do not all ask at once. */
export const CHECK_EVERY_MS = 6 * H
export const CHECK_JITTER_MS = 30 * MIN
/** After a check that got no answer (offline, GitHub's rate limit), the next try; a later
 *  Retry-After wins, up to CHECK_EVERY_MS. */
export const RETRY_MS = H
/** A start this soon after the last try does not ask again (the worker restarts on reloads). */
export const FRESH_MS = H
/** The first check after a start waits this long, so the worker's own start goes first. */
export const START_DELAY_MS = 30_000
/** An update that began before a restart counts as still running for this long. */
export const PENDING_GRACE_MS = 10 * MIN

/** A published release: its version (the tag without `v`) and its page on GitHub. */
export type Release = { version: string; url: string }

/** This copy of the plugin as `orca plugin list` shows it. */
export type Install = {
  pluginKey: string
  version: string
  /** `git` (a link), `marketplace` (Orca's plugin directory), `local-path` (a folder), `bundled`,
   *  or `dev` (a development folder). */
  kind: string
  /** `owner/repo` when installed from a GitHub link; null otherwise. */
  repo: string | null
  /** The installed files' hash: a different one after a restart means an update replaced them. */
  contentHash: string | null
}

/** What GitHub answered about the latest release. */
export type CheckResult =
  /** A release (null: a draft, a pre-release or a tag that is not a version), and its ETag. */
  | { kind: 'release'; release: Release | null; etag: string | null }
  /** 304 to If-None-Match: the release seen last is still the latest. */
  | { kind: 'not-modified' }
  /** 404: nothing released yet. */
  | { kind: 'none' }
  /** 403 or 429: GitHub's rate limit for requests without a sign-in. */
  | { kind: 'limited'; retryAfterMs: number | null }
  | { kind: 'error'; message: string }

/** How `orca plugin update` ended. `timedOut`: the worker gave up waiting and ended it. */
export type CliRun = { exitCode: number | null; signal: string | null; timedOut: boolean; stdout: string; stderr: string }

export type UpdateIo = {
  /** This copy of the plugin, or null when Orca's list cannot say which one runs this code. */
  install(): Promise<Install | null>
  /** The latest release of `repo`; the ETag of the last answer makes an unchanged one cheap. */
  latest(repo: string, etag: string | null): Promise<CheckResult>
  /** `orca plugin update <pluginKey> --json`, never with --approve. */
  update(pluginKey: string): Promise<CliRun>
  /** Runs `fn` once after `ms`; the function it returns cancels that. */
  later(ms: number, fn: () => void): () => void
}

/** An update that was started: kept before the CLI runs, because Orca stops this worker when it
 *  replaces the plugin and the new version has to know where it came from. */
export type Pending = { from: string; to: string; at: number; fromHash: string | null }

/** What a release asks for beyond what the person approved, as Orca's approval_required says it. */
export type Growth = {
  capabilities: { kind: string; description: string | null }[]
  execution: string | null
  contributions: string[]
  moved: boolean
}

/** How the last update of `version` ended, when it did not replace the plugin. */
export type UpdateResult =
  | { kind: 'approval'; version: string; growth: Growth; command: string | null; at: number }
  | { kind: 'failed'; version: string; code: string; message: string; at: number }
  | { kind: 'unchanged'; version: string; reason: string; at: number }

export type UpdateState = {
  /** The last check, whatever it got, and when the next one is due. */
  checkedAt: number | null
  nextAt: number | null
  etag: string | null
  /** The latest release GitHub named. */
  latest: Release | null
  /** The newest version a notification went out for (one per version). */
  notified: string | null
  /** "Don't remind me about this version". */
  dismissed: string | null
  pending: Pending | null
  result: UpdateResult | null
}

export const EMPTY_UPDATE: UpdateState = {
  checkedAt: null,
  nextAt: null,
  etag: null,
  latest: null,
  notified: null,
  dismissed: null,
  pending: null,
  result: null
}

// ---- versions ----------------------------------------------------------------------------------

/** `1.3.22` or `v1.3.22`; null for anything else (pre-release suffixes included). */
export function parseVersion(text: unknown): [number, number, number] | null {
  if (typeof text !== 'string') return null
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Above 0 when `a` is newer than `b`; 0 when equal or either is not a version. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

/** `owner/repo` of a GitHub repository URL (https or ssh, with or without .git); else null. */
export function githubRepo(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const m = /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[/:]([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : null
}

/** How long GitHub asks to wait after a 403 or 429: Retry-After (seconds), else until
 *  X-RateLimit-Reset (epoch seconds); null when it names neither. */
export function githubRetryMs(retryAfter: string | null, reset: string | null, now: number): number | null {
  if (retryAfter && /^\d+$/.test(retryAfter.trim())) return Number(retryAfter.trim()) * 1000
  if (reset && /^\d+$/.test(reset.trim())) return Math.max(0, Number(reset.trim()) * 1000 - now)
  return null
}

/** The release in GitHub's answer to /releases/latest; null for a draft, a pre-release or a tag
 *  that is not a version. (GitHub already leaves both out of "latest"; this checks again.) */
export function releaseOf(body: unknown, repo: string): Release | null {
  if (!body || typeof body !== 'object') return null
  const b = body as { draft?: unknown; prerelease?: unknown; tag_name?: unknown; html_url?: unknown }
  if (b.draft === true || b.prerelease === true) return null
  const version = parseVersion(b.tag_name)
  if (!version) return null
  const page = typeof b.html_url === 'string' && b.html_url.startsWith(`https://github.com/${repo}/`) ? b.html_url : null
  return { version: version.join('.'), url: page ?? `https://github.com/${repo}/releases/tag/${String(b.tag_name).trim()}` }
}

// ---- which copy runs here ----------------------------------------------------------------------

type ListedPlugin = { pluginKey?: unknown; version?: unknown; isDev?: unknown; source?: { kind?: unknown; url?: unknown; contentHash?: unknown } | null }

/** This copy among `orca plugin list`'s plugins: the one whose installed files hold `path` (Orca
 *  keeps an install in a folder named by its content hash), else the only one with this plugin
 *  id. Null when that does not settle it, as with a development copy next to an installed one. */
export function installOf(plugins: unknown, self: { path: string; id: string }): Install | null {
  if (!Array.isArray(plugins)) return null
  const rows = (plugins as ListedPlugin[]).filter((p) => p && typeof p.pluginKey === 'string')
  const segments = self.path.split(/[\\/]/)
  const hashOf = (p: ListedPlugin) => (typeof p.source?.contentHash === 'string' && p.source.contentHash.length >= 16 ? p.source.contentHash : null)
  let row = rows.find((p) => p.isDev !== true && hashOf(p) !== null && segments.includes(hashOf(p)!))
  if (!row) {
    const same = rows.filter((p) => {
      const key = p.pluginKey as string
      return key.slice(key.indexOf('.') + 1) === self.id
    })
    if (same.length === 1) row = same[0]
  }
  if (!row) return null
  const kind = row.isDev === true ? 'dev' : typeof row.source?.kind === 'string' ? row.source.kind : 'unknown'
  return {
    pluginKey: row.pluginKey as string,
    version: typeof row.version === 'string' ? row.version : '',
    kind,
    repo: kind === 'git' ? githubRepo(row.source?.url) : null,
    contentHash: hashOf(row)
  }
}

/** Only a copy installed from a GitHub link is told about releases: Orca updates one from its
 *  plugin directory by itself, and a folder or development copy is someone's own. */
export function offersUpdates(install: Install | null): install is Install & { repo: string } {
  return install !== null && install.kind === 'git' && install.repo !== null
}

// ---- when to check -----------------------------------------------------------------------------

/** When the first check after a start runs: soon, unless one ran within FRESH_MS (then when it
 *  said the next is due). */
export function firstCheckAt(state: UpdateState, now: number): number {
  const soon = now + START_DELAY_MS
  if (state.checkedAt === null || now - state.checkedAt >= FRESH_MS) return soon
  return Math.max(soon, state.nextAt ?? state.checkedAt + CHECK_EVERY_MS)
}

/** The state after a check: what it found, and when the next one is due. `random` in [0, 1). */
export function afterCheck(state: UpdateState, result: CheckResult, now: number, random: number): UpdateState {
  const jitter = Math.floor(random * CHECK_JITTER_MS)
  if (result.kind === 'release') {
    return { ...state, checkedAt: now, nextAt: now + CHECK_EVERY_MS + jitter, etag: result.release ? result.etag : null, latest: result.release }
  }
  if (result.kind === 'not-modified') return { ...state, checkedAt: now, nextAt: now + CHECK_EVERY_MS + jitter }
  if (result.kind === 'none') return { ...state, checkedAt: now, nextAt: now + CHECK_EVERY_MS + jitter, etag: null, latest: null }
  const wait = Math.min(CHECK_EVERY_MS, Math.max(RETRY_MS, result.kind === 'limited' ? (result.retryAfterMs ?? 0) : 0))
  return { ...state, checkedAt: now, nextAt: now + wait + Math.floor(jitter / 6) }
}

/** The release to tell the person about: newer than this copy, not dismissed; else null. */
export function newer(state: UpdateState, current: string): Release | null {
  const latest = state.latest
  if (!latest || compareVersions(latest.version, current) <= 0 || state.dismissed === latest.version) return null
  return latest
}

/** Whether a check's release deserves the one notification it gets. */
export function shouldNotify(state: UpdateState, current: string): boolean {
  const release = newer(state, current)
  return release !== null && state.notified !== release.version && state.pending === null
}

// ---- what an update did ------------------------------------------------------------------------

export type Outcome =
  /** Installed: Orca replaces the plugin and starts the new version (which says so). */
  | { kind: 'updated'; version: string }
  /** Orca found nothing newer for this install (a commit or branch it follows), or installed the
   *  same version again. */
  | { kind: 'unchanged'; reason: string }
  | { kind: 'approval'; growth: Growth; command: string | null }
  | { kind: 'failed'; code: string; message: string }
  /** The CLI was ended from outside: this worker is being replaced. Nothing to record. */
  | { kind: 'interrupted' }

/** The JSON the CLI printed (stdout, else stderr); null when there is none. */
function cliJson(run: CliRun): any {
  for (const text of [run.stdout, run.stderr]) {
    const trimmed = text.trim()
    if (!trimmed) continue
    try {
      return JSON.parse(trimmed)
    } catch {
      const start = trimmed.indexOf('{')
      const end = trimmed.lastIndexOf('}')
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(trimmed.slice(start, end + 1))
        } catch {
          // Not JSON; try the other stream.
        }
      }
    }
  }
  return null
}

const firstLine = (text: string, max = 240) => {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** What Orca's approval_required data says the release asks for. */
export function growthOf(data: any): Growth {
  const growth = data?.update?.growth
  const described = new Map<string, string>()
  for (const c of Array.isArray(data?.grants?.capabilities) ? data.grants.capabilities : []) {
    if (typeof c?.kind === 'string' && typeof c?.description === 'string') described.set(c.kind, c.description)
  }
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [])
  return {
    capabilities: strings(growth?.capabilities).map((kind) => ({ kind, description: described.get(kind) ?? null })),
    execution: typeof growth?.execution === 'string' ? growth.execution : null,
    contributions: strings(growth?.contributions),
    moved: !!data?.update?.repositoryMoved
  }
}

/** The command that approves and updates, as Orca printed it, for a terminal (without --json). */
export function approveCommand(data: any, pluginKey: string): string | null {
  if (typeof data?.command === 'string' && data.command.includes('--approve')) {
    return data.command.replace(/\s--json(?=\s|$)/g, '').trim()
  }
  const fingerprint = typeof data?.approvalFingerprint === 'string' ? data.approvalFingerprint : null
  return fingerprint && /^[A-Za-z0-9._-]+$/.test(fingerprint) ? `orca plugin update ${pluginKey} --approve ${fingerprint}` : null
}

/** How `orca plugin update` ended, for a copy at `current`. */
export function outcomeOf(run: CliRun, pluginKey: string, current: string): Outcome {
  const json = cliJson(run)
  if (run.timedOut) return { kind: 'failed', code: 'timeout', message: 'orca plugin update did not answer within 10 minutes' }
  if (!json) {
    if (run.signal) return { kind: 'interrupted' }
    const said = firstLine(run.stderr) || firstLine(run.stdout)
    return { kind: 'failed', code: 'cli', message: said || `orca exited with ${run.exitCode ?? 'an error'}` }
  }
  if (json.ok === true) {
    const result = json.result ?? {}
    const reason = typeof result.reason === 'string' ? result.reason : ''
    if (result.status === 'updated') {
      const version = typeof result.version === 'string' ? result.version : ''
      if (compareVersions(version, current) > 0) return { kind: 'updated', version }
      return { kind: 'unchanged', reason: version ? `Orca installed ${version} again.` : reason }
    }
    if (result.status === 'up-to-date' || result.status === 'pinned') return { kind: 'unchanged', reason }
    return { kind: 'failed', code: typeof result.status === 'string' ? result.status : 'unknown', message: reason || 'unexpected answer from orca plugin update' }
  }
  const error = json.error ?? {}
  const code = typeof error.code === 'string' ? error.code : 'unknown'
  if (code === 'approval_required' || code === 'approval_stale') {
    return { kind: 'approval', growth: growthOf(error.data), command: approveCommand(error.data, pluginKey) }
  }
  return { kind: 'failed', code, message: firstLine(typeof error.message === 'string' ? error.message : '') || code }
}

/** The state after an update ended in this worker. `updated` keeps the pending record: the new
 *  version reads it when it starts. */
export function afterOutcome(state: UpdateState, outcome: Outcome, now: number): UpdateState {
  const version = state.pending?.to ?? state.latest?.version ?? ''
  switch (outcome.kind) {
    case 'updated':
    case 'interrupted':
      return state
    case 'unchanged':
      return { ...state, pending: null, result: { kind: 'unchanged', version, reason: outcome.reason, at: now } }
    case 'approval':
      return { ...state, pending: null, result: { kind: 'approval', version, growth: outcome.growth, command: outcome.command, at: now } }
    case 'failed':
      return { ...state, pending: null, result: { kind: 'failed', version, code: outcome.code, message: outcome.message, at: now } }
  }
}

/** On a start with an update pending: `updated` when this is a newer version (say so once),
 *  `unchanged` when Orca put other files of the same version in place, `waiting` while an update
 *  begun before the restart may still finish, `lost` past that. */
export function pendingOnStart(pending: Pending, install: Install, now: number): 'updated' | 'unchanged' | 'waiting' | 'lost' {
  if (install.version !== pending.from) return 'updated'
  if (pending.fromHash && install.contentHash && install.contentHash !== pending.fromHash) return 'unchanged'
  return now - pending.at < PENDING_GRACE_MS ? 'waiting' : 'lost'
}

// ---- storage -----------------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === 'string' ? v : null)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function storedGrowth(raw: any): Growth {
  const caps = Array.isArray(raw?.capabilities) ? raw.capabilities : []
  return {
    capabilities: caps.filter((c: any) => typeof c?.kind === 'string').map((c: any) => ({ kind: c.kind, description: str(c.description) })),
    execution: str(raw?.execution),
    contributions: Array.isArray(raw?.contributions) ? raw.contributions.filter((s: unknown) => typeof s === 'string') : [],
    moved: raw?.moved === true
  }
}

function storedResult(raw: any): UpdateResult | null {
  const version = str(raw?.version)
  const at = num(raw?.at)
  if (!version || at === null) return null
  if (raw.kind === 'approval') return { kind: 'approval', version, growth: storedGrowth(raw.growth), command: str(raw.command), at }
  if (raw.kind === 'failed') return { kind: 'failed', version, code: str(raw.code) ?? 'unknown', message: str(raw.message) ?? '', at }
  if (raw.kind === 'unchanged') return { kind: 'unchanged', version, reason: str(raw.reason) ?? '', at }
  return null
}

/** The update state as stored, with anything unreadable left out. */
export function storedUpdate(raw: unknown): UpdateState {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_UPDATE }
  const r = raw as any
  const latest = parseVersion(r.latest?.version) && str(r.latest?.url) ? { version: r.latest.version as string, url: r.latest.url as string } : null
  const p = r.pending
  const pending =
    p && str(p.from) && str(p.to) && num(p.at) !== null ? { from: p.from as string, to: p.to as string, at: p.at as number, fromHash: str(p.fromHash) } : null
  return {
    checkedAt: num(r.checkedAt),
    nextAt: num(r.nextAt),
    etag: str(r.etag),
    latest,
    notified: str(r.notified),
    dismissed: str(r.dismissed),
    pending,
    result: storedResult(r.result)
  }
}

// ---- what the panel shows ----------------------------------------------------------------------

/** The panel's update line: a newer release and what became of pressing Update. */
export type UpdateView = {
  state: 'available' | 'updating' | 'approval' | 'failed' | 'unchanged'
  current: string
  version: string
  /** The release page. */
  url: string
  /** The repository page, to install again from. */
  repoUrl: string
  growth?: Growth
  /** approval: the command that approves and updates. */
  command?: string | null
  /** failed: Orca's error code and message; unchanged: Orca's reason. */
  code?: string
  message?: string
}

/** What the panel shows about updates; null when there is nothing to say. */
export function updateView(state: UpdateState, install: Install | null, now: number): UpdateView | null {
  if (!offersUpdates(install)) return null
  const base = { current: install.version, repoUrl: `https://github.com/${install.repo}` }
  const pending = state.pending
  if (pending && now - pending.at < PENDING_GRACE_MS && pending.from === install.version) {
    const url = state.latest?.version === pending.to ? state.latest.url : `https://github.com/${install.repo}/releases`
    return { ...base, state: 'updating', version: pending.to, url }
  }
  const release = newer(state, install.version)
  if (!release) return null
  const result = state.result?.version === release.version ? state.result : null
  if (!result) return { ...base, state: 'available', version: release.version, url: release.url }
  if (result.kind === 'approval') return { ...base, state: 'approval', version: release.version, url: release.url, growth: result.growth, command: result.command }
  if (result.kind === 'failed') return { ...base, state: 'failed', version: release.version, url: release.url, code: result.code, message: result.message }
  return { ...base, state: 'unchanged', version: release.version, url: release.url, message: result.reason }
}

// ---- words -------------------------------------------------------------------------------------

const CONTRIBUTION_WORDS: Record<string, [string, string]> = {
  commands: ['commands', '命令'],
  keybindings: ['shortcuts', '快捷键'],
  panels: ['panels', '面板'],
  settings: ['settings', '设置项'],
  statusBarItems: ['status bar items', '状态栏项'],
  events: ['events', '事件'],
  hooks: ['hooks', '钩子'],
  customEditors: ['editors', '编辑器'],
  newFiles: ['new-file entries', '新建文件项'],
  mcpServers: ['MCP servers', 'MCP 服务'],
  vmRecipes: ['VM recipes', 'VM 配方']
}

/** What a release asks for, one short item each. */
export function growthWords(growth: Growth): string[] {
  const words = growth.capabilities.map((c) => (c.description ? `${c.kind} (${c.description})` : c.kind))
  if (growth.execution) words.push(tr(`execution level ${growth.execution}`, `执行级别 ${growth.execution}`))
  for (const point of growth.contributions) {
    const [en, zh] = CONTRIBUTION_WORDS[point] ?? [point, point]
    words.push(tr(`new ${en}`, `新的${zh}`))
  }
  if (growth.moved) words.push(tr('a different repository', '换了仓库'))
  return words
}

/** Why an update failed, in plain words, before Orca's own message. */
export function failureWords(code: string): string {
  switch (code) {
    case 'git_auth_failed':
      return tr('Orca could not read the repository on GitHub.', 'Orca 读不到 GitHub 上的仓库。')
    case 'timeout':
      return tr('Orca did not answer within 10 minutes.', 'Orca 10 分钟内没有答复。')
    case 'cli':
      return tr("The plugin could not run Orca's command line tool.", '插件没能运行 Orca 的命令行工具。')
    case 'lost':
      return tr('The plugin restarted before the update finished, and the version did not change.', '更新还没结束插件就重启了，版本没有变。')
    case 'plugin_not_found':
      return tr('Orca no longer lists this plugin as installed.', 'Orca 里已经找不到这个插件的安装记录。')
    default:
      return tr('Orca could not update it.', 'Orca 没能完成更新。')
  }
}

/** The notification for a newer release (once per version). */
export function availableNotice(version: string): { title: string; body: string } {
  return {
    title: tr(`Claude Balancer ${version} is out`, `Claude Balancer 有新版本 ${version}`),
    body: tr('Open the Claude quota panel and press Update at the top.', '打开「Claude 额度」面板，点顶部的「更新」。')
  }
}

/** The notification the new version shows when it starts after an update. */
export function updatedNotice(version: string): { title: string; body: string } {
  return {
    title: tr(`Claude Balancer updated to ${version}`, `Claude Balancer 已更新到 ${version}`),
    body: tr('Your settings and switching carry on as before.', '设置和自动换号都照旧。')
  }
}
