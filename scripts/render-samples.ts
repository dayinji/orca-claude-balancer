// Renders the panel with neutral sample data into assets/src/sample-*.html, for the store
// screenshots (scripts/shots.sh captures them). Nothing here reads real accounts.
import { writeFileSync } from 'node:fs'
import { setLang, type Lang } from '../src/i18n'
import type { Snapshot } from '../src/protocol'
import { rank, DEFAULT_RULES, type AccountUsage } from '../src/scoring'
import { renderPanel, STYLES } from '../src/view'

const H = 3_600_000
const NOW = Date.parse('2026-12-03T15:20:00')

function account(id: string, team: string, fiveHour: number, sevenDay: number, fiveIn: number, sevenIn: number): AccountUsage {
  return { id, team, fiveHour, fiveHourResetsAt: NOW + fiveIn * H, sevenDay, sevenDayResetsAt: NOW + sevenIn * H, fetchedAt: NOW }
}

function sample(lang: Lang): Snapshot {
  setLang(lang)
  const usages = [
    account('alpha', 'Team Alpha', 34, 41, 2.5, 50),
    account('personal', 'Personal', 3, 12, 4, 20),
    account('ext1', 'Claude Extended 1', 0, 28, 5, 86),
    account('ext2', 'Claude Extended 2', 62, 55, 1.2, 70),
    account('beta', 'Team Beta', 100, 25, 0.8, 47),
    account('side', 'Side Project', 0, 66, 5, 130)
  ]
  return {
    rows: rank(usages, DEFAULT_RULES, NOW),
    currentId: 'alpha',
    currentIsSystem: false,
    refreshedAt: NOW - 2 * 60_000,
    refreshing: false,
    lastDecision: null,
    lastFailover: { at: NOW - 95 * 60_000, from: 'Team Beta', to: 'Team Alpha', reason: lang === 'zh' ? '5h 已用 95%（切走阈值 95%）' : '5h at 95% (leave threshold 95%)' },
    fastPolling: false,
    autoSwitch: true,
    platform: 'darwin',
    error: null,
    rules: { ...DEFAULT_RULES }
  }
}

const THEMES = {
  light: `--orca-background:#fafaf9;--orca-foreground:#1c1917;--orca-card:#ffffff;--orca-border:#e7e5e4;--orca-muted-foreground:#78716c;--orca-accent:#f5f5f4;--orca-ring:#a8a29e;`,
  dark: `--orca-background:#18181b;--orca-foreground:#f4f4f5;--orca-card:#232326;--orca-border:#34343a;--orca-muted-foreground:#a1a1aa;--orca-accent:#2e2e33;--orca-ring:#71717a;`
}

function page(name: string, lang: Lang, theme: 'light' | 'dark', width: number, data: Snapshot, openHow = false): void {
  setLang(lang)
  let body = renderPanel(data, { busy: false, message: null }, NOW)
  if (openHow) body = body.replace('<details class="how">', '<details class="how" open>')
  const html = `<!doctype html><html lang="${lang}" class="${theme}"><head><meta charset="utf-8"><style>
:root{${THEMES[theme]}--orca-font-sans:"Avenir Next","PingFang SC",system-ui,sans-serif;--orca-font-mono:Menlo,monospace}
${STYLES}
body{width:${width}px}
</style></head><body><main>${body}</main></body></html>`
  writeFileSync(new URL(`../assets/src/${name}.html`, import.meta.url), html)
}

page('sample-wide-en', 'en', 'light', 1240, sample('en'))
page('sample-narrow-zh', 'zh', 'light', 380, sample('zh'), true)
page('sample-narrow-en-dark', 'en', 'dark', 380, { ...sample('en'), autoSwitch: false }, true)
