// The in-panel settings page, opened from the gear in every style's header. One neutral look
// (Orca's theme variables) whatever the panel style, and one selection language: the accent
// colour. It reads and writes the plugin's own settings, so Orca's Settings page stays in sync.
import { tr } from './i18n'
import { LANGUAGE_KEYS, normalizePrefs, STYLE_KEYS, styleInfo, type StyleKey } from './prefs'
import { DEFAULT_RULES } from './scoring'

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
    bit: ['#9bbc0f', '#8bac0f', '#0f380f', '#2b5fd9'],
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

function numberRow(key: string, label: string, hint: string, value: number, min: number, max: number, suffix = '%'): string {
  return `<div class="row"><div class="rl"><span>${esc(label)}</span><small>${esc(hint)}</small></div><label class="num"><input type="number" inputmode="numeric" data-setting="${key}" min="${min}" max="${max}" step="1" value="${value}" aria-label="${esc(label)}"><span>${suffix}</span></label></div>`
}

const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** The settings page for the given setting values (missing ones read as their defaults). */
export function renderSettings(values: Record<string, unknown>): string {
  const prefs = normalizePrefs(values)
  const minutes = n(values.refreshMinutes, 10)
  const choices = PAGE_REFRESH_CHOICES.includes(minutes) ? PAGE_REFRESH_CHOICES : [...PAGE_REFRESH_CHOICES, minutes].sort((a, b) => a - b)
  const tiles = STYLE_KEYS.map((key) => {
    const on = key === prefs.style
    return `<button class="tile${on ? ' on' : ''}" data-action="style" data-style="${key}" role="radio" aria-checked="${on}">${miniPreview(key)}<span>${esc(styleInfo(key).name)}</span>${on ? '<b class="ck" aria-hidden="true">✓</b>' : ''}</button>`
  }).join('')
  const langLabels: Record<string, string> = { auto: tr('Auto', '自动'), en: 'English', zh: '简体中文' }
  return `<div class="settings">
  <header class="sh"><button class="back" data-action="back" aria-label="${tr('Back', '返回')}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button><h1>${tr('Settings', '设置')}</h1></header>
  <section><h2>${tr('Appearance', '外观')}</h2><div class="tiles" role="radiogroup" aria-label="${tr('Panel style', '面板样式')}">${tiles}</div></section>
  <section><h2>${tr('Language', '语言')}</h2>${segmented(tr('Language', '语言'), LANGUAGE_KEYS.map((k) => ({ value: k, label: langLabels[k], on: k === prefs.language, attrs: `data-action="lang" data-lang="${k}"` })))}
    <p class="hint">${tr('Panel, status bar and notifications. Command palette titles stay bilingual.', '用于面板、状态栏和通知；命令面板标题保持中英双语。')}</p></section>
  <section><h2>${tr('Refresh', '刷新')}</h2>${segmented(tr('Refresh interval', '刷新间隔'), choices.map((m) => ({ value: String(m), label: m === 0 ? tr('Off', '关') : tr(`${m} min`, `${m} 分`), on: m === minutes, attrs: `data-action="interval" data-minutes="${m}"` })))}
    <p class="hint">${tr('Too often may be rate-limited; near the leave threshold the current account is still checked every minute.', '太频繁可能被限流；接近切走阈值时仍每分钟检查当前账号。')}</p></section>
  <section><h2>${tr('Switching', '切换')}</h2><div class="rows">
    ${toggleRow('autoSwitch', tr('Auto-switch', '自动切换'), tr('Master switch; off = suggestions only', '总开关；关闭后只给建议'), values.autoSwitch !== false)}
    ${toggleRow('autoFailover', tr('Leave at once when it runs out', '额度用完时立即切换'), tr('At the leave threshold or when locked', '到切走阈值或被锁定时'), values.autoFailover !== false)}
    ${toggleRow('autoSelect', tr('Switch when clearly better', '有明显更好的账号时切换'), tr('When another account beats the switch gap', '别的账号评分高出切换门槛时'), values.autoSelect !== false)}
    ${numberRow('leaveFiveHour', tr('Leave threshold · 5h', '切走阈值 · 5h'), tr('Leave the current account here', '当前账号用到这里就切走'), n(values.leaveFiveHour, DEFAULT_RULES.leaveFiveHour), 1, 100)}
    ${numberRow('leaveSevenDay', tr('Leave threshold · 7d', '切走阈值 · 7d'), tr('100 = only when used up', '100 = 用满才切'), n(values.leaveSevenDay, DEFAULT_RULES.leaveSevenDay), 1, 100)}
    ${numberRow('fiveHourSkip', tr('Candidate limit · 5h', '候选上限 · 5h'), tr('Never switch to an account above this', '超过的账号不会被选成新默认'), n(values.fiveHourSkip, DEFAULT_RULES.fiveHourSkip), 1, 100)}
    ${numberRow('sevenDaySkip', tr('Candidate limit · 7d', '候选上限 · 7d'), tr('Same, for the 7-day window', '7 天窗口同理'), n(values.sevenDaySkip, DEFAULT_RULES.sevenDaySkip), 1, 100)}
    ${numberRow('switchMarginPercent', tr('Switch gap', '切换门槛'), tr('How much better another account must score', '别的账号评分要高出多少'), n(values.switchMarginPercent, DEFAULT_RULES.switchMarginPercent), 0, 1000)}
  </div><p class="hint">${tr('The same settings as Orca → Settings → Plugins → Claude Balancer.', '与 Orca 设置 → 插件 → Claude Balancer 中的设置相同。')}</p></section>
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
.settings { --acc:#2f6feb; --line:var(--orca-border, #e5e5e5); --sub:var(--orca-muted-foreground, #777); padding:14px 16px 24px; max-width:720px; }
.settings button { font:inherit; color:inherit; cursor:pointer; }
.settings .sh { display:flex; align-items:center; gap:6px; margin:0 0 16px; }
.settings .sh h1 { margin:0; font-size:15px; font-weight:650; }
.settings .back { border:0; background:transparent; width:28px; height:28px; border-radius:8px; display:grid; place-items:center; margin-left:-6px; }
.settings .back:hover { background:var(--orca-accent, rgba(0,0,0,.06)); }
.settings section { padding:16px 0; border-top:1px solid var(--line); }
.settings section:first-of-type { border-top:0; padding-top:0; }
.settings h2 { margin:0 0 10px; font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:var(--sub); }
.settings .hint { margin:8px 0 0; font-size:11.5px; color:var(--sub); }
.settings .tiles { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 150px), 1fr)); gap:8px; }
.settings .tile { position:relative; display:flex; align-items:center; gap:10px; min-height:52px; padding:8px; text-align:left; border:1px solid var(--line); border-radius:10px; background:var(--orca-card, transparent); }
.settings .tile:hover { border-color:color-mix(in srgb, var(--acc) 45%, var(--line)); }
.settings .tile.on { border-color:var(--acc); box-shadow:0 0 0 1px var(--acc) inset; }
.settings .tile span { font-size:12px; font-weight:550; line-height:1.25; }
.settings .st-prev { width:48px; height:30px; flex:none; border-radius:5px; box-shadow:0 0 0 1px rgba(0,0,0,.08); }
.settings .ck { position:absolute; top:6px; right:7px; width:16px; height:16px; border-radius:50%; background:var(--acc); color:#fff; font-size:10px; display:grid; place-items:center; }
.settings .seg { display:flex; width:100%; border:1px solid var(--line); border-radius:9px; padding:2px; gap:2px; background:var(--orca-card, transparent); }
.settings .seg-i { flex:1; min-width:0; height:30px; border:0; border-radius:7px; background:transparent; font-size:12px; white-space:nowrap; color:var(--sub); }
.settings .seg-i:hover { color:var(--orca-foreground); }
.settings .seg-i.on { background:var(--acc); color:#fff; font-weight:600; }
.settings .rows { display:grid; }
.settings .row { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:48px; padding:6px 0; border-bottom:1px solid color-mix(in srgb, var(--line) 60%, transparent); }
.settings .row:last-child { border-bottom:0; }
.settings .rl { display:grid; gap:1px; min-width:0; }
.settings .rl span { font-size:13px; }
.settings .rl small { font-size:11.5px; color:var(--sub); }
.settings .tg { flex:none; width:36px; height:22px; border:0; border-radius:999px; background:color-mix(in srgb, var(--orca-foreground) 20%, transparent); position:relative; padding:0; }
.settings .tg i { position:absolute; top:3px; left:3px; width:16px; height:16px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.3); transition:transform .15s; }
.settings .tg.on { background:var(--acc); }
.settings .tg.on i { transform:translateX(14px); }
.settings .num { flex:none; display:inline-flex; align-items:center; gap:4px; height:30px; padding:0 8px; border:1px solid var(--line); border-radius:8px; background:var(--orca-card, transparent); color:var(--sub); }
.settings .num:focus-within { border-color:var(--acc); }
.settings .num input { width:44px; border:0; background:transparent; color:var(--orca-foreground); font:inherit; font-variant-numeric:tabular-nums; text-align:right; outline:none; }
html.dark .settings { --acc:#4f8dff; }
@media (min-width:640px) { .settings { padding:20px 28px 28px; } .settings .tiles { grid-template-columns:repeat(4, 1fr); } }
`
