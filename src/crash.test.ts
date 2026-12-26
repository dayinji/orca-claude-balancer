// What the worker keeps of an error nothing caught, and the guard over Orca's handlers, with a fake
// process in place of Node's (Orca's host is only met for real in a running Orca).
import { assert, test } from 'orca/testing'
import {
  burst,
  CRASH_SHOWN_MS,
  crashLine,
  crashOf,
  EXCEPTION_BURST,
  EXCEPTION_BURST_MS,
  guardProcess,
  makeSteps,
  scrubSecrets,
  shortStack,
  shownCrash,
  storedCrash,
  type ProcessLike,
  type Verdict
} from './crash'

type Listener = (...args: any[]) => void

/** A process as Orca's plugin host has it: one handler of Orca's on each event, which ends it. */
function hostProcess(entry = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/plugin-host-entry.js') {
  const handlers = new Map<string, Listener[]>()
  const orcaSaw: { event: string; error: unknown }[] = []
  const orca = (event: string): Listener => (error: unknown) => orcaSaw.push({ event, error })
  handlers.set('uncaughtException', [orca('uncaughtException')])
  handlers.set('unhandledRejection', [orca('unhandledRejection')])
  const proc: ProcessLike & { emit(event: string, value: unknown): void } = {
    argv: ['/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper', entry],
    listeners: (event) => [...(handlers.get(event) ?? [])],
    on(event, listener) {
      handlers.set(event, [...(handlers.get(event) ?? []), listener])
    },
    removeListener(event, listener) {
      handlers.set(event, (handlers.get(event) ?? []).filter((l) => l !== listener))
    },
    emit(event, value) {
      for (const listener of handlers.get(event) ?? []) listener(value)
    }
  }
  return { proc, orcaSaw, handlers }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('a record holds no token, email address, long opaque string or home folder name', () => {
  const text = scrubSecrets(
    'request failed for someone@example.com: Authorization: Bearer abcdefgh12345678 token=sk-ant-oat01-AbC_dEf-123 at /Users/someone/Library/x.js and C:\\Users\\Someone\\x.js ' +
      'key=' +
      'Q'.repeat(48)
  )
  assert.ok(!/someone|Someone|abcdefgh12345678|sk-ant|QQQQ/.test(text))
  assert.match(text, /\[email\]/)
  assert.match(text, /Bearer \[redacted\]/)
  assert.match(text, /~\/Library\/x\.js/)
  const record = crashOf(new Error('no sign-in for someone@example.com in /home/someone/.claude'), 'rejection', false, [], '1.3.30', 1)
  assert.equal(record.message, 'no sign-in for [email] in ~/.claude')
})

test('the stack keeps file names and lines only, at most six frames, with the function when named', () => {
  const error = new Error('boom')
  error.stack = [
    'Error: boom',
    '    at doRefresh (/Users/someone/.orca/plugins/dayinji.claude-balancer/worker.js:120:7)',
    '    at async Promise.all (index 0)',
    '    at /Users/someone/x/run.js:9:3',
    ...Array.from({ length: 8 }, (_, i) => `    at f${i} (file:///tmp/a${i}.js:${i + 1}:2)`)
  ].join('\n')
  const stack = shortStack(error)
  assert.deepEqual(stack.slice(0, 3), ['doRefresh worker.js:120:7', 'run.js:9:3', 'f0 a0.js:1:2'])
  assert.equal(stack.length, 6)
  assert.ok(stack.every((frame) => !frame.includes('someone')))
  assert.deepEqual(shortStack('not an error'), [])
  const thrown = crashOf(Object.assign(new TypeError('x is not a function'), { stack: undefined }), 'exception', true, [], null, 5)
  assert.equal(thrown.message, 'TypeError: x is not a function')
  assert.equal(crashOf('just text', 'rejection', false, [], null, 5).message, 'just text')
})

test('the log line says what kind, where and what was under way', () => {
  const steps = makeSteps(() => 1000)
  const endRefresh = steps.begin('refresh')
  steps.begin('renew')
  const error = new Error('spawn claude ENOENT')
  error.stack = 'Error: spawn claude ENOENT\n    at run (/x/run.js:3:4)'
  const record = crashOf(error, 'rejection', false, makeSteps(() => 0).list(), null, 1)
  assert.equal(crashLine(record), 'unhandled rejection: spawn claude ENOENT at run run.js:3:4; doing: nothing under way')
  const doing = steps.list(1000 + 26 * 60_000)
  assert.deepEqual(doing, [
    { step: 'refresh', forMs: 26 * 60_000 },
    { step: 'renew', forMs: 26 * 60_000 }
  ])
  assert.match(crashLine({ ...record, steps: doing }), /doing: refresh \(26 min\) > renew \(26 min\)$/)
  endRefresh()
  assert.deepEqual(steps.list(1000).map((s) => s.step), ['renew'])
})

test('what is stored is read back only when it looks like a record; the panel shows one the worker ended on, for a day', () => {
  assert.equal(storedCrash(null), null)
  assert.equal(storedCrash({ at: 'x' }), null)
  const record = storedCrash({ at: 10, kind: 'rejection', exited: true, message: 'm', stack: ['a.js:1:1', 3], steps: [{ step: 'refresh', forMs: 5 }, { nope: 1 }], version: '1.3.30' })
  assert.deepEqual(record, { at: 10, kind: 'rejection', exited: true, message: 'm', stack: ['a.js:1:1'], steps: [{ step: 'refresh', forMs: 5 }], version: '1.3.30' })
  assert.equal(shownCrash(record, 10 + CRASH_SHOWN_MS - 1), record)
  assert.equal(shownCrash(record, 10 + CRASH_SHOWN_MS), null)
  assert.equal(shownCrash({ ...record!, exited: false }, 11), null, 'an error the worker went on after is not shown')
})

test(`${EXCEPTION_BURST} uncaught exceptions within ${EXCEPTION_BURST_MS / 60_000} minutes end the worker; spread out, they do not`, () => {
  const times: number[] = []
  for (let i = 0; i < EXCEPTION_BURST - 1; i++) assert.equal(burst(times, i * 60_000), false)
  assert.equal(burst(times, 5 * 60_000), true)
  const spread: number[] = []
  for (let i = 0; i < 20; i++) assert.equal(burst(spread, i * 3 * 60_000), false)
})

test("in Orca's host the guard takes over both handlers: a rejection is heard and the worker goes on", async () => {
  const { proc, orcaSaw, handlers } = hostProcess()
  const heard: string[] = []
  const restore = guardProcess(proc, (error, kind) => {
    heard.push(`${kind}: ${(error as Error).message}`)
    return { exit: false }
  })
  assert.equal(handlers.get('unhandledRejection')!.length, 1)
  proc.emit('unhandledRejection', new Error('fetch failed'))
  proc.emit('uncaughtException', new Error('socket hang up'))
  await tick()
  assert.deepEqual(heard, ['rejection: fetch failed', 'exception: socket hang up'])
  assert.deepEqual(orcaSaw, [], "Orca's handlers, which end the worker, are not called")
  restore()
  proc.emit('unhandledRejection', new Error('after'))
  assert.equal(orcaSaw.length, 1, "restored: Orca's handler hears it again")
  assert.equal(handlers.get('unhandledRejection')!.length, 1)
})

test("an error that ends the worker goes to Orca's handler only once its record is written", async () => {
  const { proc, orcaSaw } = hostProcess()
  let written: () => void = () => {}
  const ready = new Promise<void>((resolve) => {
    written = resolve
  })
  let calls = 0
  guardProcess(proc, (): Verdict => {
    calls++
    return { exit: true, ready }
  })
  const error = new Error('cannot read properties of undefined')
  proc.emit('uncaughtException', error)
  proc.emit('uncaughtException', new Error('a second one while ending'))
  await tick()
  assert.deepEqual(orcaSaw, [], 'waits for the write')
  written()
  await tick()
  await tick()
  assert.deepEqual(orcaSaw, [{ event: 'uncaughtException', error }])
  assert.equal(calls, 1, 'nothing more is decided once it ends')
})

test('a decision that throws keeps the worker going; outside Orca the guard puts nothing in', async () => {
  const { proc, orcaSaw } = hostProcess()
  guardProcess(proc, () => {
    throw new Error('storage gone')
  })
  proc.emit('unhandledRejection', new Error('x'))
  await tick()
  assert.deepEqual(orcaSaw, [])
  const runner = hostProcess('/usr/local/bin/node-test-runner.js')
  const restore = guardProcess(runner.proc, () => ({ exit: false }))
  assert.equal(runner.handlers.get('unhandledRejection')!.length, 1)
  runner.proc.emit('unhandledRejection', new Error('y'))
  assert.equal(runner.orcaSaw.length, 1, "the runner's own handler still hears it")
  restore()
})
