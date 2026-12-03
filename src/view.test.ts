import { assert, test } from 'orca/testing'
import type { Snapshot } from './protocol'
import { escapeHtml, level, renderPanel } from './view'
import { renderSettings } from './settings-view'
import { setLang } from './i18n'
import { activeRules, DEFAULT_RULES, rank, type AccountUsage, type Mode } from './scoring'

// Most cases read the Chinese UI; the English cases switch to 'en' and back.
setLang('zh')

const H = 3_600_000
const NOW = Date.parse('2026-12-01T12:00:00Z')
const row = (id: string, team: string, fiveHour: number, sevenDay: number, skip: string | null = null) => ({
  id,
  team,
  fiveHour,
  fiveHourResetsAt: NOW + H,
  sevenDay,
  sevenDayResetsAt: NOW + 30 * H,
  score: 1,
  skip
})
const snapshot: Snapshot = {
  rows: [row('b', 'Claude Extended 4', 5, 30), row('a', 'Team <Alpha>', 90, 50, '5h 已用 90%')],
  currentId: 'a',
  currentIsSystem: false,
  refreshedAt: NOW,
  refreshing: false,
  lastDecision: null,
  error: null
}
const idle = { busy: false, message: null }

test('colours mean fine, getting used, full', () => {
  assert.equal(level(10), 'good')
  assert.equal(level(65), 'warn')
  assert.equal(level(85), 'full')
  assert.equal(level(10, true), 'full')
  assert.equal(level(null), 'none')
})

test('one card per team with full names, a ring and meters beside their values', () => {
  const html = renderPanel(snapshot, idle, NOW)
  assert.equal((html.match(/<article class="card/g) ?? []).length, 2)
  assert.match(html, /<h3>Extended 4<\/h3>/)
  assert.match(html, /Team &#60;Alpha&#62;/, 'team names are escaped')
  assert.match(html, /class="ring good"[\s\S]*?<b>70<\/b>/, '7d left is the primary number')
  assert.match(html, /已超候选上限，继续用到 5h 95% 再切走/)
  assert.match(html, /class="grid"/)
})

test('current default is a status tag; set-as-default is a separate text action', () => {
  const html = renderPanel(snapshot, idle, NOW)
  const current = html.slice(html.indexOf('data-id="a"'))
  assert.match(current, /tag current">✓ 当前默认/)
  assert.ok(!current.slice(0, current.indexOf("</article>")).includes("data-action=\"select\""))
  assert.match(html, /<button class="link" data-action="select" data-id="b">设为默认<\/button>/)
  assert.match(html, /★ 推荐/)
})

test('empty, error and failed-action message states', () => {
  assert.match(renderPanel(null, { busy: true, message: null }, NOW), /正在读取额度/)
  assert.match(renderPanel({ ...snapshot, error: 'orca CLI failed' }, idle, NOW), /刷新失败/)
  assert.match(renderPanel(snapshot, { busy: false, message: 'boom' }, NOW), /出错了<\/b> boom/)
  assert.equal(escapeHtml(`<a href="x">'`), '&#60;a href=&#34;x&#34;&#62;&#39;')
})

test('summary names the current default, then suggests the recommended team with an action', () => {
  const html = renderPanel(snapshot, idle, NOW)
  assert.match(html, /现在用 <b>Team &#60;Alpha&#62;<\/b>/)
  assert.match(html, /建议换到 <b>Extended 4<\/b><span class="muted"> · 当前账号5h 已用 90%<\/span><button class="link" data-action="select" data-id="b">设为默认/)
  const settled = renderPanel({ ...snapshot, currentId: 'b' }, idle, NOW)
  assert.match(settled, /现在用 <b>Extended 4<\/b>/)
  assert.ok(!settled.includes('建议换到'))
})

test('footer shows the last automatic failover and fast polling', () => {
  const html = renderPanel(
    {
      ...snapshot,
      fastPolling: true,
      lastFailover: { at: NOW - 5 * 60_000, from: 'Claude Extended 4', to: 'Personal', reason: '5h 已用 99%' }
    },
    idle,
    NOW
  )
  assert.match(html, /上次自动切换 \d\d:\d\d: Extended 4 → <b>Personal<\/b><span class="muted"> · 5h 已用 99%/)
  assert.match(html, /每分钟检查/)
})

test('explains the three rules in plain words, and a busy current default keeps going', () => {
  const busy = { ...snapshot, rules: { fiveHourSkip: 80, sevenDaySkip: 95, switchMarginPercent: 30, leaveFiveHour: 95, leaveSevenDay: 100 } }
  const html = renderPanel(busy, idle, NOW)
  assert.match(html, /候选上限：5h &#60; 80%/)
  assert.match(html, /切走阈值：当前账号 5h 到 95%/)
  assert.match(html, /切换门槛：其余时候，最优账号评分要比当前高 30% 才换/)
  // Team a is current at 90%: over the candidate limit, under the leave threshold.
  assert.match(html, /已超候选上限，继续用到 5h 95% 再切走/)
  assert.match(html, /tag warn"[^>]*>超候选上限/)
})

test('English UI when the locale is not Chinese', () => {
  setLang('en')
  try {
    const html = renderPanel(snapshot, idle, NOW)
    assert.match(html, /Claude quota/)
    assert.match(html, /✓ Current default/)
    assert.match(html, /Suggest switching to <b>Extended 4<\/b>/)
    assert.match(html, /How switching works/)
    assert.match(html, /Candidate limit: only accounts under 80% of 5h/)
    assert.ok(!/[\u4e00-\u9fff]/.test(html.replace(/5h 已用 90%/g, '').replace(/简体中文/g, '')), 'no Chinese text besides worker-made reasons and the language name')
  } finally {
    setLang('zh')
  }
})

const empty: Snapshot = { ...snapshot, rows: [], currentId: null }

test('first run: explains each missing piece with the exact next step', () => {
  const unsupported = renderPanel({ ...empty, platform: 'linux' }, idle, NOW)
  assert.match(unsupported, /暂时只支持 macOS/)
  const none = renderPanel(empty, idle, NOW)
  assert.match(none, /先把 Claude 账号加进 Orca/)
  assert.match(none, /<code>orca account add --agent claude<\/code>/)
  assert.match(none, /data-action="refresh"/)
  const cliFailed = renderPanel({ ...empty, error: 'spawn orca ENOENT' }, idle, NOW)
  assert.match(cliFailed, /没能列出你的 Claude 账号/)
  const one = renderPanel({ ...snapshot, rows: [snapshot.rows[0]], currentId: 'b' }, idle, NOW)
  assert.match(one, /只有一个账号/)
  assert.match(one, /class="card/, 'one account still shows its card')
  const expired = renderPanel(
    {
      ...snapshot,
      rows: [snapshot.rows[0], { ...snapshot.rows[1], error: '登录已过期', errorKind: 'expired' as const, fiveHour: null, sevenDay: null }]
    },
    idle,
    NOW
  )
  assert.match(expired, /需要重新登录: <b>Team &#60;Alpha&#62;<\/b>/)
})

test('auto-switch toggle reflects the master switch, with a hint when off', () => {
  const on = renderPanel(snapshot, idle, NOW)
  assert.match(on, /class="toggle on" role="switch" aria-checked="true" data-action="autoswitch" data-on="false"/)
  assert.ok(!on.includes('自动切换已关闭'))
  const off = renderPanel({ ...snapshot, autoSwitch: false }, idle, NOW)
  assert.match(off, /aria-checked="false" data-action="autoswitch" data-on="true"/)
  assert.match(off, /自动切换已关闭：不会自动换号/)
  assert.match(off, /data-action="select"/, 'set-as-default stays available')
})

test('first open: the welcome card, its toggle writes the same setting, Got it hides it', () => {
  const first = { ...snapshot, autoSwitch: true, welcome: 'first' as const }
  let html = renderPanel(first, idle, NOW)
  assert.match(html, /欢迎使用 Claude Balancer/)
  assert.match(html, /自动切换已开启<\/b>，会更改你的默认 Claude 账号/)
  assert.match(html, /在你点「知道了」之前，它不会动你的默认账号/)
  assert.match(html, /data-action="welcome-dismiss">知道了/)
  // The card's switch is the same control as the header's: it turns the `autoSwitch` setting off.
  const card = html.slice(html.indexOf('class="welcome'), html.indexOf('</section>', html.indexOf('class="welcome')))
  assert.match(card, /class="wl-tg on" role="switch" aria-checked="true" data-action="autoswitch" data-on="false"/)
  // Every style shows it, in the same neutral look.
  for (const style of ['party', 'bit', 'cockpit', 'race', 'quiet', 'mono'] as const) {
    assert.match(renderPanel({ ...first, prefs: { style, language: 'auto', refreshMinutes: 10 } }, idle, NOW), /class="welcome is-on"/)
  }
  // Off: the card says so and drops the waiting line.
  html = renderPanel({ ...first, autoSwitch: false }, idle, NOW)
  assert.match(html, /自动切换已关闭<\/b>/)
  assert.ok(!/它不会动你的默认账号/.test(html))
  // Dismissed (welcome null) or not yet loaded: no card.
  assert.ok(!/class="welcome/.test(renderPanel({ ...first, welcome: null }, idle, NOW)))
  assert.ok(!/class="welcome/.test(renderPanel({ ...first, rows: [], refreshedAt: null }, idle, NOW)))
  // One account: the card carries the hint, and the separate note is not repeated.
  html = renderPanel({ ...first, rows: [first.rows[0]], currentId: 'b' }, idle, NOW)
  assert.match(html, /加了第二个账号后/)
  assert.match(html, /现在只有一个账号/)
  assert.ok(!/<h2>只有一个账号/.test(html))
  setLang('en')
  html = renderPanel(first, idle, NOW)
  assert.match(html, /Auto-switch is on.<\/b> It will change your default Claude account/)
  assert.match(html, />Got it</)
  setLang('zh')
})

test('settings page offers Show the welcome again', () => {
  assert.match(renderSettings({}), /data-action="welcome-show">重新显示欢迎页/)
})

// ---- Fable and the switch modes ------------------------------------------------------------------

const fableRow = (id: string, team: string, fable: number | null, extra: Record<string, unknown> = {}) => ({
  ...row(id, team, 0, 40),
  modelQuotas: fable === null ? [] : [{ model: 'Fable', used: fable, resetsAt: NOW + 30 * H }],
  credits: { enabled: false, usable: false, used: null, limit: null, currency: null },
  ...extra
})
const credits = (used: number) => ({ enabled: true, usable: used < 200, used, limit: 200, currency: 'USD' })
const fableSnap = (rows: Snapshot['rows'], currentId: string, mode: Mode = 'fable-opus-paid'): Snapshot => ({
  ...snapshot,
  rows,
  currentId,
  rules: { fiveHourSkip: 80, sevenDaySkip: 95, switchMarginPercent: 30, leaveFiveHour: 95, leaveSevenDay: 100, mode }
})

test('every card has a Fable line under 7d; a plan without Fable says it cannot use it and is not recommended', () => {
  const data = fableSnap(
    [
      { ...fableRow('b', 'Claude Extended 2', 57), score: 1.04 },
      { ...fableRow('a', 'Claude Extended 5', null), score: 0, skip: '不能用 Fable' }
    ],
    'a'
  )
  const html = renderPanel(data, idle, NOW)
  const cardB = html.slice(html.indexOf('data-id="b"'), html.indexOf('</article>', html.indexOf('data-id="b"')))
  assert.match(cardB, /7d<\/span>[\s\S]*?<span class="meter-label">Fable<\/span>[\s\S]*?<span class="meter-value">57% · /, 'Fable comes right after 7d')
  assert.match(cardB, /★ 推荐/)
  const cardA = html.slice(html.indexOf('data-id="a"'))
  assert.match(cardA, /<span class="tag full"[^>]*>不能用 Fable<\/span>/)
  assert.ok(!/超候选上限<\/span>/.test(cardA.slice(0, cardA.indexOf('</article>'))), 'says why, not just "over limit"')
  assert.match(cardA, /<span class="meter-value">不能用<\/span>/)
  assert.match(cardA, /不能用 Fable：套餐不含 Fable</)
  assert.match(html, /现在用 <b>Extended 5<\/b>[^<]*<span class="muted">[^<]*· 不能用 Fable/)
  assert.match(html, /建议换到 <b>Extended 2<\/b><span class="muted"> · 当前账号不能用 Fable/)
  assert.match(html, /<p class="suggest mode good"><span class="dot good"><\/span><span>Fable 优先 · 现在按 Fable 换号<\/span>/)
})

/** The snapshot the worker would publish: rows ranked by the rules that apply right now. */
const judged = (rows: AccountUsage[], currentId: string, mode: Mode = 'fable-opus-paid'): Snapshot =>
  fableSnap(rank(rows, activeRules(rows, currentId, { ...DEFAULT_RULES, mode }), NOW), currentId, mode)

test('mode 1 fallen back to Opus: the top line names the mode, the stage, why, and when Fable comes back', () => {
  const html = renderPanel(judged([fableRow('x', 'Claude Extended 5', null), fableRow('y', 'Team Y', 100)], 'x'), idle, NOW)
  assert.match(html, /<p class="suggest mode warn">[^]*?Fable 优先 · 现在按 Opus 换号：所有账号的 Fable 都用完了，最早 [^<；，]*\d\d:\d\d Team Y 恢复 Fable。</)
  assert.ok(!html.includes('只剩当前账号'))
  assert.ok(!/<span class="tag full"[^>]*>不能用 Fable/.test(html), 'no account is singled out: none can run Fable')
  assert.ok(!html.includes('超候选上限</span>'))
  // Cards keep their Fable line; the advice and score are the 5h/7d ones.
  assert.match(html, /<span class="meter-label">Fable<\/span>[\s\S]*?<span class="meter-value">100% · /)
  assert.match(html, /评分 2\.00 = 7d 剩余 60% ÷ 1天6小时/)
  assert.ok(!html.includes('注意：'), 'no usage credits anywhere: no money warning')
  setLang('en')
  try {
    const en = renderPanel(judged([fableRow('x', 'Claude Extended 5', null), fableRow('y', 'Team Y', 100)], 'x'), idle, NOW)
    assert.match(en, /Fable first · switching by Opus: every account’s Fable is used up; Fable comes back first on Team Y, [^.<]*\d\d:\d\d\./)
  } finally {
    setLang('zh')
  }
})

test('mode 1 on Opus with usage credits on the default: warns that Fable there is charged by Anthropic', () => {
  const out = [fableRow('e', 'Platform', 100, { credits: credits(120.5) }), fableRow('x', 'Claude Extended 5', null, { sevenDay: 30 })]
  const html = renderPanel(judged(out, 'e'), idle, NOW)
  assert.match(html, /现在按 Opus 换号：所有账号的 Fable 都用完了，最早 [^<；，]*\d\d:\d\d Platform 恢复 Fable。注意：Platform 开着用量额度，在它上面跑 Fable 会由 Anthropic 自动扣用量额度（本月 \$120\.50 \/ \$200），插件管不了。/)
  assert.match(html, /<p class="suggest mode full">/, 'shown as an alert')
  assert.match(html, /<span class="tag credits warn"[^>]*>用量额度付费 \$120\.50 \/ \$200<\/span>/)
  assert.match(html, /在这里跑 Fable 会花用量额度（真钱）：本月 \$120\.50 \/ \$200/)
  // From the account without credits, the one with credits is suggested by its 5h/7d, and says what Fable would cost there.
  const better = [fableRow('e', 'Platform', 100, { credits: credits(120.5), sevenDay: 10 }), fableRow('x', 'Claude Extended 5', null, { sevenDay: 60 })]
  const from = renderPanel(judged(better, 'x'), idle, NOW)
  assert.match(from, /建议换到 <b>Platform<\/b><span class="muted"> · [^<]*先用掉不浪费；它开着用量额度，在它上面跑 Fable 会花真钱/)
  assert.ok(!from.includes('注意：'), 'the default itself does not pay')
  // Credits on but plan Fable left: the spend, nothing more.
  const plain = renderPanel(judged([fableRow('p', 'Product', 0, { credits: credits(0) })], 'p'), idle, NOW)
  assert.match(plain, /<span class="tag credits"[^>]*>用量额度 \$0 \/ \$200<\/span>/)
  assert.ok(!plain.includes('注意：') && !plain.includes('tag credits warn'))
})

test('the paid stage says loudly that real money is being spent, by whom and how much', () => {
  const spent = { fiveHour: 100 }
  const rows = [
    fableRow('p', 'Platform', 100, { ...spent, credits: credits(42.6) }),
    fableRow('r', 'Research', 100, { ...spent, credits: credits(10) }),
    fableRow('x', 'Claude Extended 5', null, spent)
  ]
  const html = renderPanel(judged(rows, 'p'), idle, NOW)
  assert.match(html, /<p class="suggest mode full">[^]*?Fable 优先 · 正在花用量额度（真钱）：Platform，本月 \$42\.60 \/ \$200。所有账号的 Fable 都用完了；所有账号的 5h\/7d 都用完了，最早 [^<]*\d\d:\d\d [^<]*恢复 5h\/7d 额度。</)
  assert.match(html, /<span class="tag credits warn"[^>]*>用量额度付费 \$42\.60 \/ \$200<\/span>/)
  assert.match(html, /正在花用量额度（真钱）：本月 \$42\.60 \/ \$200/)
  assert.ok(!html.includes('Fable 会花用量额度'), 'the line on top says it once')
  assert.ok(!html.includes('建议换到'), 'no switching between paying accounts')
  // Not paying yet: the account with credits is suggested for its money, and says it costs money.
  const from = renderPanel(judged(rows, 'x'), idle, NOW)
  assert.match(from, /Fable 优先 · 改用用量额度付费（真钱）。/)
  assert.match(from, /建议换到 <b>Research<\/b><span class="muted"> · 当前账号[^<]*；它会花用量额度（真钱），本月还剩 \$190</)
  // Mode 3 reads the same, without Fable.
  const mode3 = renderPanel(judged(rows, 'p', 'opus-paid'), idle, NOW)
  assert.match(mode3, /Opus 为主 · 正在花用量额度（真钱）：Platform，本月 \$42\.60 \/ \$200。所有账号的 5h\/7d 都用完了/)
})

test('with no stage left the panel says nothing switches, why, and when the first account comes back', () => {
  const rows = [fableRow('a', 'Team A', 100, { fiveHour: 100 }), fableRow('b', 'Team B', null, { fiveHour: 99 })]
  const html = renderPanel(judged(rows, 'a'), idle, NOW)
  assert.match(html, /Fable 优先 · 没有能用的账号，不换号：所有账号的 Fable 都用完了；所有账号的 5h\/7d 都用完了；没有能付费的用量额度（没开或到了上限），最早 [^<]*\d\d:\d\d Team [AB] 恢复 (5h\/7d 额度|Fable)。/)
  assert.ok(!html.includes('建议换到'))
})

test('while only the current account can run Fable, it keeps going and the panel says what comes next', () => {
  const rows = [fableRow('c', 'Team C', 96), fableRow('x', 'Claude Extended 5', null, { sevenDay: 5 })]
  const html = renderPanel(judged(rows, 'c'), idle, NOW)
  assert.match(html, /Fable 优先 · 现在按 Fable 换号：只剩当前账号还能用，到切走阈值后改按 Opus 换号。/)
  assert.ok(!html.includes('建议换到'))
  assert.ok(!html.includes('只剩当前账号还能接着用'), 'said once')
  assert.match(html, /Fable 已超候选上限，继续用到 Fable 100% 再切走/)
})

test('the rules explain the mode, the Fable score and the paid stage, in English too', () => {
  const data = fableSnap([fableRow('b', 'B', 10)], 'b')
  let html = renderPanel(data, idle, NOW)
  assert.match(html, /换号模式「Fable 优先」：Fable → Opus → 用量付费/)
  assert.match(html, /Fable 阶段里 Fable 周额度也这样算一个，取小的那个/)
  assert.match(html, /用量付费阶段按本月剩下的用量额度排/)
  setLang('en')
  try {
    html = renderPanel(fableSnap([fableRow('b', 'B', 10), { ...fableRow('a', 'A', null), skip: 'cannot use Fable' }], 'b'), idle, NOW)
    assert.match(html, />Cannot use Fable</)
    assert.match(html, /the smaller counts/)
    assert.match(html, /Mode “Fable first”: Fable → Opus → usage credits/)
  } finally {
    setLang('zh')
  }
})

test('settings page: the switch mode is one radio group, one line per mode with its order', () => {
  const html = renderSettings({})
  assert.match(html, /<h2>换号模式<\/h2><div class="modes" role="radiogroup" aria-label="换号模式">/)
  assert.equal((html.match(/data-action="mode"/g) ?? []).length, 3)
  const chain = (mode: string) => {
    const at = html.indexOf(`data-mode="${mode}"`)
    return html.slice(html.indexOf('>', at) + 1, html.indexOf('</button>', at)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  }
  assert.equal(chain('fable-opus-paid'), 'Fable 优先 默认 Fable → Opus → $ 用量付费')
  assert.equal(chain('fable-paid-opus'), '坚持 Fable Fable → $ 用量付费 → Opus')
  assert.equal(chain('opus-paid'), 'Opus 为主 Opus → $ 用量付费')
  assert.match(html, /class="mode on" role="radio" aria-checked="true" data-action="mode" data-mode="fable-opus-paid"/, 'mode 1 by default')
  assert.match(renderSettings({}, undefined, 'opus-paid'), /class="mode on" role="radio" aria-checked="true" data-action="mode" data-mode="opus-paid"/)
  assert.equal((renderSettings({}, undefined, 'opus-paid').match(/class="mode on"/g) ?? []).length, 1)
  assert.match(html, /「换号模式」只在这里/)
  assert.ok(!html.includes('data-action="fable"') && !html.includes('要用 Fable'), 'the old toggle is gone')
})
