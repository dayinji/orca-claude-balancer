// The plugin's worker: refreshes every account's usage on a timer, keeps the status bar current,
// picks the default account for new Claude sessions, and runs 「换号续聊」. Orca keeps it running
// while the plugin is enabled because it owns a status bar item.
import type { OrcaWorkerApi } from 'orca/worker'
import { realBackend, setBackendLog, type Backend } from './backend'
import { getLang, langOf, setLang, tr, type Lang } from './i18n'
import { effectiveLang, normalizePrefs, REFRESH_CHOICES, type Prefs } from './prefs'
import type { Snapshot } from './protocol'
import type { RenewRecord } from './renew'
import { lastFailure, newUnrenewedWatch, storedRenewals, watchUnrenewed, withRenewal } from './renew-watch'
import {
  DEFAULT_RULES,
  decide,
  displayTeam,
  effectiveRules,
  fastPollFrom,
  failover,
  nextPoll,
  looksLimited,
  promptState,
  pct,
  pickBest,
  compactTooltip,
  rank,
  signInLeft,
  signInsExpiringSoon,
  type AccountUsage,
  type Rules
} from './scoring'

const STATUS_ITEM = 'usage'
const SNAPSHOT_KEY = 'snapshot'
const LOCALE_KEY = 'locale'
/** The first-open welcome card: 'pending' until Got it (auto-switch waits), 'again' when shown
 *  again from Settings (auto-switch does not wait), 'done' once dismissed. */
const WELCOME_KEY = 'welcome'
/** The last 100 renewal outcomes (time, account, result, method, reason); never a token. */
const RENEWALS_KEY = 'renewals'
type WelcomeState = 'pending' | 'again' | 'done'
/** Re-check the current account at most this often when an agent stops for a person. */
const LIMIT_CHECK_MS = 2 * 60_000
/** How long an account's last good numbers stand in when a refresh fails (e.g. 429). */
const STALE_MS = 60 * 60_000
/** Remind about one account's coming sign-in expiry at most this often. */
const SIGN_IN_NOTICE_MS = 24 * 60 * 60_000
/** A stored snapshot younger than this is shown at startup without refreshing. */
const STARTUP_FRESH_MS = 3 * 60_000
/** Tell the person about one session's limit at most this often. */
const LIMIT_NOTICE_MS = 30 * 60_000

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

type RefreshOptions = { autoSelect?: boolean; currentOnly?: boolean }

/** Tests swap the keychain, CLI and network for a fake through this global. */
function backend(): Backend {
  return (globalThis as { __claudeBalancerBackend?: Backend }).__claudeBalancerBackend ?? realBackend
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let stopTimer: (() => void) | null = null
/** Bumped by each activate and by deactivate, so a startup that finishes late arms nothing. */
let generation = 0

export default function activate(orca: OrcaWorkerApi): void {
  setBackendLog((line) => orca.log(line))
  const mine = ++generation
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
  backend().onRenewal?.((entry) => {
    if (mine !== generation) return
    renewals = withRenewal(renewals, entry)
    void orca.storage
      .set(RENEWALS_KEY, renewals)
      .catch((error) => orca.log(`renewal history not saved: ${error instanceof Error ? error.message : String(error)}`))
  })

  /** The person's settings, with the leave thresholds raised to the candidate limits if below. */
  async function settings(): Promise<Settings> {
    const all = await orca.settings.get()
    const rules = effectiveRules({
      fiveHourSkip: num(all.fiveHourSkip, DEFAULT_RULES.fiveHourSkip),
      sevenDaySkip: num(all.sevenDaySkip, DEFAULT_RULES.sevenDaySkip),
      switchMarginPercent: num(all.switchMarginPercent, DEFAULT_RULES.switchMarginPercent),
      leaveFiveHour: num(all.leaveFiveHour, DEFAULT_RULES.leaveFiveHour),
      leaveSevenDay: num(all.leaveSevenDay, DEFAULT_RULES.leaveSevenDay)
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
    snapshot = {
      ...next,
      prefs: { ...rules.prefs, refreshMinutes: rules.refreshMinutes },
      welcome: welcome === 'pending' ? 'first' : welcome === 'again' ? 'again' : null
    }
    next = snapshot
    orca.panels.post('usage.changed', snapshot)
    await orca.storage.set(SNAPSHOT_KEY, snapshot)
    await paintStatusBar()
    return snapshot
  }

  async function paintStatusBar(): Promise<void> {
    const rules = await settings()
    const row = current()
    const time = snapshot.refreshedAt
      ? new Date(snapshot.refreshedAt).toLocaleTimeString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' })
      : null
    const when = time ? tr(`updated ${time}`, `更新 ${time}`) : tr('not refreshed yet', '尚未刷新')
    const auto = rules.autoSwitch
      ? tr(`leave at 5h ${rules.leaveFiveHour}% · gap ${rules.switchMarginPercent}%`, `切走5h≥${rules.leaveFiveHour}% · 门槛${rules.switchMarginPercent}%`)
      : tr('Auto-switch is off', '自动切换已关闭')
    const footer = `${auto}\n${when} · ${tr('click to refresh', '点击刷新')}`
    const tooltip = compactTooltip(snapshot.rows, snapshot.currentId, rules, Date.now(), footer)
    let text = tr('Claude quota…', 'Claude 额度…')
    let tone: 'neutral' | 'warning' | 'danger' = 'neutral'
    if (snapshot.platform && snapshot.platform !== 'darwin') {
      text = tr('Claude quota: macOS only', 'Claude 额度：仅支持 macOS')
    } else if (snapshot.error && !row) {
      text = tr('Claude quota: error', 'Claude 额度：出错')
      tone = 'danger'
    } else if (row) {
      const system = snapshot.currentIsSystem ? tr(' (system)', '(系统)') : ''
      text = row.error
        ? `${displayTeam(row.team)}${system} ${tr('no data', '无数据')}`
        : `${displayTeam(row.team)}${system} · 5h ${pct(row.fiveHour)} · 7d ${pct(row.sevenDay)}`
      if ((row.fiveHour ?? 0) >= 99 || (row.sevenDay ?? 0) >= 99) tone = 'danger'
      else if (row.skip || row.error) tone = 'warning'
    } else if (snapshot.refreshedAt && snapshot.rows.length === 0) {
      text = tr('Claude quota: add accounts', 'Claude 额度：先添加账号')
    }
    try {
      await orca.host.call('statusBar.update', { id: STATUS_ITEM, text, tone, tooltip, icon: 'gauge' })
    } catch (error) {
      orca.log(`status bar update failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Reads usage (every account, or only the current one on a fast poll) and, when allowed, moves
   *  the default: at once when it ran out (failover), else to a clearly better account. */
  function refresh(options: RefreshOptions = {}): Promise<Snapshot> {
    // Answer once the next poll is armed, so the snapshot says whether fast polling is on.
    inFlight ??= doRefresh(options)
      .finally(async () => {
        inFlight = null
        await schedule().catch((error) => orca.log(`schedule failed: ${error instanceof Error ? error.message : String(error)}`))
      })
      .then(() => snapshot)
    return inFlight
  }

  async function doRefresh(options: RefreshOptions): Promise<Snapshot> {
    if (process.platform !== 'darwin') {
      // Claude Code keeps its sign-in in the macOS keychain only there; nothing to read elsewhere.
      return await publish({ ...snapshot, platform: process.platform, refreshing: false, refreshedAt: Date.now() })
    }
    snapshot = { ...snapshot, refreshing: true }
    orca.panels.post('usage.changed', snapshot)
    const rules = await settings()
    try {
      const list = await backend().listAccounts()
      const now = Date.now()
      let currentId = list.selectedId ?? list.systemTwinId
      let currentIsSystem = list.selectedId === null
      const previous = new Map(snapshot.rows.map(({ score: _s, skip: _k, ...row }) => [row.id, row]))
      const fetchNow = options.currentOnly
        ? list.accounts.filter((a) => a.id === currentId || !previous.has(a.id))
        : list.accounts
      const read = await Promise.all(fetchNow.map((a) => backend().usage(a)))
      const fetched = new Map(read.map((u) => [u.id, carryOver(u, now)]))
      let usages: AccountUsage[] = list.accounts.map(
        (a) => fetched.get(a.id) ?? { ...previous.get(a.id)!, team: a.team }
      )
      let lastDecision = snapshot.lastDecision
      let lastFailover = snapshot.lastFailover ?? null

      // A manual "pick now" (options.autoSelect) still acts with the master switch off; the timer never does.
      // A new user's welcome card holds automatic switching until they press Got it.
      const mayAct = (rules.autoSwitch && welcome !== 'pending') || options.autoSelect === true
      const ranOut = rules.autoFailover ? failover(usages, currentId, rules, now) : null
      if (ranOut && !mayAct && welcome !== 'pending') {
        suggestOff(usages, currentId, ranOut.reason, ranOut.switchTo?.team ?? null)
      }
      if (ranOut && mayAct && options.currentOnly && fetchNow.length < list.accounts.length) {
        // Pick the replacement from fresh numbers, not minute-old ones.
        return await doRefresh({ ...options, currentOnly: false })
      }
      if (ranOut?.switchTo && mayAct) {
        const from = usages.find((u) => u.id === currentId)?.team ?? tr('system sign-in', '系统账号')
        const to = ranOut.switchTo.team
        await backend().selectAccount(ranOut.switchTo.id)
        lastFailover = { at: now, from, to, reason: ranOut.reason }
        lastDecision = tr(`Out of quota, switched to ${displayTeam(to)}`, `额度用完，已自动切到 ${displayTeam(to)}`)
        orca.log(`failover: ${from} -> ${to} (${ranOut.reason})`)
        void notify(
          tr(`Claude default switched to ${displayTeam(to)}`, `Claude 默认账号已切到 ${displayTeam(to)}`),
          tr(
            `${displayTeam(from)}: ${ranOut.reason}. New sessions and idle Chats now use ${displayTeam(to)}; Chats with "auto-continue after the usage limit" on continue there.`,
            `${displayTeam(from)} ${ranOut.reason}，新会话和空闲的 Chat 会改用 ${displayTeam(to)}；开着「额度重置后自动继续」的 Chat 会在新账号上继续。`
          )
        )
        currentId = ranOut.switchTo.id
        currentIsSystem = false
      } else if (ranOut && mayAct) {
        orca.log(`failover: current account ${ranOut.reason}, but no candidate to switch to`)
      } else if (!ranOut && mayAct && (options.autoSelect ?? rules.autoSelect) && !options.currentOnly && usages.length > 0) {
        const decision = decide(usages, currentId, rules, now)
        if (decision.switchTo) {
          await backend().selectAccount(decision.switchTo.id)
          const from = usages.find((u) => u.id === currentId)?.team ?? tr('system sign-in', '系统账号')
          lastDecision = tr(`Switched to ${displayTeam(decision.switchTo.team)}`, `已自动切到 ${displayTeam(decision.switchTo.team)}`)
          orca.log(`auto-select: ${from} -> ${decision.switchTo.team} (${decision.reason})`)
          currentId = decision.switchTo.id
          currentIsSystem = false
        } else {
          orca.log(`auto-select: no switch (${decision.reason})`)
        }
      }
      orca.log(
        `${options.currentOnly ? 'fast poll' : 'refresh'}: ${[...fetched.values()]
          .map((u) =>
            u.error ? `${u.team} no data` : `${u.team} 5h ${pct(u.fiveHour)} 7d ${pct(u.sevenDay)}${u.stale ? ' (old)' : ''}`
          )
          .join('; ')}`
      )
      warnSignIns(usages, now)
      warnUnrenewed(read, list.accounts, now)
      return await publish({
        rows: rank(usages, rules, now),
        currentId,
        currentIsSystem,
        refreshedAt: now,
        refreshing: false,
        lastDecision,
        lastFailover,
        fastPolling: snapshot.fastPolling ?? false,
        autoSwitch: rules.autoSwitch,
        platform: process.platform,
        error: null,
        rules: {
          fiveHourSkip: rules.fiveHourSkip,
          sevenDaySkip: rules.sevenDaySkip,
          switchMarginPercent: rules.switchMarginPercent,
          leaveFiveHour: rules.leaveFiveHour,
          leaveSevenDay: rules.leaveSevenDay
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      orca.log(`refresh failed: ${message}`)
      return await publish({ ...snapshot, refreshing: false, error: message })
    }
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
    const why = lastFailure(renewals, teams)
    orca.log(`quota unreadable for 30 min, sign-in not renewed: ${teams.join(', ')}${why ? ` (${why})` : ''}`)
    void notify(
      tr(`No quota for ${names}: sign-in not renewed`, `${names} 读不到额度：登录没续上`),
      tr(
        `Claude Code has not renewed ${teams.length > 1 ? 'these sign-ins' : 'this sign-in'} for over 30 minutes${why ? ` (${why})` : ''}. ` +
          'Start Claude once on the account to renew it, and check that the claude command is installed and up to date. The plugin keeps retrying.',
        `Claude Code 已经超过 30 分钟没能续上${teams.length > 1 ? '这些账号' : '这个账号'}的登录${why ? `（${why}）` : ''}。` +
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

  /** A failed read keeps the account's last good numbers for a while, marked stale. */
  function carryOver(usage: AccountUsage, now: number): AccountUsage {
    if (!usage.error) return { ...usage, fetchedAt: now }
    const previous = snapshot.rows.find((row) => row.id === usage.id)
    if (!previous || previous.error || !previous.fetchedAt || now - previous.fetchedAt > STALE_MS) {
      return usage
    }
    const { score: _score, skip: _skip, ...numbers } = previous
    const signIn = usage.signInExpiresAt === undefined ? {} : { signInExpiresAt: usage.signInExpiresAt }
    return { ...numbers, ...signIn, stale: usage.error }
  }

  /** Re-words what the worker wrote (skip reasons, status bar) after a language or pref change. */
  async function reword(): Promise<Snapshot> {
    const rules = await settings()
    return await publish({ ...snapshot, rows: rank(snapshot.rows, rules, Date.now()) })
  }

  /** The master switch, kept in the `autoSwitch` setting so Settings shows it too. */
  async function setAutoSwitch(on: boolean): Promise<Snapshot> {
    await orca.settings.set('autoSwitch', on)
    orca.log(`auto-switch ${on ? 'on' : 'off'}`)
    return await publish({ ...snapshot, autoSwitch: on })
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
    await backend().selectAccount(id)
    const team = snapshot.rows.find((row) => row.id === id)?.team ?? id
    orca.log(`manual select: ${team}`)
    return await publish({
      ...snapshot,
      currentId: id,
      currentIsSystem: false,
      lastDecision: tr(`Set ${displayTeam(team)} by hand`, `已手动切到 ${displayTeam(team)}`)
    })
  }

  /** Arms the next refresh: in a minute (current account only) while the current account is at
   *  90%+ of its 5h window, else after the normal interval (every account). */
  async function schedule(): Promise<void> {
    const rules = await settings()
    if (mine !== generation) return
    if (timer) clearTimeout(timer)
    // An interval of 0 is manual only: no timed full refresh, but fast polling near the limit stays.
    const base = rules.refreshMinutes > 0 ? rules.refreshMinutes * 60_000 : Number.POSITIVE_INFINITY
    const next = nextPoll(current(), base, fastMs, rules)
    fastMs = next.fast ? next.delayMs : null
    if ((snapshot.fastPolling ?? false) !== next.fast) {
      snapshot = { ...snapshot, fastPolling: next.fast }
      orca.log(next.fast ? `current account 5h >= ${fastPollFrom(rules)}%, checking every minute` : 'back to the normal interval')
      orca.panels.post('usage.changed', snapshot)
    }
    timer = Number.isFinite(next.delayMs) ? setTimeout(() => void refresh({ currentOnly: next.fast }), next.delayMs) : null
    stopTimer = () => timer && clearTimeout(timer)
  }

  async function notify(title: string, body: string): Promise<void> {
    try {
      await orca.host.call('notifications.show', { title, body })
    } catch (error) {
      orca.log(`notification failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 「换号续聊」: move the focused workspace's Claude session to the freest account. */
  async function switchAndResume(only?: string): Promise<string> {
    const context = await orca.host.call('workspace.readContext')
    const workspaceId = only ?? context?.workspaceId
    if (!workspaceId) return fail(tr('No workspace is focused: open the workspace whose session you want to resume, then run this again.', '没有聚焦的工作区：先点开要续聊的工作区再执行。'))
    const { agents } = await orca.host.call('agents.list', { workspaceId })
    const claude = agents.filter((a) => a.agent === 'claude')
    const inTerminal = claude.filter((a) => a.terminalId && a.sessionId)
    if (inTerminal.length === 0) {
      const why =
        claude.length > 0
          ? tr("This workspace's Claude session has no terminal or session id the plugin can use, so it cannot be resumed.", '这个工作区的 Claude 会话没有可用的终端或 sessionId，插件无法续上。')
          : tr(
              "This workspace has no Claude terminal session the plugin can see. Chat sessions are not in the plugin API's agent list, so the plugin cannot get their session id or take them over; a Chat moves to the new default account on its next message anyway. ",
              '这个工作区里没有插件能看到的 Claude 终端会话。Chat 界面的会话不在插件 API 的 agents.list 里，插件拿不到它的 sessionId，也无法关闭或接管它；不过 Chat 在下一条消息时本来就会改用新的默认账号。'
            )
      return fail(
        `${why}${tr('You can set a free account as the default in the panel, then resume by hand from Agent Session History.', '可以先在面板里把空闲账号设为默认，再在 Agent Session History 里手动 Resume。')}`
      )
    }

    // Prefer a session that visibly hit its limit, then one waiting for a person, newest first.
    const candidates = await Promise.all(
      inTerminal.map(async (agent) => ({ agent, limited: await terminalLimited(agent.terminalId!) }))
    )
    const waitRank = (state: string) => (state === 'working' ? 1 : 0)
    candidates.sort(
      (a, b) =>
        Number(b.limited) - Number(a.limited) ||
        waitRank(a.agent.state) - waitRank(b.agent.state) ||
        b.agent.stateStartedAt - a.agent.stateStartedAt
    )
    const { agent: target, limited } = candidates[0]
    if (target.state === 'working' && !limited) {
      return fail(
        tr(
          `"${target.title ?? 'Claude'}" is still working and shows no usage-limit message; switching would interrupt it. Run this again once it stops (or press Esc).`,
          `「${target.title ?? 'Claude'}」还在工作中，没有看到额度上限提示，换号会打断它。等它停下来（或按 Esc 中断）后再执行。`
        )
      )
    }

    return moveSession(workspaceId, target.sessionId!, { terminalId: target.terminalId!, limited })
  }

  /** Selects the freest other account, stops the session's old terminal (if any) and resumes the
   *  session there in a new terminal, typing 继续 once Claude is idle. */
  async function moveSession(
    workspaceId: string,
    sessionId: string,
    original: { terminalId: string; limited: boolean } | null
  ): Promise<string> {
    const fresh = await refresh({ autoSelect: false })
    const rules = await settings()
    // Right after a failover the new default is the place to go; otherwise move off the current one.
    const justFailedOver = fresh.lastFailover && Date.now() - fresh.lastFailover.at < 10 * 60_000
    const best = pickBest(fresh.rows, rules, Date.now(), justFailedOver ? null : fresh.currentId)
    if (!best) return fail(tr('No account to switch to: every other account is over its candidate limit or has no data.', '没有可换的账号：其余账号都超过了候选上限或没有数据。'))

    // Orca resumes a session only when no terminal runs it, so the old Claude has to stop first;
    // if that fails nothing has changed yet.
    try {
      if (original?.limited) {
        await orca.host.call('terminal.close', { terminalId: original.terminalId })
        orca.log('switch & resume: old terminal hit the limit, closed it')
      } else if (original) {
        await orca.host.call('terminal.sendText', {
          terminalId: original.terminalId,
          text: '/exit',
          enter: true
        })
        await waitUntilStopped(workspaceId, sessionId)
        orca.log('switch & resume: no limit message, exited Claude and kept the terminal')
      }
    } catch (error) {
      return fail(tr(`Could not stop Claude in the old terminal (${describe(error)}); the account was not changed.`, `没能停下原终端里的 Claude（${describe(error)}），账号没有切换。`))
    }

    if (best.id !== fresh.currentId) await select(best.id)
    let resumed: { terminalId: string; started: boolean }
    try {
      resumed = await orca.host.call('agent.resume', { workspaceId, agent: 'claude', sessionId })
    } catch (error) {
      return fail(tr(`Switched to ${displayTeam(best.team)}, but Orca could not resume the session (${describe(error)}).`, `已切到 ${displayTeam(best.team)}，但 Orca 没能续上会话（${describe(error)}）。`))
    }
    if (!resumed.started) {
      return fail(
        tr(
          `Switched to ${displayTeam(best.team)}, but Orca did not resume: the session still runs in another terminal. Quit Claude there and try again.`,
          `已切到 ${displayTeam(best.team)}，但 Orca 没有启动续聊：这个会话仍在某个终端里运行。关掉那个终端里的 Claude 后再试。`
        )
      )
    }
    void orca.host.call('terminal.focus', { terminalId: resumed.terminalId }).catch(() => undefined)
    const sent = await sendWhenReady(resumed.terminalId, tr('continue', '继续'))
    const tail = {
      sent: tr(' and sent "continue"', '并发送了「继续」'),
      dialog: tr(
        ', but Claude in the new terminal is showing a dialog you need to answer (managed settings, folder trust, …). The plugin never answers it for you: choose there, then type "continue".',
        '，但新终端里 Claude 弹出了需要你确认的对话框（如组织 managed settings / 信任目录），插件不会替你确认：请在新终端里选择后手动输入「继续」'
      ),
      timeout: tr(', but the prompt was not ready within 45 seconds; type "continue" yourself', '，但 45 秒内没等到输入框就绪，请手动输入「继续」')
    }[sent]
    const team = displayTeam(best.team)
    const old = !original
      ? ''
      : original.limited
        ? tr(' The old terminal had hit the limit and was closed.', '原终端停在额度上限，已关闭。')
        : tr(' The old terminal was kept (only Claude in it was exited).', '原终端已保留（只退出了里面的 Claude）。')
    const message = tr(
      `Switched to ${team} (5h ${pct(best.fiveHour)} · 7d ${pct(best.sevenDay)}) and resumed the session in a new terminal${tail}.${old}`,
      `已切到 ${team}（5h ${pct(best.fiveHour)} · 7d ${pct(best.sevenDay)}），在新终端续上会话${tail}。${old}`
    )
    await notify(tr('Switch & resume', '换号续聊'), message)
    return message
  }

  function describe(error: unknown): string {
    return error instanceof Error ? error.message.split('\n')[0] : String(error)
  }

  async function fail(message: string): Promise<string> {
    orca.log(`switch & resume not run: ${message}`)
    await notify(tr('Switch & resume did not run', '换号续聊未执行'), message)
    return message
  }

  async function terminalLimited(terminalId: string): Promise<boolean> {
    try {
      const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: 60 })
      return looksLimited(lines)
    } catch {
      return false
    }
  }

  async function waitUntilStopped(workspaceId: string, sessionId: string): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await sleep(500)
      const { agents } = await orca.host.call('agents.list', { workspaceId })
      if (!agents.some((a) => a.sessionId === sessionId && a.terminalId)) return
    }
  }

  /** Types `text` once Claude's input is idle. Never types into a dialog: Enter there would
   *  answer it (trust, managed settings) on the person's behalf. */
  async function sendWhenReady(terminalId: string, text: string): Promise<'sent' | 'dialog' | 'timeout'> {
    let state: ReturnType<typeof promptState> = 'starting'
    for (let i = 0; i < 45; i++) {
      await sleep(1000)
      try {
        const { lines } = await orca.host.call('terminal.read', { terminalId, maxLines: 80 })
        state = promptState(lines)
      } catch {
        continue
      }
      if (state === 'ready') {
        await sleep(800)
        await orca.host.call('terminal.sendText', { terminalId, text, enter: true })
        return 'sent'
      }
    }
    return state === 'dialog' ? 'dialog' : 'timeout'
  }

  /** An agent stopped for a person: if the account is out of 5-hour quota, suggest 换号续聊. */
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
    if (payload.workspaceId) {
      try {
        const { agents } = await orca.host.call('agents.list', { workspaceId: payload.workspaceId })
        const agent = agents.find((a) => a.terminalId === payload.terminalId)
        if (agent && agent.agent !== 'claude') return
      } catch {
        // The workspace may be gone; fall through to the usage check.
      }
    }
    if (!snapshot.refreshedAt || Date.now() - snapshot.refreshedAt > LIMIT_CHECK_MS) {
      await refresh({ autoSelect: false })
    }
    const row = current()
    const full = (row?.fiveHour ?? 0) >= 99
    const shown = payload.terminalId ? await terminalLimited(payload.terminalId) : false
    if (!full && !shown) return
    const key = payload.sessionId ?? payload.paneKey
    const last = noticeAt.get(key) ?? 0
    if (Date.now() - last < LIMIT_NOTICE_MS) return
    noticeAt.set(key, Date.now())
    const team = row ? displayTeam(row.team) : tr('the current account', '当前账号')
    const best = pickBest(snapshot.rows, rules, Date.now(), snapshot.currentId)
    const title = payload.title ?? tr('Claude session', 'Claude 会话')
    const to = best ? displayTeam(best.team) : null
    orca.log(`limit notice: ${team} 5h ${pct(row?.fiveHour)}`)
    await notify(
      tr(`Claude quota full: ${team}`, `Claude 额度满了：${team}`),
      tr(
        `"${title}" stopped: ${full ? `${team} has used ${pct(row?.fiveHour)} of its 5h quota` : 'the terminal shows a usage-limit message'}. Suggestion: run "Switch & resume" from the command palette (⌘⌥K)${to ? `; it would move to ${to}` : ''}.`,
        `「${title}」停下了，${full ? `${team} 的 5 小时额度已用 ${pct(row?.fiveHour)}` : '终端里出现了额度上限提示'}。建议在命令面板运行「换号续聊」（⌘⌥K）${to ? `，会换到 ${to}` : ''}。`
      )
    )
  }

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
  orca.panels.handle('autoSwitch.set', ({ on }) => setAutoSwitch(on))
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
    if (input.style !== undefined) await orca.settings.set('panelStyle', normalizePrefs({ panelStyle: input.style }).style)
    if (input.language !== undefined) await orca.settings.set('language', normalizePrefs({ language: input.language }).language)
    if (input.refreshMinutes !== undefined && (REFRESH_CHOICES as readonly number[]).includes(input.refreshMinutes)) {
      await orca.settings.set('refreshMinutes', input.refreshMinutes)
      await schedule()
    }
    await applyLanguage()
    return await reword()
  })
  orca.panels.handle('session.switchAndResume', async (input) => ({
    message: await switchAndResume(input.workspaceId)
  }))
  orca.panels.handle('session.resumeById', async ({ workspaceId, sessionId }) => ({
    message: await moveSession(workspaceId, sessionId, null)
  }))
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
  orca.commands.register('claude-balancer.switchAndResume', () => switchAndResume())
  orca.events.on('agent.status.changed', (payload) => onAgentWaiting(payload))
  orca.settings.onDidChange(({ key }) => {
    if (key === 'language' || key === 'panelStyle') {
      void applyLanguage().then(() => reword())
    } else if (key === 'refreshMinutes') {
      void schedule().then(() => reword())
    } else if (key === 'leaveFiveHour' || key === 'fiveHourSkip') void schedule()
    else if (key === 'autoSwitch') {
      void settings().then((rules) => publish({ ...snapshot, autoSwitch: rules.autoSwitch }))
    } else void paintStatusBar()
  })

  // The last snapshot answers panels at once after a restart, before the first refresh lands.
  const loaded = Promise.all([
    orca.storage.get(SNAPSHOT_KEY),
    orca.storage.get(LOCALE_KEY),
    orca.storage.get(WELCOME_KEY),
    orca.storage.get(RENEWALS_KEY)
  ]).then(
    async ([stored, locale, seen, history]) => {
      // Outcomes that arrived before this read come after the stored ones.
      renewals = [...storedRenewals(history), ...renewals].slice(-100)
      if (locale === 'en' || locale === 'zh') orcaLang = locale
      await applyLanguage()
      const last = stored as Snapshot | null
      if (last && Array.isArray(last.rows)) snapshot = { ...last, refreshing: false }
      if (seen === 'pending' || seen === 'again' || seen === 'done') welcome = seen
      else {
        // First start of this version: a stored snapshot means an upgrade from 1.1 or older, whose
        // person already uses the plugin, so no welcome; otherwise it is a new install.
        welcome = last && Array.isArray(last.rows) ? 'done' : 'pending'
        await orca.storage.set(WELCOME_KEY, welcome)
      }
      snapshot = { ...snapshot, welcome: welcome === 'pending' ? 'first' : welcome === 'again' ? 'again' : null }
    }
  )
  void (async () => {
    await loaded
    await paintStatusBar()
    // A restart (reload, settings save) right after a refresh would only earn a 429.
    if (!snapshot.refreshedAt || Date.now() - snapshot.refreshedAt > STARTUP_FRESH_MS) await refresh()
    else await schedule()
  })().catch((error) => orca.log(`startup failed: ${error instanceof Error ? error.message : String(error)}`))
}

export function deactivate(): void {
  generation++
  stopTimer?.()
  stopTimer = null
}
