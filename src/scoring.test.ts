import { assert, test } from 'orca/testing'
import {
  compactTooltip,
  DEFAULT_RULES,
  decide,
  effectiveRules,
  exhaustedReason,
  failover,
  looksLimited,
  nextPoll,
  pickBest,
  promptState,
  score,
  signInLeft,
  signInsExpiringSoon,
  type AccountUsage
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

test('never treats a Claude dialog as a ready prompt', () => {
  const managed = [
    ' Managed settings require approval',
    ' ❯ 1. Yes, I trust these settings',
    '   2. No, exit Claude Code',
    ' Enter to confirm · Esc to exit'
  ]
  assert.equal(promptState(managed), 'dialog')
  assert.equal(promptState([...managed, '> ', '  ? for shortcuts']), 'ready')
  assert.equal(promptState(['Resuming…']), 'starting')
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
