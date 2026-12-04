// Every panel style must draw the same functions from the same view model.
import { assert, test } from 'orca/testing'
import { setLang } from './i18n'
import { effectiveLang, normalizePrefs, REFRESH_CHOICES, STYLE_KEYS, type StyleKey } from './prefs'
import type { Snapshot } from './protocol'
import { settingsPage, shadowCss } from './preview'
import { renderSettings } from './settings-view'
import { panelCss, renderPanel, usesSkin } from './view'
import { buildVM } from './vm'

const H = 3_600_000
const NOW = Date.parse('2026-12-03T12:00:00Z')
const row = (id: string, team: string, fiveHour: number, sevenDay: number, extra: Record<string, unknown> = {}) => ({
  id,
  team,
  fiveHour,
  fiveHourResetsAt: NOW + 2 * H,
  sevenDay,
  sevenDayResetsAt: NOW + 40 * H,
  score: (100 - sevenDay) / 40,
  skip: null as string | null,
  ...extra
})
function sample(style: StyleKey): Snapshot {
  return {
    rows: [
      row('personal', 'Personal', 3, 12),
      row('alpha', 'Team Alpha', 34, 41),
      row('beta', 'Team Beta', 100, 25, { skip: '5h at 100%' }),
      row('lock', 'Contractor', 10, 30, { skip: 'locked (org disabled)', locked: 'org disabled' })
    ],
    currentId: 'alpha',
    currentIsSystem: false,
    refreshedAt: NOW,
    refreshing: false,
    lastDecision: null,
    lastFailover: { at: NOW - H, from: 'Team Beta', to: 'Team Alpha', reason: '5h at 95%' },
    autoSwitch: true,
    error: null,
    prefs: { style, language: 'en', refreshMinutes: 10 }
  }
}
const idle = { busy: false, message: null }

test('prefs fall back to Classic and Auto, and Auto follows the locale', () => {
  assert.deepEqual(normalizePrefs(null), { style: 'classic', language: 'auto' })
  assert.deepEqual(normalizePrefs({ panelStyle: 'party', language: 'zh' }), { style: 'party', language: 'zh' })
  assert.deepEqual(normalizePrefs({ panelStyle: 'nope', language: 'fr' }), { style: 'classic', language: 'auto' })
  assert.equal(effectiveLang('auto', 'zh-CN'), 'zh')
  assert.equal(effectiveLang('auto', 'en-US'), 'en')
  assert.equal(effectiveLang('en', 'zh-CN'), 'en')
  assert.equal(effectiveLang('zh', 'en-US'), 'zh')
  assert.deepEqual([...REFRESH_CHOICES], [0, 1, 2, 5, 10, 15, 30])
})

test('every style draws every function', () => {
  setLang('en')
  for (const style of STYLE_KEYS) {
    const html = renderPanel(sample(style), idle, NOW)
    const where = `style ${style}`
    assert.match(html, /data-action="autoswitch" data-on="false"/, `${where}: auto-switch toggle`)
    assert.ok(!html.includes('data-action="resume"'), `${where}: no switch-and-resume button`)
    assert.match(html, /data-action="refresh"/, `${where}: refresh`)
    assert.match(html, /data-action="select" data-id="personal"/, `${where}: set as default`)
    assert.ok(!html.includes('data-action="select" data-id="alpha"'), `${where}: no set-as-default on the current account`)
    assert.ok(!html.includes('data-action="select" data-id="beta"'), `${where}: no set-as-default when over the limit`)
    assert.match(html, /<details class="(how|pbox how)"|How switching works/, `${where}: how switching works`)
    assert.match(html, /data-action="settings"/, `${where}: settings gear`)
    for (const name of ['Personal', 'Team Alpha', 'Team Beta', 'Contractor']) assert.ok(html.includes(name), `${where}: ${name}`)
    assert.match(html, />34%?[ <·]/, `${where}: 5h of the current account`)
    assert.match(html, />?41%?[ <·]/, `${where}: 7d of the current account`)
    assert.equal(usesSkin(sample(style)), style !== 'classic')
    assert.ok(panelCss(sample(style)).includes(style === 'classic' ? '.ring' : `.sk-${style}`), `${where}: its stylesheet`)
  }
})

test('every style draws a Fable line and marks an account that cannot use Fable', () => {
  setLang('en')
  for (const style of STYLE_KEYS) {
    const data = sample(style)
    data.rules = { fiveHourSkip: 80, sevenDaySkip: 95, switchMarginPercent: 30, leaveFiveHour: 95, leaveSevenDay: 100, mode: 'fable-opus-paid' }
    data.rows = data.rows.map((r) => ({ ...r, modelQuotas: [{ model: 'Fable', used: 37, resetsAt: NOW + 9 * H }] }))
    data.rows.push(row('nofable', 'Budget Team', 0, 10, { skip: 'cannot use Fable', modelQuotas: [], credits: { enabled: false, usable: false, used: null, limit: null, currency: null } }))
    const html = renderPanel(data, idle, NOW)
    assert.match(html, /Fable|FABLE/, `${style}: Fable label`)
    assert.ok(html.includes('37%'), `${style}: Fable use`)
    assert.ok(html.includes('Cannot use Fable') || html.includes('NO FABLE'), `${style}: cannot use Fable`)
    assert.ok(!html.includes('data-action="select" data-id="nofable"'), `${style}: never offered`)
  }
})

test('every style shows the mode line on top: calm on the first stage, amber when moved down, red while paying', () => {
  setLang('en')
  const off = { enabled: false, usable: false, used: null, limit: null, currency: null }
  for (const style of STYLE_KEYS) {
    // The first stage: one quiet line.
    const top = sample(style)
    top.rules = { fiveHourSkip: 80, sevenDaySkip: 95, switchMarginPercent: 30, leaveFiveHour: 95, leaveSevenDay: 100, mode: 'fable-opus-paid' }
    top.rows = top.rows.map((r) => ({ ...r, modelQuotas: [{ model: 'Fable', used: 20, resetsAt: NOW + 9 * H }], credits: off }))
    let html = renderPanel(top, idle, NOW)
    assert.ok(html.includes('Fable first · switching by Fable'), `${style}: the mode and stage`)
    assert.ok(!/class="[^"]*mode[^"]*warn/.test(html), `${style}: calm on the first stage`)
    // Mode 1 moved down to Opus, the default with usage credits on: amber turned red, with the warning.
    const down = sample(style)
    down.rules = top.rules
    const credits = { enabled: true, usable: true, used: 42, limit: 200, currency: 'USD' }
    down.rows = down.rows.map((r) => ({
      ...r,
      modelQuotas: [{ model: 'Fable', used: 100, resetsAt: NOW + 9 * H }],
      credits: r.id === down.currentId ? credits : off
    }))
    html = renderPanel(down, idle, NOW)
    assert.ok(html.includes('Fable first · switching by Opus: every account’s Fable is used up'), `${style}: Opus stage notice`)
    assert.ok(html.includes('Careful: Team Alpha has usage credits on, so Fable sessions on it are charged by Anthropic on its own ($42 / $200 this month); the plugin cannot stop that.'), `${style}: credits warning`)
    assert.ok(!html.includes('Cannot use Fable</') && !html.includes('NO FABLE'), `${style}: nobody singled out`)
    if (style !== 'classic') assert.match(html, /class="[^"]*mode warn danger"/, `${style}: red`)
    // The paid stage: real money, named, with this month's spend.
    const paid = sample(style)
    paid.rules = { ...top.rules, mode: 'opus-paid' }
    paid.rows = paid.rows.map((r) => ({ ...r, fiveHour: 100, skip: r.id === paid.currentId ? null : r.skip, credits: r.id === paid.currentId ? credits : off }))
    html = renderPanel(paid, idle, NOW)
    assert.ok(html.includes('Opus first · paying with usage credits (real money): Team Alpha, $42 / $200 this month.'), `${style}: paid notice`)
    if (style !== 'classic') assert.match(html, /class="[^"]*mode warn danger"/, `${style}: red while paying`)
  }
})

test('every style shows the auto-switch-off hint and Chinese text', () => {
  setLang('zh')
  for (const style of STYLE_KEYS) {
    const html = renderPanel({ ...sample(style), autoSwitch: false }, idle, NOW)
    assert.match(html, /data-action="autoswitch" data-on="true"/, style)
    assert.match(html, /自动切换已关闭/, `${style}: off hint`)
  }
  setLang('en')
})

test('every style says when a switch waits for idle chats, and only while auto-switch is on', () => {
  setLang('zh')
  for (const style of STYLE_KEYS) {
    const waiting: Snapshot = { ...sample(style), waiting: { toId: 'personal', to: 'Personal', since: NOW - H } }
    const html = renderPanel(waiting, idle, NOW)
    assert.match(html, /等聊天都空闲 1 小时后再换，免得正在进行的聊天重读一遍/, `${style}: waiting`)
    assert.ok(!renderPanel({ ...waiting, autoSwitch: false }, idle, NOW).includes('等聊天都空闲'), `${style}: not while auto-switch is off`)
    assert.ok(!renderPanel(sample(style), idle, NOW).includes('等聊天都空闲'), `${style}: nothing waits`)
  }
  assert.match(
    renderPanel({ ...sample('classic'), waiting: { toId: 'personal', to: 'Personal', since: NOW } }, idle, NOW),
    /建议换到 <b>Personal<\/b><span class="muted"> · 等聊天都空闲 1 小时后再换，免得正在进行的聊天重读一遍<\/span>/
  )
  setLang('en')
  const vm = buildVM({ ...sample('quiet'), waiting: { toId: 'personal', to: 'Personal', since: NOW } }, idle, NOW)
  assert.equal(vm.waiting, 'Personal fits better; switching once chats are idle for an hour, so ongoing chats need not reread')
  assert.equal(vm.suggestion?.reason, 'switching once chats are idle for an hour, so ongoing chats need not reread')
})

test('the view model marks current, recommended, over-limit and locked', () => {
  setLang('en')
  const vm = buildVM(sample('quiet'), idle, NOW)
  const by = Object.fromEntries(vm.accounts.map((a) => [a.id, a]))
  assert.equal(by.alpha.state, 'current')
  assert.equal(by.personal.state, 'recommended')
  assert.equal(by.beta.state, 'over')
  assert.equal(by.lock.state, 'locked')
  assert.equal(by.personal.canSelect, true)
  assert.equal(vm.suggestion?.id, 'personal')
  assert.equal(vm.lastFailover?.to, 'Team Alpha')
})

test('the settings page groups style, language, refresh and switching, with one selection each', () => {
  setLang('en')
  const html = renderSettings({ panelStyle: 'race', language: 'zh', refreshMinutes: 5, autoSwitch: false, leaveFiveHour: 90 })
  for (const h of ['Appearance', 'Language', 'Refresh', 'Switching']) assert.ok(html.includes(`<h2>${h}</h2>`), h)
  assert.equal((html.match(/class="tile( on)?"/g) ?? []).length, 7, 'one tile per style')
  assert.match(html, /class="tile on" data-action="style" data-style="race"/)
  assert.equal((html.match(/class="tile on"/g) ?? []).length, 1)
  assert.match(html, /class="seg-i on"[^>]*data-action="lang" data-lang="zh"/)
  assert.match(html, /class="seg-i on"[^>]*data-action="interval" data-minutes="5"/)
  for (const m of [0, 1, 5, 10, 30]) assert.match(html, new RegExp(`data-minutes="${m}"`))
  assert.ok(!html.includes('data-minutes="2"'), 'only the five main choices')
  assert.match(html, /data-key="autoSwitch" data-value="true"/, 'auto-switch shows off and turns on')
  assert.match(html, /data-setting="leaveFiveHour"[^>]*value="90"/)
  assert.match(html, /data-setting="switchMarginPercent"/)
  assert.match(html, /data-action="back"/)
  // A value set elsewhere (2 minutes) still shows as chosen.
  assert.match(renderSettings({ refreshMinutes: 2 }), /class="seg-i on"[^>]*data-minutes="2"/)
  setLang('zh')
  assert.match(renderSettings({}), /<h2>外观<\/h2>[\s\S]*<h2>切换<\/h2>/)
  setLang('en')
})

test('the settings page wears the chosen style and previews it with real data', () => {
  setLang('en')
  for (const style of STYLE_KEYS) {
    const html = settingsPage({ panelStyle: style }, sample(style))
    assert.match(html, new RegExp(`<div class="settings st-${style}">`), `${style}: page class`)
    assert.match(html, /class="pv-main"[^>]*><template shadowrootmode="open">/, `${style}: live preview`)
    const preview = html.slice(html.indexOf('class="pv-main"'), html.indexOf('</template>'))
    assert.ok(preview.includes(style === 'classic' ? 'class="ring' : `sk-${style}`), `${style}: preview drawn in the chosen style`)
    assert.ok(preview.includes('Team Alpha'), `${style}: preview shows the current account`)
    assert.equal((html.match(/class="pv-thumb"/g) ?? []).length, 7, `${style}: a real miniature per tile`)
  }
  // Without data (first run) the tiles fall back to swatches and there is no preview.
  assert.ok(!settingsPage({}, null).includes('pv-main'))
  assert.match(settingsPage({}, null), /class="thumb-fb"/)
})

test('shadow-root CSS follows the page theme and maps :root and body to the host', () => {
  const css = shadowCss(':root { --a:1; }\nhtml.dark .sk-bit { --b:2; }\nhtml.dark { --c:3; }\nbody { margin:0; }')
  assert.match(css, /:host \{ --a:1; \}/)
  assert.match(css, /:host-context\(html\.dark\) \.sk-bit/)
  assert.match(css, /:host-context\(html\.dark\) \{ --c:3; \}/)
  assert.match(css, /\.pv \{ margin:0; \}/)
})
