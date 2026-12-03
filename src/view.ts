// The Claude Balancer panel's markup, as pure functions of the worker's snapshot so tests can read
// it in Node. src/panel.ts puts it on the page and wires the buttons (data-action attributes).
import { tr } from './i18n'
import { DEFAULT_PREFS, type MenuPrefs } from './prefs'
import { GEAR_CSS, gearButton } from './settings-view'
import type { Snapshot, UsageRow } from './protocol'
import { SKIN_CSS, SKINS } from './skins'
import { buildVM, currentFable, fableCell, recommendedRow, snapshotActiveRules, stageNotice, suggestionReason } from './vm'
import {
  advice,
  clock,
  creditsSpent,
  DEFAULT_RULES,
  displayTeam,
  effectiveRules,
  exhaustedReason,
  fableState,
  needsFable,
  pct,
  quotaSkip,
  rulesLines,
  paysNow,
  scoreDetail,
  scoreLine,
  signInLeft,
  signInsExpiringSoon,
  until,
  weekElapsed,
  type Rules
} from './scoring'

export type ViewState = { busy: boolean; message: string | null }

type Level = 'good' | 'warn' | 'full' | 'none'

/** Green while under half used, amber to 80%, red beyond or when the account is skipped. */
export function level(used: number | null, skipped = false): Level {
  if (skipped) return 'full'
  if (used === null) return 'none'
  if (used > 80) return 'full'
  if (used >= 50) return 'warn'
  return 'good'
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

const RING_R = 26
const RING_C = 2 * Math.PI * RING_R

/** A ring gauge of the 7-day window: the arc is what is left, the centre the primary number. */
function ring(row: UsageRow): string {
  const left = row.error || row.sevenDay === null ? null : Math.max(0, 100 - row.sevenDay)
  const tone = level(row.sevenDay, row.skip !== null && !row.error)
  const dash = left === null ? 0 : (left / 100) * RING_C
  const label = left === null ? tr('unknown', '未知') : `${Math.round(left)}%`
  return `<div class="ring ${tone}" role="img" aria-label="${tr('Left this week', '本周剩余')} ${label}">
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <circle class="track" cx="32" cy="32" r="${RING_R}"/>
    <circle class="arc" cx="32" cy="32" r="${RING_R}" stroke-dasharray="${dash.toFixed(1)} ${RING_C.toFixed(1)}"/>
  </svg>
  <div class="ring-value"><b>${left === null ? '—' : Math.round(left)}</b>${left === null ? '' : '<small>%</small>'}</div>
</div>`
}

/** A thick bar with its value right beside it: "5h ▰▰▱▱ 34% · 21:40". */
function meter(label: string, value: number, tone: Level | 'time', text: string): string {
  const width = Math.round(Math.min(100, Math.max(0, value)))
  return `<div class="meter ${tone}">
  <span class="meter-label">${label}</span>
  <span class="bar"><i style="width:${width}%"></i></span>
  <span class="meter-value">${escapeHtml(text)}</span>
</div>`
}

function selectButton(id: string, data: Snapshot): string {
  return `<button class="link" data-action="select" data-id="${escapeHtml(id)}"${data.refreshing ? ' disabled' : ''}>${tr('Set as default', '设为默认')}</button>`
}

function card(row: UsageRow, data: Snapshot, recommendedId: string | null, now: number, active: Rules): string {
  const rules = data.rules ?? DEFAULT_RULES
  const current = row.id === data.currentId
  const recommended = row.id === recommendedId
  const skipped = row.skip !== null && !row.error
  // Over the candidate limit but still under the leave threshold: the current default keeps going.
  const keepsGoing = current && skipped && !row.locked && !exhaustedReason(row, active)
  const leave = effectiveRules(rules).leaveFiveHour
  const fableLeave = effectiveRules(rules).leaveSevenDay
  const fableOnly = skipped && !quotaSkip(row, active)
  const overTitle = `${row.skip}: ${tr('over the candidate limit, so it will not be picked as the new default', '超过候选上限，不会被选成新默认')}${keepsGoing ? (fableOnly ? tr(`; the current default keeps going until Fable reaches ${fableLeave}%`, `；当前账号继续用到切走阈值 Fable ${fableLeave}%`) : tr(`; the current default keeps going until 5h reaches ${leave}%`, `；当前账号继续用到切走阈值 5h ${leave}%`)) : ''}`
  // The Fable rules are on and this account cannot run it: say that rather than "over limit".
  const state = row.error ? 'unknown' : fableState(row)
  const noFable = needsFable(active) && state === 'none'
  const paying = !row.error && current && paysNow(row, active, rules)
  const creditsTitle = tr(
    'Usage credits: real money that pays once plan quota runs out. The plugin switches to an account to pay with them only in the switch mode’s usage-credits stage; Fable on the default account is charged by Anthropic on its own.',
    '用量额度：套餐额度用完后花真钱继续用。只有换号模式走到「用量付费」时，插件才会换到能付费的号；默认账号上跑 Fable 的扣费是 Anthropic 自动进行的，插件管不了。'
  )
  const tags = [
    current ? `<span class="tag current">✓ ${tr('Current default', '当前默认')}</span>` : '',
    recommended ? `<span class="tag recommended">★ ${tr('Recommended', '推荐')}</span>` : '',
    noFable ? `<span class="tag full" title="${escapeHtml(row.skip ?? '')}">${tr('Cannot use Fable', '不能用 Fable')}</span>` : '',
    skipped && !(fableOnly && state !== 'plan')
      ? `<span class="tag ${keepsGoing ? 'warn' : 'full'}" title="${escapeHtml(overTitle)}">${tr('Over limit', '超候选上限')}</span>`
      : '',
    !row.error && row.credits?.enabled
      ? `<span class="tag credits${paying ? ' warn' : ''}" title="${escapeHtml(creditsTitle)}">${paying ? tr('Pays with usage credits', '用量额度付费') : tr('Usage credits', '用量额度')} ${escapeHtml(creditsSpent(row.credits))}</span>`
      : '',
    row.stale ? `<span class="tag stale">${tr('Old data', '旧数据')}</span>` : ''
  ].join('')
  const inTime = until(row.sevenDayResetsAt, now)
  const detail = scoreDetail(row, now, active)
  const fable = fableCell(row, rules, now)
  const elapsed = weekElapsed(row, now)
  const meters = row.error
    ? ''
    : [
        meter(
          '5h',
          row.fiveHour ?? 0,
          level(row.fiveHour, (row.fiveHour ?? 0) >= rules.fiveHourSkip),
          row.fiveHour && row.fiveHourResetsAt ? `${pct(row.fiveHour)} · ${clock(row.fiveHourResetsAt, now)}` : pct(row.fiveHour)
        ),
        meter('7d', row.sevenDay ?? 0, level(row.sevenDay, (row.sevenDay ?? 0) >= rules.sevenDaySkip), `${pct(row.sevenDay)} · ${clock(row.sevenDayResetsAt, now)}`),
        meter('Fable', fable.used ?? 0, fable.tone, fable.text),
        elapsed === null ? '' : meter(tr('Week', '周期'), elapsed, 'time', tr(`${inTime} left`, `还有 ${inTime}`))
      ].join('')
  const action = current || skipped || row.error ? '' : selectButton(row.id, data)
  const verdictTone = row.error || keepsGoing || paying ? 'warn' : skipped ? 'full' : recommended ? 'good' : ''
  return `<article class="card${current ? ' is-current' : ''}${recommended ? ' is-recommended' : ''}${skipped && !keepsGoing ? ' is-skipped' : ''}" data-id="${escapeHtml(row.id)}">
  <header>
    <h3>${escapeHtml(displayTeam(row.team))}</h3>
    <span class="info" title="${escapeHtml(detail)}" aria-label="${escapeHtml(detail)}">ⓘ</span>
  </header>
  ${tags ? `<div class="tags">${tags}</div>` : ''}
  <div class="body">
    ${ring(row)}
    <div class="meters">${meters || `<p class="muted">${escapeHtml(row.error ?? '')}</p>`}</div>
  </div>
  <footer>
    <p class="verdict ${verdictTone}">${escapeHtml(advice(row, recommended, now, active, current, paying))}</p>
    ${action}
  </footer>
</article>`
}

function summary(data: Snapshot, recommended: UsageRow | null, now: number): string {
  const known = data.rows.filter((row) => !row.error && row.sevenDay !== null)
  const left = known.reduce((sum, row) => sum + Math.max(0, 100 - (row.sevenDay ?? 0)), 0)
  const share = known.length ? left / known.length : 0
  const usable = data.rows.filter((row) => !row.skip).length
  const segments = data.rows
    .map((row) => {
      const remaining = row.error || row.sevenDay === null ? 0 : Math.max(0, 100 - row.sevenDay)
      return `<i class="${level(row.sevenDay, row.skip !== null && !row.error)}" style="flex:1" title="${escapeHtml(displayTeam(row.team))}: ${tr('left', '剩')} ${Math.round(remaining)}%"><b style="height:${Math.round(remaining)}%"></b></i>`
    })
    .join('')
  const current = data.rows.find((row) => row.id === data.currentId) ?? null
  const rules = data.rules ?? DEFAULT_RULES
  const fableNow = current ? currentFable(current, rules, snapshotActiveRules(data)) : ''
  const currentLine = current
    ? `<p class="pick"><span class="dot ${level(current.sevenDay, current.skip !== null && !current.error)}"></span>${tr('Using', '现在用')} <b>${escapeHtml(displayTeam(current.team))}</b>${data.currentIsSystem ? tr(' (system sign-in)', '（系统登录）') : ''}<span class="muted"> · ${current.error ? escapeHtml(tr(`no data: ${current.error}`, `暂无数据：${current.error}`)) : `${tr(`5h ${pct(current.fiveHour)} · ${pct(100 - (current.sevenDay ?? 0))} of the week left`, `5h ${pct(current.fiveHour)} · 本周还剩 ${pct(100 - (current.sevenDay ?? 0))}`)}${fableNow ? ` · ${escapeHtml(fableNow)}` : ''}`}</span></p>`
    : `<p class="pick"><span class="dot none"></span>${tr('Using', '现在用')} <b>${tr('system sign-in', '系统登录')}</b><span class="muted"> · ${tr('not one of the managed accounts', '不在托管账号列表里')}</span></p>`
  const notice = stageNotice(data, now)
  let suggestion = `<p class="suggest mode ${notice.tone}"><span class="dot ${notice.tone}"></span><span>${escapeHtml(notice.text)}</span></p>`
  if (!recommended) {
    // "No account" and "only the current one can" already say why nobody is suggested.
    if (notice.kind !== 'none' && !(notice.kind === 'top' && notice.tone === 'warn'))
      suggestion += `<p class="suggest warn"><span class="dot warn"></span>${tr('Only the current account can still go on; every other one is over its limit or has no data', '只剩当前账号还能接着用，别的账号都超了候选上限或暂无数据')}</p>`
  } else if (recommended.id !== data.currentId) {
    const reason = suggestionReason(data, recommended, now)
    suggestion += `<p class="suggest"><span class="dot good"></span>${tr('Suggest switching to', '建议换到')} <b>${escapeHtml(displayTeam(recommended.team))}</b><span class="muted"> · ${escapeHtml(reason)}</span>${selectButton(recommended.id, data)}</p>`
  }
  return `<section class="hero">
  <div class="hero-main">
    <div>
      <p class="eyebrow">${tr('Weekly headroom', '本周总余量')}</p>
      <p class="hero-number">${(left / 100).toFixed(1)}<span> ${tr('accounts', '个账号')}</span></p>
      <p class="muted">${tr(`${pct(share)} left on average · ${usable}/${data.rows.length} available`, `平均剩 ${pct(share)} · ${usable}/${data.rows.length} 个可用`)}</p>
    </div>
    <div class="spark" aria-label="${tr('Left this week per account', '各账号本周剩余')}">${segments}</div>
  </div>
  ${currentLine}${suggestion}${data.autoSwitch === false ? `<p class="off-hint">${tr('Auto-switch is off: nothing switches on its own; use “Set as default” or turn it back on above.', '自动切换已关闭：不会自动换号；可以点「设为默认」，或在右上角重新开启。')}</p>` : ''}
</section>`
}

const REFRESH = `<button class="secondary" data-action="refresh">↻ ${'REFRESH'}</button>`

function refreshButton(): string {
  return REFRESH.replace('REFRESH', tr('Refresh', '刷新'))
}

const ADD_ACCOUNT_STEPS = () => `<ol>
  <li>${tr('In a terminal, sign in once per Claude team or account:', '在终端里，每个 Claude team / 账号各运行一次：')} <code>orca account add --agent claude</code></li>
  <li>${tr("Or use the account switcher next to Claude in Orca's status bar and choose “Add account…”.", '或者点 Orca 状态栏里 Claude 旁边的账号切换器，选「添加账号…」。')}</li>
  <li>${tr('Come back here and refresh.', '回到这里点刷新。')}</li>
</ol>`

/** First-run guides: what is missing and the exact next step. Empty when all is well. */
export function guides(data: Snapshot | null, working: boolean): { blocking: string; notes: string } {
  if (data?.platform && data.platform !== 'darwin') {
    return {
      blocking: `<section class="guide full"><h2>${tr('macOS only for now', '暂时只支持 macOS')}</h2>
<p>${tr(
        "Claude Balancer reads each account's Claude sign-in from the macOS keychain to ask Anthropic how much quota is left. On this system Claude Code stores its sign-in elsewhere, so the plugin cannot read usage here.",
        'Claude Balancer 需要从 macOS 钥匙串读取每个账号的 Claude 登录信息，才能向 Anthropic 查询剩余额度。在这个系统上 Claude Code 把登录信息存在别处，所以插件读不到用量。'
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
      blocking: `<section class="guide full"><h2>${tr("Couldn't list your Claude accounts", '没能列出你的 Claude 账号')}</h2>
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
    const names = signIn.map((row) => `<b>${escapeHtml(displayTeam(row.team))}</b>`).join(', ')
    notes.push(`<section class="guide warn note"><h2>${tr('Sign in again', '需要重新登录')}: ${names}</h2>
<ol><li>${tr('Make it the default (Set as default below, or the Claude account switcher in the status bar) and start one Claude session; Claude Code renews the sign-in by itself.', '把它设为默认（下面的「设为默认」或状态栏里的 Claude 账号切换器），开一个 Claude 会话，Claude Code 会自动续上登录。')}</li>
<li>${tr('If that does not help, sign in again with', '还不行的话，重新登录：')} <code>orca account add --agent claude</code> ${tr('and remove the old entry.', '并删掉旧的那条。')}</li></ol></section>`)
  }
  const lapsing = signInsExpiringSoon(data.rows)
  if (lapsing.length > 0) {
    const names = lapsing
      .map((row) => {
        const left = escapeHtml(signInLeft(row.signInExpiresAt!))
        return `<b>${escapeHtml(displayTeam(row.team))}</b>${tr(` (${left})`, `（${left}）`)}`
      })
      .join(', ')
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

/** The "how it works" section: the rules in plain words. */
export function howItWorks(data: Snapshot): string {
  const rules = data.rules ?? DEFAULT_RULES
  const lines = rulesLines(rules)
  return `<details class="how"><summary>${tr('How switching works', '换号规则')}</summary><ul>
${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}
<li>${escapeHtml(`${scoreLine(rules)} ${tr(
    'Colours: green under 50% used, amber 50–80%, red above 80% or over the candidate limit.',
    '颜色：绿 <50%、黄 50–80%、红 >80% 或超候选上限。'
  )}`)}</li>
<li>${escapeHtml(tr(
    'A switch runs `orca account select`: new sessions use the new account, and idle Chats move to it on their next message. Change the numbers in Settings → Plugins → Claude Balancer.',
    '切换就是执行 `orca account select`：之后新开的会话用新账号，空闲的 Chat 在下一条消息时改用新账号。数字可在 设置 → 插件 → Claude Balancer 里改。'
  ))}</li>
</ul></details>`
}

/** Whether the first-open welcome card shows: it was not dismissed, and nothing blocks the panel. */
export function showsWelcome(data: Snapshot | null): boolean {
  return !!data?.welcome && data.rows.length > 0 && !guides(data, false).blocking
}

/** The first-open welcome card: what the plugin does, that auto-switch changes the default account
 *  (with the same toggle as the header), where things are, and Got it. Drawn in Orca's own colours
 *  in every style, so it reads the same whichever style is chosen. */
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
    "It shows every Claude account's 5-hour and 7-day quota. It makes the freest account the default for new sessions, and leaves an account before it runs out. Idle Chats move to the new default on their next message.",
    '它显示每个 Claude 账号的 5 小时和 7 天额度。它把最空闲的账号设为新会话的默认账号，并在账号快用完前切走。空闲的 Chat 会在下一条消息时改用新的默认账号。'
  )}</p>
<div class="wl-auto"><p>${state}</p>${toggle}</div>${wait}${single}
<p class="wl-where">${tr(
    'This panel is in the right sidebar (gauge icon) and the status bar shows the current account. Rules, style and language: the gear at the top right.',
    '面板在右侧栏（仪表图标），状态栏显示当前账号。换号规则、样式和语言：右上角的齿轮。'
  )}</p>
<div class="wl-row"><button class="wl-got" data-action="welcome-dismiss">${tr('Got it', '知道了')}</button></div>
</section>`
}

/** The welcome card's look: Orca's theme colours, an amber frame and an amber auto-switch row. */
export const WELCOME_CSS = `
.welcome { --wl-amber:#b45309; margin:0 0 14px; padding:14px 16px 14px; border-radius:14px; border:1.5px solid color-mix(in srgb, #d97706 55%, transparent); background:color-mix(in srgb, #f59e0b 7%, var(--orca-card)); color:var(--orca-foreground); font:13px/1.5 var(--orca-font-sans); text-align:left; }
html.dark .welcome { --wl-amber:#fbbf24; }
.welcome h2 { margin:0 0 6px; font-size:15px; font-weight:650; font-family:var(--orca-font-sans); letter-spacing:0; text-transform:none; color:inherit; }
.welcome p { margin:6px 0; }
.welcome .wl-auto { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:10px 0 4px; padding:9px 10px 9px 12px; border-radius:10px; background:color-mix(in srgb, #f59e0b 15%, transparent); }
.welcome .wl-auto p { margin:0; }
.welcome .wl-auto b { color:var(--wl-amber); font-weight:650; }
.welcome:not(.is-on) .wl-auto { background:color-mix(in srgb, var(--orca-foreground) 6%, transparent); }
.welcome:not(.is-on) .wl-auto b { color:inherit; }
.welcome .wl-wait, .welcome .wl-where, .welcome .wl-one { font-size:12px; color:var(--orca-muted-foreground); }
.welcome code { font:12px/1.4 var(--orca-font-mono); background:color-mix(in srgb, var(--orca-foreground) 7%, transparent); padding:1px 6px; border-radius:6px; white-space:nowrap; }
.welcome button { font:inherit; cursor:pointer; }
.welcome button:disabled { opacity:.5; cursor:default; }
.welcome .wl-tg { flex:none; width:36px; height:22px; border:0; border-radius:999px; background:color-mix(in srgb, var(--orca-foreground) 22%, transparent); position:relative; padding:0; }
.welcome .wl-tg i { position:absolute; top:3px; left:3px; width:16px; height:16px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.3); transition:transform .15s; }
.welcome .wl-tg.on { background:#d97706; }
.welcome .wl-tg.on i { transform:translateX(14px); }
.welcome .wl-row { display:flex; justify-content:flex-end; margin-top:10px; }
.welcome .wl-got { border:0; border-radius:8px; padding:7px 18px; font-weight:600; background:#2f6feb; color:#fff; }
.welcome .wl-got:hover { background:#255fd0; }
html.dark .welcome .wl-got { background:#4f8dff; color:#0b1220; }
`

/** The master switch for all automatic switching. */
function autoSwitchToggle(data: Snapshot | null, working: boolean): string {
  if (!data || data.rows.length === 0) return ''
  const on = data.autoSwitch !== false
  return `<button class="toggle${on ? ' on' : ''}" role="switch" aria-checked="${on}" data-action="autoswitch" data-on="${on ? 'false' : 'true'}" title="${escapeHtml(
    on
      ? tr('Automatic switching is on: the plugin moves the default account by the rules below. Click to turn off.', '自动切换已开启：插件会按下面的规则自己换默认账号。点击关闭。')
      : tr('Automatic switching is off: the plugin only suggests. Click to turn on.', '自动切换已关闭：插件只给建议。点击开启。')
  )}"${working ? ' disabled' : ''}><span class="knob"></span>${tr('Auto-switch', '自动切换')}</button>`
}

/** The whole panel body. */
/** The prefs the panel draws with: the snapshot's, else the defaults (Classic). */
export function panelPrefs(data: Snapshot | null): MenuPrefs {
  return data?.prefs ?? { ...DEFAULT_PREFS, refreshMinutes: 10 }
}

/** Whether this snapshot draws in one of the six skins (first-run guides always use Classic). */
export function usesSkin(data: Snapshot | null): boolean {
  if (!data || panelPrefs(data).style === 'classic') return false
  return !guides(data, false).blocking
}

/** The panel body in the person's chosen style. */
export function renderPanel(data: Snapshot | null, state: ViewState, now: number): string {
  if (data && usesSkin(data)) {
    const prefs = panelPrefs(data)
    const working = state.busy || data.refreshing
    const { notes } = guides(data, working)
    const welcome = showsWelcome(data) ? welcomeCard(data, working) : ''
    const error = data.error ? `<div class="banner full"><b>${tr('Refresh failed', '刷新失败')}</b> ${escapeHtml(data.error)}</div>` : ''
    return SKINS[prefs.style as keyof typeof SKINS](buildVM(data, state, now), prefs, `<div class="sk-notes">${welcome}${error}${notes}</div>`)
  }
  return renderClassic(data, state, now)
}

/** The stylesheet for what renderPanel draws: Classic's, or the base plus the skins'. */
export function panelCss(data: Snapshot | null): string {
  return usesSkin(data) ? `${SKIN_BASE_CSS}${GUIDE_CSS}${SKIN_CSS}${GEAR_CSS}${WELCOME_CSS}` : `${STYLES}${GEAR_CSS}${WELCOME_CSS}`
}

function renderClassic(data: Snapshot | null, state: ViewState, now: number): string {
  const working = state.busy || data?.refreshing === true
  const head = `<div class="top">
  <h1>${tr('Claude quota', 'Claude 额度')}</h1>
  <div class="actions">
    ${autoSwitchToggle(data, working)}
    <button class="icon" data-action="refresh" title="${tr('Refresh every account now', '立即刷新所有账号')}" aria-label="${tr('Refresh', '刷新')}"${working ? ' disabled' : ''}><svg class="${working ? 'spin' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg></button>
    ${gearButton()}
  </div>
</div>`
  const message = state.message ? `<div class="banner"><b>${tr('Something went wrong', '出错了')}</b> ${escapeHtml(state.message)}</div>` : ''
  const { blocking, notes } = guides(data, working)
  if (blocking || !data) return `${head}${message}${blocking}`
  const error = data.error ? `<div class="banner full"><b>${tr('Refresh failed', '刷新失败')}</b> ${escapeHtml(data.error)}</div>` : ''
  const recommended = recommendedRow(data)
  const failover = data.lastFailover
    ? `<p class="foot failover"><span class="dot full"></span>${tr('Last automatic switch', '上次自动切换')} ${clock(data.lastFailover.at, now)}: ${escapeHtml(displayTeam(data.lastFailover.from))} → <b>${escapeHtml(displayTeam(data.lastFailover.to))}</b><span class="muted"> · ${escapeHtml(data.lastFailover.reason)}</span></p>`
    : ''
  const polling = data.fastPolling ? tr(' · near the leave threshold, checking every minute', ' · 当前账号接近切走阈值，每分钟检查') : ''
  const updated = data.refreshedAt ? tr(`Updated ${clock(data.refreshedAt, now)}`, `更新于 ${clock(data.refreshedAt, now)}`) : tr('Not refreshed yet', '尚未刷新')
  const footer = `${failover}<p class="foot muted">${data.lastDecision ? `${escapeHtml(data.lastDecision)} · ` : ''}${updated}${polling}</p>${howItWorks(data)}`
  const welcome = showsWelcome(data) ? welcomeCard(data, working) : ''
  return `${head}${welcome}${error}${message}${notes}${summary(data, recommended, now)}
<div class="grid">${data.rows.map((row) => card(row, data, recommended?.id ?? null, now, snapshotActiveRules(data))).join('')}</div>
${footer}`
}

export const STYLES = `
:root { --good:#0ca30c; --warn:#e09b00; --full:#d03b3b; --current:#2f6feb; --time:color-mix(in srgb, var(--orca-foreground) 45%, transparent); }
html.dark { --warn:#fab219; --full:#e25555; --current:#58a6ff; }
* { box-sizing:border-box; }
body { margin:0; padding:14px; background:var(--orca-background); color:var(--orca-foreground); font:13px/1.45 var(--orca-font-sans); }
button { font:inherit; color:inherit; cursor:pointer; }
button:disabled { opacity:.5; cursor:default; }
.muted { color:var(--orca-muted-foreground); }
.top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:12px; }
.top h1, .top button { white-space:nowrap; }
h1 { font-size:16px; font-weight:650; margin:0; }
.actions { display:flex; gap:6px; align-items:center; }
.secondary { border:1px solid var(--orca-border); background:var(--orca-card); border-radius:8px; padding:5px 10px; font-weight:550; }
.secondary:hover:not(:disabled) { background:var(--orca-accent); }
.icon { border:0; background:transparent; width:30px; height:30px; border-radius:8px; display:inline-flex; align-items:center; justify-content:center; color:var(--orca-muted-foreground); }
.icon svg { width:16px; height:16px; }
.icon:hover:not(:disabled) { background:var(--orca-accent); }
.spin { display:inline-block; animation:spin 1s linear infinite; }
@keyframes spin { to { transform:rotate(360deg); } }
.banner { border:1px solid var(--orca-border); background:var(--orca-card); border-radius:10px; padding:8px 10px; margin-bottom:10px; }
.banner.full { border-color:color-mix(in srgb, var(--full) 45%, transparent); background:color-mix(in srgb, var(--full) 8%, var(--orca-card)); }
.hero { border:1px solid var(--orca-border); background:var(--orca-card); border-radius:14px; padding:14px 16px; margin-bottom:14px; }
.hero-main { display:flex; align-items:flex-end; justify-content:space-between; gap:16px; }
.eyebrow { margin:0; font-size:11px; letter-spacing:.04em; color:var(--orca-muted-foreground); }
.hero-number { margin:2px 0 0; font-size:40px; font-weight:650; line-height:1.05; letter-spacing:-.02em; }
.hero-number span { font-size:14px; font-weight:500; color:var(--orca-muted-foreground); letter-spacing:0; }
.hero p.muted { margin:4px 0 0; }
.spark { display:flex; gap:3px; align-items:flex-end; height:52px; width:min(46%, 220px); }
.spark i { display:flex; align-items:flex-end; height:100%; border-radius:4px; background:color-mix(in srgb, var(--c, var(--good)) 14%, transparent); overflow:hidden; }
.spark i b { display:block; width:100%; border-radius:4px 4px 0 0; background:var(--c, var(--good)); }
.good { --c:var(--good); } .warn { --c:var(--warn); } .full { --c:var(--full); } .none { --c:var(--orca-muted-foreground); } .time { --c:var(--time); }
.pick { margin:12px 0 0; padding-top:10px; border-top:1px solid var(--orca-border); }
.suggest { margin:6px 0 0; display:flex; flex-wrap:wrap; align-items:baseline; gap:0 4px; }
.suggest .dot { align-self:center; }
.suggest.mode { flex-wrap:nowrap; align-items:flex-start; font-size:12px; }
.suggest.mode .dot { align-self:auto; flex:none; margin-top:5px; }
.suggest.mode.warn { color:var(--warn); } .suggest.mode.full { color:var(--full); font-weight:600; }
.suggest.warn:not(.mode) { font-size:12px; color:var(--warn); }
.suggest .link { margin-left:auto; color:var(--good); }
.suggest .link:hover { text-decoration:underline; text-underline-offset:3px; }
.dot { display:inline-block; width:8px; height:8px; border-radius:50%; background:var(--c); margin-right:6px; vertical-align:1px; }
.grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 280px), 1fr)); gap:10px; }
.card { position:relative; border:1px solid var(--orca-border); background:var(--orca-card); border-radius:12px; padding:12px 14px; display:flex; flex-direction:column; gap:8px; }
.card.is-current { border-color:var(--current); box-shadow:0 0 0 1px var(--current) inset, 0 4px 14px -8px var(--current); }
.card.is-skipped { background:color-mix(in srgb, var(--full) 4%, var(--orca-card)); }
.card header { display:flex; align-items:center; justify-content:space-between; gap:8px; }
h3 { margin:0; font-size:14px; font-weight:650; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.info { color:var(--orca-muted-foreground); cursor:help; font-size:13px; }
.tags { display:flex; flex-wrap:wrap; gap:4px; margin-top:-2px; }
.tag { font-size:11px; line-height:18px; padding:0 7px; border-radius:999px; border:1px solid var(--orca-border); color:var(--orca-muted-foreground); }
.tag.current { border-color:color-mix(in srgb, var(--current) 55%, transparent); color:var(--current); background:transparent; font-weight:600; }
.tag.recommended { border-color:transparent; color:var(--good); background:color-mix(in srgb, var(--good) 13%, transparent); font-weight:600; }
.tag.warn { border-color:transparent; color:var(--warn); background:color-mix(in srgb, var(--warn) 14%, transparent); }
.tag.full { border-color:transparent; color:var(--full); background:color-mix(in srgb, var(--full) 12%, transparent); }
.tag.credits { font-variant-numeric:tabular-nums; }
.body { display:flex; align-items:center; gap:14px; }
.ring { position:relative; width:68px; height:68px; flex:none; }
.ring svg { width:100%; height:100%; transform:rotate(-90deg); }
.ring circle { fill:none; stroke-width:7; }
.ring .track { stroke:color-mix(in srgb, var(--c) 15%, transparent); }
.ring .arc { stroke:var(--c); stroke-linecap:round; }
.ring-value { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; }
.ring-value b { font-size:18px; font-weight:700; letter-spacing:-.02em; }
.ring-value small { font-size:10px; color:var(--orca-muted-foreground); margin-left:1px; }
.meters { flex:1; min-width:0; display:flex; flex-direction:column; gap:7px; }
.meter { display:grid; grid-template-columns:32px minmax(40px, 1fr) auto; align-items:center; gap:8px; }
.meter-label { font-size:11px; color:var(--orca-muted-foreground); }
.bar { height:8px; border-radius:999px; background:color-mix(in srgb, var(--c) 15%, transparent); overflow:hidden; }
.bar i { display:block; height:100%; min-width:3px; border-radius:999px; background:var(--c); }
.meter-value { font-size:11.5px; font-variant-numeric:tabular-nums; white-space:nowrap; }
.card footer { display:flex; align-items:center; justify-content:space-between; gap:8px; min-height:22px; }
.verdict { margin:0; font-size:12px; color:var(--orca-muted-foreground); }
.verdict.good { color:var(--good); font-weight:550; } .verdict.warn { color:var(--warn); } .verdict.full { color:var(--full); }
.link { border:0; background:transparent; padding:2px 4px; font-size:12px; color:var(--orca-muted-foreground); white-space:nowrap; border-radius:6px; }
.card:hover .link, .link:focus-visible { color:var(--orca-foreground); text-decoration:underline; text-underline-offset:3px; }
.card.is-recommended .link { color:var(--good); }
.empty { text-align:center; padding:40px 12px; }
.foot { margin:12px 2px 0; font-size:11px; }
.foot.rules { margin-top:4px; line-height:1.6; }
.foot.failover { font-size:12px; margin-bottom:-6px; }

.toggle { display:inline-flex; align-items:center; gap:7px; border:1px solid var(--orca-border); background:var(--orca-card); border-radius:999px; padding:4px 10px 4px 5px; font-size:12px; font-weight:550; }
.toggle .knob { width:26px; height:16px; border-radius:999px; background:color-mix(in srgb, var(--orca-foreground) 22%, transparent); position:relative; transition:background .15s; }
.toggle .knob::after { content:""; position:absolute; top:2px; left:2px; width:12px; height:12px; border-radius:50%; background:#fff; transition:transform .15s; box-shadow:0 1px 2px rgba(0,0,0,.25); }
.toggle.on .knob { background:var(--good); }
.toggle.on .knob::after { transform:translateX(10px); }
.off-hint { margin:8px 0 0; font-size:12px; color:var(--warn); }
.guide { border:1px solid var(--orca-border); background:var(--orca-card); border-radius:14px; padding:16px 18px; margin-bottom:14px; }
.guide h2 { margin:0 0 6px; font-size:15px; font-weight:650; }
.guide p { margin:6px 0; }
.guide ol { margin:8px 0 4px; padding-left:20px; }
.guide li { margin:5px 0; }
.guide code, .how code { font:12px/1.4 var(--orca-font-mono); background:color-mix(in srgb, var(--orca-foreground) 7%, transparent); padding:2px 6px; border-radius:6px; white-space:nowrap; }
.guide .row { display:flex; gap:8px; margin-top:10px; }
.guide.note { padding:10px 14px; }
.guide.note h2 { font-size:13px; }
.guide.warn { border-color:color-mix(in srgb, var(--warn) 45%, transparent); background:color-mix(in srgb, var(--warn) 7%, var(--orca-card)); }
.guide.full { border-color:color-mix(in srgb, var(--full) 45%, transparent); background:color-mix(in srgb, var(--full) 6%, var(--orca-card)); }
details.how { margin-top:14px; border-top:1px solid var(--orca-border); padding-top:10px; }
details.how summary { cursor:pointer; font-weight:600; font-size:12px; color:var(--orca-muted-foreground); }
details.how ul { margin:8px 0 0; padding-left:18px; font-size:12px; line-height:1.6; }
details.how li { margin:4px 0; }
`

/** Classic's first-run guide and banner rules, reused above the skins. */
const GUIDE_CSS = STYLES.split('\n')
  .filter((line) => /^\.(guide|empty|banner)\b/.test(line))
  .join('\n')

const SKIN_BASE_CSS = `
:root { --good:#0ca30c; --warn:#e09b00; --full:#d03b3b; }
html.dark { --warn:#fab219; --full:#e25555; }
* { box-sizing:border-box; }
body { margin:0; padding:0; background:var(--orca-background); color:var(--orca-foreground); font:13px/1.45 var(--orca-font-sans); }
@keyframes spin { to { transform:rotate(360deg); } }
.muted { color:var(--orca-muted-foreground); }
.sk-notes { font:13px/1.45 var(--orca-font-sans); color:var(--orca-foreground); }
.sk-notes:not(:empty) { margin:10px 0; }
.sk-notes .guide, .sk-notes .banner { background:var(--orca-card); }
`
