// Renders the panel with neutral sample data into assets/src/*.html, for the README and store
// images (see CONTRIBUTING: they are framed by assets/src/shot*.html and captured with headless
// Chrome). Nothing here reads real accounts. Run:
//   npx esbuild scripts/render-samples.ts --bundle --platform=node --format=esm --outfile=scripts/.render.tmp.mjs
//   node scripts/.render.tmp.mjs && rm scripts/.render.tmp.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { setLang, tr, type Lang } from '../src/i18n'
import type { Snapshot } from '../src/protocol'
import type { SwitchRecord } from '../src/quiet'
import { activeRules, rank, DEFAULT_RULES, type AccountUsage, type Credits } from '../src/scoring'
import { renderSettings, SETTINGS_CSS } from '../src/settings-view'
import { panelCss, renderPanel, type ViewState } from '../src/view'

const H = 3_600_000
const MIN = 60_000
const NOW = Date.parse('2026-12-04T15:20:00')

const noCredits: Credits = { enabled: false, usable: false, used: null, limit: null, currency: null }
const credits = (used: number, limit: number): Credits => ({ enabled: true, usable: used < limit, used, limit, currency: 'USD' })

/** An account: 5h used and hours to its reset (null = not started), 7d used and hours to reset,
 *  Fable used (null = not in the plan). */
function account(id: string, team: string, fiveHour: number, fiveIn: number | null, sevenDay: number, sevenIn: number, fable: number | null, c: Credits = noCredits): AccountUsage {
  return {
    id,
    team,
    fiveHour,
    fiveHourResetsAt: fiveIn === null ? null : NOW + fiveIn * H,
    sevenDay,
    sevenDayResetsAt: NOW + sevenIn * H,
    fetchedAt: NOW,
    modelQuotas: fable === null ? [] : [{ model: 'claude-fable', used: fable, resetsAt: NOW + sevenIn * H }],
    credits: c
  }
}

const ACCOUNTS = (): AccountUsage[] => [
  account('alpha', 'Team Alpha', 34, 2.5, 41, 20, 38, credits(0, 200)),
  account('beta', 'Team Beta', 3, 4, 12, 50, 10),
  account('gamma', 'Team Gamma', 0, null, 28, 86, 22),
  account('delta', 'Team Delta', 88, 1.2, 55, 70, 60, credits(12, 100)),
  account('epsilon', 'Team Epsilon', 100, 0.8, 25, 47, 30),
  account('zeta', 'Team Zeta', 10, 3, 93, 130, 70, credits(35.2, 200)),
  account('eta', 'Team Eta', 15, 4.5, 30, 110, null),
  account('theta', 'Team Theta', 20, 3, 64, 30, 96)
]

function switches(): SwitchRecord[] {
  return [
    { at: NOW - 21.3 * H, from: 'Team Delta', to: 'Team Epsilon', reason: tr('set as default', '设为默认'), kind: 'manual' },
    { at: NOW - 17.17 * H, from: 'Team Epsilon', to: 'Team Gamma', reason: tr('5h reached 95%', '5h 到了 95%'), kind: 'must' },
    { at: NOW - 95 * MIN, from: 'Team Gamma', to: 'Team Alpha', reason: tr('30% better, idle 64 min', '高出 30%，空闲了 64 分钟'), kind: 'idle' }
  ]
}

function sample(lang: Lang, usages = ACCOUNTS(), extra: Partial<Snapshot> = {}): Snapshot {
  setLang(lang)
  const rules = { ...DEFAULT_RULES, mode: 'fable-opus-paid' as const }
  return {
    rows: rank(usages, activeRules(usages, 'alpha', rules), NOW),
    currentId: 'alpha',
    currentIsSystem: false,
    refreshedAt: NOW - 2 * MIN,
    refreshing: false,
    lastDecision: null,
    lastFailover: null,
    fastPolling: false,
    autoSwitch: true,
    platform: 'darwin',
    error: null,
    rules,
    prefs: { language: lang, refreshMinutes: 10 },
    switches: switches(),
    ...extra
  }
}

/** Orca's own light and dark palettes, as the panel receives them. */
const THEMES = {
  light:
    '--orca-background:#ffffff;--orca-foreground:#0a0a0a;--orca-card:#ffffff;--orca-card-foreground:#0a0a0a;--orca-border:#e5e5e5;--orca-input:#e5e5e5;--orca-muted:#f5f5f5;--orca-muted-foreground:#696969;--orca-accent:#f5f5f5;--orca-accent-foreground:#171717;--orca-ring:#a1a1a1;--orca-popover:#fff;--orca-popover-foreground:#0a0a0a;--orca-primary:#171717;--orca-primary-foreground:#fafafa;--orca-destructive:#dc2626;--orca-radius:8px;',
  dark: '--orca-background:#0a0a0a;--orca-foreground:#f0f0f0;--orca-card:#171717;--orca-card-foreground:#f0f0f0;--orca-border:#ffffff12;--orca-input:#262626;--orca-muted:#262626;--orca-muted-foreground:#acacac;--orca-accent:#404040;--orca-accent-foreground:#fafafa;--orca-ring:#737373;--orca-popover:#171717;--orca-popover-foreground:#fafafa;--orca-primary:#e5e5e5;--orca-primary-foreground:#171717;--orca-destructive:#ef4444;--orca-radius:8px;'
}
const FONTS = '--orca-font-sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",system-ui,sans-serif;--orca-font-mono:ui-monospace,Menlo,monospace;'

mkdirSync(new URL('../assets/src/', import.meta.url), { recursive: true })

function write(name: string, lang: Lang, theme: 'light' | 'dark', width: number, css: string, body: string): void {
  const html = `<!doctype html><html lang="${lang}" class="${theme}"><head><meta charset="utf-8"><style>
:root{${THEMES[theme]}${FONTS}}
${css}
html,body{background:var(--orca-background)} body{width:${width}px} .pn,.set{min-height:0}
</style></head><body><main>${body}</main></body></html>`
  writeFileSync(new URL(`../assets/src/${name}.html`, import.meta.url), html)
}

function panel(name: string, lang: Lang, theme: 'light' | 'dark', width: number, data: Snapshot, view: Partial<ViewState> = {}): void {
  setLang(lang)
  write(name, lang, theme, width, panelCss(), renderPanel(data, { busy: false, message: null, ...view }, NOW))
}

// The store screenshots: wide in English, the sidebar in Chinese, dark with auto-switch off (the
// sidebar ones with six accounts, so they fit the frame).
panel('sample-wide-en', 'en', 'light', 980, sample('en'))
panel('sample-narrow-zh', 'zh', 'light', 320, sample('zh', ACCOUNTS().slice(0, 6)))
panel('sample-narrow-en-dark', 'en', 'dark', 320, sample('en', ACCOUNTS().slice(0, 6), { autoSwitch: false }))

// The README: the sidebar light and dark, and waiting for idle chats with a tile opened.
for (const lang of ['en', 'zh'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    panel(`panel-${lang}-${theme}`, lang, theme, 320, sample(lang))
  }
  panel(`waiting-${lang}`, lang, 'light', 320, sample(lang, ACCOUNTS(), { waiting: { toId: 'gamma', to: 'Team Gamma', since: NOW - 23 * MIN } }), { open: 'delta' })
}

// The first-open welcome card above three sample accounts.
for (const lang of ['en', 'zh'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    const usages = ACCOUNTS().slice(0, 3)
    panel(`welcome-${lang}-${theme}`, lang, theme, 320, sample(lang, usages, { welcome: 'first', switches: [] }))
  }
}

// The settings page, thresholds open.
const VALUES = { autoSwitch: true, autoFailover: true, autoSelect: true, leaveFiveHour: 95, leaveSevenDay: 100, fiveHourSkip: 80, sevenDaySkip: 95, switchMarginPercent: 30, language: 'auto', refreshMinutes: 10 }
for (const lang of ['en', 'zh'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    setLang(lang)
    write(`settings-${lang}-${theme}`, lang, theme, 320, SETTINGS_CSS, renderSettings(VALUES, 'fable-opus-paid', false, { thresholdsOpen: true }))
  }
}
