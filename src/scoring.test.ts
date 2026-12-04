import { assert, test } from 'orca/testing'
import {
  activeRules,
  activeStage,
  comesBack,
  compactTooltip,
  DEFAULT_RULES,
  decide,
  effectiveRules,
  exhaustedReason,
  fableOutReason,
  fableQuota,
  fableState,
  failover,
  isFable,
  limitNotice,
  looksLimited,
  MODES,
  modeOf,
  nextPoll,
  pickBest,
  rank,
  rulesLines,
  score,
  signInLeft,
  signInsExpiringSoon,
  storedMode,
  withStage,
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

test('only a switch by the score gap can wait; one the current account needs is urgent', () => {
  const current = acct('cur', 0, 50, 50)
  const much = acct('much', 0, 40, 20)
  const gap = decide([current, much], 'cur', DEFAULT_RULES, NOW)
  assert.equal(gap.switchTo?.id, 'much')
  assert.equal(gap.urgent, false, 'the current account still has quota: this can wait')
  const locked = decide([{ ...current, locked: 'org_disabled' }, much], 'cur', DEFAULT_RULES, NOW)
  assert.equal(locked.urgent, true)
  assert.equal(decide([current, much], 'gone', DEFAULT_RULES, NOW).urgent, true, 'the default is not a managed account')
  assert.equal(decide([current, acct('slightly', 0, 45, 50)], 'cur', DEFAULT_RULES, NOW).urgent, false, 'no switch')
})

test('recognizes Claude Code limit messages', () => {
  assert.ok(looksLimited(['', "  ⎿  You've hit your limit · resets 5pm (Asia/Shanghai)"]))
  assert.ok(looksLimited(['Claude usage limit reached. Your limit will reset at 5pm']))
  // What Claude Code prints now (a worker's real stop, Dec 2026).
  assert.ok(looksLimited(["  ⎿  You've hit your 5-hour limit · resets 6:30pm (Asia/Shanghai)"]))
  assert.ok(looksLimited(["  ⎿  You've hit your weekly limit · resets Dec 8, 9am"]))
  assert.ok(!looksLimited(['  ⎿  API Error: Connection error.', 'hit your target']))
  assert.ok(!looksLimited(['> 继续', 'all good']))
})

test('the limit notice says the next message usually moves, and how to move a chat that does not', () => {
  const out = { team: 'Claude Team a', fiveHour: 100 }
  const moved = limitNotice({ title: 'Refactor', out, moved: 'Claude Team b', freest: null })
  assert.equal(
    moved,
    '「Refactor」停下了，Team a 的 5 小时额度已用 100%。默认号已换到 Team b，一般下一条消息就会用它；如果再发消息还是显示「已达上限」，就在聊天底部那一栏点 ⇆「切换账号」，选 Team b；终端会话要重新启动 Claude。'
  )
  assert.match(
    limitNotice({ title: 'Refactor', out, moved: null, freest: 'Team c' }),
    /现在最空闲的是 Team c：在面板里把它设为默认，一般下一条消息就会用它；如果再发消息还是显示「已达上限」，就在聊天底部那一栏点 ⇆「切换账号」，选 Team c；/
  )
  assert.equal(limitNotice({ title: 'Refactor', out, moved: null, freest: null }), '「Refactor」停下了，Team a 的 5 小时额度已用 100%。其余账号也都超过了候选上限。')
  assert.match(limitNotice({ title: 'T', out: null, moved: 'Team b', freest: null }), /^「T」停下了，终端里出现了额度上限提示。默认号已换到 Team b/)
  // A worker with its task open keeps its process, so no ⇆: hand it off or wait for the reset.
  const worker = limitNotice({ title: 'Refactor', out, moved: 'Team b', freest: null, worker: true })
  assert.equal(
    worker,
    '「Refactor」停下了，Team a 的 5 小时额度已用 100%。默认号已换到 Team b，但正在执行任务的 worker 不会跟着换号：在聊天底部「已达上限」那一栏点「交接给智能体」，或等额度重置后再继续。'
  )
  assert.ok(!worker.includes('切换账号'))
  // With "Continue stuck sessions" on, the plugin moves the worker itself once the default moved.
  assert.equal(
    limitNotice({ title: 'Refactor', out, moved: 'Team b', freest: null, worker: true, continueOn: true }),
    '「Refactor」停下了，Team a 的 5 小时额度已用 100%。默认号已换到 Team b。「停在上限的会话换到新默认号接着跑」已开启：它的回合停下后，插件会把它换到 Team b 接着跑，接不上会另发通知。'
  )
  assert.equal(limitNotice({ title: 'Refactor', out, moved: null, freest: 'Team b', worker: true, continueOn: true }).includes('交接给智能体'), true, 'the default did not move: nothing to move it to')
  setLang('en')
  try {
    assert.equal(
      limitNotice({ title: 'Refactor', out, moved: 'Team b', freest: null }),
      '"Refactor" stopped: Team a has used 100% of its 5h quota. The default is now Team b; the next message usually uses it. If the chat still says "limit hit", click ⇆ Switch account in that bar at its bottom and pick Team b. In a terminal, restart Claude.'
    )
    assert.match(limitNotice({ title: 'T', out, moved: null, freest: 'Team c' }), /The freest account is Team c: set it as the default in the panel/)
    assert.match(limitNotice({ title: 'T', out, moved: 'Team b', freest: null, worker: true }), /a worker running a task stays on its account: use Hand off to agent/)
  } finally {
    setLang('zh')
  }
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
const paying = (used: number, limit: number | null = 200): Credits => ({ enabled: true, usable: limit === null || used < limit, used, limit, currency: 'USD' })
const atLimit: Credits = { enabled: true, usable: false, used: 200, limit: 200, currency: 'USD' }
/** Mode 1 is the default; mode 2 keeps Fable by paying before Opus; mode 3 never counts Fable. */
const MODE1 = DEFAULT_RULES
const MODE2 = { ...DEFAULT_RULES, mode: 'fable-paid-opus' as const }
const MODE3 = { ...DEFAULT_RULES, mode: 'opus-paid' as const }

test('three modes, each an order of stages; 1.3.8 "Sessions use Fable" off becomes Opus first', () => {
  assert.deepEqual(MODES['fable-opus-paid'], ['fable', 'opus', 'paid'])
  assert.deepEqual(MODES['fable-paid-opus'], ['fable', 'paid', 'opus'])
  assert.deepEqual(MODES['opus-paid'], ['opus', 'paid'])
  assert.equal(modeOf(DEFAULT_RULES), 'fable-opus-paid')
  // What the worker reads from its storage: the mode, else the old needFable.
  assert.equal(storedMode(undefined, undefined), 'fable-opus-paid', 'never set: mode 1')
  assert.equal(storedMode(undefined, true), 'fable-opus-paid', 'Fable on: mode 1')
  assert.equal(storedMode(undefined, false), 'opus-paid', 'Fable off: mode 3')
  assert.equal(storedMode('fable-paid-opus', false), 'fable-paid-opus', 'a chosen mode wins')
  assert.equal(storedMode('nonsense', false), 'opus-paid')
  assert.equal(storedMode('nonsense', undefined), 'fable-opus-paid')
  // Rules from an older snapshot still carry needFable.
  assert.equal(modeOf({ ...DEFAULT_RULES, needFable: false }), 'opus-paid')
  assert.equal(modeOf({ ...DEFAULT_RULES, needFable: true }), 'fable-opus-paid')
})

test('Fable is told by its model name, and in the Fable stage a plan without it is not a candidate', () => {
  assert.ok(isFable('Fable') && isFable('Fable 5.2') && isFable('fable'))
  assert.ok(!isFable('Opus') && !isFable('Fableish'))
  const without = fab('without', null, {}, 10, 5) // the best 7d score by far
  const with57 = fab('with', 57)
  assert.equal(fableQuota(without), null)
  assert.equal(fableQuota({}), undefined, 'no limits listed: unknown')
  assert.equal(fableState(without), 'none')
  assert.equal(fableState({ ...without, credits: paying(10) } as AccountUsage), 'none', 'usage credits do not count')
  assert.equal(fableState(with57), 'plan')
  for (const rules of [MODE1, MODE2]) {
    assert.equal(activeStage([without, with57], 'with', rules), 'fable')
    assert.equal(pickBest([without, with57], rules, NOW)?.id, 'with')
    assert.equal(rank([without, with57], rules, NOW).find((r) => r.id === 'without')?.skip, '不能用 Fable')
  }
  // Mode 3 never counts Fable: the plan without it is the best.
  assert.equal(activeStage([without, with57], 'with', MODE3), 'opus')
  assert.equal(pickBest([without, with57], MODE3, NOW)?.id, 'without')
})

test('the Fable stage scores the smaller of the 7d and the Fable rate; Opus scores 7d alone', () => {
  const tight = fab('tight', 90, {}, 10, 40) // 7d 90/40h = 2.25, Fable 10/40h = 0.25
  assert.equal(score(tight, NOW, MODE1).toFixed(2), '0.25')
  assert.equal(score(tight, NOW, withStage(MODE1, 'opus')).toFixed(2), '2.25')
  assert.equal(score(tight, NOW, MODE3).toFixed(2), '2.25')
  const loose = fab('loose', 0, {}, 80, 40) // 7d 20/40h = 0.5, Fable 100/40h = 2.5
  assert.equal(score(loose, NOW, MODE1).toFixed(2), '0.50')
  assert.equal(score(fab('none', null), NOW, MODE1), 0)
  // Unknown (the endpoint listed no limits): the 7d score alone, as before.
  assert.equal(score(acct('old', 0, 60, 10), NOW, MODE1), 4)
})

test('Extended 5 (no Fable in its plan) is left at once in modes 1 and 2, kept in mode 3', () => {
  const rows = [fab('ext5', null, {}, 15, 60), fab('research', 88, {}, 50, 44), fab('ext2', 57, {}, 49, 41)]
  for (const rules of [MODE1, MODE2]) {
    const out = failover(rows, 'ext5', rules, NOW)
    assert.equal(out?.reason, '不能用 Fable（套餐不含 Fable）')
    assert.equal(out?.switchTo?.id, 'ext2')
    assert.equal(decide(rows, 'ext5', rules, NOW).switchTo?.id, 'ext2', 'even with failover off')
    assert.equal(decide(rows, 'ext5', rules, NOW).urgent, true, 'no Fable in the Fable stage cannot wait')
  }
  assert.equal(failover(rows, 'ext5', MODE3, NOW), null, 'mode 3: nothing to leave for')
  assert.equal(decide(rows, 'ext5', MODE3, NOW).switchTo, null)
})

test('the Fable quota uses the 7d candidate limit and leave threshold', () => {
  const over = fab('cur', 96)
  assert.equal(exhaustedReason(over), null, '96%: over the candidate limit (95), under the leave threshold (100)')
  assert.equal(pickBest([over], DEFAULT_RULES, NOW), null)
  // Its Fable score is tiny (4% left), so a fresher account clears the switch gap.
  assert.equal(decide([over, fab('b', 50, {}, 45)], 'cur', DEFAULT_RULES, NOW).switchTo?.id, 'b')
  assert.equal(decide([over, fab('b', 97)], 'cur', DEFAULT_RULES, NOW).switchTo, null, 'nobody to go to: it stays')
  assert.equal(decide([over, fab('b', 97)], 'cur', DEFAULT_RULES, NOW).reason, '没有别的账号能跑 Fable，留在当前账号')
  assert.equal(exhaustedReason(fab('cur', 100)), 'Fable 已用满')
  assert.equal(exhaustedReason(fab('cur', 97), { ...DEFAULT_RULES, leaveSevenDay: 97 }), 'Fable 已用 97%（切走阈值 97%）')
  assert.equal(failover([fab('cur', 100), fab('b', 30)], 'cur', DEFAULT_RULES, NOW)?.switchTo?.id, 'b')
})

test('usage credits never make an account a Fable candidate', () => {
  const platform = fab('platform', 100, { credits: paying(120.5) })
  const research = fab('research', 100, { credits: paying(35.2) })
  const free = fab('free', 40)
  assert.equal(activeStage([platform, research, free], 'platform', MODE1), 'fable')
  assert.equal(pickBest([platform, research, free], MODE1, NOW)?.id, 'free')
  const paysOnly = fab('paysOnly', null, { credits: paying(10) })
  assert.equal(rank([paysOnly, free], MODE1, NOW).find((r) => r.id === 'paysOnly')?.skip, '不能用 Fable')
  assert.equal(failover([paysOnly, free], 'paysOnly', MODE1, NOW)?.switchTo?.id, 'free')
})

test('mode 1: no Fable anywhere and no usage credits, 5h at 95% still moves by 5h/7d (the 1.3.8 hole)', () => {
  // 1.3.8 skipped every account, so failover found nobody and the session stayed stuck.
  const rows = [
    fab('cur', null, { fiveHour: 95 }, 30, 60),
    fab('a', 100, {}, 60, 150), // 0.27/h
    fab('b', 100, {}, 40, 20), // 3/h: the best by 7d
    fab('c', 100, { fiveHour: 85 }, 0, 10) // over the 5h candidate limit
  ]
  assert.equal(activeStage(rows, 'cur', MODE1), 'opus')
  assert.equal(activeRules(rows, 'cur', MODE1).stage, 'opus')
  const out = failover(rows, 'cur', MODE1, NOW)
  assert.equal(out?.reason, '5h 已用 95%（切走阈值 95%）')
  assert.equal(out?.switchTo?.id, 'b')
  // 7d used up moves too.
  assert.equal(failover([fab('cur', 100, {}, 100), fab('a', 100)], 'cur', MODE1, NOW)?.switchTo?.id, 'a')
})

test('mode 1 in the Opus stage: the rules of Opus first, and Fable is no reason to leave', () => {
  const rows = [fab('cur', null, {}, 50, 50), fab('a', 100, {}, 45, 50), fab('b', 100, {}, 10, 20)]
  assert.equal(failover(rows, 'cur', MODE1, NOW), null)
  assert.equal(decide(rows.slice(0, 2), 'cur', MODE1, NOW).switchTo, null, 'a is no 30% better')
  assert.equal(decide(rows, 'cur', MODE1, NOW).switchTo?.id, 'b', 'b is 4.5/h against 1/h')
  for (const id of ['cur', 'a', 'b']) {
    assert.equal(decide(rows, id, MODE1, NOW).switchTo?.id ?? id, decide(rows, id, MODE3, NOW).switchTo?.id ?? id, `as in mode 3, from ${id}`)
  }
  assert.deepEqual(
    rank(rows, activeRules(rows, 'cur', MODE1), NOW).map((r) => [r.id, r.skip, r.score.toFixed(2)]),
    rank(rows, MODE3, NOW).map((r) => [r.id, r.skip, r.score.toFixed(2)])
  )
  // Over 5h 80% but under 95%: stays, as always.
  assert.equal(decide([fab('cur', 100, { fiveHour: 88 }, 50, 50), fab('a', 100, {}, 45, 50)], 'cur', MODE1, NOW).switchTo, null)
  // Accounts with usage credits on are no reason to move while 5h/7d quota is left.
  const credits = [fab('platform', 100, { credits: paying(20) }, 70, 50), fab('ext1', 100, {}, 20, 50)]
  assert.equal(failover([fab('ext5', null, { fiveHour: 96 }, 15), ...credits], 'ext5', MODE1, NOW)?.switchTo?.id, 'ext1')
  assert.equal(decide([fab('platform', 100, { credits: paying(20) }, 40, 50), fab('ext1', 100, {}, 35, 50)], 'platform', MODE1, NOW).switchTo, null)
})

test('mode 1 pays with usage credits only once 5h/7d are used up too, the most money left first', () => {
  const rows = [
    fab('cur', 100, { fiveHour: 96 }, 50), // no credits
    fab('x', 100, { fiveHour: 90 }, 50), // over the 5h candidate limit
    fab('y', null, { credits: paying(150) }, 100), // $50 left
    fab('z', 100, { credits: paying(10) }, 97) // $190 left
  ]
  assert.equal(activeStage(rows, 'cur', MODE1), 'paid')
  const out = failover(rows, 'cur', MODE1, NOW)
  assert.equal(out?.reason, '5h 已用 96%（切走阈值 95%）')
  assert.equal(out?.switchTo?.id, 'z')
  assert.deepEqual(rank(rows, withStage(MODE1, 'paid'), NOW).filter((r) => !r.skip).map((r) => r.id), ['z', 'y'])
  // On z, its 7d at 97% still runs on plan quota (under the 100% leave threshold): the Opus stage.
  assert.equal(activeStage(rows, 'z', MODE1), 'opus')
  // One more account with 5h/7d left: it, not the money.
  const withQuota = [...rows, fab('w', 100, {}, 90, 160)]
  assert.equal(activeStage(withQuota, 'cur', MODE1), 'opus')
  assert.equal(failover(withQuota, 'cur', MODE1, NOW)?.switchTo?.id, 'w')
})

test('paying: no switching between paying accounts; leave when the credits stop; back to plan quota at once', () => {
  const spent = (row: AccountUsage) => ({ ...row, fiveHour: 100 })
  const a = spent(fab('a', 100, { credits: paying(150) }))
  const b = spent(fab('b', 100, { credits: paying(10) }))
  const unlimited = spent(fab('u', 100, { credits: paying(500, null) }))
  const off = spent(fab('off', 100))
  const blocked = spent(fab('blocked', 100, { credits: atLimit }))
  const unknown = spent({ ...fab('unknown', 100), credits: undefined })
  const rows = [a, b, unlimited, off, blocked, unknown]
  const paid = withStage(MODE1, 'paid')
  assert.deepEqual(rank(rows, paid, NOW).map((r) => [r.id, r.skip]), [
    ['u', null],
    ['b', null],
    ['a', null],
    ['off', '没开用量额度'],
    ['blocked', '用量额度已到上限或不能付费'],
    ['unknown', '用量额度未知']
  ])
  assert.equal(activeStage(rows, 'a', MODE1), 'paid')
  // On a paying account: it stays, even with more money left elsewhere.
  assert.equal(failover(rows, 'a', MODE1, NOW), null)
  assert.equal(decide(rows, 'a', MODE1, NOW).switchTo, null)
  assert.equal(decide(rows, 'a', MODE1, NOW).reason, '当前账号在用用量额度付费，不在付费账号之间来回换')
  // Its credits hit the monthly limit: leave at once for the most money left.
  const capped = [{ ...a, credits: atLimit }, b, unlimited]
  assert.equal(failover(capped, 'a', MODE1, NOW)?.reason, '用量额度已到上限或不能付费')
  assert.equal(failover(capped, 'a', MODE1, NOW)?.switchTo?.id, 'u')
  assert.equal(decide(capped, 'a', MODE1, NOW).urgent, true, 'usage credits that cannot pay cannot wait, even with failover off')
  // An account's 5h resets: plan quota again, so move at once, though its score is tiny.
  const back = [a, b, fab('o', 100, {}, 90, 160)] // 10% over 160h: a tiny score
  assert.equal(activeStage(back, 'a', MODE1), 'opus')
  const out = failover(back, 'a', MODE1, NOW)
  assert.equal(out?.reason, '5h 已用 100%（切走阈值 95%）')
  assert.equal(out?.switchTo?.id, 'o')
  // No stage has an account: nothing switches.
  const none = [off, blocked, spent(fab('cur', 100))]
  assert.equal(activeStage(none, 'cur', MODE1), null)
  assert.equal(failover(none, 'cur', MODE1, NOW)?.switchTo, null)
  assert.equal(decide(none, 'cur', MODE1, NOW).reason, '没有可选的账号')
})

test('mode 2: no plan Fable goes to usage credits before Opus; with credits out too, by 5h/7d', () => {
  const cur = fab('cur', 100, {}, 40) // Fable used up, 5h/7d fine
  const p = fab('p', null, { credits: paying(50) }, 60)
  const q = fab('q', 100, {}, 10, 20) // the best by 7d
  assert.equal(activeStage([cur, p, q], 'cur', MODE2), 'paid')
  const out = failover([cur, p, q], 'cur', MODE2, NOW)
  assert.equal(out?.reason, 'Fable 已用满')
  assert.equal(out?.switchTo?.id, 'p')
  // The same accounts in mode 1 stay on plan quota (Opus stage) and pick by score.
  assert.equal(activeStage([cur, p, q], 'cur', MODE1), 'opus')
  assert.equal(failover([cur, p, q], 'cur', MODE1, NOW), null)
  assert.equal(decide([cur, p, q], 'cur', MODE1, NOW).switchTo?.id, 'q')
  // Credits at their limit as well: Opus, moved by the normal score gap.
  const capped = { ...p, credits: atLimit }
  assert.equal(activeStage([cur, capped, q], 'p', MODE2), 'opus')
  assert.equal(failover([cur, capped, q], 'p', MODE2, NOW), null)
  assert.equal(decide([cur, capped, q], 'p', MODE2, NOW).switchTo?.id, 'q')
  // A new month: credits can pay again, so mode 2 goes back to paying at once.
  const renewed = { ...p, credits: paying(0) }
  assert.equal(activeStage([cur, renewed, q], 'q', MODE2), 'paid')
  assert.equal(failover([cur, renewed, q], 'q', MODE2, NOW)?.switchTo?.id, 'p')
  // An account gets Fable back: the Fable stage again, from the paying account at once.
  const fresh = fab('f', 0, {}, 30)
  assert.equal(activeStage([cur, p, q, fresh], 'p', MODE2), 'fable')
  assert.equal(failover([cur, p, q, fresh], 'p', MODE2, NOW)?.switchTo?.id, 'f')
})

test('mode 3 ignores Fable and pays with usage credits once 5h/7d are used up', () => {
  const rows = [
    fab('cur', 30, { fiveHour: 96 }, 40),
    fab('a', 30, { fiveHour: 90 }),
    fab('p', null, { fiveHour: 100, credits: paying(5) }, 99)
  ]
  assert.equal(activeStage(rows, 'cur', MODE3), 'paid')
  const out = failover(rows, 'cur', MODE3, NOW)
  assert.equal(out?.reason, '5h 已用 96%（切走阈值 95%）')
  assert.equal(out?.switchTo?.id, 'p')
  // a's 5h resets: back to plan quota at once.
  const back = [rows[0], { ...rows[1], fiveHour: 0 }, rows[2]]
  assert.equal(activeStage(back, 'p', MODE3), 'opus')
  assert.equal(failover(back, 'p', MODE3, NOW)?.switchTo?.id, 'a')
  // Fable used up or missing changes nothing.
  assert.equal(failover([fab('x', 100), fab('y', null)], 'x', MODE3, NOW), null)
  assert.equal(exhaustedReason(fab('x', 100), MODE3), null)
})

test('mode 1: once an account gets Fable back, the next refresh returns to the Fable stage, without ping-pong', () => {
  const cur = fab('cur', null, {}, 50, 50)
  const later = fab('later', 100, {}, 60, 50) // its Fable resets in 50h
  // The best by 7d, but out of Fable until later than "later".
  const fresh = fab('fresh', 100, { modelQuotas: [{ model: 'Fable', used: 100, resetsAt: NOW + 100 * H }] }, 10, 20)
  const before = [cur, later, fresh]
  assert.equal(activeStage(before, 'cur', MODE1), 'opus')
  assert.deepEqual(comesBack(before, MODE1, 'fable', NOW), { at: NOW + 50 * H, team: 'later' })
  assert.equal(fableOutReason(before, MODE1), 'used')
  // Its Fable reset: the current account cannot run Fable, so it is left at once.
  const reset = { ...later, modelQuotas: [{ model: 'Fable', used: 0, resetsAt: NOW + 168 * H }] }
  const after = [cur, reset, fresh]
  assert.equal(activeStage(after, 'cur', MODE1), 'fable')
  const out = failover(after, 'cur', MODE1, NOW)
  assert.equal(out?.reason, '不能用 Fable（套餐不含 Fable）')
  assert.equal(out?.switchTo?.id, 'later')
  // On it, nothing pulls it back, though "fresh" has the better 7d score.
  assert.equal(failover(after, 'later', MODE1, NOW), null)
  assert.equal(decide(after, 'later', MODE1, NOW).switchTo, null)
  // Its 5h over the candidate limit: it still runs Fable, so it keeps the Fable sessions...
  const busy = [cur, { ...reset, fiveHour: 88 }, fresh]
  assert.equal(activeStage(busy, 'later', MODE1), 'fable')
  assert.equal(decide(busy, 'later', MODE1, NOW).switchTo, null)
  assert.equal(decide(busy, 'later', MODE1, NOW).reason, '没有别的账号能跑 Fable，留在当前账号')
  // ...up to its leave threshold; then the Opus stage picks the next one by 5h/7d.
  const spent = [cur, { ...reset, fiveHour: 95 }, fresh]
  assert.equal(activeStage(spent, 'later', MODE1), 'opus')
  assert.equal(failover(spent, 'later', MODE1, NOW)?.switchTo?.id, 'fresh')
  // Back from Opus to Fable with a current account that can run Fable: the normal score gap.
  const able = [fab('cur', 40, {}, 60, 50), fab('b', 50, {}, 55, 50)]
  assert.equal(failover(able, 'cur', MODE1, NOW), null)
  assert.equal(decide(able, 'cur', MODE1, NOW).switchTo, null)
})

test('says why a stage has no account and which comes back first', () => {
  // Fable left, but over the 5h candidate limit: back when its 5h resets (in 1h).
  const busy = [fab('a', 30, { fiveHour: 85 }), fab('b', 100)]
  assert.equal(activeStage(busy, 'b', MODE1), 'opus')
  assert.equal(fableOutReason(busy, MODE1), 'busy')
  assert.deepEqual(comesBack(busy, MODE1, 'fable', NOW), { at: NOW + H, team: 'a' })
  // Fable and 5h both out: back when the later of the two resets.
  assert.deepEqual(comesBack([fab('a', 100, { fiveHour: 85 }, 40, 30)], MODE1, 'fable', NOW), { at: NOW + 30 * H, team: 'a' })
  // No plan has Fable at all.
  assert.equal(fableOutReason([fab('a', null), fab('b', null)], MODE1), 'noPlan')
  assert.equal(comesBack([fab('a', null)], MODE1, 'fable', NOW), null)
  // 5h/7d: back when the soonest one resets; usage credits renew on a day nobody tells us.
  assert.deepEqual(comesBack([fab('a', 0, { fiveHour: 100 }), fab('b', 0, {}, 99, 20)], MODE1, 'opus', NOW), { at: NOW + H, team: 'a' })
  assert.equal(comesBack([fab('a', 0, { credits: atLimit })], MODE1, 'paid', NOW), null)
  // Unknown (no limits listed) counts as able, as before.
  assert.equal(activeStage([acct('old', 0, 10, 10), fab('b', 100)], 'b', MODE1), 'fable')
})

test('polls every minute from 5 points below the Fable leave threshold, not while paying', () => {
  const base = 600_000
  assert.deepEqual(nextPoll(fab('c', 94), base, null), { delayMs: base, fast: false })
  assert.deepEqual(nextPoll(fab('c', 95), base, null), { delayMs: 60_000, fast: true })
  assert.deepEqual(nextPoll(fab('c', 95), base, null, MODE3), { delayMs: base, fast: false })
  assert.deepEqual(nextPoll(fab('c', 100), base, null), { delayMs: base, fast: false }, 'used up: failover, not polling')
  assert.deepEqual(nextPoll(fab('c', 50, { fiveHour: 99, credits: paying(5) }), base, null, withStage(MODE1, 'paid')), { delayMs: base, fast: false })
})

test('the status bar tooltip carries Fable for eight long names within 256 characters', () => {
  // Names as long as real ones (13–14 characters after "Claude " is dropped), every number at 100.
  const names = ['Studio Design', 'Studio Systems', 'Studio Survey', 'Claude Extended 5', 'Claude Extended 4', 'Claude Extended 3', 'Claude Extended 2', 'Claude Extended 1']
  const rows = names.map((team, i) => ({ ...fab(`id${i}`, i === 3 ? null : 100, { fiveHour: 100 }, 100), team }))
  const tooltip = compactTooltip(rows, 'id1', DEFAULT_RULES, NOW, '切走5h≥95% · 门槛30%\n更新 18:50 · 点击刷新')
  assert.ok(tooltip.length <= 256, `${tooltip.length}`)
  assert.match(tooltip, /^剩余 5h\/7d\/Fable %/)
  assert.match(tooltip, /●Studio Systems 0\/0\/0✕/)
  assert.match(tooltip, /·Extended 5 0\/0\/无✕/)
  assert.match(tooltip, /\n更新 18:50 · 点击刷新$/, 'the update line stays; the rules line gives way')
  // Longest names (16) with everything left (100) cannot fit: the footer goes first, then it is cut.
  const long = rows.map((r, i) => ({ ...r, team: `Sixteen chars ${i}x`, fiveHour: 0, sevenDay: 0, modelQuotas: r.modelQuotas?.map((q) => ({ ...q, used: 0 })) }))
  const longest = compactTooltip(long, 'id1', DEFAULT_RULES, NOW, '切走5h≥95% · 门槛30%\n更新 18:50 · 点击刷新')
  assert.ok(longest.length <= 256 && !longest.includes('更新'), longest)
  assert.ok(!compactTooltip(rows, 'id1', MODE3, NOW, '').includes('Fable'))
})

test('the rules name the mode, its stages, and that usage credits are real money', () => {
  const lines = rulesLines(MODE1)
  assert.equal(lines.length, 6)
  assert.match(lines[0], /换号模式「Fable 优先」：Fable → Opus → 用量付费。按顺序用第一个还有账号可用的阶段/)
  assert.match(lines[1], /Fable 阶段还得有 Fable 周额度且 Fable < 95%/)
  assert.match(lines[2], /从用量付费回到套餐额度也是立即换（5h 85%、Fable 95% 起每分钟检查）/)
  assert.match(lines[3], /高 30% 才换，而且要等本机所有 Claude 会话都空闲满 1 小时再换；付费账号之间不来回换/)
  assert.match(lines[4], /^为什么要等：每个 Claude team 是一个单独的组织。.*Claude can’t use thinking from another organization.*插件去不掉/)
  assert.match(lines[5], /用量额度是真钱：只有用量付费阶段才会为它选账号，本月剩得多的先用。在 Opus 阶段/)
  assert.match(rulesLines(MODE2)[0], /「坚持 Fable」：Fable → 用量付费 → Opus/)
  assert.match(rulesLines(MODE3)[0], /「Opus 为主」：Opus → 用量付费/)
  assert.ok(!rulesLines(MODE3).slice(1).join('').includes('Fable'))
})

test('recognizes the Fable usage-credits stop', () => {
  assert.ok(looksLimited(['Fable 5.2 requires usage credits. Switch to another model to continue.']))
})
