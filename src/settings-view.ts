// The in-panel settings page, opened from the gear in every style's header. One neutral look
// (Orca's theme variables) whatever the panel style, and one selection language: the accent
// colour. It reads and writes the plugin's own settings, so Orca's Settings page stays in sync.
import { tr } from './i18n'
import { LANGUAGE_KEYS, normalizePrefs, STYLE_KEYS, styleInfo, type StyleKey } from './prefs'
import { DEFAULT_MODE, DEFAULT_RULES, MODE_KEYS, MODES, modeName, stageName, type Mode, type Stage } from './scoring'

/** The refresh choices the page offers (the setting also accepts 2 and 15, shown when chosen). */
export const PAGE_REFRESH_CHOICES = [0, 1, 5, 10, 30]

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const GEAR =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'

/** The gear every style puts in its header. */
export function gearButton(cls = 'gear'): string {
  const label = tr('Settings', '设置')
  return `<button class="${cls}" data-action="settings" title="${label}" aria-label="${label}">${GEAR}</button>`
}

/** A tiny drawing of each style for its tile: background, a card and two bars in its colours. */
function miniPreview(key: StyleKey): string {
  const p: Record<StyleKey, [string, string, string, string]> = {
    classic: ['#f6f6f4', '#ffffff', '#16a34a', '#2f6feb'],
    party: ['#efe3c8', '#fbf4e2', '#d23b3b', '#3b6fd2'],
    bit: ['#e9e4d8', '#f7f4ec', '#d8282c', '#2f5fd0'],
    cockpit: ['#05080f', '#0b2a3a', '#22e3ff', '#ff2bd6'],
    race: ['#f3f1ec', '#2b2b2e', '#e10600', '#ffd400'],
    quiet: ['#ffffff', '#ffffff', '#1a1a1a', '#2f6feb'],
    mono: ['#ffffff', '#ffffff', '#000000', '#ff4f00']
  }
  const [bg, card, a, b] = p[key]
  return `<svg class="st-prev" viewBox="0 0 64 40" aria-hidden="true"><rect width="64" height="40" rx="5" fill="${bg}"/><rect x="6" y="6" width="52" height="28" rx="4" fill="${card}" stroke="rgba(0,0,0,.08)"/><circle cx="17" cy="20" r="7" fill="none" stroke="${a}" stroke-width="3"/><rect x="28" y="15" width="24" height="3" rx="1.5" fill="${a}"/><rect x="28" y="22" width="16" height="3" rx="1.5" fill="${b}"/></svg>`
}

function segmented(name: string, items: { value: string; label: string; on: boolean; attrs: string }[]): string {
  return `<div class="seg" role="radiogroup" aria-label="${esc(name)}">${items
    .map((i) => `<button class="seg-i${i.on ? ' on' : ''}" role="radio" aria-checked="${i.on}" ${i.attrs}>${esc(i.label)}</button>`)
    .join('')}</div>`
}

function toggleRow(key: string, label: string, hint: string, on: boolean): string {
  return `<div class="row"><div class="rl"><span>${esc(label)}</span><small>${esc(hint)}</small></div><button class="tg${on ? ' on' : ''}" role="switch" aria-checked="${on}" data-action="setting" data-key="${key}" data-value="${on ? 'false' : 'true'}" aria-label="${esc(label)}"><i></i></button></div>`
}

/** "Continue stuck sessions on the new default": kept in the plugin's storage, not a setting, so
 *  it has its own action. */
function continueRow(on: boolean): string {
  const label = tr('Continue stuck sessions on the new default', '停在上限的会话换到新默认号接着跑')
  const hint = tr(
    'Ends the process of a session stuck at the limit and sends it “Continue” for you. Relies on how Orca works inside, so an Orca update may break it; background commands still running in that session are lost, and a worker’s coordinator gets a “worker exited” alert.',
    '会结束停在上限的会话进程，并替你发「继续」。靠的是 Orca 的内部行为，Orca 升级后可能失效；会话里没跑完的后台命令会丢，派 worker 的 bot 会收到一条「worker 退出」提醒。'
  )
  return `<div class="row"><div class="rl"><span>${esc(label)}</span><small>${esc(hint)}</small></div><button class="tg${on ? ' on' : ''}" role="switch" aria-checked="${on}" data-action="continue-stuck" data-on="${on ? 'false' : 'true'}" aria-label="${esc(label)}"><i></i></button></div>`
}

function numberRow(key: string, label: string, hint: string, value: number, min: number, max: number, suffix = '%'): string {
  return `<div class="row"><div class="rl"><span>${esc(label)}</span><small>${esc(hint)}</small></div><label class="num"><input type="number" inputmode="numeric" data-setting="${key}" min="${min}" max="${max}" step="1" value="${value}" aria-label="${esc(label)}"><span>${suffix}</span></label></div>`
}

/** One stage as a pill: Fable, Opus, or "$ usage credits" (real money). */
function stagePill(stage: Stage): string {
  return `<span class="sp ${stage}">${stage === 'paid' ? '<b aria-hidden="true">$</b>' : ''}${esc(stageName(stage))}</span>`
}

/** The switch mode: the plugin cannot read which model a session runs, so the person picks the
 *  order of stages to go through. One line per mode, its order drawn as pills. */
function modePicker(chosen: Mode): string {
  const label = tr('Switch mode', '换号模式')
  const options = MODE_KEYS.map((mode) => {
    const on = mode === chosen
    const chain = MODES[mode].map(stagePill).join('<i class="ar" aria-hidden="true">→</i>')
    const def = mode === DEFAULT_MODE ? `<small>${tr('default', '默认')}</small>` : ''
    return `<button class="mode${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-action="mode" data-mode="${mode}"><span class="rd" aria-hidden="true"></span><span class="mn">${esc(modeName(mode))}${def}</span><span class="chain">${chain}</span></button>`
  }).join('')
  return `<div class="modes" role="radiogroup" aria-label="${esc(label)}">${options}</div>
    <p class="hint">${tr(
      'Left to right: the next one only once no account has the one before; back as soon as it returns. $ is real money.',
      '从左往右用：前一种都没了才退到下一种，恢复后自动换回。$ 是真钱。'
    )}</p>`
}

const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** The settings page for the given setting values (missing ones read as their defaults). */
/** Live miniatures for the Appearance section: one of the chosen style, one per tile. */
export type Miniatures = { preview: string; thumbs: Partial<Record<StyleKey, string>> }

/** `mode` is the panel's own switch mode and `continueStuck` its "Continue stuck sessions" switch
 *  (both kept in the plugin's storage, not in Orca's settings), as the snapshot reports them. */
export function renderSettings(values: Record<string, unknown>, minis?: Miniatures, mode: Mode = DEFAULT_MODE, continueStuck = false): string {
  const prefs = normalizePrefs(values)
  const minutes = n(values.refreshMinutes, 10)
  const choices = PAGE_REFRESH_CHOICES.includes(minutes) ? PAGE_REFRESH_CHOICES : [...PAGE_REFRESH_CHOICES, minutes].sort((a, b) => a - b)
  const tiles = STYLE_KEYS.map((key) => {
    const on = key === prefs.style
    const thumb = minis?.thumbs[key] ?? `<span class="thumb-fb">${miniPreview(key)}</span>`
    return `<button class="tile${on ? ' on' : ''}" data-action="style" data-style="${key}" role="radio" aria-checked="${on}"><span class="thumb">${thumb}</span><span class="tn">${esc(styleInfo(key).name)}</span>${on ? '<b class="ck" aria-hidden="true">✓</b>' : ''}</button>`
  }).join('')
  const langLabels: Record<string, string> = { auto: tr('Auto', '自动'), en: 'English', zh: '简体中文' }
  const preview = minis
    ? `<div class="pv-box"><span class="pv-label">${tr('Preview', '预览')} · ${esc(styleInfo(prefs.style).name)}</span>${minis.preview}</div>`
    : ''
  return `<div class="settings st-${prefs.style}">
  <header class="sh"><button class="back" data-action="back" aria-label="${tr('Back', '返回')}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg><h1>${tr('Settings', '设置')}</h1></button></header>
  <section><h2>${tr('Appearance', '外观')}</h2>${preview}<div class="tiles" role="radiogroup" aria-label="${tr('Panel style', '面板样式')}">${tiles}</div></section>
  <section><h2>${tr('Language', '语言')}</h2>${segmented(tr('Language', '语言'), LANGUAGE_KEYS.map((k) => ({ value: k, label: langLabels[k], on: k === prefs.language, attrs: `data-action="lang" data-lang="${k}"` })))}
    <p class="hint">${tr('Panel, status bar and notifications. Command palette titles stay bilingual.', '用于面板、状态栏和通知；命令面板标题保持中英双语。')}</p></section>
  <section><h2>${tr('Refresh', '刷新')}</h2>${segmented(tr('Refresh interval', '刷新间隔'), choices.map((m) => ({ value: String(m), label: m === 0 ? tr('Off', '关') : tr(`${m} min`, `${m} 分`), on: m === minutes, attrs: `data-action="interval" data-minutes="${m}"` })))}
    <p class="hint">${tr('Too often may be rate-limited; near the leave threshold the current account is still checked every minute.', '太频繁可能被限流；接近切走阈值时仍每分钟检查当前账号。')}</p></section>
  <section><h2>${tr('Switch mode', '换号模式')}</h2>${modePicker(mode)}</section>
  <section><h2>${tr('Switching', '切换')}</h2><div class="rows">
    ${toggleRow('autoSwitch', tr('Auto-switch', '自动切换'), tr('Master switch; off = suggestions only', '总开关；关闭后只给建议'), values.autoSwitch !== false)}
    ${toggleRow('autoFailover', tr('Leave at once when it runs out', '额度用完时立即切换'), tr('At the leave threshold or when locked', '到切走阈值或被锁定时'), values.autoFailover !== false)}
    ${toggleRow('autoSelect', tr('Switch when clearly better', '有明显更好的账号时切换'), tr('When another account beats the switch gap', '别的账号评分高出切换门槛时'), values.autoSelect !== false)}
    ${numberRow('leaveFiveHour', tr('Leave threshold · 5h', '切走阈值 · 5h'), tr('Leave the current account here', '当前账号用到这里就切走'), n(values.leaveFiveHour, DEFAULT_RULES.leaveFiveHour), 1, 100)}
    ${numberRow('leaveSevenDay', tr('Leave threshold · 7d', '切走阈值 · 7d'), tr('100 = only when used up', '100 = 用满才切'), n(values.leaveSevenDay, DEFAULT_RULES.leaveSevenDay), 1, 100)}
    ${numberRow('fiveHourSkip', tr('Candidate limit · 5h', '候选上限 · 5h'), tr('Never switch to an account above this', '超过的账号不会被选成新默认'), n(values.fiveHourSkip, DEFAULT_RULES.fiveHourSkip), 1, 100)}
    ${numberRow('sevenDaySkip', tr('Candidate limit · 7d', '候选上限 · 7d'), tr('Same, for the 7-day window', '7 天窗口同理'), n(values.sevenDaySkip, DEFAULT_RULES.sevenDaySkip), 1, 100)}
    ${numberRow('switchMarginPercent', tr('Switch gap', '切换门槛'), tr('How much better another account must score', '别的账号评分要高出多少'), n(values.switchMarginPercent, DEFAULT_RULES.switchMarginPercent), 0, 1000)}
  </div><p class="hint">${tr('The same settings as Orca → Settings → Plugins → Claude Balancer (the switch mode is only here).', '与 Orca 设置 → 插件 → Claude Balancer 中的设置相同（「换号模式」只在这里）。')}</p></section>
  <section><h2>${tr('Stuck sessions', '停在上限的会话')}</h2><div class="rows">${continueRow(continueStuck)}</div></section>
  <p class="again"><button class="lnk" data-action="welcome-show">${tr('Show the welcome again', '重新显示欢迎页')}</button></p>
</div>`
}

/** The numeric settings the page edits, with their bounds, for clamping what is typed. */
export const NUMBER_SETTINGS: Record<string, [number, number]> = {
  leaveFiveHour: [1, 100],
  leaveSevenDay: [1, 100],
  fiveHourSkip: [1, 100],
  sevenDaySkip: [1, 100],
  switchMarginPercent: [0, 1000]
}

/** The gear button, wherever a style's header draws it. */
export const GEAR_CSS = `
.gear { border:0; background:transparent; width:28px; height:28px; border-radius:8px; display:inline-grid; place-items:center; color:inherit; opacity:.8; cursor:pointer; padding:0; }
.gear:hover { opacity:1; background:color-mix(in srgb, currentColor 12%, transparent); }
`

export const SETTINGS_CSS = `
* { box-sizing:border-box; }
body { margin:0; padding:0; background:var(--orca-background); color:var(--orca-foreground); font:13px/1.45 var(--orca-font-sans); }
.settings { --bg:var(--orca-background); --card:var(--orca-card, transparent); --ink:var(--orca-foreground); --line:var(--orca-border, #e5e5e5); --sub:var(--orca-muted-foreground, #777);
  --acc:#2f6feb; --acc-ink:#fff; --font:var(--orca-font-sans); --head:var(--font); --r:10px; --bw:1px; --sh:none; --track:color-mix(in srgb, var(--ink) 20%, transparent);
  min-height:100vh; padding:14px 16px 24px; background:var(--bg); color:var(--ink); font:13px/1.45 var(--font); transition:background .2s, color .2s; }
.settings > * { max-width:720px; }
.settings button { font:inherit; color:inherit; cursor:pointer; }
.settings .sh { display:flex; align-items:center; gap:6px; margin:0 0 16px; }
.settings .sh h1 { margin:0; font:650 15px/1.2 var(--head); }
.settings .back { border:0; background:transparent; height:36px; padding:0 12px 0 6px; border-radius:var(--r); display:inline-flex; align-items:center; gap:6px; position:relative; z-index:1; }
.settings .back:hover { background:color-mix(in srgb, var(--ink) 8%, transparent); }
.settings section { padding:16px 0; border-top:var(--bw) solid var(--line); }
.settings section:first-of-type { border-top:0; padding-top:0; }
.settings h2 { margin:0 0 10px; font:600 11px/1.2 var(--head); letter-spacing:.06em; text-transform:uppercase; color:var(--sub); }
.settings .hint { margin:8px 0 0; font-size:11.5px; color:var(--sub); }
.settings .pv-box { margin:0 0 12px; border:var(--bw) solid var(--line); border-radius:var(--r); background:var(--card); box-shadow:var(--sh); overflow:hidden; position:relative; }
.settings .pv-label { display:block; width:max-content; margin:6px 8px 0 auto; position:relative; z-index:2; font-size:10px; letter-spacing:.04em; padding:2px 7px; border-radius:999px; background:var(--acc); color:var(--acc-ink); }
.settings .pv-main { display:block; max-height:240px; overflow:hidden; -webkit-mask-image:linear-gradient(#000 78%, transparent); mask-image:linear-gradient(#000 78%, transparent); }
.settings .tiles { display:grid; grid-template-columns:repeat(2, 1fr); gap:8px; }
.settings .tile { position:relative; display:flex; flex-direction:column; align-items:stretch; gap:6px; padding:6px; text-align:left; border:var(--bw) solid var(--line); border-radius:var(--r); background:var(--card); box-shadow:var(--sh); }
.settings .tile:hover { border-color:color-mix(in srgb, var(--acc) 50%, var(--line)); }
.settings .tile.on { border-color:var(--acc); box-shadow:0 0 0 1px var(--acc) inset, var(--sh); }
.settings .thumb { display:block; height:84px; overflow:hidden; border-radius:calc(var(--r) - 3px); background:color-mix(in srgb, var(--ink) 5%, transparent); }
.settings .pv-thumb { display:block; }
.settings .thumb-fb { display:grid; place-items:center; height:100%; }
.settings .tn { font-size:12px; font-weight:600; line-height:1.25; padding:0 2px 2px; }
.settings .st-prev { width:64px; height:40px; border-radius:5px; }
.settings .ck { position:absolute; top:10px; right:10px; z-index:2; width:18px; height:18px; border-radius:50%; background:var(--acc); color:var(--acc-ink); font-size:10px; display:grid; place-items:center; box-shadow:0 0 0 2px var(--card); }
.settings .seg { display:flex; width:100%; border:var(--bw) solid var(--line); border-radius:var(--r); padding:2px; gap:2px; background:var(--card); box-shadow:var(--sh); }
.settings .seg-i { flex:1; min-width:0; height:30px; border:0; border-radius:calc(var(--r) - 2px); background:transparent; font-size:12px; white-space:nowrap; color:var(--sub); }
.settings .seg-i:hover { color:var(--ink); }
.settings .seg-i.on { background:var(--acc); color:var(--acc-ink); font-weight:600; }
.settings .rows { display:grid; }
.settings .row { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:48px; padding:6px 0; border-bottom:1px solid color-mix(in srgb, var(--line) 60%, transparent); }
.settings .row:last-child { border-bottom:0; }
.settings .rl { display:grid; gap:1px; min-width:0; }
.settings .rl span { font-size:13px; }
.settings .rl small { font-size:11.5px; color:var(--sub); }
.settings .tg { flex:none; width:36px; height:22px; border:0; border-radius:999px; background:var(--track); position:relative; padding:0; }
.settings .tg i { position:absolute; top:3px; left:3px; width:16px; height:16px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.3); transition:transform .15s; }
.settings .tg.on { background:var(--acc); }
.settings .tg.on i { transform:translateX(14px); }
.settings .num { flex:none; display:inline-flex; align-items:center; gap:4px; height:30px; padding:0 8px; border:var(--bw) solid var(--line); border-radius:var(--r); background:var(--card); color:var(--sub); box-shadow:var(--sh); }
.settings .num:focus-within { border-color:var(--acc); }
.settings .again { margin:4px 0 0; padding-top:12px; border-top:var(--bw) solid var(--line); }
.settings .lnk { border:0; background:transparent; padding:0; font-size:12px; color:var(--sub); text-decoration:underline; text-underline-offset:3px; }
.settings .lnk:hover { color:var(--acc); }
.settings .num input { width:44px; border:0; background:transparent; color:var(--ink); font:inherit; font-variant-numeric:tabular-nums; text-align:right; outline:none; }
.settings { --fable:#7c4dff; --paid:#c2410c; }
html.dark .settings { --fable:#b39dff; --paid:#fb923c; }
.settings .modes { display:grid; gap:6px; }
.settings .mode { display:flex; flex-wrap:wrap; align-items:center; gap:6px 10px; width:100%; min-height:44px; padding:8px 12px; text-align:left; border:var(--bw) solid var(--line); border-radius:var(--r); background:var(--card); box-shadow:var(--sh); }
.settings .mode:hover { border-color:color-mix(in srgb, var(--acc) 50%, var(--line)); }
.settings .mode.on { border-color:var(--acc); box-shadow:0 0 0 1px var(--acc) inset, var(--sh); }
.settings .rd { flex:none; width:16px; height:16px; border-radius:50%; border:2px solid color-mix(in srgb, var(--ink) 30%, transparent); display:grid; place-items:center; }
.settings .mode.on .rd { border-color:var(--acc); }
.settings .mode.on .rd::after { content:""; width:8px; height:8px; border-radius:50%; background:var(--acc); }
.settings .mn { flex:1 0 auto; font-weight:600; white-space:nowrap; }
.settings .mn small { margin-left:6px; font-size:10.5px; font-weight:500; color:var(--sub); }
.settings .chain { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:4px; margin-left:auto; }
.settings .ar { font-style:normal; font-size:11px; color:var(--sub); }
.settings .sp { display:inline-flex; align-items:center; gap:3px; height:20px; padding:0 8px; border-radius:999px; font-size:11.5px; font-weight:600; white-space:nowrap;
  color:color-mix(in srgb, var(--ink) 75%, transparent); background:color-mix(in srgb, var(--ink) 7%, transparent); border:1px solid color-mix(in srgb, var(--ink) 14%, transparent); }
.settings .sp.fable { color:var(--fable); background:color-mix(in srgb, var(--fable) 12%, transparent); border-color:color-mix(in srgb, var(--fable) 32%, transparent); }
.settings .sp.paid { color:var(--paid); background:color-mix(in srgb, var(--paid) 11%, transparent); border-color:color-mix(in srgb, var(--paid) 32%, transparent); }
.settings .sp.paid b { font-weight:800; }
html.dark .settings.st-classic { --acc:#4f8dff; }

/* The Party: parchment, brown ink, gold selection, fantasy headings */
.settings.st-party { --bg:#efe3c8; --card:#fbf4e2; --ink:#2b1d0e; --line:#8a6a3b; --sub:#6d5634; --acc:#c9961c; --acc-ink:#2b1d0e; --head:Herculanum, Trattatello, "Iowan Old Style", "Songti SC", serif; --font:"Avenir Next", "PingFang SC", sans-serif; --r:10px; --bw:2px; --sh:0 3px 0 #8a6a3b; --track:#e3d3ae;
  background:radial-gradient(circle at 20% 0%, #fff7e0 0%, transparent 50%), var(--bg); }
html.dark .settings.st-party { --bg:#14111f; --card:#1f1a30; --ink:#efe7ff; --line:#6c5a9e; --sub:#a99bd0; --acc:#f2c14e; --acc-ink:#1f1a30; --sh:0 3px 0 #6c5a9e; --track:#2c2545; background:radial-gradient(circle at 80% 0%, #2b1f4a 0%, transparent 55%), var(--bg); }
.settings.st-party .sh h1 { font-size:18px; letter-spacing:.04em; }

/* 8-Bit: warm Famicom, charcoal pixel frames, square corners, hard shadows */
.settings.st-bit { --bg:#e9e4d8; --card:#f7f4ec; --ink:#26262b; --line:#26262b; --sub:#5e5b63; --acc:#d8282c; --acc-ink:#fff; --head:Silom, Menlo, "PingFang SC", monospace; --font:Menlo, "SF Mono", "PingFang SC", monospace; --r:0px; --bw:3px; --sh:3px 3px 0 #26262b; --track:#b9b2a3; }
html.dark .settings.st-bit { --bg:#0b0d1e; --card:#151a3a; --ink:#e8f0ff; --line:#e8f0ff; --sub:#9aa6d6; --acc:#ffd000; --acc-ink:#0b0d1e; --sh:3px 3px 0 #3a4a9a; --track:#3a4a9a; }
.settings.st-bit .tg, .settings.st-bit .tg i, .settings.st-bit .ck, .settings.st-bit .pv-label, .settings.st-bit .rd, .settings.st-bit .rd::after, .settings.st-bit .sp { border-radius:0; }
.settings.st-bit h2 { letter-spacing:.1em; }

/* Cockpit: neon on dark (daylight HUD in light), clipped corners, glow */
.settings.st-cockpit { --bg:#e9eef2; --card:rgba(10,143,181,.06); --ink:#0b2230; --line:rgba(10,143,181,.45); --sub:#4f6b7a; --acc:#0a8fb5; --acc-ink:#fff; --head:"Avenir Next Condensed", "SF Mono", "PingFang SC", sans-serif; --font:"SF Mono", Menlo, "PingFang SC", monospace; --r:2px; --bw:1px; --sh:0 0 12px -6px #0a8fb5; --track:rgba(79,107,122,.3);
  background:linear-gradient(180deg, #f4f8fb, #e3eaef); }
html.dark .settings.st-cockpit { --bg:#05080f; --card:rgba(34,227,255,.06); --ink:#d8f6ff; --line:rgba(34,227,255,.35); --sub:#6fa3b8; --acc:#22e3ff; --acc-ink:#05080f; --sh:0 0 14px -4px #22e3ff; --track:rgba(111,163,184,.3); background:radial-gradient(120% 70% at 50% -10%, #0b2a3a 0%, transparent 60%), var(--bg); }
.settings.st-cockpit h2, .settings.st-cockpit .sh h1 { letter-spacing:.2em; text-transform:uppercase; color:var(--acc); }
.settings.st-cockpit .tile, .settings.st-cockpit .seg, .settings.st-cockpit .pv-box { clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); }

/* Grand Prix: asphalt and race red, italic condensed headings, skewed controls */
.settings.st-race { --bg:#f3f1ec; --card:#fff; --ink:#111; --line:#d8d4cc; --sub:#666; --acc:#e10600; --acc-ink:#fff; --head:"Avenir Next Condensed", Futura, Impact, "PingFang SC", sans-serif; --r:4px; --bw:1.5px; --track:#d8d4cc; }
html.dark .settings.st-race { --bg:#0c0c12; --card:#17171f; --ink:#f4f4f6; --line:#2a2a36; --sub:#a0a0ad; --track:#2a2a36; background:radial-gradient(90% 50% at 50% 0%, #1c1440 0%, transparent 60%), var(--bg); }
.settings.st-race h2, .settings.st-race .sh h1 { font-style:italic; font-weight:800; text-transform:uppercase; }
.settings.st-race .seg-i.on { transform:skewX(-10deg); font-style:italic; text-transform:uppercase; }

/* Quiet: white space, one accent, no frames */
.settings.st-quiet { --bg:#fff; --card:transparent; --ink:#1a1a1a; --line:#ececec; --sub:#8a8a8a; --acc:#2f6feb; --acc-ink:#fff; --font:-apple-system, "SF Pro Text", "Helvetica Neue", "PingFang SC", sans-serif; --r:8px; --track:#e2e2e2; }
html.dark .settings.st-quiet { --bg:#111; --ink:#ececec; --line:#262626; --sub:#7d7d7d; --acc:#5b8cff; --track:#333; }
.settings.st-quiet h2 { text-transform:none; letter-spacing:0; font-size:12px; }
.settings.st-quiet .tile { border-color:transparent; }
.settings.st-quiet .tile.on { box-shadow:none; border-color:transparent; }
.settings.st-quiet .tile.on .tn { color:var(--acc); }

/* Mono Line: black and white, one orange accent, hairlines, square corners */
.settings.st-mono { --bg:#fff; --card:#fff; --ink:#000; --line:#000; --sub:#767676; --acc:#ff4f00; --acc-ink:#fff; --font:"Helvetica Neue", -apple-system, "PingFang SC", sans-serif; --head:"SF Mono", Menlo, monospace; --r:0px; --bw:1px; --track:#d6d6d6; }
html.dark .settings.st-mono { --bg:#000; --card:#000; --ink:#fff; --line:#fff; --sub:#8c8c8c; --acc:#ff6a1f; --track:#333; }
.settings.st-mono .tg, .settings.st-mono .tg i, .settings.st-mono .rd, .settings.st-mono .rd::after, .settings.st-mono .sp { border-radius:0; }

@media (min-width:640px) { .settings { padding:20px 28px 28px; } .settings .tiles { grid-template-columns:repeat(4, 1fr); } .settings .pv-main { max-height:300px; } }
`
