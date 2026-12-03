import { assert, test } from 'orca/testing'
import {
  activeRules,
  compactTooltip,
  DEFAULT_RULES,
  decide,
  effectiveRules,
  exhaustedReason,
  fableComesBack,
  fableOutlook,
  fableOutReason,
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
  assert.equal(fableState({ ...without, credits: paying(10) } as AccountUsage), 'none', 'usage credits do not count')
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

test('usage credits never make an account a Fable candidate', () => {
  const platform = fab('platform', 100, { credits: paying(120.5) })
  const research = fab('research', 100, { credits: paying(35.2) })
  const free = fab('free', 40)
  // While an account has plan Fable quota, only it is a candidate.
  assert.equal(pickBest([platform, research, free], DEFAULT_RULES, NOW)?.id, 'free')
  assert.equal(fableOutlook([platform, research, free], 'platform', DEFAULT_RULES), 'ok')
  // A plan without Fable but with credits on is not a candidate either, and cannot "run Fable".
  const paysOnly = fab('paysOnly', null, { credits: paying(10) })
  assert.equal(rank([paysOnly, free], DEFAULT_RULES, NOW).find((r) => r.id === 'paysOnly')?.skip, '不能用 Fable')
  assert.equal(exhaustedReason(paysOnly), '不能用 Fable（套餐不含 Fable）')
  assert.equal(failover([paysOnly, free], 'paysOnly', DEFAULT_RULES, NOW)?.switchTo?.id, 'free')
})

test('no account can run Fable and none has usage credits: 5h at 95% still moves to the best by 5h/7d', () => {
  // The 1.3.8 hole: every account was skipped, so failover found nobody and the session stayed stuck.
  const rows = [
    fab('cur', null, { fiveHour: 95 }, 30, 60),
    fab('a', 100, {}, 60, 150), // 0.27/h
    fab('b', 100, {}, 40, 20), // 3/h: the best by 7d
    fab('c', 100, { fiveHour: 85 }, 0, 10) // over the 5h candidate limit
  ]
  assert.equal(fableOutlook(rows, 'cur', DEFAULT_RULES), 'out')
  assert.equal(activeRules(rows, 'cur', DEFAULT_RULES).needFable, false)
  const out = failover(rows, 'cur', DEFAULT_RULES, NOW)
  assert.equal(out?.reason, '5h 已用 95%（切走阈值 95%）')
  assert.equal(out?.switchTo?.id, 'b')
  // 7d used up moves too.
  assert.equal(failover([fab('cur', 100, {}, 100), fab('a', 100)], 'cur', DEFAULT_RULES, NOW)?.switchTo?.id, 'a')
})

test('with no plan Fable left the rules are those of Fable off, and Fable is no reason to leave', () => {
  const rows = [fab('cur', null, {}, 50, 50), fab('a', 100, {}, 45, 50), fab('b', 100, {}, 10, 20)]
  // Not "cannot run Fable" (no failover), only the 5h/7d numbers and the score gap count.
  assert.equal(failover(rows, 'cur', DEFAULT_RULES, NOW), null)
  assert.equal(decide(rows.slice(0, 2), 'cur', DEFAULT_RULES, NOW).switchTo, null, 'a is no 30% better')
  assert.equal(decide(rows, 'cur', DEFAULT_RULES, NOW).switchTo?.id, 'b', 'b is 4.5/h against 1/h')
  for (const id of ['cur', 'a', 'b']) {
    assert.equal(decide(rows, id, DEFAULT_RULES, NOW).switchTo?.id ?? id, decide(rows, id, NO_FABLE, NOW).switchTo?.id ?? id, `as with Fable off, from ${id}`)
  }
  assert.deepEqual(
    rank(rows, activeRules(rows, 'cur', DEFAULT_RULES), NOW).map((r) => [r.id, r.skip, r.score.toFixed(2)]),
    rank(rows, NO_FABLE, NOW).map((r) => [r.id, r.skip, r.score.toFixed(2)])
  )
  // The current account over 5h 80% but under 95% stays, as always.
  assert.equal(decide([fab('cur', 100, { fiveHour: 88 }, 50, 50), fab('a', 100, {}, 45, 50)], 'cur', DEFAULT_RULES, NOW).switchTo, null)
})

test('every plan out of Fable and some accounts with usage credits on: picked by 5h/7d, never for the credits', () => {
  const rows = [
    fab('ext5', null, { fiveHour: 96 }, 15),
    fab('platform', 100, { credits: paying(20) }, 70, 50), // credits on, 7d 0.6/h
    fab('research', 100, { credits: paying(35.2) }, 90, 50), // credits on, 7d 0.2/h
    fab('ext1', 100, {}, 20, 50) // no credits, 7d 1.6/h: the best
  ]
  assert.equal(fableOutlook(rows, 'ext5', DEFAULT_RULES), 'out')
  assert.equal(failover(rows, 'ext5', DEFAULT_RULES, NOW)?.switchTo?.id, 'ext1')
  // Sitting on a paying account is no reason to move either: only the score gap is.
  const onPlatform = [fab('platform', 100, { credits: paying(20) }, 40, 50), fab('ext1', 100, {}, 35, 50)]
  assert.equal(failover(onPlatform, 'platform', DEFAULT_RULES, NOW), null)
  assert.equal(decide(onPlatform, 'platform', DEFAULT_RULES, NOW).switchTo, null)
})

test('once an account gets Fable back, the Fable rules return, without switching back and forth', () => {
  const cur = fab('cur', null, {}, 50, 50)
  const later = fab('later', 100, {}, 60, 50) // its Fable resets in 50h
  // The best by 7d, but out of Fable until later than "later".
  const fresh = fab('fresh', 100, { modelQuotas: [{ model: 'Fable', used: 100, resetsAt: NOW + 100 * H }] }, 10, 20)
  const before = [cur, later, fresh]
  assert.equal(fableOutlook(before, 'cur', DEFAULT_RULES), 'out')
  assert.deepEqual(fableComesBack(before, DEFAULT_RULES, NOW), { at: NOW + 50 * H, team: 'later' })
  assert.equal(fableOutReason(before, DEFAULT_RULES), 'used')
  // Its Fable reset: the next refresh is under the Fable rules again, so the account without Fable is left.
  const reset = { ...later, modelQuotas: [{ model: 'Fable', used: 0, resetsAt: NOW + 168 * H }] }
  const after = [cur, reset, fresh]
  assert.equal(fableOutlook(after, 'cur', DEFAULT_RULES), 'ok')
  const out = failover(after, 'cur', DEFAULT_RULES, NOW)
  assert.equal(out?.reason, '不能用 Fable（套餐不含 Fable）')
  assert.equal(out?.switchTo?.id, 'later')
  // On it, nothing pulls it back, though "fresh" has the better 7d score.
  assert.equal(failover(after, 'later', DEFAULT_RULES, NOW), null)
  assert.equal(decide(after, 'later', DEFAULT_RULES, NOW).switchTo, null)
  // Its 5h over the candidate limit: it still runs Fable, so it keeps the Fable sessions...
  const busy = [cur, { ...reset, fiveHour: 88 }, fresh]
  assert.equal(fableOutlook(busy, 'later', DEFAULT_RULES), 'ok')
  assert.equal(decide(busy, 'later', DEFAULT_RULES, NOW).switchTo, null)
  assert.equal(decide(busy, 'later', DEFAULT_RULES, NOW).reason, '没有别的账号能跑 Fable，留在当前账号')
  // ...up to its leave threshold; then 5h/7d alone pick the next one.
  const spent = [cur, { ...reset, fiveHour: 95 }, fresh]
  assert.equal(fableOutlook(spent, 'later', DEFAULT_RULES), 'out')
  assert.equal(failover(spent, 'later', DEFAULT_RULES, NOW)?.switchTo?.id, 'fresh')
})

test('says why no account can run Fable and which comes back first', () => {
  const now = NOW
  // Fable left, but over the 5h candidate limit: back when its 5h resets (in 1h).
  const busy = [fab('a', 30, { fiveHour: 85 }), fab('b', 100)]
  assert.equal(fableOutlook(busy, 'b', DEFAULT_RULES), 'out')
  assert.equal(fableOutReason(busy, DEFAULT_RULES), 'busy')
  assert.deepEqual(fableComesBack(busy, DEFAULT_RULES, now), { at: NOW + H, team: 'a' })
  // Fable and 5h both out: back when the later of the two resets.
  assert.deepEqual(fableComesBack([fab('a', 100, { fiveHour: 85 }, 40, 30)], DEFAULT_RULES, now), { at: NOW + 30 * H, team: 'a' })
  // No plan has Fable at all.
  assert.equal(fableOutReason([fab('a', null), fab('b', null)], DEFAULT_RULES), 'noPlan')
  assert.equal(fableComesBack([fab('a', null)], DEFAULT_RULES, now), null)
  // Unknown (no limits listed) counts as able, as before.
  assert.equal(fableOutlook([acct('old', 0, 10, 10), fab('b', 100)], 'b', DEFAULT_RULES), 'ok')
  assert.equal(fableOutlook([fab('b', 100)], 'b', NO_FABLE), 'off')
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

test('the rules name Fable and what happens once no plan has it left', () => {
  const lines = rulesLines(DEFAULT_RULES)
  assert.equal(lines.length, 4)
  assert.match(lines[0], /要用 Fable 时，还得有 Fable 周额度且 Fable < 95%/)
  assert.match(lines[1], /7d 用满或被锁定时立即切走；Fable 用满或套餐不含 Fable 时，只要还有别的账号能跑 Fable，也立即切走（5h 85%、Fable 95% 起每分钟检查）/)
  assert.match(lines[3], /所有账号 Fable 都用完时：没有账号能用套餐 Fable 了，就暂时按「要用 Fable」关掉时的规则走，只看 5h\/7d 换号/)
  assert.match(lines[3], /插件不会为了用它而换号/)
  assert.ok(!/退到开着用量额度/.test(lines.join('')))
  assert.equal(rulesLines(NO_FABLE).length, 3)
  assert.ok(!rulesLines(NO_FABLE).join('').includes('Fable'))
})

test('recognizes the Fable usage-credits stop', () => {
  assert.ok(looksLimited(['Fable 5.2 requires usage credits. Switch to another model to continue.']))
})
