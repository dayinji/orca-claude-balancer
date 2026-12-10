import { assert, test } from 'orca/testing'
import {
  accountAt,
  decisionDetails,
  decisionText,
  decisionTone,
  DECISIONS_KEPT,
  isQuiet,
  MERGE_MS,
  QUIET_KEPT,
  scrub,
  storedDecisions,
  withDecision,
  type DecisionRecord
} from './decisions'
import { setLang } from './i18n'
import type { AccountUsage } from './scoring'

setLang('zh')

const MIN = 60_000
const T = new Date(2026, 11, 5, 14, 10).getTime()

function rec(over: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    at: T,
    sessionId: 's1',
    title: 'Port the parser',
    worker: true,
    trigger: 'stopped',
    account: { team: 'Team a', fiveHour: 100, sevenDay: 40 },
    defaultAccount: { team: 'Team b', fiveHour: 12, sevenDay: 30 },
    result: 'skipped',
    reason: 'same-account',
    detail: 'Team a is still the default',
    ...over
  }
}

test('the same decision about the same session within half an hour is one line, counted, with the newer numbers', () => {
  let list = withDecision([], rec())
  list = withDecision(list, rec({ sessionId: 's2', title: 'Other' }))
  list = withDecision(list, rec({ at: T + 5 * MIN, worker: null, account: { team: 'Team a', fiveHour: 100, sevenDay: 41 } }))
  assert.equal(list.length, 2)
  const merged = list[1]
  assert.equal(merged.sessionId, 's1', 'moved to the end')
  assert.equal(merged.times, 2)
  assert.equal(merged.since, T)
  assert.equal(merged.at, T + 5 * MIN)
  assert.equal(merged.account?.sevenDay, 41)
  assert.equal(merged.worker, true, 'an unknown kind keeps the one known before')
  // Past the window, or another reason: a line of its own.
  list = withDecision(list, rec({ at: T + 5 * MIN + MERGE_MS }))
  list = withDecision(list, rec({ at: T + 6 * MIN + MERGE_MS, reason: 'default-full' }))
  assert.equal(list.length, 4)
})

test('a move or a failed try is never folded into another line', () => {
  let list = withDecision([], rec({ result: 'moved', reason: undefined }))
  list = withDecision(list, rec({ at: T + MIN, result: 'moved', reason: undefined }))
  list = withDecision(list, rec({ at: T + 2 * MIN, result: 'failed', reason: 'send' }))
  list = withDecision(list, rec({ at: T + 3 * MIN, result: 'failed', reason: 'send' }))
  list = withDecision(list, rec({ at: T + 4 * MIN, result: 'resumed', reason: undefined }))
  list = withDecision(list, rec({ at: T + 5 * MIN, result: 'resumed', reason: undefined }))
  assert.equal(list.length, 6)
})

test('fifty are kept, and ordinary errors never take more than twenty of them', () => {
  let list: DecisionRecord[] = []
  list = withDecision(list, rec({ sessionId: 'limit', result: 'notice', reason: undefined }))
  for (let i = 0; i < 40; i++) list = withDecision(list, rec({ at: T + i, sessionId: `q${i}`, result: 'unchecked', reason: undefined }))
  assert.equal(list.filter(isQuiet).length, QUIET_KEPT)
  assert.equal(list[0].sessionId, 'limit', 'the stop at the limit is still there')
  assert.equal(list.at(-1)?.sessionId, 'q39')
  for (let i = 0; i < 60; i++) list = withDecision(list, rec({ at: T + 100 + i, sessionId: `w${i}` }))
  assert.equal(list.length, DECISIONS_KEPT)
  assert.equal(list.at(-1)?.sessionId, 'w59')
  assert.ok(isQuiet(rec({ result: 'not-limit', reason: undefined })))
  assert.ok(isQuiet(rec({ reason: 'has-room' })))
  assert.ok(!isQuiet(rec()))
})

test('what is stored is kept only when it looks like a decision', () => {
  const good = rec()
  const list = storedDecisions([good, { ...good, result: 'exploded' }, { ...good, account: { team: 1 } }, null, 'x', { ...good, trigger: 'later' }])
  assert.deepEqual(list, [good])
  assert.deepEqual(storedDecisions([rec({ result: 'resumed', reason: undefined })]).length, 1, 'a “Continue” after the process was gone (1.3.21)')
  assert.deepEqual(storedDecisions({ not: 'a list' }), [])
  assert.equal(storedDecisions(Array.from({ length: 70 }, (_, i) => rec({ at: i }))).length, DECISIONS_KEPT)
})

test('notes never name a person: home folders become ~, and long ones are cut', () => {
  assert.equal(scrub('Orca started it again on /Users/someone/Library/Application Support/orca/x'), 'Orca started it again on ~/Library/Application Support/orca/x')
  assert.equal(scrub('cwd /home/dev/project\nfailed'), 'cwd ~/project failed')
  assert.equal(scrub('x'.repeat(400)).length, 300)
})

test('an account is kept by its name and what it used; Fable only for a Fable session', () => {
  const row: AccountUsage = {
    id: 'a',
    team: 'Claude Team a',
    fiveHour: 100,
    fiveHourResetsAt: null,
    sevenDay: 40,
    sevenDayResetsAt: null,
    modelQuotas: [{ model: 'Fable', used: 70, resetsAt: null }]
  }
  assert.deepEqual(accountAt(row, 'claude-opus-5-5'), { team: 'Claude Team a', fiveHour: 100, sevenDay: 40 })
  assert.deepEqual(accountAt(row, 'claude-fable-5-2'), { team: 'Claude Team a', fiveHour: 100, sevenDay: 40, fable: 70 })
  assert.equal(accountAt(null), null)
})

test('each decision reads as one plain sentence, in Chinese and English', () => {
  assert.equal(decisionText(rec({ result: 'moved', reason: undefined })), '已换到 Team b，替你发了「继续」')
  assert.equal(decisionText(rec({ result: 'failed', reason: 'send' })), '进程已结束，但「继续」没发出去')
  assert.equal(decisionText(rec({ notice: 'sent' })), '先等着：Team a 还是默认号；已发通知提醒你')
  assert.equal(decisionText(rec({ reason: 'has-room', account: { team: 'Team b', fiveHour: 10, sevenDay: 30 } })), '没动：Team b 还有额度，不是撞上限')
  assert.equal(decisionText(rec({ result: 'unchecked', reason: undefined, account: null })), '没细查：没有哪个号用满或快满')
  assert.equal(decisionText(rec({ result: 'not-limit', reason: undefined })), '报错结束，不是额度上限')
  assert.equal(decisionText(rec({ result: 'notice', reason: undefined })), '停在了 Team a 的上限；已发通知提醒你')
  assert.equal(decisionText(rec({ result: 'notice', reason: undefined, account: null })), '撞上了额度上限；已发通知提醒你')
  // 1.3.25: one notification per limit, and none when the person need not act.
  assert.equal(decisionText(rec({ result: 'notice', reason: undefined, notice: 'merged' })), '停在了 Team a 的上限；算在这个上限的那一条通知里，没再单独提醒')
  assert.equal(decisionText(rec({ result: 'notice', reason: undefined, notice: 'none' })), '停在了 Team a 的上限；不用你处理，没发通知')
  assert.equal(decisionText(rec({ reason: 'background' })), '先等着：它还有后台的东西在跑，每 30 秒看一次')
  const none = decisionDetails(rec({ reason: 'default-full', notice: 'none', noticeWhy: 'Team a is out of 5h quota' }), () => '10:00')
  assert.ok(none.some((r) => r.label === '提醒' && r.value === '没发，不用你处理（Team a is out of 5h quota）'))
  const merged = decisionDetails(rec({ result: 'notice', reason: undefined, notice: 'merged' }), () => '10:00')
  assert.ok(merged.some((r) => r.label === '提醒' && r.value === '没单独发：这个上限已经提醒过一次'))
  assert.equal(decisionText(rec({ result: 'working-full', reason: undefined, trigger: 'working' })), '还显示在工作，但 Team a 已用满；可能在等额度重置')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'gone' })), '不再等它：会话已经不在了')
  assert.equal(decisionText(rec({ result: 'resumed', reason: undefined })), '进程没了，替它发了「继续」，已在 Team b 接着跑')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'closed' })), '没发「继续」：进程没了，Orca 也不再列出它（关掉、归档或被停掉了）')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'task-closed' })), '没发「继续」：进程没了，它的派发任务也已经结束')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'busy' })), '没发「继续」：进程没了，Orca 显示它在工作或在等人')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'restarted' })), '没发「继续」：已经有新的进程在跑它')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'cancelled' })), '没发「继续」：等的时候它的一轮被停掉了')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'tried' })), '没发「继续」：已经替它补发过一次')
  assert.equal(decisionText(rec({ result: 'dropped', reason: 'unsure' })), '没发「继续」：拿不准它的状态，见记录')
  setLang('en')
  try {
    assert.equal(decisionText(rec({ result: 'moved', reason: undefined })), 'Moved to Team b and sent “Continue”')
    assert.equal(decisionText(rec({ reason: 'default-full', notice: 'sent' })), 'Waits: the default Team b has no room either; you got a notification')
    assert.equal(decisionText(rec({ result: 'unchecked', reason: undefined })), 'Not looked into: no account is used up or near it')
    assert.equal(decisionText(rec({ result: 'working-full', reason: undefined })), 'Still working while Team a is used up; it may be waiting for the reset')
    assert.equal(decisionText(rec({ result: 'resumed', reason: undefined })), 'Its process was gone; sent “Continue” and it went on, on Team b')
    assert.equal(decisionText(rec({ result: 'dropped', reason: 'closed' })), 'No “Continue”: its process is gone and Orca no longer lists it (closed, archived or stopped)')
  } finally {
    setLang('zh')
  }
})

test('marks: blue for a move, amber for a failure or a used-up account at work, a ring for waiting', () => {
  assert.equal(decisionTone(rec({ result: 'moved' })), 'moved')
  assert.equal(decisionTone(rec({ result: 'failed', reason: 'exit' })), 'warn')
  assert.equal(decisionTone(rec({ result: 'working-full' })), 'warn')
  assert.equal(decisionTone(rec()), 'wait')
  assert.equal(decisionTone(rec({ result: 'notice' })), 'wait')
  assert.equal(decisionTone(rec({ result: 'unchecked' })), 'quiet')
  assert.equal(decisionTone(rec({ result: 'resumed' })), 'moved')
  assert.equal(decisionTone(rec({ result: 'dropped', reason: 'unsure' })), 'warn')
  assert.equal(decisionTone(rec({ result: 'dropped', reason: 'closed' })), 'quiet')
})

test('opened, a decision shows why it was looked at, the two accounts with what they had left, repeats and the note', () => {
  const rows = decisionDetails(
    rec({ times: 3, since: T - 20 * MIN, model: 'claude-opus-5-5', notice: 'not-limit', noticeWhy: 'its account Team a has 5h left (80% used)' }),
    () => '13:50'
  )
  assert.deepEqual(rows, [
    { label: '起因', value: '这一轮报错结束' },
    { label: '会话', value: '有派发任务的 worker' },
    { label: '它的号', value: 'Team a', numbers: '剩 5h 0% · 7d 60%' },
    { label: '默认号', value: 'Team b', numbers: '剩 5h 88% · 7d 70%' },
    { label: '模型', value: 'claude-opus-5-5' },
    { label: '重复', value: '共 3 次，第一次 13:50' },
    { label: '提醒', value: '没发，判断不是撞上限（its account Team a has 5h left (80% used)）' },
    { label: '记录', value: 'Team a is still the default', note: true }
  ])
  setLang('en')
  try {
    const en = decisionDetails(rec({ worker: false, trigger: 'default-moved', defaultAccount: null, account: { team: 'Team a', fiveHour: 100, sevenDay: 40, fable: 70 } }), () => '')
    assert.deepEqual(en, [
      { label: 'Why now', value: 'the default account moved' },
      { label: 'Session', value: 'chat' },
      { label: 'Its account', value: 'Team a', numbers: 'left 5h 0% · 7d 60% · Fable 30%' },
      { label: 'Note', value: 'Team a is still the default', note: true }
    ])
    assert.equal(decisionDetails(rec({ worker: null }), () => '').some((r) => r.label === 'Session'), false, 'an unknown kind is left out')
  } finally {
    setLang('zh')
  }
})

test('the check on background work: its two triggers are kept, read as why it was looked at, and giving up on it is amber', () => {
  const finished = rec({ trigger: 'background-finished', result: 'moved', reason: undefined })
  const capped = rec({ trigger: 'background-check', result: 'dropped', reason: 'background' })
  assert.deepEqual(storedDecisions([finished, capped]), [finished, capped])
  assert.equal(decisionDetails(finished, () => '')[0].value, '它的后台命令或子 agent 跑完了')
  assert.equal(decisionDetails(capped, () => '')[0].value, '后台在跑时每 30 秒看一次')
  assert.equal(decisionText(capped), '不再定时看：后台跑了 30 分钟还没完')
  assert.equal(decisionTone(capped), 'warn')
  assert.equal(decisionTone(rec({ result: 'dropped', reason: 'gone' })), 'quiet')
  setLang('en')
  try {
    assert.equal(decisionText(capped), 'No longer checked: its background work still ran after 30 minutes')
    assert.equal(decisionDetails(finished, () => '')[0].value, 'its background command or subagent finished')
  } finally {
    setLang('zh')
  }
})

test('a stop while its account read near full: it waits, in plain words, and the later look is kept as why it was looked at', () => {
  const near = rec({ reason: 'near-full', account: { team: 'Team a', fiveHour: 98, sevenDay: 77 } })
  const moved = rec({ trigger: 'quota-check', result: 'moved', reason: undefined })
  const notLimit = rec({ trigger: 'quota-check', reason: 'has-room', notice: 'not-limit', noticeWhy: 'its account Team a has 5h left (98% used)' })
  assert.deepEqual(storedDecisions([near, moved, notLimit]), [near, moved, notLimit])
  assert.equal(decisionText(near), '先等着：Team a 读数快满了，用量数字可能慢一拍，过一两分钟重读再看')
  assert.equal(decisionTone(near), 'wait')
  assert.equal(isQuiet(near), false, 'a stop that may be the limit is never pushed out as an ordinary error')
  assert.equal(decisionDetails(moved, () => '')[0].value, '停下时它的号读数快满了，过一会儿重读了用量')
  assert.equal(decisionText(moved), '已换到 Team b，替你发了「继续」')
  assert.equal(decisionText(notLimit), '没动：Team a 还有额度，不是撞上限')
  setLang('en')
  try {
    assert.equal(decisionText(near), 'Waits: Team a reads nearly used up and its numbers may lag; read again in a minute or two')
    assert.equal(decisionDetails(moved, () => '')[0].value, 'it stopped while its account read nearly used up; the account was read again later')
  } finally {
    setLang('zh')
  }
})

test('a waiting session Orca reports going on: kept or let go of, each in plain words, read as why it was looked at', () => {
  const kept = rec({ trigger: 'went-on', result: 'skipped', reason: 'still-out' })
  const continued = rec({ trigger: 'went-on', result: 'dropped', reason: 'continued', account: { team: 'Team b', fiveHour: 10, sevenDay: 30 } })
  const gone = rec({ trigger: 'went-on', result: 'dropped', reason: 'no-process' })
  const outside = rec({ trigger: 'went-on', result: 'dropped', reason: 'not-orca' })
  const off = rec({ trigger: 'turned-off', result: 'dropped', reason: 'off' })
  const failed = rec({ result: 'error', reason: 'exception' })
  assert.deepEqual(storedDecisions([kept, continued, off]), [kept, continued, off])
  assert.equal(decisionText(kept), '继续等：它的进程还在用满了的 Team a 上')
  assert.equal(decisionTone(kept), 'wait')
  assert.equal(decisionText(continued), '不再等它：它已经在 Team b 上接着跑了')
  assert.equal(decisionTone(continued), 'quiet')
  assert.equal(decisionText(gone), '不再等它：它的 Claude 进程已经没了')
  assert.equal(decisionText(outside), '不再等它：它现在用的不是 Orca 里的账号')
  assert.equal(decisionText(off), '不再等它：开关关掉了')
  assert.equal(decisionText(failed), '出错了，见记录')
  assert.equal(decisionTone(failed), 'warn')
  assert.equal(decisionDetails(kept, () => '')[0].value, '等的时候 Orca 报它又有动静（新的一轮，或一轮正常结束）')
  assert.equal(decisionDetails(off, () => '')[0].value, '开关被关掉了')
  setLang('en')
  try {
    assert.equal(decisionText(kept), 'Still waits: its process is still on Team a, which is used up')
    assert.equal(decisionText(continued), 'No longer waited for: it went on, on Team b')
    assert.equal(decisionText(off), 'No longer waited for: the switch was turned off')
    assert.equal(decisionDetails(kept, () => '')[0].value, 'Orca reported it going on while it waited (a new turn, or one that ended well)')
  } finally {
    setLang('zh')
  }
})
