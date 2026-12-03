import { assert, test } from 'orca/testing'
import type { Snapshot } from './protocol'
import { escapeHtml, level, renderPanel } from './view'
import { renderSettings } from './settings-view'
import { setLang } from './i18n'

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

// ---- Fable ---------------------------------------------------------------------------------------

const fableRow = (id: string, team: string, fable: number | null, extra: Record<string, unknown> = {}) => ({
  ...row(id, team, 0, 40),
  modelQuotas: fable === null ? [] : [{ model: 'Fable', used: fable, resetsAt: NOW + 30 * H }],
  credits: { enabled: false, usable: false, used: null, limit: null, currency: null },
  ...extra
})
const credits = (used: number) => ({ enabled: true, usable: used < 200, used, limit: 200, currency: 'USD' })
const fableSnap = (rows: Snapshot['rows'], currentId: string): Snapshot => ({
  ...snapshot,
  rows,
  currentId,
  rules: { fiveHourSkip: 80, sevenDaySkip: 95, switchMarginPercent: 30, leaveFiveHour: 95, leaveSevenDay: 100, needFable: true }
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
  assert.match(cardA, /不能用 Fable：套餐不含 Fable，也没开用量额度/)
  assert.match(html, /现在用 <b>Extended 5<\/b>[^<]*<span class="muted">[^<]*· 不能用 Fable/)
  assert.match(html, /建议换到 <b>Extended 2<\/b><span class="muted"> · 当前账号不能用 Fable/)
})

test('usage credits show what they spent, and are offered only once no plan has Fable left', () => {
  const rows = [
    { ...fableRow('e', 'Platform', 100, { credits: credits(120.5) }), score: 0, skip: null, onCredits: true },
    { ...fableRow('x', 'Claude Extended 5', null), score: 0, skip: '不能用 Fable' }
  ]
  const html = renderPanel(fableSnap(rows, 'x'), idle, NOW)
  assert.match(html, /所有账号都不能用套餐额度跑 Fable 了：只剩开着用量额度的账号（花真钱/)
  assert.match(html, /<span class="tag credits warn"[^>]*>用量额度付费 \$120\.50 \/ \$200<\/span>/)
  assert.match(html, /建议换到 <b>Platform<\/b><span class="muted"> · 当前账号不能用 Fable；它会用用量额度跑 Fable（花真钱）/)
  // While the current account still runs Fable on its plan, the paying one is not suggested.
  const kept = renderPanel(
    fableSnap([rows[0], { ...fableRow('c', 'Team C', 96), skip: 'Fable 已用 96%' }], 'c'),
    idle,
    NOW
  )
  assert.ok(!kept.includes('建议换到'))
  assert.ok(!kept.includes('★ 推荐'))
  assert.match(kept, /当前账号还有套餐 Fable 额度，先接着用到用完/)
  assert.match(kept, /Fable 已超候选上限，继续用到 Fable 100% 再切走/)
  // An account with credits on but plan quota left just shows its spend.
  const plain = renderPanel(fableSnap([{ ...fableRow('p', 'Product', 0, { credits: credits(0) }) }], 'p'), idle, NOW)
  assert.match(plain, /<span class="tag credits"[^>]*>用量额度 \$0 \/ \$200<\/span>/)
})

test('with no account able to run Fable the panel says why and that nothing switches', () => {
  const rows = [
    { ...fableRow('x', 'Claude Extended 5', null), skip: '不能用 Fable' },
    { ...fableRow('y', 'Team Y', 100), skip: 'Fable 已用 100%' }
  ]
  const html = renderPanel(fableSnap(rows, 'x'), idle, NOW)
  assert.match(html, /没有能跑 Fable 的账号：套餐不含 Fable 或 Fable 额度已满，用量额度也没开或已到上限，所以不换号；最早 [^<]*\d\d:\d\d 有 Fable 额度恢复/)
  assert.ok(!html.includes('所有账号都满了或暂无数据'))
  assert.match(html, /Fable 额度已满，[^<]*\d\d:\d\d 重置/)
})

test('the rules explain the Fable score and the usage-credits fallback, in English too', () => {
  const data = fableSnap([fableRow('b', 'B', 10)], 'b')
  let html = renderPanel(data, idle, NOW)
  assert.match(html, /评分 = 7 天额度剩余 ÷ 距重置小时数，Fable 周额度也这样算一个，取小的那个/)
  assert.match(html, /用量额度：只有所有账号都不能用套餐额度跑 Fable 时，才退到开着用量额度/)
  setLang('en')
  try {
    html = renderPanel(fableSnap([fableRow('b', 'B', 10), { ...fableRow('a', 'A', null), skip: 'cannot use Fable' }], 'b'), idle, NOW)
    assert.match(html, />Cannot use Fable</)
    assert.match(html, /the smaller counts/)
    assert.match(html, /Sessions use Fable/)
  } finally {
    setLang('zh')
  }
})

test('settings page: "Sessions use Fable" is the panel own toggle, on by default', () => {
  assert.match(renderSettings({}), /data-action="fable" data-on="false" aria-label="要用 Fable"/)
  assert.match(renderSettings({}, undefined, false), /class="tg" role="switch" aria-checked="false" data-action="fable" data-on="true"/)
  assert.match(renderSettings({}), /「要用 Fable」只在这里/)
})
