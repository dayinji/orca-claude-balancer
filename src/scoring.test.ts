import { assert, test } from 'orca/testing'
import {
  compactTooltip,
  DEFAULT_RULES,
  decide,
  effectiveRules,
  exhaustedReason,
  fableOutlook,
  fableQuota,
  fableState,
  failover,
  isFable,
  looksLimited,
  nextPoll,
  pickBest,
  rank,
  rulesLines,
  score,
  signInLeft,
  signInsExpiringSoon,
  type AccountUsage,
  type Credits
} from './scoring'
import { setLang } from './i18n'

// These cases read the Chinese UI; the English one is covered in view.test.ts.
setLang('zh')

const NOW = Date.parse('2026-12-01T12:00:00Z')
const H = 3_600_000

function acct(id: string, fiveHour: number, sevenDay: number, resetInHours: number): AccountUsage {
  return {
    id,
    team: id,
    fiveHour,
    fiveHourResetsAt: NOW + H,
    sevenDay,
    sevenDayResetsAt: NOW + resetInHours * H
  }
}

test('prefers quota that resets soon over a fresh week', () => {
  const soon = acct('soon', 0, 60, 10) // 40% left over 10h = 4/h
  const fresh = acct('fresh', 0, 0, 160) // 100% over 160h = 0.625/h
  assert.ok(score(soon, NOW) > score(fresh, NOW))
  assert.equal(pickBest([fresh, soon], DEFAULT_RULES, NOW)?.id, 'soon')
})

test('skips accounts over the 5h and 7d thresholds and broken ones', () => {
  const rows = [
    acct('hot5h', 80, 10, 5),
    acct('hot7d', 0, 95, 2),
    { ...acct('broken', 0, 0, 1), error: 'token 已过期' },
    acct('ok', 10, 50, 100)
  ]
  assert.equal(pickBest(rows, DEFAULT_RULES, NOW)?.id, 'ok')
})

test('switches only past the margin; over the candidate limit alone is no reason to leave', () => {
  const current = acct('cur', 0, 50, 50) // 1.0/h
  const slightly = acct('slightly', 0, 45, 50) // 1.1/h
  assert.equal(decide([current, slightly], 'cur', DEFAULT_RULES, NOW).switchTo, null)
  const much = acct('much', 0, 40, 20) // 3/h
  assert.equal(decide([current, much], 'cur', DEFAULT_RULES, NOW).switchTo?.id, 'much')
  // 85% of 5h: past the candidate limit (80) but under the leave threshold (95): stays.
  const busy = acct('cur', 85, 10, 50)
  assert.equal(decide([busy, slightly], 'cur', DEFAULT_RULES, NOW).switchTo, null)
  // ...unless another account's score clears the gap.
  assert.equal(decide([busy, acct('soon', 0, 10, 5)], 'cur', DEFAULT_RULES, NOW).switchTo?.id, 'soon')
  // A locked account cannot work at all: leave it even without failover.
  const locked = { ...acct('cur', 10, 10, 50), locked: 'org_disabled' }
  assert.equal(decide([locked, slightly], 'cur', DEFAULT_RULES, NOW).switchTo?.id, 'slightly')
  assert.equal(decide([busy], 'cur', DEFAULT_RULES, NOW).switchTo, null)
})

test('recognizes Claude Code limit messages', () => {
  assert.ok(looksLimited(['', "  ⎿  You've hit your limit · resets 5pm (Asia/Shanghai)"]))
  assert.ok(looksLimited(['Claude usage limit reached. Your limit will reset at 5pm']))
  assert.ok(!looksLimited(['> 继续', 'all good']))
})

test('keeps the current account while its usage is missing', () => {
  const missing = { ...acct('cur', 0, 0, 1), error: '用量接口限流（429）' }
  assert.equal(decide([missing, acct('other', 0, 0, 10)], 'cur', DEFAULT_RULES, NOW).switchTo, null)
})

test('fits eight accounts in the status bar tooltip', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ ...acct(`id${i}`, 100, 100, 1), team: `Claude Extended ${i}` }))
  const tooltip = compactTooltip(rows, 'id0', DEFAULT_RULES, NOW, '更新 12:00 · 自动选号开 · 点击刷新')
  assert.ok(tooltip.length <= 256, `${tooltip.length}`)
  assert.ok(tooltip.split('\n').length >= 10)
})

test('failover fires when the current default runs out, whatever the score gap', () => {
  const rows = [acct('cur', 95, 10, 100), acct('a', 0, 60, 150), acct('b', 85, 0, 10)]
  const out = failover(rows, 'cur', DEFAULT_RULES, NOW)
  assert.equal(out?.reason, '5h 已用 95%（切走阈值 95%）')
  assert.equal(out?.switchTo?.id, 'a', 'b is over the candidate limit (5h ≥ 80%)')
  assert.equal(failover([acct('cur', 94, 99, 1), acct('a', 0, 0, 1)], 'cur', DEFAULT_RULES, NOW), null)
  assert.equal(failover([acct('cur', 0, 100, 1), acct('a', 0, 0, 1)], 'cur', DEFAULT_RULES, NOW)?.reason, '7d 已用满')
  const locked = { ...acct('cur', 10, 10, 1), locked: 'org_disabled' }
  assert.equal(exhaustedReason(locked), '已锁定（org_disabled）')
  assert.equal(exhaustedReason({ ...acct('cur', 100, 0, 1), error: '用量接口限流（429）' }), null)
  assert.equal(failover([acct('cur', 100, 0, 1), acct('x', 100, 0, 1)], 'cur', DEFAULT_RULES, NOW)?.switchTo, null)
})

test('polls the current account every minute from 10 points below the leave threshold', () => {
  const base = 600_000
  assert.deepEqual(nextPoll(acct('c', 84, 0, 1), base, null), { delayMs: base, fast: false })
  assert.deepEqual(nextPoll(acct('c', 85, 0, 1), base, null), { delayMs: 60_000, fast: true })
  const strict = { ...DEFAULT_RULES, leaveFiveHour: 90 }
  assert.deepEqual(nextPoll(acct('c', 82, 0, 1), base, null, strict), { delayMs: 60_000, fast: true })
  const stale = { ...acct('c', 90, 0, 1), stale: '用量接口限流（429）' }
  assert.deepEqual(nextPoll(stale, base, 60_000), { delayMs: 120_000, fast: true })
  assert.deepEqual(nextPoll(stale, base, 480_000), { delayMs: base, fast: true })
  assert.deepEqual(nextPoll(acct('c', 100, 0, 1), base, null), { delayMs: base, fast: false })
  assert.deepEqual(nextPoll(undefined, base, null), { delayMs: base, fast: false })
})

test('the leave threshold is configurable and never below the candidate limit', () => {
  const rules = { ...DEFAULT_RULES, leaveFiveHour: 90 }
  assert.equal(exhaustedReason(acct('c', 90, 0, 1), rules), '5h 已用 90%（切走阈值 90%）')
  assert.equal(exhaustedReason(acct('c', 89, 0, 1), rules), null)
  // Set below the candidate limit (80): treated as 80, so a just-left account is never picked back.
  const low = effectiveRules({ ...DEFAULT_RULES, leaveFiveHour: 60, leaveSevenDay: 50 })
  assert.equal(low.leaveFiveHour, 80)
  assert.equal(low.leaveSevenDay, 95)
  assert.equal(exhaustedReason(acct('c', 70, 0, 1), { ...DEFAULT_RULES, leaveFiveHour: 60 }), null)
  assert.equal(exhaustedReason(acct('c', 10, 97, 1), { ...DEFAULT_RULES, leaveSevenDay: 96 }), '7d 已用 97%（切走阈值 96%）')
})

test('lists sign-ins that lapse within three days, soonest first', () => {
  const now = 1_000_000_000_000
  const h = 3600_000
  const rows = [
    { id: 'a', signInExpiresAt: now + 60 * h },
    { id: 'b', signInExpiresAt: now + 5 * h },
    { id: 'c', signInExpiresAt: now + 10 * 24 * h },
    { id: 'd', signInExpiresAt: now - h },
    { id: 'e' }
  ]
  assert.deepEqual(signInsExpiringSoon(rows, now).map((r) => r.id), ['b', 'a'])
  assert.equal(signInLeft(now + 5 * h, now), '5 小时后')
  assert.equal(signInLeft(now + 60 * h, now), '3 天后')
})

// ---- Fable: per-model weekly quota and usage credits -------------------------------------------

/** An account with a Fable weekly quota at `fable`% (null: its plan has none) and usage credits. */
function fab(id: string, fable: number | null, extra: Partial<AccountUsage> = {}, sevenDay = 40, resetInHours = 50): AccountUsage {
  return {
    ...acct(id, 0, sevenDay, resetInHours),
    modelQuotas: fable === null ? [] : [{ model: 'Fable', used: fable, resetsAt: NOW + resetInHours * H }],
    credits: { enabled: false, usable: false, used: null, limit: null, currency: null },
    ...extra
  }
}
const paying = (used: number, limit = 200): Credits => ({ enabled: true, usable: used < limit, used, limit, currency: 'USD' })
const NO_FABLE = { ...DEFAULT_RULES, needFable: false }

test('Fable is told by its model name, and a plan without it is not a candidate', () => {
  assert.ok(isFable('Fable') && isFable('Fable 5.2') && isFable('fable'))
  assert.ok(!isFable('Opus') && !isFable('Fableish'))
  const without = fab('without', null, {}, 10, 5) // the best 7d score by far
  const with57 = fab('with', 57)
  assert.equal(fableQuota(without), null)
  assert.equal(fableQuota({}), undefined, 'no limits listed: unknown')
  assert.equal(fableState(without), 'none')
  assert.equal(fableState({ ...without, credits: paying(10) }), 'credits')
  assert.equal(fableState(with57), 'plan')
  assert.equal(pickBest([without, with57], DEFAULT_RULES, NOW)?.id, 'with')
  assert.equal(rank([without, with57], DEFAULT_RULES, NOW).find((r) => r.id === 'without')?.skip, '不能用 Fable')
  // Not using Fable: the plan without it is fine again.
  assert.equal(pickBest([without, with57], NO_FABLE, NOW)?.id, 'without')
})

test('the score takes the smaller of the 7d and the Fable rate', () => {
  const tight = fab('tight', 90, {}, 10, 40) // 7d 90/40h = 2.25, Fable 10/40h = 0.25
  assert.equal(score(tight, NOW, DEFAULT_RULES).toFixed(2), '0.25')
  assert.equal(score(tight, NOW, NO_FABLE).toFixed(2), '2.25')
  const loose = fab('loose', 0, {}, 80, 40) // 7d 20/40h = 0.5, Fable 100/40h = 2.5
  assert.equal(score(loose, NOW, DEFAULT_RULES).toFixed(2), '0.50')
  assert.equal(score(fab('none', null), NOW, DEFAULT_RULES), 0)
  // Unknown (the endpoint listed no limits): the 7d score alone, as before.
  assert.equal(score(acct('old', 0, 60, 10), NOW, DEFAULT_RULES), 4)
})

test('an account without Fable is left at once for one with Fable quota', () => {
  const rows = [fab('cur', null, {}, 15, 60), fab('research', 88, {}, 50, 44), fab('ext2', 57, {}, 49, 41)]
  const out = failover(rows, 'cur', DEFAULT_RULES, NOW)
  assert.equal(out?.reason, '不能用 Fable（套餐不含 Fable）')
  assert.equal(out?.switchTo?.id, 'ext2')
  assert.equal(decide(rows, 'cur', { ...DEFAULT_RULES }, NOW).switchTo?.id, 'ext2', 'even with failover off')
  assert.equal(failover(rows, 'cur', NO_FABLE, NOW), null, 'not using Fable: nothing to leave for')
})

test('the Fable quota uses the 7d candidate limit and leave threshold', () => {
  const over = fab('cur', 96)
  assert.equal(exhaustedReason(over), null, '96%: over the candidate limit (95), under the leave threshold (100)')
  assert.equal(pickBest([over], DEFAULT_RULES, NOW), null)
  // Its Fable score is tiny (4% left), so a fresher account clears the switch gap.
  assert.equal(decide([over, fab('b', 50, {}, 45)], 'cur', DEFAULT_RULES, NOW).switchTo?.id, 'b')
  assert.equal(decide([over, fab('b', 97)], 'cur', DEFAULT_RULES, NOW).switchTo, null, 'nobody to go to: it stays')
  assert.equal(exhaustedReason(fab('cur', 100)), 'Fable 已用满')
  assert.equal(exhaustedReason(fab('cur', 97), { ...DEFAULT_RULES, leaveSevenDay: 97 }), 'Fable 已用 97%（切走阈值 97%）')
  assert.equal(failover([fab('cur', 100), fab('b', 30)], 'cur', DEFAULT_RULES, NOW)?.switchTo?.id, 'b')
})

test('usage credits only when no account can run Fable on plan quota, most credits left first', () => {
  const platform = fab('platform', 100, { credits: paying(120.5) })
  const research = fab('research', 100, { credits: paying(35.2) })
  const free = fab('free', 40)
  // While any account has plan Fable quota, credits accounts are not candidates.
  assert.equal(pickBest([platform, research, free], DEFAULT_RULES, NOW)?.id, 'free')
  assert.equal(fableOutlook(rank([platform, research, free], DEFAULT_RULES, NOW), DEFAULT_RULES), 'ok')
  // Every plan is out: fall back to credits, the one with more left first.
  const noPlan = fab('ext5', null, {}, 15)
  const ranked = rank([platform, research, noPlan], DEFAULT_RULES, NOW)
  assert.deepEqual(ranked.filter((r) => !r.skip).map((r) => [r.id, r.onCredits]), [['research', true], ['platform', true]])
  assert.equal(fableOutlook(ranked, DEFAULT_RULES), 'credits')
  // An account that cannot run Fable at all moves to the paying one...
  assert.equal(failover([platform, research, noPlan], 'ext5', DEFAULT_RULES, NOW)?.switchTo?.id, 'research')
  // ...but a paying account is not left for another paying one.
  const paid = failover([platform, research, noPlan], 'platform', DEFAULT_RULES, NOW)
  assert.equal(paid?.reason, 'Fable 已用满，只能用用量额度付费')
  assert.equal(paid?.switchTo, null)
  // Nor is one that still runs Fable on its plan (over the candidate limit, under the leave threshold).
  assert.equal(decide([fab('cur', 96), research], 'cur', DEFAULT_RULES, NOW).switchTo, null)
  // A credits account at its monthly limit cannot pay.
  const capped = fab('capped', 100, { credits: paying(200) })
  assert.equal(pickBest([capped, noPlan], DEFAULT_RULES, NOW), null)
})

test('with no account able to run Fable nothing switches, and the reason says so', () => {
  const rows = [fab('cur', null, {}, 15), fab('a', 100), fab('b', null)]
  const out = failover(rows, 'cur', DEFAULT_RULES, NOW)
  assert.equal(out?.switchTo, null)
  assert.equal(decide(rows, 'cur', DEFAULT_RULES, NOW).reason, '没有能跑 Fable 的账号')
  assert.equal(fableOutlook(rank(rows, DEFAULT_RULES, NOW), DEFAULT_RULES), 'none')
  // Every account over 5h is the old "all full", not a Fable problem.
  assert.equal(fableOutlook(rank([fab('x', 10, { fiveHour: 90 })], DEFAULT_RULES, NOW), DEFAULT_RULES), 'full')
})

test('polls every minute from 5 points below the Fable leave threshold', () => {
  const base = 600_000
  assert.deepEqual(nextPoll(fab('c', 94), base, null), { delayMs: base, fast: false })
  assert.deepEqual(nextPoll(fab('c', 95), base, null), { delayMs: 60_000, fast: true })
  assert.deepEqual(nextPoll(fab('c', 95), base, null, NO_FABLE), { delayMs: base, fast: false })
  assert.deepEqual(nextPoll(fab('c', 100), base, null), { delayMs: base, fast: false }, 'used up: failover, not polling')
})

test('the status bar tooltip carries Fable for eight long names within 256 characters', () => {
  // Names as long as real ones (13–14 characters after "Claude " is dropped), every number at 100.
  const names = ['Studio Design', 'Studio Systems', 'Studio Survey', 'Claude Extended 5', 'Claude Extended 4', 'Claude Extended 3', 'Claude Extended 2', 'Claude Extended 1']
  const rows = names.map((team, i) => ({ ...fab(`id${i}`, i === 3 ? null : 100, { fiveHour: 100 }, 100), team }))
  const tooltip = compactTooltip(rows, 'id1', DEFAULT_RULES, NOW, '切走5h≥95% · 门槛30%\n更新 18:50 · 点击刷新')
  assert.ok(tooltip.length <= 256, `${tooltip.length}`)
  assert.match(tooltip, /^5h\/7d\/Fable %/)
  assert.match(tooltip, /●Studio Systems 100\/100\/100✕/)
  assert.match(tooltip, /·Extended 5 100\/100\/无✕/)
  assert.match(tooltip, /\n更新 18:50 · 点击刷新$/, 'the update line stays; the rules line gives way')
  // Longest names (16) with every number at 100 cannot fit: the footer goes first, then it is cut.
  const long = rows.map((r, i) => ({ ...r, team: `Sixteen chars ${i}x` }))
  const longest = compactTooltip(long, 'id1', DEFAULT_RULES, NOW, '切走5h≥95% · 门槛30%\n更新 18:50 · 点击刷新')
  assert.ok(longest.length <= 256 && !longest.includes('更新'), longest)
  assert.ok(!compactTooltip(rows, 'id1', NO_FABLE, NOW, '').includes('Fable'))
})

test('the rules name Fable and usage credits when Fable is needed', () => {
  const lines = rulesLines(DEFAULT_RULES)
  assert.equal(lines.length, 4)
  assert.match(lines[0], /要用 Fable 时，还得有 Fable 周额度且 Fable < 95%/)
  assert.match(lines[1], /Fable 用满、套餐不含 Fable 或被锁定时立即切走（5h 85%、Fable 95% 起每分钟检查）/)
  assert.match(lines[3], /用量额度：只有所有账号都不能用套餐额度跑 Fable 时/)
  assert.equal(rulesLines(NO_FABLE).length, 3)
  assert.ok(!rulesLines(NO_FABLE).join('').includes('Fable'))
})

test('recognizes the Fable usage-credits stop', () => {
  assert.ok(looksLimited(['Fable 5.2 requires usage credits. Switch to another model to continue.']))
})
