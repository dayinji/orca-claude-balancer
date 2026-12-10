// The rules and steps of "Continue stuck sessions on the new default" (stuck.ts), with no real processes.
import { assert, test } from 'orca/testing'
import { setLang } from './i18n'
import { DEFAULT_RULES, type AccountUsage } from './scoring'
import {
  accountOfHomes,
  allUsedNotice,
  botChatName,
  botChatsOf,
  botNamesOf,
  chatProcessesOf,
  classifyShell,
  configDirOf,
  continueText,
  goneVerdict,
  isFallbackName,
  isWait,
  limitEpisode,
  limitStop,
  moveFailedNotice,
  nearFull,
  moveSession,
  orcaSessionOf,
  outOfQuota,
  parseLsof,
  parsePs,
  processAccount,
  resumeFailedNotice,
  resumeSession,
  resumeText,
  scriptOf,
  sessionName,
  shellsUnder,
  stillOut,
  stoppedOutcome,
  storedWaiting,
  stuckVerdict,
  wentOnVerdict,
  WAITING_KEPT,
  type ChatProcess,
  type Shell,
  type StuckInput,
  type StuckIo,
  type Waiting
} from './stuck'

setLang('zh')

const SID = '0b7e1c52-9a43-4d0e-8f6a-2c1d3e4f5a6b'
const ORCA_ID = '5f2d8c1a-3b4e-4f6a-9c7d-8e9f0a1b2c3d'
const PROFILES = '/Users/x/Library/Application Support/orca/claude-profiles'
const HOME_A = `${PROFILES}/aaaaaaaa-0000-4000-8000-000000000001/home`
const HOME_B = `${PROFILES}/bbbbbbbb-0000-4000-8000-000000000002/home`
const CLAUDE = '/Users/x/.local/bin/claude --output-format stream-json --verbose --input-format stream-json --effort=high --model=claude-opus-5-5 --permission-prompt-tool=stdio'
const EXEC = '/Applications/Orca.app/Contents/MacOS/orca-provider-exec --cli-input-fd7 1000 3000 session stdin-end --'

/** What `ps -A -ww -o pid=,ppid=,lstart=,command=` lists on a machine running Orca chats. */
const PS = [
  `  500     1 Fri Dec  4 09:00:00 2026     /Applications/Orca.app/Contents/MacOS/Orca Agents`,
  `  600   500 Fri Dec  4 10:00:00 2026     ${EXEC} ${CLAUDE} --resume=${SID}`,
  `  601   600 Fri Dec  4 10:00:00 2026     ${CLAUDE} --resume=${SID}`,
  `  602   601 Fri Dec  4 10:00:00 2026     ${EXEC} ${CLAUDE} --resume=${SID}`,
  `  603   601 Fri Dec  4 10:05:00 2026     /bin/zsh -c source '${HOME_A}/shell-snapshots/snapshot-zsh-1-abc.sh' 2>/dev/null || true && eval 'npm run watch'`,
  `  700   500 Fri Dec  4 11:00:00 2026     ${EXEC} ${CLAUDE} --session-id=other`,
  `  701   700 Fri Dec  4 11:00:00 2026     ${CLAUDE} --session-id=other`,
  // The same session id in a terminal (no stream-json) and outside Orca: never a match.
  `  800   790 Fri Dec  4 12:00:00 2026     /Users/x/.local/bin/claude --resume ${SID}`,
  `  900     1 Fri Dec  4 12:30:00 2026     /usr/local/bin/node runner.js ${CLAUDE} --resume=${SID}`,
  `  901   900 Fri Dec  4 12:30:00 2026     ${CLAUDE} --resume=${SID}`
].join('\n')

test('a chat pane key gives its Orca session id; a terminal pane gives none', () => {
  assert.equal(orcaSessionOf(`structured-agent-session-${ORCA_ID}:8bba1f04-c0d3-490d-a42c-6b1570341f20`), ORCA_ID)
  assert.equal(orcaSessionOf('tab-1:0'), null)
  assert.equal(orcaSessionOf('structured-agent-session-not-an-id:1'), null)
})

test('only the claude process Orca’s chat launcher started for the session matches, not its wrappers', () => {
  const procs = parsePs(PS)
  assert.equal(procs.length, 10)
  assert.equal(procs[1].started, 'Fri Dec 4 10:00:00 2026')
  const found = chatProcessesOf(procs, SID)
  assert.deepEqual(found.map((p) => p.pid), [601], 'not the launcher (600), its helper (602), a terminal (800) or Claude under another parent (901)')
  assert.equal(shellsUnder(procs, 601), 1)
  assert.equal(shellsUnder(procs, 701), 0)
})

test('CLAUDE_CONFIG_DIR is read from the environment after the command, spaces and all', () => {
  const command = `${CLAUDE} --resume=${SID}`
  assert.equal(configDirOf(`${command} HOME=/Users/x CLAUDE_CONFIG_DIR=${HOME_A} TERM=xterm`, command), HOME_A)
  assert.equal(configDirOf(`${command} CLAUDE_CONFIG_DIR=${HOME_A}`, command), HOME_A)
  assert.equal(configDirOf(`${command} HOME=/Users/x`, command), null)
  // Text in the arguments is never taken for the environment.
  const tricky = `${CLAUDE} --append-system-prompt CLAUDE_CONFIG_DIR=${HOME_B}`
  assert.equal(configDirOf(`${tricky} PATH=/bin`, tricky), null)
  assert.equal(configDirOf('something else entirely', command), null)
})

function row(id: string, over: Partial<AccountUsage> = {}): AccountUsage {
  return { id, team: `Team ${id}`, fiveHour: 10, fiveHourResetsAt: null, sevenDay: 10, sevenDayResetsAt: null, ...over }
}

function proc(over: Partial<ChatProcess> = {}): ChatProcess {
  return { pid: 601, ppid: 600, started: 'Fri Dec 4 10:00:00 2026', command: `${CLAUDE} --resume=${SID}`, sessionId: SID, configDir: HOME_A, model: 'claude-opus-5-5', shells: 0, ...over }
}

/** Timing 2: the plugin moved the default to b earlier; the session, still on a, now hit a's limit. */
function input(over: Partial<StuckInput> = {}): StuckInput {
  return {
    enabled: true,
    orcaSessionId: ORCA_ID,
    lead: 'done',
    outcome: 'failure',
    state: 'done',
    procs: [proc()],
    accountByHome: new Map([
      [HOME_A, 'a'],
      [HOME_B, 'b']
    ]),
    rows: [row('a', { fiveHour: 100 }), row('b')],
    defaultId: 'b',
    rules: DEFAULT_RULES,
    tried: new Set(),
    gaveUp: false,
    ...over
  }
}

test('acts on a chat stuck at its account’s limit while the default is another account with room', () => {
  const verdict = stuckVerdict(input())
  assert.equal(verdict.act, true)
  if (verdict.act) {
    assert.equal(verdict.proc.pid, 601)
    assert.equal(verdict.from.id, 'a')
    assert.equal(verdict.to.id, 'b')
  }
})

test('does nothing while turned off', () => {
  assert.deepEqual(skipOf({ enabled: false }), 'off')
})

test('does nothing while the turn runs, waits for a person, or ended without an error', () => {
  assert.equal(skipOf({ lead: 'working', outcome: null, state: 'working' }), 'not-limit')
  assert.equal(skipOf({ lead: 'blocked', outcome: null, state: 'blocked' }), 'not-limit')
  assert.equal(skipOf({ lead: 'waiting', outcome: null, state: 'waiting' }), 'not-limit')
  assert.equal(skipOf({ outcome: 'success' }), 'not-limit')
  assert.equal(skipOf({ outcome: 'cancellation' }), 'not-limit')
})

test('does nothing when the session’s account is the default (timing 1 waits for a switch)', () => {
  assert.equal(skipOf({ defaultId: 'a' }), 'same-account')
})

test('does nothing when the new default has no room itself', () => {
  assert.equal(skipOf({ rows: [row('a', { fiveHour: 100 }), row('b', { fiveHour: 96 })] }), 'default-full')
  assert.equal(skipOf({ rows: [row('a', { fiveHour: 100 }), row('b', { locked: 'billing' })] }), 'default-full')
  assert.equal(skipOf({ rows: [row('a', { fiveHour: 100 }), row('b', { error: 'no sign-in' })] }), 'default-full')
  assert.equal(skipOf({ defaultId: null }), 'no-default')
})

test('does nothing unless exactly one Orca chat process signed in to an Orca account matches', () => {
  assert.equal(skipOf({ procs: [] }), 'no-process')
  assert.equal(skipOf({ procs: [proc(), proc({ pid: 777 })] }), 'many-processes')
  assert.equal(skipOf({ procs: [proc({ configDir: null })] }), 'not-orca')
  assert.equal(skipOf({ procs: [proc({ configDir: '/Users/x/.claude' })] }), 'not-orca')
  assert.equal(skipOf({ orcaSessionId: null }), 'not-chat')
})

test('does nothing when the session’s own account still has quota (it stopped for another reason)', () => {
  assert.equal(skipOf({ rows: [row('a', { fiveHour: 80 }), row('b')] }), 'has-room')
})

test('12-10: an account that reads near full may already be at its limit; that is a skip of its own, not has-room', () => {
  // 14:33:46 the account read 5h 90%, 9 seconds before the same poll read 100%; 20:51 it read 98%.
  for (const fiveHour of [90, 98]) {
    const verdict = stuckVerdict(input({ rows: [row('a', { fiveHour, sevenDay: 77 }), row('b')] }))
    assert.equal(verdict.act, false)
    if (!verdict.act) {
      assert.equal(verdict.skip, 'near-full', `5h ${fiveHour}%`)
      assert.equal(verdict.from?.id, 'a')
      assert.equal(verdict.proc?.pid, 601)
      assert.equal(verdict.detail, `Team a reads near full (5h ${fiveHour}%, 7d 77%), not used up; its numbers may lag behind the limit`)
    }
  }
  // Near: 5h from 85%; a weekly window, which moves about a fifth as fast, from 95%.
  assert.equal(nearFull(row('a', { fiveHour: 85 }), 'claude-opus-5-5'), true)
  assert.equal(nearFull(row('a', { fiveHour: 84 }), 'claude-opus-5-5'), false)
  assert.equal(nearFull(row('a', { sevenDay: 95 }), 'claude-opus-5-5'), true)
  assert.equal(nearFull(row('a', { sevenDay: 94 }), 'claude-opus-5-5'), false)
  const fable = row('a', { modelQuotas: [{ model: 'fable', used: 96, resetsAt: null }] })
  assert.equal(nearFull(fable, 'claude-fable-5-2'), true)
  assert.equal(nearFull(fable, 'claude-opus-5-5'), false, 'Fable counts only for a Fable session')
  // Out is not near: it is decided as out. Unknown numbers are neither.
  assert.equal(nearFull(row('a', { fiveHour: 99 }), 'claude-opus-5-5'), false)
  assert.equal(nearFull(row('a', { locked: 'billing', fiveHour: 90 }), 'claude-opus-5-5'), false)
  assert.equal(nearFull(row('a', { fiveHour: null, sevenDay: null }), 'claude-opus-5-5'), false)
  assert.equal(skipOf({ rows: [row('a', { fiveHour: 84 }), row('b')] }), 'has-room')
})

test('a Fable session counts its account out once Fable is used up, and needs Fable on the default', () => {
  const fableOut = row('a', { modelQuotas: [{ model: 'fable', used: 100, resetsAt: null }] })
  const fable = proc({ model: 'claude-fable-5-2' })
  assert.equal(outOfQuota(fableOut, 'claude-fable-5-2'), true)
  assert.equal(outOfQuota(fableOut, 'claude-opus-5-5'), false)
  assert.equal(skipOf({ procs: [fable], rows: [fableOut, row('b', { modelQuotas: [] })] }), 'default-full')
  assert.equal(stuckVerdict(input({ procs: [fable], rows: [fableOut, row('b', { modelQuotas: [{ model: 'fable', used: 5, resetsAt: null }] })] })).act, true)
})

test('one try per process, none after a failed try', () => {
  assert.equal(skipOf({ tried: new Set([601]) }), 'tried')
  assert.equal(stuckVerdict(input({ tried: new Set([600]) })).act, true, 'an earlier process of the session had its try; this one has not')
  assert.equal(skipOf({ gaveUp: true }), 'gave-up')
})

/** A shell under the chat process, as procs.ts describes it. */
function shell(kind: Shell['kind'], over: Partial<Shell> = {}): Shell {
  const pid = over.pid ?? 610
  return {
    pid,
    ppid: 601,
    started: 'Fri Dec 4 10:05:00 2026',
    command: `/bin/zsh -c source '${HOME_A}/shell-snapshots/snapshot-zsh-1-abc.sh' && eval 'x' < /dev/null && pwd -P >| /tmp/claude-1-cwd`,
    kind,
    script: kind === 'wait' ? 'sleep 300' : kind === 'monitor' ? 'gh pr checks 12 --watch' : 'npm run build',
    output: kind === 'command' ? `/private/tmp/claude-502/-x/${SID}/tasks/b${pid}.output` : null,
    ...over
  }
}

test('subagents of the ended turn do not hold it back: they end with the process, as they cannot reach the model', () => {
  const verdict = stuckVerdict(input({ state: 'working' }))
  assert.equal(verdict.act, true, 'Orca: the turn is done but the session is still working')
  if (verdict.act) assert.deepEqual([verdict.subagents, verdict.stop, verdict.keep], [true, [], []])
  assert.equal(stuckVerdict(input()).act && (stuckVerdict(input()) as { subagents: boolean }).subagents, false)
})

test('subagents that may still get somewhere hold it: only Fable is used up, or usage credits can pay', () => {
  const fableOut = row('a', { modelQuotas: [{ model: 'fable', used: 100, resetsAt: null }] })
  const fable = proc({ model: 'claude-fable-5-2' })
  const roomy = row('b', { modelQuotas: [{ model: 'fable', used: 5, resetsAt: null }] })
  assert.equal(skipOf({ state: 'working', procs: [fable], rows: [fableOut, roomy] }), 'background')
  assert.equal(skipOf({ state: 'done', procs: [fable], rows: [fableOut, roomy] }), 'act', 'nothing runs: it moves')
  assert.equal(skipOf({ state: 'blocked' }), 'background', 'something of it asks for a person: never moved')
  assert.equal(skipOf({ state: 'waiting' }), 'background')
  const credits = row('a', { fiveHour: 100, credits: { usable: true, limit: null, used: 0 } } as Partial<AccountUsage>)
  assert.equal(skipOf({ state: 'working', rows: [credits, row('b')] }), 'background')
})

test('Monitors and waits are stopped, background commands kept running; a shell it cannot tell apart holds it', () => {
  const shells = [shell('monitor', { pid: 610 }), shell('wait', { pid: 611 }), shell('command', { pid: 612 })]
  const verdict = stuckVerdict(input({ procs: [proc({ shells: 3, background: shells })] }))
  assert.equal(verdict.act, true)
  if (verdict.act) {
    assert.deepEqual(verdict.stop.map((s) => s.pid), [610, 611])
    assert.deepEqual(verdict.keep.map((s) => s.pid), [612])
    assert.equal(verdict.subagents, false)
  }
  assert.equal(skipOf({ procs: [proc({ shells: 1 })] }), 'background', 'a Bash-tool shell nothing is known of')
  assert.equal(skipOf({ procs: [proc({ shells: 2, background: [shell('command'), shell('unknown', { pid: 613 })] })] }), 'background')
  const held = stuckVerdict(input({ procs: [proc({ shells: 1 })] }))
  assert.equal(held.act ? '' : held.detail, '1 background shell(s) whose output could not be looked up, so whether they can outlive the process is not known')
})

test('a shell is told apart by its command and where its output goes', () => {
  const zsh = (script: string) =>
    `/bin/zsh -c source '${HOME_A}/shell-snapshots/snapshot-zsh-1-abc.sh' 2>/dev/null || true && { \\builtin unalias -- 'which'; } >/dev/null 2>&1 || true && eval '${script}' < /dev/null && pwd -P >| /tmp/claude-2b97-cwd`
  const p = (script: string) => ({ pid: 610, ppid: 601, started: 'x', command: zsh(script) })
  assert.equal(scriptOf(zsh('npm run build && echo done')), 'npm run build && echo done')
  assert.equal(scriptOf(zsh(`awk '"'"'{print $2}'"'"' f`)), "awk '{print $2}' f", 'quotes inside come back')
  assert.equal(scriptOf('/bin/zsh -c  ls'), '/bin/zsh -c ls')
  for (const wait of ['sleep 300', 'sleep 1.5', 'sleep 20m', 'sleep 60 && echo woke', 'sleep 60; echo "check CI"']) assert.ok(isWait(wait), wait)
  for (const work of ['sleep 60 && gh pr checks 12', 'sleep $(cat f)', 'npm test', 'sleep 60 && echo $(date)', 'sleep 5 | cat']) assert.ok(!isWait(work), work)
  const lsof = ['p610', 'f1', 'tREG', `n/private/tmp/claude-502/-x/${SID}/tasks/b1.output`, 'p611', 'f1', 'tunix', 'n->0xcb54e4ec4dc18d72', 'p612', 'f1', 'tPIPE', 'n->0x1'].join('\n')
  const out = parseLsof(lsof)
  assert.deepEqual(out.get(610), { type: 'REG', name: `/private/tmp/claude-502/-x/${SID}/tasks/b1.output` })
  assert.equal(classifyShell(p('npm run build'), out.get(610)).kind, 'command')
  assert.equal(classifyShell(p('npm run build'), out.get(610)).output, `/private/tmp/claude-502/-x/${SID}/tasks/b1.output`)
  assert.equal(classifyShell(p('tail -F log'), out.get(611)).kind, 'monitor')
  assert.equal(classifyShell(p('tail -F log'), out.get(612)).kind, 'monitor')
  assert.equal(classifyShell(p('sleep 600'), out.get(610)).kind, 'wait', 'a plain sleep is a wait wherever it writes')
  assert.equal(classifyShell(p('npm run build'), undefined).kind, 'unknown', 'lsof could not tell')
  assert.equal(classifyShell(p('npm run build'), { type: 'CHR', name: '/dev/ttys001' }).kind, 'unknown')
})

function skipOf(over: Partial<StuckInput>): string {
  const verdict = stuckVerdict(input(over))
  return verdict.act ? 'act' : verdict.skip
}

/** Processes as a fake: SIGTERM ends one at once; a message makes Orca start it again on `resumeHome`. */
function fakeIo(options: { resumeHome?: string | null; changed?: boolean; noExit?: boolean; sendFails?: boolean; shellGone?: number } = {}) {
  let running: ChatProcess[] = [proc()]
  const log: string[] = []
  const end = (p: ChatProcess, how: string) => {
    if (options.changed) return false
    log.push(`${how} ${p.pid}`)
    if (!options.noExit) running = running.filter((r) => r.pid !== p.pid)
    return true
  }
  const io: StuckIo = {
    async find(sessionId) {
      return running.filter((p) => p.sessionId === sessionId)
    },
    async terminate(p) {
      return end(p, 'term')
    },
    async kill(p) {
      return end(p, 'kill')
    },
    async stop(s) {
      if (s.pid === options.shellGone) return false
      log.push(`stop ${s.pid}`)
      return true
    },
    async alive(p) {
      return running.some((r) => r.pid === p.pid)
    },
    async send(id, text) {
      if (options.sendFails) throw new Error('chat not found')
      log.push(`send ${id} ${text}`)
      if (options.resumeHome !== null) running.push(proc({ pid: 4242, configDir: options.resumeHome ?? HOME_B }))
    },
    async sleep() {},
    later() {
      return () => {}
    }
  }
  return { io, log }
}

const plan = { proc: proc(), orcaSessionId: ORCA_ID, toHome: HOME_B, text: '继续' }
const quick = { exitMs: 0, resumeMs: 0, pollMs: 0 }

test('the steps: SIGTERM, wait for the exit, send “Continue”, then see it run again on the default', async () => {
  const { io, log } = fakeIo()
  assert.deepEqual(await moveSession(io, plan, quick), { ok: true, pid: 4242, stopped: [] })
  assert.deepEqual(log, ['term 601', `send ${ORCA_ID} 继续`])
})

test('with background commands to keep: stop the Monitors and waits first, then SIGKILL, so the commands live on', async () => {
  const { io, log } = fakeIo({ shellGone: 611 })
  const stop = [shell('monitor', { pid: 610 }), shell('wait', { pid: 611 })]
  const keep = [shell('command', { pid: 612 })]
  const result = await moveSession(io, { ...plan, stop, keep, text: 'x' }, quick)
  assert.deepEqual(result.ok && result.stopped.map((s) => s.pid), [610], 'the wait was already gone')
  assert.deepEqual(log, ['stop 610', 'kill 601', `send ${ORCA_ID} x`], 'nothing signalled to the command')
  const plain = fakeIo()
  await moveSession(plain.io, { ...plan, stop, keep: [], text: 'x' }, quick)
  assert.deepEqual(plain.log, ['stop 610', 'stop 611', 'term 601', `send ${ORCA_ID} x`], 'nothing to keep: SIGTERM, as before')
})

test('the continue message says what still runs (pid, output file, how to check) and what to start again', () => {
  assert.equal(continueText({ keep: [], stopped: [], subagents: false }), '继续')
  const text = continueText({ keep: [shell('command', { pid: 612 })], stopped: [shell('monitor'), shell('wait')], subagents: true })
  assert.equal(
    text,
    [
      '继续。',
      '你停在了额度上限，插件结束了旧进程，在另一个账号上把你接了起来。',
      '下面这些后台命令没有停，还在跑，但跑完不会再通知你（用 `kill -0 <pid>` 看是否还在跑，用 `tail` 看输出）：',
      `- pid 612: npm run build → /private/tmp/claude-502/-x/${SID}/tasks/b612.output`,
      '下面这些后台任务已经停掉，还需要的话请重新启动：',
      '- Monitor: gh pr checks 12 --watch',
      '- sleep 300',
      '- 当时还在跑的子 agent（如果有）'
    ].join('\n')
  )
  const long = continueText({ keep: [], stopped: [shell('monitor', { script: 'x'.repeat(300) })], subagents: false })
  assert.ok(long.includes(`- Monitor: ${'x'.repeat(119)}…`))
  setLang('en')
  try {
    assert.equal(continueText({ keep: [], stopped: [], subagents: false }), 'Continue')
    assert.match(continueText({ keep: [], stopped: [], subagents: true }), /^Continue\.\n.*\nThese background tasks were stopped; start them again if you still need them:\n- subagents still running then, if any$/)
  } finally {
    setLang('zh')
  }
})

test('the steps stop, without a message, when the process changed or does not exit', async () => {
  let fake = fakeIo({ changed: true })
  assert.equal((await moveSession(fake.io, plan, quick)).ok, false)
  assert.deepEqual(fake.log, [], 'nothing signalled, nothing sent')
  fake = fakeIo({ noExit: true })
  const stuck = await moveSession(fake.io, plan, quick)
  assert.deepEqual(stuck.ok ? null : stuck.step, 'exit')
  assert.deepEqual(fake.log, ['term 601'], 'no message to a process that still runs')
})

test('the steps report a message that could not be sent, no restart, or a restart on another account', async () => {
  const send = await moveSession(fakeIo({ sendFails: true }).io, plan, quick)
  assert.equal(send.ok ? null : send.step, 'send')
  const none = await moveSession(fakeIo({ resumeHome: null }).io, plan, quick)
  assert.equal(none.ok ? null : none.step, 'resume')
  const wrong = await moveSession(fakeIo({ resumeHome: HOME_A }).io, plan, quick)
  assert.equal(wrong.ok ? null : wrong.step, 'wrong-account')
})

test('only a move that did not work gets a notice, saying what to do; it ends with the one-per-limit line', () => {
  const failed = moveFailedNotice({ ok: false, step: 'resume', detail: '', stopped: [] }, { title: 'Port the parser', from: 'Team A', to: 'Claude Team B' })
  assert.equal(failed.title, '没能把 Port the parser 换到 Team B')
  assert.match(failed.body, /Orca 没有把它接起来。插件不会再为它重试/)
  assert.match(failed.body, /。同一个上限下再停下的会话会记在面板里（设置 → 停在上限的会话），不再另发通知。$/)
  const all = allUsedNotice({ from: 'Claude Team A', reason: '5h 已用 96%' })
  assert.equal(all.title, 'Claude 所有账号额度都满了')
  assert.match(all.body, /^Team A 5h 已用 96%，其余账号也都没有余量。/)
})

test('the stops at one limit share one episode: the account and the reset of the window it used up', () => {
  const at = new Date(2026, 11, 8, 18, 0).getTime()
  const five = limitEpisode(row('a', { fiveHour: 100, fiveHourResetsAt: at }), NOW)
  assert.equal(five, limitEpisode(row('a', { fiveHour: 100, fiveHourResetsAt: at + 1_500 }), NOW), 'a read a moment off is the same window')
  assert.notEqual(five, limitEpisode(row('a', { fiveHour: 100, fiveHourResetsAt: at + 5 * H }), NOW), 'the next window is another')
  assert.notEqual(limitEpisode(row('a', { fiveHour: 40, sevenDay: 100, sevenDayResetsAt: at + 3 * H }), NOW), five, 'the 7-day window')
  assert.notEqual(limitEpisode(row('a', { modelQuotas: [{ model: 'fable', used: 100, resetsAt: at + 2 * H }] }), NOW), five, 'the Fable window')
  assert.equal(limitEpisode(row('a', { fiveHour: 100 }), NOW), limitEpisode(row('a', { fiveHour: 100 }), NOW + 60_000), 'no reset known: a 5-hour bucket')
  assert.notEqual(limitEpisode(row('a', { fiveHour: 100, fiveHourResetsAt: at }), NOW), limitEpisode(row('b', { fiveHour: 100, fiveHourResetsAt: at }), NOW))
  assert.match(limitEpisode(null, NOW), /^none:/)
})

test('a session is named by its title, else Orca’s (chat or task), else its workspace folder', () => {
  assert.equal(sessionName(' Port the parser ', undefined, null), 'Port the parser')
  assert.equal(sessionName(undefined, { title: 'Round 2: new parser', task: { title: 'x' } }, null), 'Round 2: new parser')
  assert.equal(sessionName('', { title: null, task: { title: 'Port the parser' } }, null), 'Port the parser')
  assert.equal(sessionName(undefined, undefined, 'e0f1a::/Users/x/orca/workspaces/proj/web'), 'Claude 会话 · web')
  assert.equal(sessionName(undefined, { title: '  ' }, 'folder:6473d9cd'), 'Claude 会话')
  assert.equal(sessionName('y'.repeat(80), undefined, null), `${'y'.repeat(59)}…`)
})

test('the fallback name is told apart from a title, in either language, with or without its folder', () => {
  assert.equal(isFallbackName('Claude 会话'), true)
  assert.equal(isFallbackName('Claude session'), true)
  assert.equal(isFallbackName('Claude 会话 · web'), true)
  assert.equal(isFallbackName('Claude session · web'), true)
  assert.equal(isFallbackName('Claude sessions to review'), false)
  assert.equal(isFallbackName('Port the parser'), false)
})

// `orca bot list --json` and `orca bot chats --bot <name> --all --json`, as Orca 1.4.287 answers (result only).
const BOT_LIST = {
  bots: [
    { id: 'b1', name: 'Helper', agent: 'claude', paused: false, linked: [], specialty: 'x', chats: { count: 3, home: true } },
    { id: 'b2', name: '助手', agent: 'claude', paused: false, linked: [], specialty: 'y', chats: { count: 1, home: true } }
  ],
  unreachable: []
}
const HELPER_CHATS = {
  bot: 'Helper',
  chats: [
    { id: 'A1B2C3D4-0E20-4E61-80E7-1234567890AB', title: 'Home', lastActivityAt: 3, lastAsked: 'asked', lastSaid: 'said', home: true, self: false, closed: false },
    { id: 'c0ffee00-1111-4222-8333-444455556666', title: 'New model page: write-up', lastActivityAt: 2, lastAsked: 'a', lastSaid: 's', home: false, closed: false },
    { id: 'deadbeef-7777-4888-9999-aaaabbbbcccc', title: null, lastActivityAt: 1, home: false, closed: true },
    { id: 'not-a-chat-id', title: 'x' },
    null
  ]
}

test('bots and their chats are read from the CLI as given: id, title, Home; what was asked and said is dropped', () => {
  assert.deepEqual(botNamesOf(BOT_LIST), ['Helper', '助手'])
  assert.deepEqual(botNamesOf({ bots: [{ name: '' }, { id: 'x' }, null] }), [])
  assert.deepEqual(botNamesOf(null), [])
  assert.deepEqual(botChatsOf('Helper', HELPER_CHATS), [
    { id: 'a1b2c3d4-0e20-4e61-80e7-1234567890ab', title: 'Home', bot: 'Helper', home: true },
    { id: 'c0ffee00-1111-4222-8333-444455556666', title: 'New model page: write-up', bot: 'Helper', home: false },
    { id: 'deadbeef-7777-4888-9999-aaaabbbbcccc', title: null, bot: 'Helper', home: false }
  ])
  assert.deepEqual(botChatsOf('Helper', { chats: 'x' }), [])
  assert.deepEqual(botChatsOf('Helper', undefined), [])
})

test('a bot chat goes by its title; the Home chat Orca calls “Home” by its bot; an untitled chat has no name of its own', () => {
  const [home, titled, untitled] = botChatsOf('Helper', HELPER_CHATS)
  assert.equal(botChatName(titled), 'New model page: write-up')
  assert.equal(botChatName(home), 'Helper · Home')
  assert.equal(botChatName({ ...home, title: null }), 'Helper · Home')
  assert.equal(botChatName({ ...home, title: 'Weekly review' }), 'Weekly review', 'a Home chat with a title of its own')
  assert.equal(botChatName(untitled), null)
  assert.equal(botChatName({ ...titled, title: '   ' }), null)
})

test('the account of a session is that of its Orca chat processes, when they agree on an Orca account', () => {
  const homes = input().accountByHome
  const rows = [row('a', { fiveHour: 100 }), row('b')]
  assert.equal(processAccount([proc()], homes, rows)?.id, 'a')
  assert.equal(processAccount([proc(), proc({ pid: 602 })], homes, rows)?.id, 'a')
  assert.equal(processAccount([], homes, rows), null, 'no process')
  assert.equal(processAccount([proc(), proc({ pid: 602, configDir: HOME_B })], homes, rows), null, 'two accounts')
  assert.equal(processAccount([proc({ configDir: '/Users/x/.claude' })], homes, rows), null, 'Claude’s own sign-in')
  assert.equal(processAccount([proc({ configDir: null })], homes, rows), null, 'no CLAUDE_CONFIG_DIR')
  // The same from the config dirs alone (Windows: Claude Code's sessions folders).
  assert.equal(accountOfHomes([HOME_A], homes, rows)?.id, 'a')
  assert.equal(accountOfHomes([], homes, rows), null, 'listed nowhere')
  assert.equal(accountOfHomes([HOME_A, HOME_B], homes, rows), null, 'listed under two accounts')
})

test('a chat stopped at the limit when its own account is out of 5-hour quota; with none to go by, the default decides', () => {
  const full = row('a', { fiveHour: 100 })
  const room = row('b', { fiveHour: 40 })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: full, before: room }), { limit: true, out: full })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: room, before: full }), {
    limit: false,
    why: 'its account Team b has 5h left (40% used)'
  })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: null, before: full }), { limit: true, out: full })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: null, before: room }), {
    limit: false,
    why: 'the default Team b has 5h left (40% used)'
  })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: null, before: null }), { limit: false, why: 'no account to go by' })
  // 99% counts as full (the usage endpoint rounds); 98% does not; unknown numbers never do.
  assert.equal(limitStop({ terminal: false, shown: false, account: row('a', { fiveHour: 99 }), before: null }).limit, true)
  assert.equal(limitStop({ terminal: false, shown: false, account: row('a', { fiveHour: 98 }), before: null }).limit, false)
  assert.equal(limitStop({ terminal: false, shown: false, account: row('a', { fiveHour: null }), before: null }).limit, false)
})

test('a stop on an account near its 5-hour limit is not the limit by the numbers, but is marked near, to be looked at again', () => {
  const near = row('a', { fiveHour: 98 })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: near, before: null }), {
    limit: false,
    why: 'its account Team a has 5h left (98% used)',
    near
  })
  const nearDefault = row('b', { fiveHour: 90 })
  assert.deepEqual(limitStop({ terminal: false, shown: false, account: null, before: nearDefault }), {
    limit: false,
    why: 'the default Team b has 5h left (90% used)',
    near: nearDefault
  })
  assert.equal('near' in limitStop({ terminal: false, shown: false, account: row('a', { fiveHour: 84 }), before: null }), false)
  // The notice is about the 5-hour limit: a near-full week alone does not mark it.
  assert.equal('near' in limitStop({ terminal: false, shown: false, account: row('a', { fiveHour: 40, sevenDay: 97 }), before: null }), false)
})

test('Claude in a terminal stopped at the limit only when its terminal shows the limit message', () => {
  const full = row('a', { fiveHour: 100 })
  const room = row('b', { fiveHour: 40 })
  assert.deepEqual(limitStop({ terminal: true, shown: true, account: null, before: full }), { limit: true, out: full })
  assert.deepEqual(limitStop({ terminal: true, shown: true, account: null, before: room }), { limit: true, out: null })
  assert.deepEqual(limitStop({ terminal: true, shown: false, account: null, before: full }), {
    limit: false,
    why: 'its terminal shows no usage-limit message'
  })
})

// A session left waiting that Orca reports going on: its process decides whether it still waits.

const HOMES = new Map([
  [HOME_A, 'a'],
  [HOME_B, 'b']
])
const NOW = new Date(2026, 11, 6, 11, 37, 20).getTime()
const H = 3_600_000

test('a status that it went on keeps it waiting while its process is still on the used-up account', () => {
  // 1.3.19: a subagent's report ended a turn at once (no request), and Orca reported it ended well.
  const verdict = wentOnVerdict({ procs: [proc()], accountByHome: HOMES, rows: [row('a', { fiveHour: 100 }), row('b')], now: NOW })
  assert.equal(verdict.keep, true)
  assert.equal(verdict.reason, 'still-out')
  assert.equal(verdict.detail, 'pid 601 still runs on Team a, which is used up, so no turn there reaches the model')
  assert.equal(verdict.from?.id, 'a')
  // A Fable session on an account whose Fable is used up waits too.
  const fable = row('a', { modelQuotas: [{ model: 'claude-fable-5-2', used: 100, resetsAt: NOW + 3_600_000 }] })
  assert.equal(wentOnVerdict({ procs: [proc({ model: 'claude-fable-5-2' })], accountByHome: HOMES, rows: [fable, row('b')], now: NOW }).keep, true)
})

test('it no longer waits once its process runs on an account with room, past the reset, with credits, or is gone', () => {
  const rows = [row('a', { fiveHour: 100 }), row('b')]
  const moved = wentOnVerdict({ procs: [proc({ pid: 4242, configDir: HOME_B })], accountByHome: HOMES, rows, now: NOW })
  assert.deepEqual([moved.keep, moved.reason, moved.detail], [false, 'continued', 'pid 4242 runs on Team b, which has room'])
  const reset = wentOnVerdict({ procs: [proc()], accountByHome: HOMES, rows: [row('a', { fiveHour: 100, fiveHourResetsAt: NOW - 1 }), row('b')], now: NOW })
  assert.deepEqual([reset.keep, reset.reason], [false, 'continued'])
  const credits = { enabled: true, usable: true, used: 10, limit: 200, currency: 'USD' }
  const paid = wentOnVerdict({ procs: [proc()], accountByHome: HOMES, rows: [row('a', { fiveHour: 100, credits }), row('b')], now: NOW })
  assert.deepEqual([paid.keep, paid.reason, paid.detail], [false, 'continued', 'pid 601 runs on Team a, which has usage credits that can pay'])
  const gone = wentOnVerdict({ procs: [], accountByHome: HOMES, rows, now: NOW })
  assert.deepEqual([gone.keep, gone.reason], [false, 'no-process'])
  const outside = wentOnVerdict({ procs: [proc({ configDir: '/Users/x/.claude' })], accountByHome: HOMES, rows, now: NOW })
  assert.deepEqual([outside.keep, outside.reason], [false, 'not-orca'])
  // Two processes: it cannot tell, so it keeps waiting and the checks decide.
  const two = wentOnVerdict({ procs: [proc(), proc({ pid: 602 })], accountByHome: HOMES, rows, now: NOW })
  assert.deepEqual([two.keep, two.reason], [true, 'many-processes'])
})

test('used up counts only until the reset, when the reset time is known', () => {
  assert.equal(stillOut(row('a', { fiveHour: 100, fiveHourResetsAt: NOW + 1 }), null, NOW), true)
  assert.equal(stillOut(row('a', { fiveHour: 100, fiveHourResetsAt: NOW }), null, NOW), false)
  assert.equal(stillOut(row('a', { fiveHour: 100 }), null, NOW), true, 'an unknown reset counts as not yet')
  assert.equal(stillOut(row('a', { sevenDay: 99, sevenDayResetsAt: NOW + 1 }), null, NOW), true)
  assert.equal(stillOut(row('a', { locked: 'x' }), null, NOW), true)
  assert.equal(stillOut(row('a'), null, NOW), false)
})

test('the stored waiting sessions are kept only where each still looks like one', () => {
  const ok = {
    sessionId: SID,
    orcaSessionId: ORCA_ID,
    workspaceId: 'w1',
    title: 'Port the parser',
    lead: 'done',
    outcome: 'failure',
    state: 'working',
    at: NOW,
    skip: 'background',
    bgSince: NOW
  }
  assert.deepEqual(storedWaiting([ok]), [ok])
  // 1.3.24 kept whether the 30-second check gave up on it; that is dropped, and it is checked again.
  assert.deepEqual(storedWaiting([{ ...ok, bgCapped: true }]), [ok])
  assert.deepEqual(storedWaiting([{ ...ok, bgSince: 'x', bgCapped: 'yes', extra: 1 }]), [
    { sessionId: SID, orcaSessionId: ORCA_ID, workspaceId: 'w1', title: 'Port the parser', lead: 'done', outcome: 'failure', state: 'working', at: NOW, skip: 'background' }
  ])
  assert.deepEqual(storedWaiting([{ ...ok, orcaSessionId: null, workspaceId: null, outcome: null }]).length, 1)
  // What a gone process needs (1.3.21) is kept when it looks right, and left out when it does not.
  const full = { ...ok, worker: true, fromId: 'a', model: 'claude-opus-5-5', cancelled: true }
  assert.deepEqual(storedWaiting([full]), [full])
  assert.deepEqual(storedWaiting([{ ...ok, worker: null }]), [{ ...ok, worker: null }])
  assert.deepEqual(storedWaiting([{ ...ok, worker: 'yes', fromId: 3, model: '', cancelled: 'no' }]), [ok])
  for (const bad of [null, 'x', { ...ok, sessionId: '' }, { ...ok, at: 'now' }, { ...ok, state: 'idle' }, { ...ok, skip: 1 }, { ...ok, title: undefined }]) {
    assert.deepEqual(storedWaiting([bad]), [], JSON.stringify(bad))
  }
  assert.deepEqual(storedWaiting('x'), [])
  assert.equal(storedWaiting(Array.from({ length: WAITING_KEPT + 5 }, (_, i) => ({ ...ok, sessionId: `s${i}` }))).length, WAITING_KEPT)
})

// A waiting session whose process is gone (1.3.21): “Continue” once when Orca only cleared its
// process away, nothing when it was closed or stopped, or when the plugin cannot tell.

function waiting(over: Partial<Waiting> = {}): Waiting {
  return {
    sessionId: SID,
    orcaSessionId: ORCA_ID,
    workspaceId: 'w1',
    title: 'Port the parser',
    lead: 'done',
    outcome: 'failure',
    state: 'done',
    at: NOW,
    skip: 'background',
    worker: true,
    fromId: 'a',
    model: 'claude-opus-5-5',
    ...over
  }
}

function gone(over: Partial<Parameters<typeof goneVerdict>[0]> = {}) {
  return goneVerdict({
    session: waiting(),
    tried: false,
    procs: [],
    listing: { listed: true, state: 'done', task: true },
    rows: [row('a', { fiveHour: 100 }), row('b')],
    defaultId: 'b',
    rules: DEFAULT_RULES,
    ...over
  })
}

test('a waiting session Orca still lists, done, with its task open, gets “Continue” on a default with room', () => {
  assert.deepEqual(gone(), { kind: 'send', detail: 'its process is gone and Orca lists it as a worker with its task open, done; “Continue” goes to it on Team b' })
  // An ordinary chat (Orca listed no task when it first waited) is the same.
  assert.equal(gone({ session: waiting({ worker: false }), listing: { listed: true, state: 'done', task: false } }).kind, 'send')
})

test('nothing for a session closed, archived or stopped, at work, started again, or whose task ended', () => {
  const why = (v: ReturnType<typeof goneVerdict>) => (v.kind === 'drop' ? v.reason : v.kind)
  assert.equal(why(gone({ listing: { listed: false } })), 'closed')
  assert.equal(why(gone({ listing: { listed: true, state: 'working', task: true } })), 'busy')
  assert.equal(why(gone({ listing: { listed: true, state: 'waiting', task: true } })), 'busy')
  assert.equal(why(gone({ procs: [proc({ pid: 700, configDir: HOME_B })] })), 'restarted')
  assert.equal(why(gone({ listing: { listed: true, state: 'done', task: false } })), 'task-closed')
  assert.equal(why(gone({ session: waiting({ cancelled: true }) })), 'cancelled')
  assert.equal(why(gone({ tried: true })), 'tried')
})

test('when the plugin cannot tell, it sends nothing', () => {
  const why = (v: ReturnType<typeof goneVerdict>) => (v.kind === 'drop' ? v.reason : v.kind)
  assert.equal(why(gone({ listing: null })), 'unsure', 'Orca could not be asked')
  assert.equal(why(gone({ session: waiting({ worker: undefined }), listing: { listed: true, state: 'done', task: false } })), 'unsure', 'kept by 1.3.20')
  assert.equal(why(gone({ session: waiting({ worker: null }), listing: { listed: true, state: 'done', task: false } })), 'unsure', 'Orca did not list it then')
  assert.equal(why(gone({ session: waiting({ orcaSessionId: null }) })), 'unsure', 'not a chat')
  // Orca lists its task now, so it is a worker with its task open, whatever was known before.
  assert.equal(gone({ session: waiting({ worker: undefined }) }).kind, 'send')
})

test('with no room on the default, it keeps waiting for the default to move', () => {
  const full = gone({ rows: [row('a', { fiveHour: 100 }), row('b', { fiveHour: 97 })] })
  assert.equal(full.kind, 'wait')
  assert.equal(full.kind === 'wait' ? full.skip : null, 'default-full')
  const own = gone({ defaultId: null })
  assert.equal(own.kind === 'wait' ? own.skip : null, 'no-default')
  // A Fable session needs Fable on the default.
  const fable = gone({ session: waiting({ model: 'claude-fable-5-2' }), rows: [row('a', { fiveHour: 100 }), row('b', { modelQuotas: [] })] })
  assert.equal(fable.kind, 'wait')
})

test('a stopped turn is cancellation or interruption; other outcomes are not', () => {
  assert.ok(stoppedOutcome('cancellation'))
  assert.ok(stoppedOutcome('interruption'))
  for (const o of ['success', 'failure', 'superseded', 'unconfirmed', null, undefined]) assert.ok(!stoppedOutcome(o), String(o))
})

test('“Continue” to a gone session: sent, then seen on the default, or what went wrong; nothing is ended', async () => {
  /** No process of the session until a message starts one on `resumeHome` (null: none starts). */
  const goneIo = (options: { resumeHome?: string | null; sendFails?: boolean } = {}) => {
    const running: ChatProcess[] = []
    const log: string[] = []
    const io: StuckIo = {
      async find(sessionId) {
        return running.filter((p) => p.sessionId === sessionId)
      },
      async terminate(p) {
        log.push(`term ${p.pid}`)
        return true
      },
      async kill(p) {
        log.push(`kill ${p.pid}`)
        return true
      },
      async stop(s) {
        log.push(`stop ${s.pid}`)
        return true
      },
      async alive() {
        return false
      },
      async send(id, text) {
        if (options.sendFails) throw new Error('chat not found')
        log.push(`send ${id} ${text}`)
        if (options.resumeHome !== null) running.push(proc({ pid: 4242, configDir: options.resumeHome ?? HOME_B }))
      },
      async sleep() {},
      later() {
        return () => {}
      }
    }
    return { io, log }
  }
  const plan2 = { sessionId: SID, orcaSessionId: ORCA_ID, toHome: HOME_B, text: '继续' }
  const ok = goneIo()
  assert.deepEqual(await resumeSession(ok.io, plan2, quick), { ok: true, pid: 4242 })
  assert.deepEqual(ok.log, [`send ${ORCA_ID} 继续`], 'nothing ended, one message')
  const send = await resumeSession(goneIo({ sendFails: true }).io, plan2, quick)
  assert.deepEqual(send, { ok: false, step: 'send', detail: 'chat not found' })
  const none = await resumeSession(goneIo({ resumeHome: null }).io, plan2, quick)
  assert.equal(none.ok ? null : none.step, 'resume')
  const wrong = await resumeSession(goneIo({ resumeHome: HOME_A }).io, plan2, quick)
  assert.deepEqual(wrong, { ok: false, step: 'wrong-account', detail: `Orca started it again on ${HOME_A}` })
})

test('the message and the failure notice after “Continue” to a gone session', () => {
  assert.equal(resumeText(), '继续。你之前的进程已经结束，在后台跑的命令或子 agent 也随之停了；还需要的话请重新启动。')
  const failed = resumeFailedNotice({ ok: false, step: 'resume', detail: '' }, { title: 'Port the parser', from: null, to: 'Team B' })
  assert.equal(failed.title, '没能让 Port the parser 在 Team B 接着跑')
  assert.equal(
    failed.body,
    '它停在了所在账号的额度上限，后来它的进程结束了；发了「继续」，但 Orca 没有把它接起来。插件不会再为它重试：请打开这个会话发一条消息。同一个上限下再停下的会话会记在面板里（设置 → 停在上限的会话），不再另发通知。'
  )
  setLang('en')
  try {
    assert.equal(resumeText(), 'Continue. Your previous process has ended, and the background commands or subagents it ran ended with it; start them again if you still need them.')
    assert.equal(resumeFailedNotice({ ok: false, step: 'wrong-account', detail: '' }, { title: 'Port the parser', from: 'Team A', to: 'Team B' }).title, 'Could not continue Port the parser on Team B')
  } finally {
    setLang('zh')
  }
})
