import { assert, test } from 'orca/testing'
import type { Snapshot } from './protocol'
import { escapeHtml, panelCss, renderPanel } from './view'
import { renderSettings, SETTINGS_CSS } from './settings-view'
import { setLang } from './i18n'
import { normalizePrefs, effectiveLang } from './prefs'
import { panelStatus, pastWhen, shortWhen, tileOrder, tileWhen } from './vm'
import { activeRules, DEFAULT_RULES, rank, rankAccounts, type AccountUsage, type Credits, type Mode } from './scoring'
import type { SwitchRecord } from './quiet'
import type { DecisionRecord } from './decisions'

// Most cases read the Chinese UI; the English cases switch to 'en' and back.
setLang('zh')

const H = 3_600_000
const MIN = 60_000
// Local time, so the clock texts below do not depend on the time zone.
const NOW = new Date(2026, 11, 4, 15, 20).getTime()
const idle = { busy: false, message: null }

const noCredits: Credits = { enabled: false, usable: false, used: null, limit: null, currency: null }
const credits = (used: number, limit = 200): Credits => ({ enabled: true, usable: used < limit, used, limit, currency: 'USD' })

/** An account: 5h and 7d used, Fable used (null = not in the plan), resets in hours. */
function acct(id: string, team: string, fiveHour: number, sevenDay: number, fable: number | null, extra: Partial<AccountUsage> = {}): AccountUsage {
  return {
    id,
    team,
    fiveHour,
    fiveHourResetsAt: NOW + 2.5 * H,
    sevenDay,
    sevenDayResetsAt: NOW + 20 * H,
    fetchedAt: NOW,
    modelQuotas: fable === null ? [] : [{ model: 'Fable', used: fable, resetsAt: NOW + 20 * H }],
    credits: noCredits,
    ...extra
  }
}

/** The snapshot the worker would publish: rows ranked by the rules that apply right now. */
function snap(accounts: AccountUsage[], currentId: string | null, extra: Partial<Snapshot> = {}, mode: Mode = 'fable-opus-paid'): Snapshot {
  const rules = { ...DEFAULT_RULES, mode }
  return {
    rows: rank(accounts, activeRules(accounts, currentId, rules), NOW),
    currentId,
    currentIsSystem: false,
    refreshedAt: NOW - 2 * MIN,
    refreshing: false,
    lastDecision: null,
    error: null,
    autoSwitch: true,
    platform: 'darwin',
    rules,
    ...extra
  }
}

const team = () => [
  acct('a', 'Team Alpha', 34, 41, 38),
  acct('b', 'Team Beta', 3, 12, 10, { sevenDayResetsAt: NOW + 50 * H }),
  acct('d', 'Team Delta', 88, 55, 60, { credits: credits(12, 100) }),
  acct('e', 'Team Epsilon', 100, 25, 30, { fiveHourResetsAt: NOW + 0.8 * H }),
  acct('g', 'Team Gamma', 0, 28, 22, { fiveHourResetsAt: null }),
  acct('h', 'Team Eta', 15, 30, null)
]

/** The markup of one account's tile. */
function tileOf(html: string, id: string): string {
  const at = html.indexOf(`data-k="row:${id}"`)
  assert.ok(at >= 0, `tile ${id}`)
  const next = html.indexOf('data-k="row:', at + 10)
  return html.slice(at, next < 0 ? html.indexOf('<footer', at) : next)
}

// ---- the tiles ---------------------------------------------------------------------------------

test('one tile per account in a fixed order by name, whatever the ranking', () => {
  const html = renderPanel(snap(team(), 'a'), idle, NOW)
  const order = [...html.matchAll(/data-k="row:(\w+)"/g)].map((m) => m[1])
  assert.deepEqual(order, ['a', 'b', 'd', 'e', 'h', 'g'], 'Alpha, Beta, Delta, Epsilon, Eta, Gamma')
  assert.deepEqual(
    tileOrder(snap([acct('2', 'Claude Extended 10', 0, 0, 0), acct('1', 'Claude Extended 2', 0, 0, 0), acct('3', 'beta', 0, 0, 0)], '1').rows).map((r) => r.id),
    ['3', '1', '2'],
    'the "Claude " prefix is dropped, case is ignored and numbers sort as numbers'
  )
})

test('each tile draws 5h, 7d and Fable as bars of what is left, with the number and reset under each', () => {
  const html = renderPanel(snap(team(), 'a'), idle, NOW)
  const alpha = tileOf(html, 'a')
  assert.match(alpha, /data-bar="a:5" data-v="66" style="transform:scaleY\(0\.660\)"/)
  assert.match(alpha, /data-bar="a:7" data-v="59"/)
  assert.match(alpha, /data-bar="a:f" data-v="62"/)
  assert.match(alpha, /<em>5h<\/em><span data-num="a:5" data-v="66">66<\/span><\/span><span class="r">17:50<\/span>/)
  assert.match(alpha, /<em>7d<\/em><span data-num="a:7" data-v="59">59<\/span><\/span><span class="r"><span class="rs">明天<\/span><span class="rl">明天 11:20<\/span><\/span>/, 'short in the sidebar, full when wide')
  assert.match(alpha, /<em>F<\/em><span data-num="a:f" data-v="62">62<\/span><\/span><span class="r"><\/span>/, 'Fable shows no reset while it has some left')
  assert.match(alpha, /aria-label="Team Alpha（在用）：剩余 5h 66%，7d 59%，Fable 62%"/)
  assert.match(html, /柱 = 剩余 · 5h \/ 7d \/ Fable/)
})

test('the current default wears the "in use" frame; the next account and the money spent are a word each', () => {
  const html = renderPanel(snap(team(), 'a'), idle, NOW)
  assert.match(tileOf(html, 'a'), /^data-k="row:a"><span class="selbox" data-k="sel" aria-hidden="true"><\/span>/)
  assert.match(tileOf(html, 'a'), /<span class="tags"><span class="acc">在用<\/span><\/span>/)
  assert.equal((html.match(/class="selbox"/g) ?? []).length, 1)
  assert.match(html, /class="tile cur"/)
  assert.match(tileOf(html, 'g'), /<span class="tags">下一个<\/span>/, 'Gamma has its 5h untouched')
  assert.ok(!tileOf(html, 'b').includes('class="tags"'))
  assert.match(tileOf(html, 'd'), /<span class="tags"><span class="money">\$<\/span>12<\/span>/)
  // The current default's spend is in the lines on top, not next to its name.
  const paying = renderPanel(snap(team().map((r) => (r.id === 'a' ? { ...r, credits: credits(42.5) } : r)), 'a'), idle, NOW)
  assert.ok(!/\$<\/span>4[23]/.test(tileOf(paying, 'a')))
})

test('a low bar turns amber, a used-up window bolds when it comes back, a plan without Fable is hatched', () => {
  const html = renderPanel(snap(team(), 'a'), idle, NOW)
  assert.match(tileOf(html, 'd'), /<i class="vbar low"><b data-bar="d:5" data-v="12"/, '12% left is low')
  assert.match(tileOf(html, 'h'), /<i class="vbar"><b data-bar="h:5" data-v="85"/, '85% left is not')
  const eps = tileOf(html, 'e')
  assert.match(eps, /<i class="vbar zero"><b data-bar="e:5" data-v="0"/)
  assert.match(eps, /<span class="v zero"><em>5h<\/em>/)
  assert.match(eps, /<span class="r back">16:08<\/span>/, 'the time 5h comes back, in bold')
  assert.match(eps, /^data-k="row:e"[^>]*>|class="tile off"/)
  assert.match(html, /<div class="tile off" data-k="row:e">/, 'an account at its leave threshold is drawn quieter')
  const eta = tileOf(html, 'h')
  assert.match(eta, /<i class="vbar none"><\/i><span class="nf">无 Fable<\/span>/)
  assert.match(eta, /Fable 套餐不含|套餐不含 Fable/)
  // Fable used up: its reset shows, bold.
  const out = renderPanel(snap([acct('a', 'Team Alpha', 10, 10, 100), acct('b', 'Team Beta', 10, 10, 20)], 'b'), idle, NOW)
  assert.match(tileOf(out, 'a'), /<em>F<\/em><span data-num="a:f" data-v="0">0<\/span><\/span><span class="r back"><span class="rs">明天<\/span>/)
})

test('a 5h reset past midnight shows the time alone in the tile, the day in its details', () => {
  const late = new Date(2026, 11, 4, 22, 10).getTime()
  const rows = [acct('a', 'Team Alpha', 40, 40, 40, { fiveHourResetsAt: late + 2.5 * H }), acct('b', 'Team Beta', 10, 10, 10)]
  const html = renderPanel(snap(rows, 'b'), { ...idle, open: 'a' }, late)
  assert.match(tileOf(html, 'a'), /<em>5h<\/em><span data-num="a:5" data-v="60">60<\/span><\/span><span class="r">00:40<\/span>/)
  assert.match(tileOf(html, 'a'), /<p>5h <b>明天 00:40<\/b> 重置<\/p>/)
})

test('a long name gives way to its tags, which keep their words', () => {
  assert.match(panelCss(), /\.tags \{ flex:0 0 auto; max-width:64%;/)
})

test('a 5h window that has not started shows no reset; its details say so', () => {
  const html = renderPanel(snap(team(), 'a'), idle, NOW)
  const gamma = tileOf(html, 'g')
  assert.match(gamma, /<em>5h<\/em><span data-num="g:5" data-v="100">100<\/span><\/span><span class="r"><\/span>/)
  assert.match(gamma, /<p>5h 还没开始计时<\/p>/)
})

test('a tile opens to its full resets, usage credits, advice and Set as default; the current one has no button', () => {
  const closed = renderPanel(snap(team(), 'a'), idle, NOW)
  assert.match(closed, /<div class="tile" data-k="row:d">/)
  assert.match(tileOf(closed, 'd'), /aria-expanded="false"/)
  const html = renderPanel(snap(team(), 'a'), { ...idle, open: 'd' }, NOW)
  const delta = tileOf(html, 'd')
  assert.match(html, /<div class="tile open" data-k="row:d">/)
  assert.match(delta, /data-action="open" data-id="d" aria-expanded="true"/)
  assert.match(delta, /<p>5h <b>17:50<\/b> 重置<\/p><p>7d <b>明天 11:20<\/b> 重置<\/p><p>Fable <b>明天 11:20<\/b> 重置<\/p>/)
  assert.match(delta, /<p>用量付费开着：本月 <span class="money">\$12<\/span> \/ \$100<\/p>/)
  assert.match(delta, /5 小时已用 88%，先歇一会儿，17:50 恢复/)
  assert.match(delta, /<button class="btn" data-action="select" data-id="d">设为默认<\/button>/)
  assert.match(tileOf(html, 'b'), /<p>没开用量付费<\/p>/)
  assert.ok(!/data-action="select"/.test(tileOf(html, 'a')), 'the current default has nothing to set')
  // While a refresh runs the button waits.
  assert.match(renderPanel({ ...snap(team(), 'a'), refreshing: true }, { ...idle, open: 'd' }, NOW), /data-action="select" data-id="d" disabled>设为默认/)
})

test('an account without numbers keeps its tile: empty bars, a word on why, the reason in its details', () => {
  const rows = team()
  rows[1] = { ...rows[1], fiveHour: null, sevenDay: null, fiveHourResetsAt: null, sevenDayResetsAt: null, error: 'HTTP 429', errorKind: 'rate' }
  rows[2] = { ...rows[2], fiveHour: null, sevenDay: null, fiveHourResetsAt: null, sevenDayResetsAt: null, modelQuotas: undefined, credits: undefined, error: '登录已过期', errorKind: 'expired' }
  rows[0] = { ...rows[0], modelQuotas: undefined, stale: '14:20 的数据' }
  const html = renderPanel(snap(rows, 'a'), { ...idle, open: 'b' }, NOW)
  const beta = tileOf(html, 'b')
  assert.match(beta, /class="tile err"/)
  assert.match(beta, /<span class="tags">读不到<\/span>/)
  assert.equal((beta.match(/<i class="vbar"><\/i>/g) ?? []).length, 3)
  assert.match(beta, /<p>读不到用量：HTTP 429<\/p>/)
  assert.match(beta, /data-action="select" data-id="b" disabled/)
  assert.match(tileOf(html, 'd'), /<span class="tags">要登录<\/span>/)
  assert.match(html, /需要重新登录: <b>Team Delta<\/b>/, 'the sign-in guide stays')
  const alpha = tileOf(html, 'a')
  assert.match(alpha, /<em>F<\/em>—/, 'Fable unknown')
  assert.match(alpha, /在用<\/span> · 旧/)
  assert.match(alpha, /<p>旧数据：14:20 的数据<\/p>/)
})

test('long names are escaped and cut in the tile, whole in its title and label', () => {
  const long = 'Claude Extended Research <Platform> Team (Europe)'
  const html = renderPanel(snap([acct('x', long, 10, 10, 10), acct('y', 'Team Beta', 50, 50, 50)], 'x'), idle, NOW)
  assert.match(html, /<span class="nm" title="Extended Research &#60;Platform&#62; Team \(Europe\)">Extended Research &#60;Platform&#62; Team \(Europe\)<\/span>/)
  assert.match(html, /aria-label="Extended Research &#60;Platform&#62; Team \(Europe\)（在用）/)
  assert.ok(!html.includes('<Platform>'))
  assert.match(panelCss(), /\.nm \{ flex:1 1 auto; min-width:0;[^}]*text-overflow:ellipsis/)
  assert.equal(escapeHtml(`<a href="x">'`), '&#60;a href=&#34;x&#34;&#62;&#39;')
})

test('one, three or twelve accounts: one tile each, two columns in the sidebar and four when wide', () => {
  for (const n of [1, 3, 12]) {
    const accounts = Array.from({ length: n }, (_, i) => acct(`t${i}`, `Team ${String(i).padStart(2, '0')}`, i * 5, i * 6, i * 7))
    const html = renderPanel(snap(accounts, 't0'), idle, NOW)
    assert.equal((html.match(/data-k="row:/g) ?? []).length, n)
  }
  const css = panelCss()
  assert.match(css, /\.grid \{ display:grid; grid-template-columns:repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(css, /@container \(min-width: 600px\) \{[^]*\.grid \{ grid-template-columns:repeat\(4, minmax\(0, 1fr\)\)/)
  const one = renderPanel(snap([acct('a', 'Team Alpha', 10, 10, 10)], 'a'), idle, NOW)
  assert.match(one, /只有 Team Alpha 一个号/)
  assert.match(one, /<h2>只有一个账号<\/h2>/, 'with the command to add another')
})

// ---- the three lines on top: seven states ------------------------------------------------------

/** The status block's text, tags removed. */
const top = (html: string) =>
  html
    .slice(html.indexOf('<section class="st"'), html.indexOf('</section>', html.indexOf('<section class="st"')))
    .replace(/<[^>]+>/g, '|')
    .replace(/\s*\|[\s|]*/g, '|')

test('normal: the mode line, the next account, and until when the current one goes on', () => {
  const data = snap(team(), 'a')
  const html = renderPanel(data, idle, NOW)
  assert.match(html, /<section class="st" data-kind="next">/)
  assert.match(html, /<button class="modeb" data-action="settings"[^>]*>Fable 优先 · 现在按 Fable 换 <svg/)
  assert.match(top(html), /\|下一个 Team Gamma\|Team Alpha 用到 5h 95% 再换\|/)
  assert.equal(panelStatus(data, NOW).kind, 'next')
  // On the best account already: it says so.
  assert.match(top(renderPanel(snap(team(), 'g'), idle, NOW)), /\|Team Gamma 现在最合适，5h 用到 95% 再换\|/)
})

test('near the limit: an amber dot and what happens at the leave threshold', () => {
  const rows = team().map((r) => (r.id === 'a' ? { ...r, fiveHour: 91 } : r))
  const html = renderPanel(snap(rows, 'a'), idle, NOW)
  assert.match(html, /data-kind="near"/)
  assert.match(html, /<p class="hl" data-swap="hl"><span class="dot" aria-hidden="true"><\/span>马上换到 Team Gamma<\/p>/)
  assert.match(top(html), /Team Alpha 的 5h 已用 91%，到 95% 就换/)
})

test('just switched: when, to whom, which kind and why; it fades back to normal after ten minutes', () => {
  const switches: SwitchRecord[] = [
    { at: NOW - 20 * H, from: 'Team Delta', to: 'Team Epsilon', reason: '手动设为默认', kind: 'manual' },
    { at: NOW - 60_000, from: 'Team Alpha', to: 'Team Beta', reason: '5h 已用 96%（切走阈值 95%）', kind: 'must' }
  ]
  const data = snap(team(), 'b', { switches })
  let html = renderPanel(data, idle, NOW)
  assert.match(html, /data-kind="fresh"/)
  assert.match(top(html), /\|15:19 换到了 Team Beta\|必须换 · Team Alpha 5h 已用 96%（切走阈值 95%）\|/)
  html = renderPanel(data, idle, NOW + 11 * MIN)
  assert.match(html, /data-kind="next"/)
  // A manual switch says where from.
  const manual = renderPanel(snap(team(), 'b', { switches: [{ at: NOW - MIN, from: 'Team Alpha', to: 'Team Beta', reason: '手动设为默认', kind: 'manual' }] }), idle, NOW)
  assert.match(top(manual), /手动换 · 从 Team Alpha 换过来/)
})

test('waiting for idle chats: says so with how long, and offers Switch now; never while auto-switch is off', () => {
  const data = snap(team(), 'a', { waiting: { toId: 'b', to: 'Team Beta', since: NOW - 23 * MIN } })
  const html = renderPanel(data, idle, NOW)
  assert.match(html, /data-kind="waiting"/)
  assert.match(top(html), /\|Team Beta 更合适，等聊天空闲再换\|已等 23 分钟。本机聊天都空闲满 1 小时就换，免得正在聊的会话重读一遍\|/)
  assert.match(html, /<button class="btn" data-action="select" data-id="b">现在就换<\/button>/)
  assert.match(tileOf(html, 'b'), /<span class="tags">下一个<\/span>/, 'the account it waits for is next')
  assert.ok(!tileOf(html, 'g').includes('class="tags"'))
  // Even right after a switch: Switch now matters more than "just switched".
  const after = renderPanel({ ...data, switches: [{ at: NOW - 2 * MIN, from: 'Team Delta', to: 'Team Alpha', reason: '5h 已用 96%', kind: 'must' }] }, idle, NOW)
  assert.match(after, /data-kind="waiting"/)
  const off = renderPanel({ ...data, autoSwitch: false }, idle, NOW)
  assert.ok(!off.includes('现在就换') && !off.includes('等聊天空闲'))
  assert.match(tileOf(off, 'g'), /<span class="tags">下一个<\/span>/)
})

test('down to Opus: why, when Fable comes back, and the Fable bars count for nothing now', () => {
  const rows = team().map((r) => ({ ...r, modelQuotas: r.modelQuotas?.length ? [{ model: 'Fable', used: 100, resetsAt: NOW + 20 * H }] : [] }))
  const html = renderPanel(snap(rows, 'a'), idle, NOW)
  assert.match(html, /data-kind="down"/)
  assert.match(html, /Fable 优先 · 现在按 Opus 换/)
  assert.match(top(html), /\|Fable 都用完了，先按 Opus 换\|明天 11:20 Team \w+ 的 Fable 回来 · 下一个 Team Gamma\|/)
  assert.match(html, /<span>Fable 现在不计<\/span>/)
  assert.match(html, /<span class="col dim">/)
  // With usage credits on the default, Fable there costs money: said in one short clause.
  const paying = rows.map((r) => (r.id === 'a' ? { ...r, credits: credits(10) } : r))
  assert.match(renderPanel(snap(paying, 'a'), idle, NOW), /在 Team Alpha 上跑 Fable <span class="money">会花钱<\/span>/)
})

test('paying with usage credits: says so, how much this month in the money colour, and when plan quota is back', () => {
  const rows = [
    acct('p', 'Team Pay', 100, 62, 70, { fiveHourResetsAt: NOW + H, credits: credits(42.5) }),
    acct('q', 'Team Quiet', 100, 40, 45, { fiveHourResetsAt: NOW + 3.2 * H }),
    acct('r', 'Team Rest', 60, 100, 100, { credits: credits(200) })
  ]
  const html = renderPanel(snap(rows, 'p'), idle, NOW)
  assert.match(html, /data-kind="paying"/)
  assert.match(html, /Fable 优先 · 现在花用量额度/)
  assert.match(top(html), /\|套餐额度都用完了，在花用量额度\|Team Pay 本月\|\$42\.50\|\/ \$200 · 16:20 Team Pay 恢复后换回\|/)
  assert.match(html, /<span class="money">\$42\.50<\/span>/)
})

test('no account anywhere: nothing switches, and the first comeback is named', () => {
  const rows = [acct('a', 'Team Alpha', 100, 40, 100, { fiveHourResetsAt: NOW + H }), acct('b', 'Team Beta', 99, 20, null, { fiveHourResetsAt: NOW + 3 * H })]
  const html = renderPanel(snap(rows, 'a'), idle, NOW)
  assert.match(html, /data-kind="none"/)
  assert.match(html, /Fable 优先 · 每一级都没有号/)
  assert.match(top(html), /\|没有能换的号\|最早 16:20 Team Alpha 恢复\|/)
  assert.ok(!html.includes('class="dot"'), 'calm, not red')
})

test('only the current account can go on: it says what comes after its leave threshold', () => {
  const rows = [acct('c', 'Team C', 10, 10, 96), acct('x', 'Claude Extended 5', 10, 5, null)]
  const html = renderPanel(snap(rows, 'c'), idle, NOW)
  assert.match(top(html), /\|只剩 Team C 还能用\|到切走线后改按 Opus 换\|/)
})

test('auto-switch off: the toggle shows it and the reason says suggestions only', () => {
  const on = renderPanel(snap(team(), 'a'), idle, NOW)
  assert.match(on, /<button class="auto" data-action="autoswitch" data-on="false" role="switch" aria-checked="true"[^>]*>自动换号 <span class="tg on"><\/span><\/button>/)
  const off = renderPanel(snap(team(), 'a', { autoSwitch: false }), idle, NOW)
  assert.match(off, /data-action="autoswitch" data-on="true" role="switch" aria-checked="false"/)
  assert.match(top(off), /\|自动换号已关，只给建议 · Team Alpha 用到 5h 95% 再换\|/)
})

// ---- the footer --------------------------------------------------------------------------------

test('recent switches: the last three, newest first, with their kind; chats continued are not default switches', () => {
  const switches: SwitchRecord[] = [
    { at: NOW - 70 * H, from: 'Team Old', to: 'Team Older', reason: 'x', kind: 'idle' },
    { at: NOW - 21 * H, from: 'Team Delta', to: 'Team Epsilon', reason: '手动设为默认', kind: 'manual' },
    { at: NOW - 17 * H, from: 'Team Epsilon', to: 'Team Gamma', reason: '5h 已用 95%', kind: 'must' },
    { at: NOW - 95 * MIN, from: 'Team Gamma', to: 'Team Alpha', reason: '高出 30%', kind: 'idle' },
    { at: NOW - 30 * MIN, from: 'Team Alpha', to: 'Team Alpha', reason: 'chat x: resumed', kind: 'continue' }
  ]
  const html = renderPanel(snap(team(), 'a', { switches }), idle, NOW)
  const log = html.slice(html.indexOf('<div class="lg">'), html.indexOf('<div class="ft">'))
  assert.deepEqual([...log.matchAll(/<span class="k (\w+)">/g)].map((m) => m[1]), ['idle', 'must', 'manual'])
  assert.match(log, /<span class="t">13:45<\/span><span class="k idle">空闲时换<\/span><span class="w" title="高出 30%">Team Gamma → Team Alpha <i>高出 30%<\/i><\/span>/)
  assert.match(log, /<span class="t">昨天 22:20<\/span><span class="k must">必须换<\/span>/)
  assert.ok(!log.includes('resumed') && !log.includes('Team Older'))
  assert.match(renderPanel(snap(team(), 'a'), idle, NOW), /<span class="none">还没换过号<\/span>/)
  // A snapshot from before the history was kept still shows its last automatic switch.
  const legacy = renderPanel(snap(team(), 'a', { lastFailover: { at: NOW - 2 * H, from: 'Team Beta', to: 'Team Alpha', reason: '5h 已用 99%' } }), idle, NOW)
  assert.match(legacy, /<span class="k must">必须换<\/span><span class="w"[^>]*>Team Beta → Team Alpha/)
})

test('the footer says when it was updated, polling every minute, and opens the rules in plain words', () => {
  let html = renderPanel(snap(team(), 'a', { fastPolling: true }), idle, NOW)
  assert.match(html, /<span>15:18 更新 · 每分钟查一次<\/span><button class="lnk" data-action="rules" aria-expanded="false">换号规则<\/button>/)
  assert.match(html, /<div class="more" id="rules">/)
  assert.match(html, /候选上限：5h &#60; 80%/)
  assert.match(html, /切走阈值：当前账号 5h 到 95%/)
  assert.match(html, /换号模式「Fable 优先」：Fable → Opus → 用量付费/)
  html = renderPanel(snap(team(), 'a'), { ...idle, rulesOpen: true }, NOW)
  assert.match(html, /<div class="more open" id="rules">/)
})

// ---- around the panel --------------------------------------------------------------------------

test('empty, error and failed-action message states', () => {
  assert.match(renderPanel(null, { busy: true, message: null }, NOW), /正在读取额度/)
  assert.match(renderPanel(snap(team(), 'a', { error: 'orca CLI failed' }), idle, NOW), /<div class="banner"><b>刷新失败<\/b> orca CLI failed<\/div>/)
  assert.match(renderPanel(snap(team(), 'a'), { busy: false, message: 'boom' }, NOW), /出错了<\/b> boom/)
  const busy = renderPanel(snap(team(), 'a', { refreshing: true }), idle, NOW)
  assert.match(busy, /data-action="refresh"[^>]*disabled><svg class="spin"/)
})

test('first run: explains each missing piece with the exact next step', () => {
  const empty = snap([], null)
  assert.match(renderPanel({ ...empty, platform: 'linux' }, idle, NOW), /暂时只支持 macOS 和 Windows/)
  assert.ok(!/暂时只支持/.test(renderPanel({ ...empty, platform: 'win32' }, idle, NOW)))
  const none = renderPanel(empty, idle, NOW)
  assert.match(none, /先把 Claude 账号加进 Orca/)
  assert.match(none, /<code>orca account add --agent claude<\/code>/)
  assert.match(none, /<button class="btn" data-action="refresh">刷新<\/button>/)
  assert.ok(!none.includes('data-action="autoswitch"'), 'no toggle before there is anything to switch')
  assert.match(renderPanel({ ...empty, error: 'spawn orca ENOENT' }, idle, NOW), /没能列出你的 Claude 账号/)
  // The guide counts from the real clock; the tile from the panel's.
  const t = Date.now()
  const lapsing = renderPanel(snap(team().map((r) => (r.id === 'b' ? { ...r, signInExpiresAt: t + 30 * H } : r)), 'a'), { ...idle, open: 'b' }, t)
  assert.match(lapsing, /登录即将到期: <b>Team Beta<\/b>（30 小时后）/)
  assert.match(tileOf(lapsing, 'b'), /<p>登录 30 小时后到期<\/p>/)
})

test('the system sign-in: the current tile says so, and a default outside the managed accounts is named', () => {
  const twin = renderPanel(snap(team(), 'a', { currentIsSystem: true }), { ...idle, open: 'a' }, NOW)
  assert.match(tileOf(twin, 'a'), /<p>Claude 用的是这个 team 的系统登录<\/p>/)
  const outside = renderPanel(snap(team(), null, { currentIsSystem: true }), idle, NOW)
  assert.match(top(outside), /\|Claude 用的是系统登录\|不在托管账号里 · 下一个 Team Gamma\|/)
  assert.ok(!outside.includes('class="selbox"'))
})

test('first open: the welcome card, its toggle writes the same setting, Got it hides it', () => {
  const first = snap(team(), 'a', { welcome: 'first' })
  let html = renderPanel(first, idle, NOW)
  assert.match(html, /欢迎使用 Claude Balancer/)
  assert.match(html, /5 小时、7 天和 Fable 额度/)
  assert.match(html, /自动切换已开启<\/b>，会更改你的默认 Claude 账号/)
  assert.match(html, /在你点「知道了」之前，它不会动你的默认账号/)
  assert.match(html, /data-action="welcome-dismiss">知道了/)
  assert.match(html, /换号规则和语言：右上角的齿轮/)
  const card = html.slice(html.indexOf('class="welcome'), html.indexOf('</section>', html.indexOf('class="welcome')))
  assert.match(card, /class="wl-tg on" role="switch" aria-checked="true" data-action="autoswitch" data-on="false"/)
  html = renderPanel({ ...first, autoSwitch: false }, idle, NOW)
  assert.match(html, /自动切换已关闭<\/b>/)
  assert.ok(!/它不会动你的默认账号/.test(html))
  assert.ok(!/class="welcome/.test(renderPanel({ ...first, welcome: null }, idle, NOW)))
  assert.ok(!/class="welcome/.test(renderPanel({ ...first, rows: [], refreshedAt: null }, idle, NOW)))
  html = renderPanel({ ...first, rows: [first.rows[0]], currentId: first.rows[0].id }, idle, NOW)
  assert.match(html, /加了第二个账号后/)
  assert.ok(!/<h2>只有一个账号/.test(html), 'the card carries the one-account hint')
  setLang('en')
  try {
    html = renderPanel(first, idle, NOW)
    assert.match(html, /Auto-switch is on.<\/b> It will change your default Claude account/)
    assert.match(html, />Got it</)
  } finally {
    setLang('zh')
  }
})

test('English throughout when the language is English', () => {
  setLang('en')
  try {
    const switches: SwitchRecord[] = [{ at: NOW - 95 * MIN, from: 'Team Gamma', to: 'Team Alpha', reason: 'scores 30% higher', kind: 'idle' }]
    const html = renderPanel(snap(team(), 'a', { switches, waiting: { toId: 'b', to: 'Team Beta', since: NOW - 23 * MIN } }), { ...idle, open: 'd' }, NOW)
    assert.match(html, /Claude quota/)
    assert.match(html, />Auto-switch <span class="tg on">/)
    assert.match(html, /Fable first · switching by Fable/)
    assert.match(html, /Team Beta fits better: switching once chats are idle/)
    assert.match(html, />Switch now</)
    assert.match(html, /Bars = left · 5h \/ 7d \/ Fable/)
    assert.match(html, /<span class="acc">in use<\/span>/)
    assert.match(html, /<span class="tags">next<\/span>/)
    assert.match(html, /<span class="rs">tmrw<\/span><span class="rl">tmrw 11:20<\/span>/)
    assert.match(html, />no Fable</)
    assert.match(html, /Usage credits on: <span class="money">\$12<\/span> \/ \$100 this month/)
    assert.match(html, />Set as default</)
    assert.match(html, /Recent switches/)
    assert.match(html, /<span class="k idle">when idle<\/span>/)
    assert.match(html, /How switching works/)
    assert.ok(!/[一-鿿]/.test(html.replace(/简体中文/g, '')), 'no Chinese text')
  } finally {
    setLang('zh')
  }
})

test('one look: Orca theme colours, light and dark, no style left over, motion that can be turned off', () => {
  const css = panelCss()
  assert.ok(!/party|cockpit|race|sk-/.test(css))
  assert.match(css, /background:var\(--orca-background\); color:var\(--orca-foreground\)/)
  assert.match(css, /html\.dark \{\n  --bar:#6f98ff;/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/)
  assert.match(css, /\.vbar > b \{[^}]*transform-origin:center bottom/)
  // An old panel style in the snapshot or the settings changes nothing.
  const data = snap(team(), 'a')
  const old = { ...data, prefs: { style: 'race', language: 'auto', refreshMinutes: 10 } } as unknown as Snapshot
  assert.equal(renderPanel(old, idle, NOW), renderPanel(data, idle, NOW))
  assert.deepEqual(normalizePrefs({ panelStyle: 'cockpit', language: 'xx' } as never), { language: 'auto' })
  assert.deepEqual(normalizePrefs({ language: 'zh' }), { language: 'zh' })
  assert.equal(effectiveLang('auto', 'zh-CN'), 'zh')
  assert.equal(effectiveLang('auto', 'de-DE'), 'en')
  assert.equal(effectiveLang('en', 'zh-CN'), 'en')
})

test('the primary button (Update, Got it) keeps readable words when hovered, pressed or disabled, on both pages', () => {
  for (const css of [panelCss(), SETTINGS_CSS]) {
    // The plain hover (.btn:hover:not(:disabled), three classes) outranks .btn.pri (two), so the
    // primary needs its own hover and press of as many classes, still on the primary colour.
    assert.match(css, /@media \(hover:hover\) \{ \.btn:hover:not\(:disabled\) \{ background:var\(--hover\); \} \}/)
    assert.match(css, /@media \(hover:hover\) \{ \.btn\.pri:hover:not\(:disabled\) \{ background:color-mix\(in srgb, var\(--orca-primary\) \d+%, var\(--orca-background\)\); \} \}/)
    assert.match(css, /\.btn\.pri:active:not\(:disabled\) \{ background:color-mix\(in srgb, var\(--orca-primary\) \d+%, var\(--orca-background\)\); \}/)
    assert.match(css, /\.btn\.pri \{ background:var\(--orca-primary\); color:var\(--orca-primary-foreground\);/)
    // Disabled: muted words on a grey of its own, not the whole button faded to half.
    assert.match(css, /\.btn:disabled \{ opacity:1; color:var\(--orca-muted-foreground\); \}/)
    assert.match(css, /\.btn\.pri:disabled \{ background:color-mix\(in srgb, var\(--orca-foreground\) \d+%, var\(--orca-background\)\); color:var\(--orca-muted-foreground\); \}/)
    // Defined once, before anything that places it (.upd .btn sets its padding afterwards).
    assert.equal(css.match(/\.btn\.pri \{/g)?.length, 1)
  }
  const css = panelCss()
  assert.ok(css.indexOf('.btn.pri {') < css.indexOf('.upd .btn {'))
})

test('time words: short resets for narrow tiles, past times for the switch log', () => {
  assert.equal(shortWhen(NOW + 2 * H, NOW), '17:20')
  assert.equal(shortWhen(NOW + 20 * H, NOW), '明天')
  assert.equal(shortWhen(NOW + 50 * H, NOW), '周日')
  assert.equal(shortWhen(null, NOW), '—')
  assert.equal(tileWhen(NOW + 20 * H, NOW), '明天 11:20')
  assert.equal(tileWhen(NOW + 50 * H, NOW), '周日 17:20')
  assert.equal(pastWhen(NOW - H, NOW), '14:20')
  assert.equal(pastWhen(NOW - 20 * H, NOW), '昨天 19:20')
  assert.equal(pastWhen(NOW - 60 * H, NOW), '周三 03:20')
  assert.equal(pastWhen(NOW - 10 * 24 * H, NOW), '11/24')
})

// ---- the settings page -------------------------------------------------------------------------

test('settings page: mode, switching, stuck sessions, thresholds, refresh, language; no Appearance', () => {
  const html = renderSettings({})
  const sections = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])
  assert.deepEqual(sections, ['换号模式', '自动换号', '停在上限的会话', '什么时候换', '自动刷新', '语言'])
  assert.ok(!/外观|面板样式|data-action="style"|Appearance/.test(html))
  assert.match(html, /<button class="back" data-action="back" aria-label="返回">/)
  assert.match(html, /data-action="welcome-show">重新显示欢迎页/)
  assert.match(SETTINGS_CSS, /--orca-background/)
})

test('settings page on Windows: the stuck-session switch is off, cannot be pressed, and says why', () => {
  const html = renderSettings({}, undefined, true, { platform: 'win32' })
  assert.match(html, /<b>停在上限的会话换到新默认号接着跑<\/b><span class="d">暂不支持 Windows：[^<]*<\/span><\/span><button class="tgb" disabled role="switch" aria-checked="false"/)
  assert.ok(!html.includes('data-action="continue-stuck"'))
  assert.match(renderSettings({}, undefined, false, { platform: 'darwin' }), /data-action="continue-stuck" data-on="true"/)
})

test('settings page: the switch mode is one radio group, one line per mode with its order and meaning', () => {
  const html = renderSettings({})
  assert.match(html, /<div role="radiogroup" aria-label="换号模式">/)
  assert.equal((html.match(/data-action="mode"/g) ?? []).length, 3)
  const text = (mode: string) => {
    const at = html.indexOf(`data-mode="${mode}"`)
    return html.slice(html.indexOf('>', at) + 1, html.indexOf('</button>', at)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
  assert.equal(text('fable-opus-paid'), 'Fable 优先 Fable → Opus → 用量付费 Fable 用完了先退到 Opus，Opus 也没了才花钱 默认')
  assert.equal(text('fable-paid-opus'), '坚持 Fable Fable → 用量付费 → Opus 宁可花用量额度也要 Fable，最后才退到 Opus')
  assert.equal(text('opus-paid'), 'Opus 为主 Opus → 用量付费 不看 Fable，只按 5h / 7d 换')
  assert.match(html, /<span class="pay">用量付费<\/span>/)
  assert.match(html, /class="rad on" role="radio" aria-checked="true" data-action="mode" data-mode="fable-opus-paid"/)
  const three = renderSettings({}, 'opus-paid')
  assert.match(three, /class="rad on" role="radio" aria-checked="true" data-action="mode" data-mode="opus-paid"/)
  assert.equal((three.match(/class="rad on"/g) ?? []).length, 1)
})

test('settings page: the switches write their settings; the stuck-session switch says what happens to background work', () => {
  const html = renderSettings({ autoSelect: false })
  assert.match(html, /<b>自动换号<\/b><span class="d">总开关；关掉后只给建议，不会自己换<\/span><\/span><button class="tgb" data-action="setting" data-key="autoSwitch" data-value="false" role="switch" aria-checked="true"/)
  assert.match(html, /data-key="autoFailover" data-value="false" role="switch" aria-checked="true"/)
  assert.match(html, /data-key="autoSelect" data-value="true" role="switch" aria-checked="false"/)
  assert.match(
    html,
    /<b>停在上限的会话换到新默认号接着跑<\/b><span class="d">会结束停在上限的会话进程，并替你发「继续」。后台命令不停，会告诉它输出在哪；Monitor、等待和子 agent 会停掉，并提醒它需要的话重新启动。靠的是 Orca 的内部行为，Orca 升级后可能失效；派 worker 的 bot 会收到一条「worker 退出」提醒。<\/span>/
  )
  assert.match(html, /data-action="continue-stuck" data-on="true" role="switch" aria-checked="false"/)
  assert.match(renderSettings({}, 'fable-opus-paid', true), /data-action="continue-stuck" data-on="false" role="switch" aria-checked="true"/)
  setLang('en')
  try {
    assert.match(renderSettings({}), /<b>Continue stuck sessions on the new default<\/b><span class="d">Ends the process of a session stuck at the limit and sends it “Continue” for you\./)
  } finally {
    setLang('zh')
  }
})

test('settings page: thresholds fold away behind one line; refresh and language are one choice each', () => {
  const closed = renderSettings({ leaveFiveHour: 90 })
  assert.match(closed, /<button class="exp" data-action="thresholds" aria-expanded="false" aria-controls="thBox">/)
  assert.match(closed, /<div class="more" id="thBox">/)
  assert.match(closed, /data-setting="leaveFiveHour" min="1" max="100" step="1" value="90"/)
  assert.equal((closed.match(/data-setting=/g) ?? []).length, 5)
  assert.match(closed, /「换号模式」只在这里/)
  assert.match(renderSettings({}, 'fable-opus-paid', false, { thresholdsOpen: true }), /<div class="more open" id="thBox">/)
  const refresh = renderSettings({ refreshMinutes: 15 })
  assert.deepEqual([...refresh.matchAll(/data-minutes="(\d+)"/g)].map((m) => Number(m[1])), [0, 1, 5, 10, 15, 30])
  assert.match(refresh, /class="on" role="radio" aria-checked="true" data-action="interval" data-minutes="15"/)
  const lang = renderSettings({ language: 'en' })
  assert.equal((lang.match(/aria-checked="true" data-action="lang"/g) ?? []).length, 1)
  assert.match(lang, /aria-checked="true" data-action="lang" data-lang="en">English/)
})

// ---- recent decisions about stuck sessions (settings page) -------------------------------------

/** A decision as the worker keeps it (decisions.ts). */
function decision(at: number, over: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    at,
    sessionId: `s-${at}`,
    title: 'Port the parser',
    worker: true,
    trigger: 'stopped',
    account: { team: 'Claude Team a', fiveHour: 100, sevenDay: 40 },
    defaultAccount: { team: 'Team b', fiveHour: 12, sevenDay: 30 },
    result: 'moved',
    detail: 'ended pid 601, sent “Continue”; Orca resumed it as pid 4242',
    ...over
  }
}

const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

test('settings page: recent decisions fold away under the stuck-session switch, with their count', () => {
  const list = [decision(NOW - 30 * MIN), decision(NOW - 10 * MIN, { result: 'unchecked', account: null })]
  const html = renderSettings({}, 'fable-opus-paid', true, { decisions: list, now: NOW })
  const stuck = html.slice(html.indexOf('<h2>停在上限的会话</h2>'), html.indexOf('<h2>什么时候换</h2>'))
  assert.match(stuck, /<button class="exp dexp" data-action="decisions" aria-expanded="false" aria-controls="dcBox"><svg[^]*<\/svg> 最近的判断 <span class="cnt">2<\/span><\/button>/)
  assert.match(stuck, /<div class="more" id="dcBox">/)
  const empty = renderSettings({}, 'fable-opus-paid', true, { decisions: [], now: NOW })
  assert.match(empty, /最近的判断<\/button>/)
  assert.match(empty, /还没有记录。会话报错停下时，插件怎么判断的会记在这里。/)
})

test('settings page: opened, decisions read newest first, by day, one plain line each', () => {
  const list = [
    decision(NOW - 26 * H, { title: 'Old chat', result: 'not-limit', worker: false }),
    decision(NOW - 30 * MIN, { result: 'skipped', reason: 'same-account', notice: 'sent' }),
    decision(NOW - 10 * MIN, { times: 3, since: NOW - 40 * MIN, result: 'unchecked', account: null })
  ]
  const html = renderSettings({}, 'fable-opus-paid', true, { decisions: list, decisionsView: { open: true }, now: NOW })
  assert.match(html, /<div class="more open" id="dcBox">/)
  assert.match(html, /会话报错停下时插件每次的判断，保留最近 50 条；点开一条看账号和额度。/)
  const lines = [...html.matchAll(/<li class="(dday|dc)[^"]*">([^]*?)(?=<li class="d|<\/ol>)/g)].map((m) => textOf(m[2].split('<div class="more">')[0]))
  assert.deepEqual(lines, [
    '今天',
    '15:10 Port the parser 没细查：没有哪个号用满或快满 &#8288; ×3',
    '14:50 Port the parser 先等着：Team a 还是默认号；已发通知提醒你',
    '昨天',
    '13:20 Old chat 报错结束，不是额度上限'
  ])
  assert.match(html, /<i class="dot wait" aria-hidden="true"><\/i><b>Port the parser<\/b>/)
  // Each line opens to its details; the open one says so.
  const key = `${NOW - 30 * MIN}:s-${NOW - 30 * MIN}`
  const open = renderSettings({}, 'fable-opus-paid', true, { decisions: list, decisionsView: { open: true, openKey: key }, now: NOW })
  assert.match(open, new RegExp(`<li class="dc open"><button class="dh" data-action="decision" data-key="${key}" aria-expanded="true">`))
  assert.match(
    open,
    /<ul class="dd"><li><span class="k">起因<\/span><span>这一轮报错结束<\/span><\/li><li><span class="k">会话<\/span><span>有派发任务的 worker<\/span><\/li><li><span class="k">它的号<\/span><span>Team a · <span class="n">剩 5h 0% · 7d 60%<\/span><\/span><\/li><li><span class="k">默认号<\/span><span>Team b · <span class="n">剩 5h 88% · 7d 70%<\/span><\/span><\/li><li><span class="k">提醒<\/span><span>已发<\/span><\/li><li class="note"><span class="k">记录<\/span>/
  )
})

test('settings page: eight decisions show, the older ones behind one link; English too', () => {
  const list = Array.from({ length: 12 }, (_, i) => decision(NOW - (12 - i) * MIN))
  const html = renderSettings({}, 'fable-opus-paid', true, { decisions: list, decisionsView: { open: true }, now: NOW })
  assert.equal((html.match(/data-action="decision"/g) ?? []).length, 8)
  assert.match(html, /<button class="lnk dmore" data-action="decisions-all">显示更早的 4 条<\/button>/)
  const all = renderSettings({}, 'fable-opus-paid', true, { decisions: list, decisionsView: { open: true, all: true }, now: NOW })
  assert.equal((all.match(/data-action="decision"/g) ?? []).length, 12)
  assert.ok(!all.includes('decisions-all'))
  setLang('en')
  try {
    const en = renderSettings({}, 'fable-opus-paid', true, { decisions: list, decisionsView: { open: true }, now: NOW })
    assert.match(en, /Recent decisions <span class="cnt">12<\/span>/)
    assert.match(en, /What the plugin decided each time a session stopped on an error; the last 50 are kept\./)
    assert.match(en, /<b>Port the parser<\/b> <span>Moved to Team b and sent “Continue”<\/span>/)
    assert.match(en, />Show 4 older</)
    assert.match(en, /<li class="dday">Today<\/li>/)
  } finally {
    setLang('zh')
  }
})

test('settings page: a session title is escaped', () => {
  const html = renderSettings({}, 'fable-opus-paid', true, { decisions: [decision(NOW, { title: '<img src=x>' })], decisionsView: { open: true }, now: NOW })
  assert.ok(!html.includes('<img'))
  assert.match(html, /<b>&#60;img src=x&#62;<\/b>/)
})

test('after the worker ended on an error, the panel says so for a day: when, what it was doing, the error', () => {
  const lastCrash = {
    at: NOW - 3 * H,
    kind: 'exception' as const,
    exited: true,
    message: 'TypeError: x is not a function',
    stack: ['doRefresh worker.js:1:2'],
    steps: [
      { step: 'event' as const, forMs: 1000 },
      { step: 'refresh' as const, forMs: 900 }
    ],
    version: '1.3.30'
  }
  const html = renderPanel(snap(team(), 'a', { lastCrash }), idle, NOW)
  assert.match(html, /<section class="upd warn" data-state="crashed">/)
  assert.match(html, /<b>上次异常退出<\/b> <span class="uv">12:20<\/span>/)
  assert.match(html, /刷新额度时：<span class="uq">TypeError: x is not a function<\/span>/)
  assert.match(html, /Orca 已经重启了插件，现在照常工作。/)
  assert.ok(!/worker\.js/.test(html), 'the stack stays in the log')
  setLang('en')
  try {
    const en = renderPanel(snap(team(), 'a', { lastCrash: { ...lastCrash, message: '<b>x</b>', steps: [{ step: 'renew', forMs: 1 }] } }), idle, NOW)
    assert.match(en, /<b>Last abnormal exit<\/b>/)
    assert.match(en, /While renewing a sign-in \(running Claude Code\): <span class="uq">&#60;b&#62;x&#60;\/b&#62;<\/span>/)
  } finally {
    setLang('zh')
  }
  assert.ok(!/data-state="crashed"/.test(renderPanel(snap(team(), 'a', { lastCrash: null }), idle, NOW)))
  assert.ok(!/data-state="crashed"/.test(renderPanel(snap(team(), 'a'), idle, NOW)))
})

// ---- disabled accounts ---------------------------------------------------------------------------

/** A snapshot as the worker publishes it with `off` disabled: ranked among the enabled accounts,
 *  the disabled ones last and marked. */
function snapOff(accounts: AccountUsage[], currentId: string | null, off: string[], extra: Partial<Snapshot> = {}): Snapshot {
  const rules = { ...DEFAULT_RULES, mode: 'fable-opus-paid' as Mode }
  return { ...snap(accounts, currentId, extra), rows: rankAccounts(accounts, new Set(off), currentId, rules, NOW) }
}

test('a disabled account stays in the list: greyed, marked, its numbers and reset times shown, after the enabled ones', () => {
  const data = snapOff(team(), 'a', ['b'])
  assert.deepEqual(tileOrder(data.rows).map((r) => r.id).at(-1), 'b')
  const html = renderPanel(data, { ...idle, open: 'b' }, NOW)
  const b = tileOf(html, 'b')
  assert.match(html, /class="tile dis open" data-k="row:b"/)
  assert.match(b, /<span class="offt">已禁用<\/span>/)
  assert.match(b, /data-num="b:5" data-v="97">97</, '5h left still shown')
  assert.match(b, /data-num="b:7" data-v="88">88</)
  assert.match(b, /7d <b>.*<\/b> 重置/)
  assert.match(b, /已禁用：插件不会切到它。用量照常读取，登录照常续期。/)
  // Enable is a plain panel button; Set as default cannot be pressed until then.
  assert.match(b, /<button class="btn" data-action="disable" data-id="b" data-off="false">启用<\/button>/)
  assert.match(b, /<button class="btn" data-action="select" data-id="b" disabled title="先启用才能设为默认">设为默认<\/button>/)
  assert.ok(!/下一个/.test(b), 'never the next account')
  assert.ok(!/type="checkbox"/.test(html))
  // An enabled one offers Disable.
  const a = tileOf(renderPanel(data, { ...idle, open: 'a' }, NOW), 'a')
  assert.match(a, /<button class="btn" data-action="disable" data-id="a" data-off="true">禁用<\/button>/)
})

test('the last enabled account cannot be disabled, and its tile says why', () => {
  const two = [acct('a', 'Team Alpha', 34, 41, 38), acct('b', 'Team Beta', 3, 12, 10)]
  const html = renderPanel(snapOff(two, 'a', ['b']), { ...idle, open: 'a' }, NOW)
  const a = tileOf(html, 'a')
  assert.match(a, /data-action="disable" data-id="a" data-off="true" disabled title="至少要留一个启用的号：先启用别的号，才能禁用它">禁用</)
  assert.match(a, /不能禁用：至少要留一个启用的号。/)
  assert.equal(panelStatus(snapOff(two, 'a', ['b']), NOW).headline, '只有 Team Alpha 一个启用的号')
})

test('the lines on top: every enabled account used up, a disabled default, no account enabled, a list that cannot be read', () => {
  const full = [acct('a', 'Team Alpha', 100, 41, 38), acct('b', 'Team Beta', 3, 12, 10), acct('c', 'Team Gamma', 100, 30, 20)]
  let s = panelStatus(snapOff(full, 'a', ['b']), NOW)
  assert.equal(s.headline, '启用的号都用满了')
  assert.match(s.sub, /Team Beta 已禁用，不会切过去/)
  // The default is disabled and an enabled account has room: about to be left.
  s = panelStatus(snapOff(team(), 'b', ['b']), NOW)
  assert.equal(s.kind, 'disabled')
  assert.match(s.headline, /^Team Beta 已禁用，马上换到 /)
  // ...and none has room: it stays, with the reason.
  s = panelStatus(snapOff(full, 'b', ['b']), NOW)
  assert.equal(s.headline, 'Team Beta 已禁用，但启用的号都没有额度')
  assert.match(s.sub, /先留在 Team Beta · .*恢复后换走/)
  s = panelStatus(snapOff(full, 'a', ['a', 'b', 'c']), NOW)
  assert.deepEqual([s.kind, s.headline], ['paused', '没有启用的号'])
  s = panelStatus(snapOff(team(), 'a', [], { disabledProblem: 'unread' }), NOW)
  assert.deepEqual([s.kind, s.headline], ['paused', '读不到禁用名单，先不换号'])
  const corrupt = renderPanel(snapOff(team(), 'a', [], { disabledProblem: 'corrupt' }), { ...idle, open: 'a' }, NOW)
  assert.match(corrupt, /data-action="disabled-reset">重建名单（全部启用）</)
  assert.match(tileOf(corrupt, 'a'), /data-action="disable" data-id="a" data-off="true" disabled/, 'nothing to change in a list that is not known')
})

test('disabled accounts in English', () => {
  setLang('en')
  try {
    const data = snapOff(team(), 'a', ['b'])
    const b = tileOf(renderPanel(data, { ...idle, open: 'b' }, NOW), 'b')
    assert.match(b, /<span class="offt">disabled<\/span>/)
    assert.match(b, />Enable<\/button>/)
    assert.match(b, /Disabled: the plugin never switches to it\. Its usage is still read and its sign-in still renewed\./)
    assert.match(tileOf(renderPanel(data, { ...idle, open: 'a' }, NOW), 'a'), />Disable<\/button>/)
    const full = [acct('a', 'Team Alpha', 100, 41, 38), acct('b', 'Team Beta', 3, 12, 10)]
    assert.equal(panelStatus(snapOff(full, 'a', ['b']), NOW).headline, 'Every enabled account is used up')
  } finally {
    setLang('zh')
  }
})
