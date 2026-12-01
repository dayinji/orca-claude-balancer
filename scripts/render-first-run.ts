// Builds design/first-run.html: what a new user sees in each first-run situation, drawn by the
// real panel code (src/view.ts, the settings page) from neutral sample snapshots, at 380 px, in
// light and dark, in English and Chinese. Each panel sits in its own shadow root so its stylesheet
// stays isolated. Run: npx esbuild scripts/render-first-run.ts --bundle --platform=node
// --format=esm --outfile=scripts/.fr.tmp.mjs && node scripts/.fr.tmp.mjs && rm scripts/.fr.tmp.mjs
import { writeFileSync } from 'node:fs'
import { setLang, tr, type Lang } from '../src/i18n'
import { settingsPage } from '../src/preview'
import type { Snapshot } from '../src/protocol'
import { SETTINGS_CSS } from '../src/settings-view'
import { DEFAULT_RULES, rank, type AccountUsage } from '../src/scoring'
import { panelCss, renderPanel } from '../src/view'

const H = 3_600_000
const NOW = Date.now()

const THEMES = {
  light: '--orca-background:#fafaf9;--orca-foreground:#1c1917;--orca-card:#ffffff;--orca-border:#e7e5e4;--orca-muted-foreground:#78716c;--orca-accent:#f5f5f4;--orca-ring:#a8a29e;--orca-popover:#fff;--orca-popover-foreground:#1c1917;--orca-primary:#1c1917;--orca-primary-foreground:#fff;',
  dark: '--orca-background:#18181b;--orca-foreground:#f4f4f5;--orca-card:#232326;--orca-border:#34343a;--orca-muted-foreground:#a1a1aa;--orca-accent:#2e2e33;--orca-ring:#71717a;--orca-popover:#232326;--orca-popover-foreground:#f4f4f5;--orca-primary:#f4f4f5;--orca-primary-foreground:#18181b;'
}
const FONTS = '--orca-font-sans:"Avenir Next","PingFang SC",system-ui,sans-serif;--orca-font-mono:Menlo,monospace;'

function account(id: string, team: string, fiveHour: number | null, sevenDay: number | null, extra: Partial<AccountUsage> = {}): AccountUsage {
  return { id, team, fiveHour, fiveHourResetsAt: NOW + 3 * H, sevenDay, sevenDayResetsAt: NOW + 40 * H, fetchedAt: NOW, ...extra }
}

function snapshot(rows: AccountUsage[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    rows: rank(rows, DEFAULT_RULES, NOW),
    currentId: rows[0]?.id ?? null,
    currentIsSystem: false,
    refreshedAt: NOW - 60_000,
    refreshing: false,
    lastDecision: null,
    lastFailover: null,
    fastPolling: false,
    autoSwitch: true,
    platform: 'darwin',
    error: null,
    rules: { ...DEFAULT_RULES },
    prefs: { style: 'classic', language: 'auto', refreshMinutes: 10 },
    ...extra
  }
}

const healthy = () => [
  account('alpha', 'Team Alpha', 22, 35, { sevenDayResetsAt: NOW + 60 * H }),
  account('personal', 'Personal', 4, 18, { sevenDayResetsAt: NOW + 20 * H }),
  account('ext1', 'Claude Extended 1', 0, 30, { sevenDayResetsAt: NOW + 90 * H })
]

type State = { key: string; title: () => string; when: () => string; todo: () => string; data: () => Snapshot; openHow?: boolean; settings?: boolean; welcome?: boolean }

const STATES: State[] = [
  {
    key: '1',
    title: () => tr('1 · Not macOS', '1 · 不是 macOS'),
    when: () => tr('Appears when Orca runs on Windows or Linux.', '在 Windows 或 Linux 上运行 Orca 时出现。'),
    todo: () => tr('Nothing to do: the plugin needs the macOS keychain to read usage.', '无需操作：插件需要 macOS 钥匙串才能读到用量。'),
    data: () => snapshot([], { platform: 'linux' })
  },
  {
    key: '2',
    title: () => tr('2 · The orca CLI cannot list accounts', '2 · orca 命令行列不出账号'),
    when: () => tr('`orca account list` failed (Orca not running, CLI missing or too old).', '`orca account list` 失败（Orca 没在运行、命令行缺失或版本太旧）。'),
    todo: () => tr('Check `orca --version` in a terminal, update Orca, then press Refresh.', '在终端运行 `orca --version` 检查，更新 Orca 后点刷新。'),
    data: () => snapshot([], { error: 'spawn orca ENOENT' })
  },
  {
    key: '3',
    title: () => tr('3 · No managed Claude accounts yet', '3 · 还没有托管的 Claude 账号'),
    when: () => tr('Orca lists no Claude accounts (multi-account not set up).', 'Orca 里没有 Claude 账号（还没用多账号功能）。'),
    todo: () => tr('Run `orca account add --agent claude` once per team, or use the status-bar switcher, then Refresh.', '每个 team 运行一次 `orca account add --agent claude`，或用状态栏切换器添加，再点刷新。'),
    data: () => snapshot([])
  },
  {
    key: '4',
    title: () => tr('4 · Only one account', '4 · 只有一个账号'),
    when: () => tr('Exactly one managed Claude account.', '只有一个托管的 Claude 账号。'),
    todo: () => tr('Usage shows; add another account to start balancing.', '用量照常显示；再加一个账号才能开始均衡。'),
    data: () => snapshot([account('alpha', 'Team Alpha', 22, 35)])
  },
  {
    key: '5',
    title: () => tr('5 · Two or more accounts, all fine', '5 · 两个以上账号，一切正常'),
    when: () => tr('What a normal new user sees on first open (rules expanded here).', '普通新用户第一次打开看到的样子（这里展开了换号规则）。'),
    todo: () => tr('Nothing required. Auto-switch is on by default; turn it off with the toggle if unwanted.', '无需操作。自动切换默认开启；不想要可以用右上角开关关闭。'),
    data: () => snapshot(healthy()),
    openHow: true
  },
  {
    key: '5s',
    title: () => tr('5b · Settings page (gear)', '5b · 设置页（齿轮）'),
    when: () => tr('Opened from the gear in the header in state 5.', '在状态 5 里点右上角齿轮打开。'),
    todo: () => tr('Pick a style, language and refresh interval; switching rules are here too.', '可选样式、语言和刷新间隔；换号规则也在这里。'),
    data: () => snapshot(healthy()),
    settings: true
  },
  {
    key: '6',
    title: () => tr('6 · Accounts need to sign in again', '6 · 有账号需要重新登录'),
    when: () => tr('The keychain has no sign-in for an account, or its sign-in expired (401).', '钥匙串里没有某账号的登录信息，或登录已过期（401）。'),
    todo: () => tr('Make it the default and start one Claude session, or re-add it with `orca account add`.', '把它设为默认并开一次 Claude 会话；不行就用 `orca account add` 重新添加。'),
    data: () =>
      snapshot([
        ...healthy().slice(0, 2),
        account('ext1', 'Claude Extended 1', null, null, { error: tr('sign-in expired', '登录已过期'), errorKind: 'expired' }),
        account('side', 'Side Project', null, null, { error: tr('no sign-in found in the keychain', '钥匙串里没有找到登录凭据'), errorKind: 'auth' })
      ])
  },
  {
    key: '7',
    title: () => tr('7 · Usage endpoint failed for some accounts', '7 · 部分账号的用量接口失败'),
    when: () => tr('Anthropic answered 429 / network error for some accounts.', 'Anthropic 对部分账号返回 429 或网络错误。'),
    todo: () => tr('Usually temporary; the plugin retries and keeps the last numbers for an hour.', '通常是暂时的；插件会重试，并在一小时内沿用上次的数据。'),
    data: () =>
      snapshot([
        ...healthy().slice(0, 2),
        account('ext1', 'Claude Extended 1', null, null, { error: tr('usage endpoint rate-limited (429)', '用量接口限流（429）'), errorKind: 'rate' })
      ])
  },
  {
    key: '8',
    title: () => tr('8 · Loading the first refresh', '8 · 正在读取第一次数据'),
    when: () => tr('Right after install, before the first usage read finishes.', '刚安装、第一次读取用量还没完成时。'),
    todo: () => tr('Wait a few seconds.', '稍等几秒。'),
    data: () => snapshot([], { refreshedAt: null, refreshing: true, currentId: null })
  },
  {
    key: '9',
    title: () => tr('9 · First open: the welcome card', '9 · 首次打开：欢迎卡片'),
    when: () => tr('Once, on the first open after install, when nothing blocks the panel. Gone for good after Got it.', '安装后第一次打开、面板没有阻塞性提示时出现一次；点「知道了」后不再出现。'),
    todo: () => tr('Read it, keep or turn off auto-switch with the toggle on the card, then press Got it. Until then nothing switches.', '看完后用卡片上的开关决定是否自动切换，然后点「知道了」；在那之前不会自动换号。'),
    data: () => snapshot(healthy(), { welcome: 'first' }),
    welcome: true
  },
  {
    key: '9b',
    title: () => tr('9b · Welcome card with one account', '9b · 只有一个账号时的欢迎卡片'),
    when: () => tr('First open with a single managed account: the card carries the add-an-account hint.', '第一次打开、只有一个托管账号：卡片里带上「再加一个账号」的提示。'),
    todo: () => tr('Add a second account to start balancing; press Got it.', '再加一个账号才能开始均衡；点「知道了」。'),
    data: () => snapshot([account('alpha', 'Team Alpha', 22, 35)], { welcome: 'first' }),
    welcome: true
  },
  {
    key: '9c',
    title: () => tr('9c · Welcome card in a style (8-Bit)', '9c · 风格里的欢迎卡片（8-Bit）'),
    when: () => tr('The card keeps Orca\'s own colours in every style, so it reads the same whichever is chosen.', '卡片在所有风格里都用 Orca 自己的配色，选哪个风格都一样好读。'),
    todo: () => tr('Same as 9.', '同 9。'),
    data: () => snapshot(healthy(), { welcome: 'first', prefs: { style: 'bit', language: 'auto', refreshMinutes: 10 } }),
    welcome: true
  }
]

/** A stylesheet made to work in a shadow root whose host carries the theme class. */
function scoped(css: string): string {
  return css
    .replace(/:host-context\(html\.dark\)/g, ':host-context(.dark)')
    .replace(/html\.dark(?=[\s{])/g, ':host(.dark)')
    .replace(/:root(?=[\s{])/g, ':host')
    .replace(/(^|\n)body\s*\{/g, '$1.pv {')
}

function cell(state: State, lang: Lang, theme: 'light' | 'dark'): string {
  setLang(lang)
  const data = state.data()
  let html: string
  let css: string
  if (state.settings) {
    html = settingsPage({ panelStyle: 'classic', language: 'auto', refreshMinutes: 10 }, data).replace(/:host-context\(html\.dark\)/g, ':host-context(.dark)')
    css = scoped(SETTINGS_CSS) + '.pv .settings { min-height:0; }'
  } else {
    html = renderPanel(data, { busy: false, message: null }, NOW)
    if (state.openHow) html = html.replace('<details class="how">', '<details class="how" open>')
    css = scoped(panelCss(data))
  }
  return `<div class="host ${theme}" style="${THEMES[theme]}${FONTS}"><template shadowrootmode="open"><style>${css}
:host { display:block; width:380px; }
.pv { margin:0; min-height:0; }
.pv .sk { min-height:0; }
</style><div class="pv">${html}</div></template></div>`
}

function section(state: State, lang: Lang): string {
  setLang(lang)
  return `<section class="state${state.welcome ? ' welcome-state' : ''}" data-lang="${lang}">
  <header><h2>${state.title()}</h2><p><b>${tr('When', '何时出现')}:</b> ${state.when()}</p><p><b>${tr('What to do', '用户该做什么')}:</b> ${state.todo()}</p></header>
  <div class="pair"><figure><figcaption>${tr('Light', '浅色')}</figcaption>${cell(state, lang, 'light')}</figure><figure><figcaption>${tr('Dark', '深色')}</figcaption>${cell(state, lang, 'dark')}</figure></div>
</section>`
}

const body = (['zh', 'en'] as const).map((lang) => STATES.map((s) => section(s, lang)).join('\n')).join('\n')

const page = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Claude Balancer · first-run states</title>
<style>
* { box-sizing:border-box; }
body { margin:0; background:#ecebe7; color:#1c1917; font:14px/1.5 -apple-system, "SF Pro Text", "Avenir Next", "PingFang SC", sans-serif; }
.top { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:16px; flex-wrap:wrap; padding:16px 28px; background:#ecebe7; border-bottom:1px solid #d8d5cf; }
.top h1 { margin:0; font-size:18px; }
.top p { margin:0; color:#6b665f; font-size:12.5px; flex:1; min-width:260px; }
.lang { display:flex; border:1px solid #cfcac2; border-radius:9px; overflow:hidden; }
.lang button { border:0; background:#fff; padding:6px 14px; font:inherit; cursor:pointer; }
.lang button.on { background:#1c1917; color:#fff; }
main { padding:8px 28px 60px; display:grid; grid-template-columns:repeat(auto-fill, minmax(840px, 1fr)); gap:18px 28px; }
.state { background:#f7f6f3; border:1px solid #dcd8d1; border-radius:14px; padding:14px 16px 16px; }
.state.welcome-state { border-color:#e3b66b; background:#fffaf0; }
.state h2 { margin:0 0 4px; font-size:15px; }
.state p { margin:2px 0; font-size:12.5px; color:#57524b; }
.state code { font-size:12px; }
.pair { display:flex; gap:16px; margin-top:12px; flex-wrap:nowrap; align-items:flex-start; }
figure { margin:0; }
figcaption { font-size:11px; color:#8a857d; margin-bottom:4px; }
.host { border-radius:10px; overflow:hidden; box-shadow:0 0 0 1px rgba(0,0,0,.1), 0 14px 30px -22px rgba(0,0,0,.45); max-height:900px; overflow-y:auto; }
body[data-lang="zh"] .state[data-lang="en"], body[data-lang="en"] .state[data-lang="zh"] { display:none; }
</style></head>
<body data-lang="zh">
<div class="top"><h1>Claude Balancer · 首次使用的各种情况 / first-run states</h1>
<p>真实面板代码（src/view.ts 与设置页）用中性示例数据渲染，宽 380 px，浅色与深色。#9 是 1.2.0 的欢迎卡片。Real panel output with neutral sample data at 380 px, light and dark. #9 is the welcome card (1.2.0).</p>
<div class="lang"><button class="on" data-l="zh">中文</button><button data-l="en">English</button></div></div>
<main>${body}</main>
<script>
document.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => {
  document.body.dataset.lang = b.dataset.l
  document.documentElement.lang = b.dataset.l
  document.querySelectorAll('.lang button').forEach((x) => x.classList.toggle('on', x === b))
}))
// Older engines: attach declarative shadow roots by hand.
document.querySelectorAll('template[shadowrootmode]').forEach((t) => {
  const host = t.parentElement
  if (host && !host.shadowRoot) { host.attachShadow({ mode: 'open' }).append(t.content); t.remove() }
})
</script>
</body></html>`

writeFileSync(new URL('../design/first-run.html', import.meta.url), page)
