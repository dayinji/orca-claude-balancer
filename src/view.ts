// The Claude Balancer panel's markup, as pure functions of the worker's snapshot so tests can read
// it in Node. src/panel.ts puts it on the page, wires the buttons (data-action attributes) and runs
// the motion. One look since 1.3.14: three lines of status on top, then one tile per account with
// three upright bars (5h, 7d and Fable left), then the last switches.
import type { CrashRecord, StepName } from './crash'
import { isLastEnabled, lastEnabledReason } from './disabled'
import { tr } from './i18n'
import { readsSignIn } from './platform'
import { DEFAULT_PREFS, type MenuPrefs } from './prefs'
import type { Snapshot, UsageRow } from './protocol'
import { BASE_CSS, gearButton, ICON } from './theme'
import { failureWords, growthWords, type UpdateView } from './update'
import { isOff, kindLabel, nextRow, panelStatus, pastWhen, recentSwitches, shortWhen, snapshotActiveRules, timeOfDay, tileOrder, tileWhen } from './vm'
import {
  advice,
  clock,
  creditsSpent,
  creditsUsable,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  fableQuota,
  needsFable,
  paysNow,
  rulesLines,
  scoreDetail,
  scoreLine,
  signInLeft,
  signInsExpiringSoon,
  SIGN_IN_WARN_MS
} from './scoring'

/** `open`: the tile whose details are shown; `rulesOpen`: the switching rules are shown. */
export type ViewState = { busy: boolean; message: string | null; open?: string | null; rulesOpen?: boolean }

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

const ADD_ACCOUNT_STEPS = () => `<ol>
  <li>${tr('In a terminal, sign in once per Claude team or account:', '在终端里，每个 Claude team / 账号各运行一次：')} <code>orca account add --agent claude</code></li>
  <li>${tr("Or use the account switcher next to Claude in Orca's status bar and choose “Add account…”.", '或者点 Orca 状态栏里 Claude 旁边的账号切换器，选「添加账号…」。')}</li>
  <li>${tr('Come back here and refresh.', '回到这里点刷新。')}</li>
</ol>`

function refreshButton(): string {
  return `<button class="btn" data-action="refresh">${tr('Refresh', '刷新')}</button>`
}

/** First-run guides: what is missing and the exact next step. Empty when all is well. */
export function guides(data: Snapshot | null, working: boolean): { blocking: string; notes: string } {
  if (data?.platform && !readsSignIn(data.platform)) {
    return {
      blocking: `<section class="guide"><h2>${tr('macOS and Windows only for now', '暂时只支持 macOS 和 Windows')}</h2>
<p>${tr(
        "Claude Balancer reads each account's Claude sign-in (from the macOS keychain, or from .credentials.json on Windows) to ask Anthropic how much quota is left. It does not read it on this system yet, so it cannot show usage here.",
        'Claude Balancer 需要读取每个账号的 Claude 登录信息（macOS 上在钥匙串里，Windows 上在 .credentials.json 里），才能向 Anthropic 查询剩余额度。在这个系统上还不会读，所以显示不了用量。'
      )}</p></section>`,
      notes: ''
    }
  }
  if (!data || (data.refreshedAt === null && data.rows.length === 0)) {
    return {
      blocking: `<div class="empty"><p>${working ? tr('Reading quota…', '正在读取额度…') : tr('No quota data yet', '还没有额度数据')}</p><p class="muted">${tr("The plugin reads the Claude accounts listed by Orca's", '插件会读取 Orca 的')} <code>orca account list</code>${tr('.', ' 里的 Claude 账号。')}</p></div>`,
      notes: ''
    }
  }
  if (data.rows.length === 0 && data.error) {
    return {
      blocking: `<section class="guide warn"><h2>${tr("Couldn't list your Claude accounts", '没能列出你的 Claude 账号')}</h2>
<p>${tr('Running', '运行')} <code>orca account list --agent claude</code> ${tr('failed:', '失败：')} ${escapeHtml(data.error)}</p>
<ol><li>${tr("Make sure Orca is running and up to date, and that its command line tool works in a terminal:", '确认 Orca 正在运行且是最新版，并且终端里能用它的命令行工具：')} <code>orca --version</code></li><li>${tr('Then refresh.', '然后点刷新。')}</li></ol>
<div class="row">${refreshButton()}</div></section>`,
      notes: ''
    }
  }
  if (data.rows.length === 0) {
    return {
      blocking: `<section class="guide"><h2>${tr('Add your Claude accounts to Orca', '先把 Claude 账号加进 Orca')}</h2>
<p>${tr(
        "Claude Balancer balances the Claude accounts Orca manages (Orca's multi-account feature). Orca has none yet, so there is nothing to balance.",
        'Claude Balancer 均衡的是 Orca 托管的 Claude 账号（Orca 的多账号功能）。现在 Orca 里还没有托管账号，所以没有可均衡的。'
      )}</p>${ADD_ACCOUNT_STEPS()}<div class="row">${refreshButton()}</div></section>`,
      notes: ''
    }
  }
  const notes: string[] = []
  if (data.disabledProblem === 'corrupt') {
    notes.push(`<section class="guide warn note"><h2>${tr('The list of disabled accounts cannot be read', '禁用名单读不出来')}</h2>
<p>${tr(
      'What the plugin stored is not a list, so it cannot tell which accounts you disabled. Nothing switches until you start the list over: every account is enabled then, and you disable again the ones to keep out.',
      '插件存下来的内容不是一份名单，没法知道你禁用了哪些号。在你重建名单之前不会换号：重建后所有号都是启用的，要留着不用的号请再禁用一次。'
    )}</p><div class="row"><button class="btn" data-action="disabled-reset"${working ? ' disabled' : ''}>${tr('Start over, all enabled', '重建名单（全部启用）')}</button></div></section>`)
  } else if (data.disabledProblem) {
    notes.push(`<section class="guide warn note"><h2>${tr('The list of disabled accounts could not be read', '读不到禁用名单')}</h2>
<p>${tr(
      'Nothing switches meanwhile: any account might be one you disabled. It is read again at every refresh.',
      '这期间不会换号：任何一个号都可能是你禁用的。每次刷新都会再读一次。'
    )}</p><div class="row">${refreshButton()}</div></section>`)
  }
  // With the welcome card showing, the card carries this hint itself.
  if (data.rows.length === 1 && !data.welcome) {
    notes.push(`<section class="guide note"><h2>${tr('Only one account', '只有一个账号')}</h2>
<p>${tr(
      'Usage tracking works, but there is nothing to switch to. Add another Claude team or account to Orca to start balancing:',
      '用量显示照常，但没有可以切换的账号。再往 Orca 里加一个 Claude team / 账号就能开始均衡：'
    )} <code>orca account add --agent claude</code></p></section>`)
  }
  const signIn = data.rows.filter((row) => row.errorKind === 'auth' || row.errorKind === 'expired')
  if (signIn.length > 0) {
    const names = signIn.map((row) => `<b>${escapeHtml(displayTeam(row.team))}</b>`).join(tr(', ', '、'))
    notes.push(`<section class="guide warn note"><h2>${tr('Sign in again', '需要重新登录')}: ${names}</h2>
<ol><li>${tr('Make it the default (Set as default on its tile, or the Claude account switcher in the status bar) and start one Claude session; Claude Code renews the sign-in by itself.', '把它设为默认（点它的格子里的「设为默认」，或状态栏里的 Claude 账号切换器），开一个 Claude 会话，Claude Code 会自动续上登录。')}</li>
<li>${tr('If that does not help, sign in again with', '还不行的话，重新登录：')} <code>orca account add --agent claude</code> ${tr('and remove the old entry.', '并删掉旧的那条。')}</li></ol></section>`)
  }
  const lapsing = signInsExpiringSoon(data.rows)
  if (lapsing.length > 0) {
    const names = lapsing
      .map((row) => {
        const left = escapeHtml(signInLeft(row.signInExpiresAt!))
        return `<b>${escapeHtml(displayTeam(row.team))}</b>${tr(` (${left})`, `（${left}）`)}`
      })
      .join(tr(', ', '、'))
    notes.push(`<section class="guide warn note"><h2>${tr('Sign-in expiring soon', '登录即将到期')}: ${names}</h2>
<p>${tr(
      'Claude sign-ins last about 30 days; renewing does not extend them. Before they lapse, log in again with',
      'Claude 登录大约 30 天到期，自动续期不会延长它。到期前重新登录：'
    )} <code>orca account add --agent claude</code> ${tr('and remove the old entry.', '并删掉旧的那条。')}</p></section>`)
  }
  const other = data.rows.filter((row) => row.errorKind === 'rate' || row.errorKind === 'network' || row.errorKind === 'http')
  if (other.length > 0 && other.length === data.rows.filter((row) => row.error).length) {
    notes.push(`<section class="guide note"><h2>${tr("Anthropic's usage endpoint did not answer for some accounts", '部分账号的用量接口没有返回')}</h2>
<p>${escapeHtml(other[0].error ?? '')}. ${tr('This is usually temporary (rate limits); the plugin retries on its own and keeps the last good numbers for an hour.', '通常是暂时的（限流）；插件会自己重试，并在一小时内沿用上次的数据。')}</p></section>`)
  }
  return { blocking: '', notes: notes.join('') }
}

/** The switching rules in plain words, shown under "How switching works". */
export function rulesList(data: Snapshot): string {
  const rules = data.rules ?? DEFAULT_RULES
  const lines = [
    ...rulesLines(rules),
    scoreLine(rules),
    tr(
      'A switch runs `orca account select`: new sessions use the new account, and idle Chats move to it on their next message. Change the numbers with the gear above, or in Settings → Plugins → Claude Balancer.',
      '切换就是执行 `orca account select`：之后新开的会话用新账号，空闲的 Chat 在下一条消息时改用新账号。数字可以点上面的齿轮改，也可以在 设置 → 插件 → Claude Balancer 里改。'
    )
  ]
  if (data.rows.some((row) => row.disabled)) {
    lines.push(
      tr(
        'Disabled accounts are never switched to, in any stage; every rule above counts the enabled accounts only. Their usage is still read and their sign-ins still renewed.',
        '禁用的号在任何阶段都不会被切过去；上面每条规则只算启用的号。它们的用量照常读取，登录照常续期。'
      )
    )
  }
  return `<ol class="rules">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ol>`
}

/** Whether the first-open welcome card shows: it was not dismissed, and nothing blocks the panel. */
export function showsWelcome(data: Snapshot | null): boolean {
  return !!data?.welcome && data.rows.length > 0 && !guides(data, false).blocking
}

/** The first-open welcome card: what the plugin does, that auto-switch changes the default account
 *  (with the same toggle as the header), where things are, and Got it. */
export function welcomeCard(data: Snapshot, working: boolean): string {
  const on = data.autoSwitch !== false
  const one = data.rows.length === 1
  const state = on
    ? one
      ? tr('<b>Auto-switch is on.</b> Once you add a second account, it will change your default Claude account.', '<b>自动切换已开启</b>，加了第二个账号后，会更改你的默认 Claude 账号。')
      : tr('<b>Auto-switch is on.</b> It will change your default Claude account.', '<b>自动切换已开启</b>，会更改你的默认 Claude 账号。')
    : tr('<b>Auto-switch is off.</b> The plugin only suggests; your default account stays as it is.', '<b>自动切换已关闭</b>，插件只给建议，不会更改默认账号。')
  const wait =
    data.welcome === 'first' && on
      ? `<p class="wl-wait">${tr('Nothing switches until you press Got it.', '在你点「知道了」之前，它不会动你的默认账号。')}</p>`
      : ''
  const toggle = `<button class="wl-tg${on ? ' on' : ''}" role="switch" aria-checked="${on}" data-action="autoswitch" data-on="${on ? 'false' : 'true'}" aria-label="${tr('Auto-switch', '自动切换')}"${working ? ' disabled' : ''}><i></i></button>`
  const single = one
    ? `<p class="wl-one">${tr('You have one account so far: usage shows, but there is nothing to switch to. Add another with', '现在只有一个账号：用量照常显示，但没有可切换的。再加一个：')} <code>orca account add --agent claude</code></p>`
    : ''
  return `<section class="welcome${on ? ' is-on' : ''}" aria-labelledby="wl-h">
<h2 id="wl-h">${tr('Welcome to Claude Balancer', '欢迎使用 Claude Balancer')}</h2>
<p>${tr(
    "It shows every Claude account's 5-hour, 7-day and Fable quota. It makes the freest account the default for new sessions, and leaves an account before it runs out. Idle Chats move to the new default on their next message.",
    '它显示每个 Claude 账号的 5 小时、7 天和 Fable 额度。它把最空闲的账号设为新会话的默认账号，并在账号快用完前切走。空闲的 Chat 会在下一条消息时改用新的默认账号。'
  )}</p>
<div class="wl-auto"><p>${state}</p>${toggle}</div>${wait}${single}
<p class="wl-where">${tr(
    'This panel is in the right sidebar (gauge icon) and the status bar shows the current account. Rules and language: the gear at the top right.',
    '面板在右侧栏（仪表图标），状态栏显示当前账号。换号规则和语言：右上角的齿轮。'
  )}</p>
<div class="wl-row"><button class="btn pri" data-action="welcome-dismiss">${tr('Got it', '知道了')}</button></div>
</section>`
}

/** The welcome card's look: Orca's theme colours, an amber frame and an amber auto-switch row. */
export const WELCOME_CSS = `
.welcome { --wl-amber:#b45309; margin:4px 0 14px; padding:12px 14px; border-radius:10px; border:1px solid color-mix(in srgb, var(--low) 55%, transparent); background:color-mix(in srgb, var(--low) 6%, var(--orca-background)); color:var(--orca-foreground); line-height:1.5; }
html.dark .welcome { --wl-amber:#fbbf24; }
.welcome h2 { margin:0 0 4px; font-size:13.5px; font-weight:650; }
.welcome p { margin:6px 0; }
.welcome .wl-auto { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:10px 0 4px; padding:8px 10px; border-radius:8px; background:color-mix(in srgb, var(--low) 13%, transparent); }
.welcome .wl-auto p { margin:0; }
.welcome .wl-auto b { color:var(--wl-amber); font-weight:650; }
.welcome:not(.is-on) .wl-auto { background:var(--hover); }
.welcome:not(.is-on) .wl-auto b { color:inherit; }
.welcome .wl-wait, .welcome .wl-where, .welcome .wl-one { font-size:11.5px; color:var(--orca-muted-foreground); }
.welcome .wl-tg { flex:none; width:32px; height:19px; border:0; border-radius:999px; background:var(--hatch); position:relative; padding:0; cursor:pointer; }
.welcome .wl-tg i { position:absolute; top:2px; left:2px; width:15px; height:15px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.3); transition:transform .2s var(--ease-out); }
.welcome .wl-tg.on { background:#d97706; }
.welcome .wl-tg.on i { transform:translateX(13px); }
.welcome .wl-row { display:flex; justify-content:flex-end; margin-top:8px; }
`

/** The prefs the panel draws with: the snapshot's, else the defaults. */
export function panelPrefs(data: Snapshot | null): MenuPrefs {
  return data?.prefs ?? { ...DEFAULT_PREFS, refreshMinutes: 10 }
}

// ---- header and status -------------------------------------------------------------------------

function header(data: Snapshot | null, working: boolean): string {
  const on = data?.autoSwitch !== false
  const auto =
    data && data.rows.length > 0
      ? `<button class="auto" data-action="autoswitch" data-on="${on ? 'false' : 'true'}" role="switch" aria-checked="${on}" title="${escapeHtml(
          on
            ? tr('Automatic switching is on: the plugin moves the default account by the rules. Click to turn off.', '自动换号已开：插件会按规则自己换默认账号。点一下关掉。')
            : tr('Automatic switching is off: the plugin only suggests. Click to turn on.', '自动换号已关：插件只给建议。点一下打开。')
        )}"${working ? ' disabled' : ''}>${tr('Auto-switch', '自动换号')} <span class="tg${on ? ' on' : ''}"></span></button>`
      : ''
  const refresh = `<button class="ib" data-action="refresh" title="${tr('Refresh every account now', '立即刷新所有账号')}" aria-label="${tr('Refresh', '刷新')}"${working ? ' disabled' : ''}>${working ? ICON.refresh.replace('<svg ', '<svg class="spin" ') : ICON.refresh}</button>`
  return `<header class="ph"><h1>${tr('Claude quota', 'Claude 额度')}</h1>${auto}${refresh}${gearButton()}</header>`
}

function statusBlock(data: Snapshot, now: number, working: boolean): string {
  const s = panelStatus(data, now)
  let sub = escapeHtml(s.sub)
  if (s.money) sub = sub.replace(escapeHtml(s.money), `<span class="money">${escapeHtml(s.money)}</span>`)
  const action = s.switchNowId
    ? `<button class="btn" data-action="select" data-id="${escapeHtml(s.switchNowId)}"${working ? ' disabled' : ''}>${tr('Switch now', '现在就换')}</button>`
    : ''
  return `<section class="st" data-kind="${s.kind}">
  <button class="modeb" data-action="settings" title="${tr('Switch mode and rules', '换号模式和规则')}">${escapeHtml(s.mode)} ${ICON.chev}</button>
  <p class="hl" data-swap="hl">${s.dot ? '<span class="dot" aria-hidden="true"></span>' : ''}${escapeHtml(s.headline)}</p>
  ${sub ? `<p class="sub" data-swap="sub">${sub}</p>` : ''}${action}
</section>`
}

// ---- the last abnormal exit ----------------------------------------------------------------------

function stepWords(step: StepName): string {
  switch (step) {
    case 'startup':
      return tr('While starting', '启动时')
    case 'refresh':
      return tr('While reading quota', '刷新额度时')
    case 'renew':
      return tr('While renewing a sign-in (running Claude Code)', '续登录（运行 Claude Code）时')
    case 'event':
      return tr('While handling a session change', '处理会话状态时')
    case 'move':
      return tr('While moving a stuck session', '挪卡住的会话时')
    case 'update':
      return tr('While checking for updates', '检查更新时')
  }
}

/** One line about the error the worker last ended on, for a day after (crash.ts). */
export function crashNotice(record: CrashRecord | null | undefined, now: number): string {
  if (!record) return ''
  const last = record.steps[record.steps.length - 1]
  const doing = last ? `${stepWords(last.step)}${tr(': ', '：')}` : ''
  return `<section class="upd warn" data-state="crashed"><div class="uh"><p><b>${tr('Last abnormal exit', '上次异常退出')}</b> <span class="uv">${escapeHtml(pastWhen(record.at, now))}</span></p></div>
<p class="um">${escapeHtml(doing)}<span class="uq">${escapeHtml(record.message)}</span></p>
<p class="um">${tr('Orca restarted the plugin; it carries on as usual.', 'Orca 已经重启了插件，现在照常工作。')}</p></section>`
}

// ---- a newer release ---------------------------------------------------------------------------

function copyRow(text: string): string {
  return `<div class="cmd"><code>${escapeHtml(text)}</code><button class="btn" data-action="copy" data-copy="${escapeHtml(text)}">${tr('Copy', '复制')}</button></div>`
}

/** The line on top about a newer release (installs from the GitHub link only): Update, the release
 *  notes, "don't remind me", and what became of the last Update. */
export function updateLine(view: UpdateView | null | undefined): string {
  if (!view) return ''
  const v = escapeHtml(view.version)
  const cur = escapeHtml(view.current)
  const notes = `<button class="lnk" data-action="update-notes" data-url="${escapeHtml(view.url)}">${tr('Release notes', '更新说明')}</button>`
  const dismiss = `<button class="lnk" data-action="update-dismiss" data-version="${v}">${tr("Don't remind me about this version", '这个版本不再提醒')}</button>`
  const links = `<p class="ul">${notes}${dismiss}</p>`
  const run = (label: string, primary: boolean) => `<button class="btn${primary ? ' pri' : ''}" data-action="update-run">${label}</button>`
  if (view.state === 'updating') {
    return `<section class="upd" data-state="updating" aria-live="polite"><div class="uh"><p>${ICON.refresh.replace('<svg ', '<svg class="spin" ')}<b>${tr(`Updating to ${v}…`, `正在更新到 ${v}…`)}</b></p></div>
<p class="um">${tr('Orca installs it and restarts the plugin; this takes a few seconds.', 'Orca 会装好新版本并重启插件，几秒钟就好。')}</p></section>`
  }
  if (view.state === 'approval') {
    const asks = growthWords(view.growth ?? { capabilities: [], execution: null, contributions: [], moved: false })
    const how = view.command
      ? `<p class="um">${tr('The plugin does not approve it for you. To update, run this in a terminal, which approves exactly that:', '插件不会替你批准。要更新的话，在终端运行这条命令（就是批准上面这些）：')}</p>${copyRow(view.command)}`
      : `<p class="um">${tr('The plugin does not approve it for you. To update, run', '插件不会替你批准。要更新的话，在终端运行')} <code>orca plugin update</code> ${tr('and follow what it says.', '，按它的提示来。')}</p>`
    return `<section class="upd" data-state="approval"><div class="uh"><p><b>${tr(`${v} asks for more access`, `${v} 要多一些权限`)}</b></p></div>
<p class="um">${tr('The new version also wants:', '新版本还要：')}</p><ul>${asks.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}</ul>${how}${links}</section>`
  }
  if (view.state === 'failed') {
    const detail = view.message ? ` <span class="uq">${escapeHtml(view.message)}</span>` : ''
    return `<section class="upd warn" data-state="failed"><div class="uh"><p><b>${tr(`Could not update to ${v}`, `没能更新到 ${v}`)}</b></p>${run(tr('Try again', '重试'), false)}</div>
<p class="um">${escapeHtml(failureWords(view.code ?? ''))}${detail}</p>${links}</section>`
  }
  if (view.state === 'unchanged') {
    const detail = view.message ? `<p class="um uq">Orca: ${escapeHtml(view.message)}</p>` : ''
    return `<section class="upd" data-state="unchanged"><div class="uh"><p><b>${tr(`Still ${cur} after the update`, `更新后还是 ${cur}`)}</b></p></div>
<p class="um">${tr(
      `This copy was installed from a fixed commit or a branch, so Orca does not move it to ${v}. Install it again from the plugin's link:`,
      `这份插件装的时候固定在某个提交或分支上，Orca 不会把它换到 ${v}。用插件的链接重新装一次：`
    )}</p>${copyRow(`orca plugin install ${view.repoUrl}`)}${detail}${links}</section>`
  }
  return `<section class="upd" data-state="available"><div class="uh"><p><b>${tr(`New version ${v}`, `有新版本 ${v}`)}</b> <span class="uv">${tr(`you have ${cur}`, `当前 ${cur}`)}</span></p>${run(tr('Update', '更新'), true)}</div>${links}</section>`
}

const UPDATE_CSS = `
.upd { margin:4px 0 12px; padding:9px 12px; border-radius:9px; background:var(--tile); box-shadow:inset 2px 0 0 var(--bar); font-size:12px; line-height:1.45; }
.upd.warn { box-shadow:inset 2px 0 0 var(--low); }
.upd .uh { display:flex; align-items:center; justify-content:space-between; gap:10px; }
.upd .uh p { margin:0; min-width:0; overflow-wrap:anywhere; }
.upd .uh b { font-weight:650; }
.upd[data-state="available"] .uh b { white-space:nowrap; }
.upd .uh .spin { vertical-align:-3px; margin-right:6px; color:var(--bar); animation:spin .9s linear infinite; }
.upd .uv { margin-left:2px; color:var(--orca-muted-foreground); font-size:11.5px; white-space:nowrap; }
.upd .btn { flex:none; padding:3px 12px; }
.upd .um { margin:5px 0 0; color:var(--orca-muted-foreground); font-size:11.5px; overflow-wrap:anywhere; }
.upd .uq { color:var(--faint); }
.upd ul { margin:3px 0 0; padding-left:16px; color:var(--orca-foreground); font-size:11.5px; overflow-wrap:anywhere; }
.upd .cmd { display:grid; gap:5px; margin:6px 0 0; }
.upd .cmd code { display:block; min-width:0; white-space:normal; overflow-wrap:anywhere; user-select:all; padding:5px 7px; font-size:11px; line-height:1.5; }
.upd .cmd .btn { justify-self:end; padding:2px 10px; font-size:11.5px; }
.upd .ul { display:flex; flex-wrap:wrap; gap:2px 14px; margin:6px 0 0; }
@media (prefers-reduced-motion: reduce) { .upd .uh .spin { animation:none; } }
`

// ---- tiles -------------------------------------------------------------------------------------

type Col = { key: '5' | '7' | 'f'; label: string; left: number | null; none?: boolean; reset: string; resetLong: string; back: boolean }

function cols(row: UsageRow, data: Snapshot, now: number): Col[] {
  const leave = effectiveRules(data.rules ?? DEFAULT_RULES)
  const known = (used: number | null | undefined) => (row.error || used === null || used === undefined ? null : Math.max(0, Math.min(100, 100 - used)))
  const five: Col = {
    key: '5',
    label: '5h',
    left: known(row.fiveHour),
    // Within five hours, so the clock time says it, even past midnight; the details say the day.
    reset: !row.error && row.fiveHourResetsAt !== null ? timeOfDay(row.fiveHourResetsAt) : '',
    resetLong: '',
    back: !row.error && (row.fiveHour ?? 0) >= leave.leaveFiveHour
  }
  five.resetLong = five.reset
  const seven: Col = {
    key: '7',
    label: '7d',
    left: known(row.sevenDay),
    reset: row.error ? '' : shortWhen(row.sevenDayResetsAt, now),
    resetLong: row.error ? '' : tileWhen(row.sevenDayResetsAt, now),
    back: !row.error && (row.sevenDay ?? 0) >= leave.leaveSevenDay
  }
  const quota = row.error ? undefined : fableQuota(row)
  const fable: Col =
    quota === null
      ? { key: 'f', label: 'F', left: null, none: true, reset: '', resetLong: '', back: false }
      : { key: 'f', label: 'F', left: known(quota?.used), reset: '', resetLong: '', back: false }
  if (quota && (quota.used ?? 0) >= leave.leaveSevenDay) {
    fable.back = true
    fable.reset = shortWhen(quota.resetsAt, now)
    fable.resetLong = tileWhen(quota.resetsAt, now)
  }
  return [five, seven, fable]
}

function colHtml(row: UsageRow, col: Col, dim: boolean): string {
  const id = escapeHtml(row.id)
  if (col.none) {
    return `<span class="col${dim ? ' dim' : ''}"><i class="vbar none"></i><span class="nf">${tr('no Fable', '无 Fable')}</span><span class="r"></span></span>`
  }
  const left = col.left
  const tone = left === null ? '' : left <= 0 ? ' zero' : left <= 15 ? ' low' : ''
  const bar = left === null ? '<i class="vbar"></i>' : `<i class="vbar${tone}"><b data-bar="${id}:${col.key}" data-v="${Math.round(left)}" style="transform:scaleY(${(left / 100).toFixed(3)})"></b></i>`
  const value = left === null ? '—' : `<span data-num="${id}:${col.key}" data-v="${Math.round(left)}">${Math.round(left)}</span>`
  const reset = col.reset
    ? col.reset === col.resetLong
      ? escapeHtml(col.reset)
      : `<span class="rs">${escapeHtml(col.reset)}</span><span class="rl">${escapeHtml(col.resetLong)}</span>`
    : ''
  return `<span class="col${dim ? ' dim' : ''}">${bar}<span class="v${left === 0 ? ' zero' : ''}"><em>${col.label}</em>${value}</span><span class="r${col.back ? ' back' : ''}">${reset}</span></span>`
}

/** The few words after the name: in use / next, money, old or missing data. While a switch waits
 *  for idle chats, "next" is the account it waits to switch to (the lines on top say it waits; a
 *  longer word would not fit next to the name in the sidebar). */
function tags(row: UsageRow, data: Snapshot, nextId: string | null): string {
  const t: string[] = []
  const waiting = data.autoSwitch !== false ? data.waiting : null
  if (row.id === data.currentId) t.push(`<span class="acc">${tr('in use', '在用')}</span>`)
  else if (!row.disabled && row.id === (waiting ? waiting.toId : nextId)) t.push(tr('next', '下一个'))
  if (row.disabled) t.push(`<span class="offt">${tr('disabled', '已禁用')}</span>`)
  if (row.error) t.push(row.errorKind === 'auth' || row.errorKind === 'expired' ? tr('sign in', '要登录') : tr('no data', '读不到'))
  else if (row.locked) t.push(tr('locked', '已锁定'))
  // Usage credits spent this month; the current default's are in the lines on top, and its name
  // needs the room.
  if (!row.error && row.credits?.enabled && row.id !== data.currentId) t.push(`<span class="money">$</span>${Math.round(row.credits.used ?? 0)}`)
  if (row.stale && !row.error) t.push(tr('old', '旧'))
  return t.join(' · ')
}

function details(row: UsageRow, data: Snapshot, now: number, working: boolean, recommendedId: string | null): string {
  const active = snapshotActiveRules(data)
  const rules = data.rules ?? DEFAULT_RULES
  const current = row.id === data.currentId
  const lines: string[] = []
  if (row.error) {
    lines.push(escapeHtml(tr(`No numbers: ${row.error}`, `读不到用量：${row.error}`)))
  } else {
    const five = row.fiveHourResetsAt === null ? tr('5h has not started', '5h 还没开始计时') : tr(`5h resets <b>${escapeHtml(clock(row.fiveHourResetsAt, now))}</b>`, `5h <b>${escapeHtml(clock(row.fiveHourResetsAt, now))}</b> 重置`)
    const seven = tr(`7d resets <b>${escapeHtml(clock(row.sevenDayResetsAt, now))}</b>`, `7d <b>${escapeHtml(clock(row.sevenDayResetsAt, now))}</b> 重置`)
    const quota = fableQuota(row)
    const fable =
      quota === null
        ? tr('no Fable in its plan', '套餐不含 Fable')
        : quota === undefined
          ? tr('Fable unknown', 'Fable 读不到')
          : tr(`Fable resets <b>${escapeHtml(clock(quota.resetsAt, now))}</b>`, `Fable <b>${escapeHtml(clock(quota.resetsAt, now))}</b> 重置`)
    lines.push(five, seven, fable)
    const c = row.credits
    if (c?.enabled) {
      const [spent, limit] = creditsSpent(c).split(' / ')
      lines.push(
        tr(
          `Usage credits on: <span class="money">${escapeHtml(spent)}</span>${limit ? ` / ${escapeHtml(limit)}` : ''} this month${creditsUsable(row) ? '' : ', at the limit'}`,
          `用量付费开着：本月 <span class="money">${escapeHtml(spent)}</span>${limit ? ` / ${escapeHtml(limit)}` : ''}${creditsUsable(row) ? '' : '，已到上限'}`
        )
      )
    } else if (c) lines.push(tr('Usage credits off', '没开用量付费'))
    const paying = current && paysNow(row, active, rules)
    // A disabled account gets no advice: it is not for the plugin to use.
    if (!row.disabled) lines.push(`<span title="${escapeHtml(scoreDetail(row, now, active))}">${escapeHtml(advice(row, row.id === recommendedId, now, active, current, paying))}</span>`)
    if (row.stale) lines.push(escapeHtml(tr(`Old numbers: ${row.stale}`, `旧数据：${row.stale}`)))
  }
  if (current && data.currentIsSystem) lines.push(tr('Claude uses the system sign-in of this team', 'Claude 用的是这个 team 的系统登录'))
  if (row.signInExpiresAt && row.signInExpiresAt - now < SIGN_IN_WARN_MS) lines.push(escapeHtml(tr(`Sign-in expires ${signInLeft(row.signInExpiresAt, now)}`, `登录 ${signInLeft(row.signInExpiresAt, now)}到期`)))
  if (row.disabled) {
    lines.push(
      `<span class="offn">${tr(
        'Disabled: the plugin never switches to it. Its usage is still read and its sign-in still renewed.',
        '已禁用：插件不会切到它。用量照常读取，登录照常续期。'
      )}</span>`
    )
  }
  const id = escapeHtml(row.id)
  // A disabled account cannot be made the default from here: enable it first.
  const first = tr('Enable it first', '先启用才能设为默认')
  const select = current
    ? ''
    : `<button class="btn" data-action="select" data-id="${id}"${working || row.error || row.disabled ? ' disabled' : ''}${row.disabled ? ` title="${first}"` : ''}>${tr('Set as default', '设为默认')}</button>`
  const ids = data.rows.map((r) => r.id)
  const off = new Set(data.rows.filter((r) => r.disabled).map((r) => r.id))
  // One account has to stay enabled; while the list is not known, nothing can be changed in it.
  const last = row.onlyEnabled ?? isLastEnabled(row.id, ids, off)
  const unknown = !!data.disabledProblem
  const toggle = row.disabled
    ? `<button class="btn" data-action="disable" data-id="${id}" data-off="false"${working || unknown ? ' disabled' : ''}>${tr('Enable', '启用')}</button>`
    : `<button class="btn" data-action="disable" data-id="${id}" data-off="true"${working || last || unknown ? ' disabled' : ''}${last ? ` title="${escapeHtml(lastEnabledReason())}"` : ''}>${tr('Disable', '禁用')}</button>`
  if (last && data.rows.length > 1) lines.push(`<span class="offn">${escapeHtml(tr('Cannot be disabled: one account has to stay enabled.', '不能禁用：至少要留一个启用的号。'))}</span>`)
  return `<div class="more"><div><div class="det">${lines.map((line) => `<p>${line}</p>`).join('')}<div class="acts">${select}${toggle}</div></div></div></div>`
}

function tile(row: UsageRow, data: Snapshot, now: number, view: { working: boolean; open: string | null; nextId: string | null; recommendedId: string | null; dimFable: boolean }): string {
  const current = row.id === data.currentId
  const open = view.open === row.id
  const cls = ['tile', current ? 'cur' : '', isOff(row, data) ? 'off' : '', row.disabled ? 'dis' : '', row.error ? 'err' : '', open ? 'open' : ''].filter(Boolean).join(' ')
  const name = displayTeam(row.team)
  const columns = cols(row, data, now)
  const said = columns
    .map((c) => (c.none ? tr('no Fable', '无 Fable') : `${c.key === 'f' ? 'Fable' : c.label} ${c.left === null ? '—' : `${Math.round(c.left)}%`}`))
    .join(tr(', ', '，'))
  const tagText = tags(row, data, view.nextId)
  const label = `${name}${tagText ? tr(` (${tagText.replace(/<[^>]+>/g, '')})`, `（${tagText.replace(/<[^>]+>/g, '')}）`) : ''}${tr(': left ', '：剩余 ')}${said}`
  return `<div class="${cls}" data-k="row:${escapeHtml(row.id)}">${current ? '<span class="selbox" data-k="sel" aria-hidden="true"></span>' : ''}
<button class="hit" data-action="open" data-id="${escapeHtml(row.id)}" aria-expanded="${open}" aria-label="${escapeHtml(label)}"><span class="who"><span class="nm" title="${escapeHtml(name)}">${escapeHtml(name)}</span>${tagText ? `<span class="tags">${tagText}</span>` : ''}</span><span class="cols" aria-hidden="true">${columns.map((c) => colHtml(row, c, c.key === 'f' && view.dimFable)).join('')}</span></button>${details(row, data, now, view.working, view.recommendedId)}</div>`
}

function quotaSection(data: Snapshot, state: ViewState, now: number, working: boolean): string {
  const active = snapshotActiveRules(data)
  const dimFable = !needsFable(active)
  const next = nextRow(data)
  const recommended = data.rows.find((row) => !row.skip) ?? null
  const view = { working, open: state.open ?? null, nextId: next?.id ?? null, recommendedId: recommended?.id ?? null, dimFable }
  return `<section class="qc">
  <div class="legend"><span>${tr('Bars = left · 5h / 7d / Fable', '柱 = 剩余 · 5h / 7d / Fable')}</span><span>${dimFable ? tr('Fable not counted now', 'Fable 现在不计') : tr('resets below', '下面是重置时间')}</span></div>
  <div class="grid">${tileOrder(data.rows).map((row) => tile(row, data, now, view)).join('')}</div>
</section>`
}

// ---- footer ------------------------------------------------------------------------------------

function footer(data: Snapshot, state: ViewState, now: number): string {
  const entries = recentSwitches(data).slice(0, 3)
  const log = entries.length
    ? entries
        .map((e) => {
          const fresh = now - e.at < 60_000 ? ' new' : ''
          return `<span class="t${fresh}">${escapeHtml(pastWhen(e.at, now))}</span><span class="k ${e.kind}${fresh}">${escapeHtml(kindLabel(e.kind))}</span><span class="w${fresh}" title="${escapeHtml(e.reason)}">${escapeHtml(displayTeam(e.from))} → ${escapeHtml(displayTeam(e.to))} <i>${escapeHtml(e.reason)}</i></span>`
        })
        .join('')
    : `<span class="none">${tr('No switches yet', '还没换过号')}</span>`
  const updated = data.refreshedAt ? tr(`Updated ${clock(data.refreshedAt, now)}`, `${clock(data.refreshedAt, now)} 更新`) : tr('Not refreshed yet', '尚未刷新')
  const polling = data.fastPolling ? tr(' · checking every minute', ' · 每分钟查一次') : ''
  const open = state.rulesOpen === true
  return `<footer class="pf">
  <h2>${tr('Recent switches', '最近换号')}</h2>
  <div class="lg">${log}</div>
  <div class="ft"><span>${updated}${polling}</span><button class="lnk" data-action="rules" aria-expanded="${open}">${tr('How switching works', '换号规则')}</button></div>
  <div class="more${open ? ' open' : ''}" id="rules"><div>${rulesList(data)}</div></div>
</footer>`
}

/** The whole panel body. */
export function renderPanel(data: Snapshot | null, state: ViewState, now: number): string {
  const working = state.busy || data?.refreshing === true
  const head = header(data, working)
  const message = state.message ? `<div class="banner"><b>${tr('Something went wrong', '出错了')}</b> ${escapeHtml(state.message)}</div>` : ''
  const { blocking, notes } = guides(data, working)
  const update = updateLine(data?.update) + crashNotice(data?.lastCrash, now)
  if (blocking || !data) return `<div class="pn">${head}${update}${message}${blocking}</div>`
  const error = data.error ? `<div class="banner"><b>${tr('Refresh failed', '刷新失败')}</b> ${escapeHtml(data.error)}</div>` : ''
  const welcome = showsWelcome(data) ? welcomeCard(data, working) : ''
  return `<div class="pn">${head}${update}${welcome}${error}${message}${notes}<div class="lay">${statusBlock(data, now, working)}${quotaSection(data, state, now, working)}${footer(data, state, now)}</div></div>`
}

const PANEL_CSS = `
.pn { padding:10px 14px 18px; container-type:inline-size; font-variant-numeric:tabular-nums; min-height:100vh; }
.muted { color:var(--orca-muted-foreground); }
.ph { display:flex; align-items:center; gap:2px; height:30px; }
.ph h1 { font-size:13px; font-weight:650; margin:0; flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.auto { display:inline-flex; align-items:center; gap:6px; border:0; background:transparent; cursor:pointer; padding:4px 6px; border-radius:6px; font-size:11.5px; color:var(--orca-muted-foreground); white-space:nowrap; }
@media (hover:hover) { .auto:hover:not(:disabled) { color:var(--orca-foreground); } }

.st { margin:8px 0 14px; }
.modeb { border:0; background:transparent; padding:0; cursor:pointer; font-size:11.5px; color:var(--orca-muted-foreground); display:inline-flex; align-items:center; gap:3px; text-align:left; }
@media (hover:hover) { .modeb:hover { color:var(--orca-foreground); } }
.hl { margin:5px 0 0; font-size:14px; font-weight:650; line-height:1.35; overflow-wrap:anywhere; }
.hl .dot { display:inline-block; width:6px; height:6px; border-radius:50%; background:var(--low); margin-right:7px; vertical-align:2px; }
.sub { margin:3px 0 0; color:var(--orca-muted-foreground); font-size:12px; line-height:1.45; overflow-wrap:anywhere; }
.st .btn { margin-top:8px; }

.legend { display:flex; justify-content:space-between; gap:8px; font-size:10.5px; color:var(--faint); margin:0 0 6px; }
.grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; align-items:start; }
.tile { position:relative; background:var(--tile); border-radius:9px; transition:background-color .15s ease; }
@media (hover:hover) { .tile:hover { background:var(--hover); } }
.hit { display:block; width:100%; border:0; background:transparent; text-align:left; padding:9px 10px 8px; border-radius:9px; cursor:pointer; position:relative; z-index:2; }
.who { display:flex; align-items:baseline; gap:6px; min-width:0; }
.nm { flex:1 1 auto; min-width:0; font-size:12.5px; font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; line-height:1.3; }
.cur .nm { font-weight:650; }
.off .nm, .err .nm { color:var(--orca-muted-foreground); }
.tags { flex:0 0 auto; max-width:64%; min-width:0; font-size:10.5px; color:var(--orca-muted-foreground); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; line-height:1.35; }
.tags .acc { color:var(--bar); font-weight:600; }
.selbox { position:absolute; inset:0; border-radius:9px; background:var(--bar-soft); box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--bar) 40%, transparent); z-index:1; pointer-events:none; }
.cols { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:2px; margin-top:8px; }
.off .cols { opacity:.7; }
.col { display:grid; justify-items:center; gap:1px; font-size:10.5px; line-height:1.3; min-width:0; }
.vbar { display:flex; align-items:flex-end; width:12px; height:36px; border-radius:3px; background:var(--track); overflow:hidden; margin-bottom:4px; }
.vbar > b { display:block; width:100%; height:100%; background:var(--bar); transform-origin:center bottom; border-radius:3px; }
.vbar.low > b { background:var(--low); }
.vbar.none { background:repeating-linear-gradient(135deg, var(--hatch) 0 1.5px, transparent 1.5px 4.5px); }
.dim .vbar > b { opacity:.35; }
.v { color:var(--orca-foreground); white-space:nowrap; }
.v em { font-style:normal; color:var(--faint); margin-right:2px; }
.v.zero { color:var(--orca-muted-foreground); }
.r { color:var(--orca-muted-foreground); font-size:10px; min-height:13px; white-space:nowrap; max-width:100%; overflow:hidden; text-overflow:ellipsis; }
.r.back { color:var(--orca-foreground); font-weight:600; }
.rl { display:none; }
.nf { color:var(--orca-muted-foreground); white-space:nowrap; }
.det { font-size:11.5px; color:var(--orca-muted-foreground); padding:0 10px 9px; line-height:1.55; position:relative; z-index:2; }
.det p { margin:0 0 2px; }
.det b { color:var(--orca-foreground); font-weight:500; }
.det .acts { display:flex; flex-wrap:wrap; gap:6px; margin-top:6px; }
.det .offn { color:var(--orca-foreground); }
/* A disabled account: its name and numbers stay readable, its bars lose their colour. */
.dis .nm { color:var(--orca-muted-foreground); }
.dis .cols { opacity:.5; }
.dis .vbar > b, .dis .vbar.low > b { background:var(--orca-muted-foreground); }
.tags .offt { color:var(--orca-foreground); font-weight:600; }

.pf { margin-top:18px; padding-top:12px; border-top:1px solid var(--orca-border); font-size:11.5px; color:var(--orca-muted-foreground); }
.pf h2 { font-size:11px; font-weight:600; color:var(--orca-muted-foreground); margin:0 0 5px; }
.lg { display:grid; grid-template-columns:auto auto minmax(0, 1fr); gap:3px 10px; }
.lg .t { white-space:nowrap; }
.lg .k { color:var(--orca-foreground); white-space:nowrap; }
.lg .k.must { color:var(--low); }
.lg .w { min-width:0; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; }
.lg .w i { font-style:normal; color:var(--faint); }
.lg .none { grid-column:1 / -1; }
.lg .new { animation:lgin .5s var(--ease-out) backwards; }
@keyframes lgin { from { opacity:0; transform:translateY(-4px); } }
.ft { display:flex; flex-wrap:wrap; gap:4px 12px; margin-top:10px; }
.rules { font-size:11.5px; line-height:1.6; margin:0; padding:8px 0 0 16px; }
.rules li { margin:0 0 4px; }

.banner { margin:4px 0 10px; padding:7px 10px; border-radius:8px; background:var(--tile); border-left:2px solid var(--low); font-size:12px; overflow-wrap:anywhere; }
.banner b { font-weight:600; margin-right:4px; }
.empty { text-align:center; padding:40px 12px; }
.guide { margin:4px 0 12px; padding:12px 14px; border-radius:10px; background:var(--tile); line-height:1.5; }
.guide.warn { box-shadow:inset 2px 0 0 var(--low); }
.guide h2 { margin:0 0 4px; font-size:13px; font-weight:650; }
.guide.note h2 { font-size:12.5px; }
.guide p { margin:5px 0; }
.guide ol { margin:6px 0 2px; padding-left:18px; }
.guide li { margin:4px 0; }
.guide .row { display:flex; gap:8px; margin-top:10px; }

@container (min-width: 600px) {
  .pn { padding:14px 24px 22px; }
  .lay { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); column-gap:32px; align-items:start; }
  .st { grid-column:1; grid-row:1; }
  .pf { grid-column:2; grid-row:1; margin-top:8px; padding-top:0; border-top:0; }
  .qc { grid-column:1 / -1; grid-row:2; }
  .qc { margin-top:6px; }
  .grid { grid-template-columns:repeat(4, minmax(0, 1fr)); gap:10px; }
  .vbar { width:14px; height:52px; }
  .rs { display:none; } .rl { display:inline; }
}
@media (prefers-reduced-motion: reduce) { .ib .spin { animation:none; } }
`

/** The panel's stylesheet (one look; the argument is kept for callers from before 1.3.14). */
export function panelCss(_data?: Snapshot | null): string {
  return `${BASE_CSS}${PANEL_CSS}${WELCOME_CSS}${UPDATE_CSS}`
}
