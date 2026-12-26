// runFile over real programs (`/bin/sh -c`): the deadline holds even for a program that ignores
// SIGTERM, as a Claude Code stuck in its shutdown would. Node's own execFile timeout would wait
// for such a program for as long as it runs.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'
import { runFile, type RunFailure } from './run'

const posix = process.platform !== 'win32'

/** assert.rejects' check, over the RunFailure. */
const failed = (check: (e: RunFailure) => boolean) => (error: unknown) => check(error as RunFailure)

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Waits until `file` holds a pid (the shell wrote it), at most 3 s. */
async function pidIn(file: string): Promise<number> {
  for (let i = 0; i < 60; i++) {
    const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim())
    if (pid > 0) return pid
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return 0
}

test('runFile answers with what the program printed', async () => {
  if (!posix) return
  assert.equal(await runFile('/bin/sh', ['-c', 'echo hi'], { timeoutMs: 5_000 }), 'hi\n')
})

test('runFile rejects with the exit code and what the program printed', async () => {
  if (!posix) return
  await assert.rejects(
    runFile('/bin/sh', ['-c', `echo out; echo "error: unknown option '--x'" >&2; exit 2`], { timeoutMs: 5_000 }),
    failed((e) => e.code === 2 && e.killed === false && e.stdout === 'out\n' && /unknown option/.test(e.stderr))
  )
})

test('runFile rejects for a program that is not there', async () => {
  await assert.rejects(runFile('/nonexistent/claude', ['--version'], { timeoutMs: 5_000 }), failed((e) => e.code === 'ENOENT' && e.killed === false))
})

test('a program that ends on SIGTERM at the deadline counts as timed out', async () => {
  if (!posix) return
  const started = Date.now()
  await assert.rejects(runFile('/bin/sh', ['-c', 'sleep 30'], { timeoutMs: 500, graceMs: 3_000 }), failed((e) => e.killed === true && e.signal === 'SIGTERM'))
  assert.ok(Date.now() - started < 2_500, `answered right after SIGTERM (${Date.now() - started} ms)`)
})

test('a program that ignores SIGTERM is killed, and the caller is answered within the grace period', async () => {
  if (!posix) return
  const dir = await mkdtemp(`${tmpdir()}/cb-run-`)
  const started = Date.now()
  try {
    const run = runFile('/bin/sh', ['-c', `trap '' TERM; echo $$ > ${dir}/pid; while :; do sleep 1; done`], { timeoutMs: 800, graceMs: 500 })
    const pid = await pidIn(`${dir}/pid`)
    await assert.rejects(run, failed((e) => e.killed === true && e.signal === 'SIGKILL' && /did not end/.test(e.message)))
    assert.ok(Date.now() - started < 3_000, `answered after ${Date.now() - started} ms`)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(pid > 0 && !alive(pid), 'it was killed')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the deadline also ends what the program started (its process group)', async () => {
  if (!posix) return
  const dir = await mkdtemp(`${tmpdir()}/cb-run-`)
  try {
    const run = runFile('/bin/sh', ['-c', `sleep 30 & echo $! > ${dir}/child; wait`], { timeoutMs: 800, graceMs: 500 })
    const child = await pidIn(`${dir}/child`)
    await assert.rejects(run, failed((e) => e.killed === true))
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(child > 0 && !alive(child), 'the background child is gone too')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('output past maxBuffer ends the program', async () => {
  if (!posix) return
  await assert.rejects(
    runFile('/bin/sh', ['-c', 'while :; do echo xxxxxxxxxxxxxxxx; done'], { timeoutMs: 5_000, maxBuffer: 1_000, graceMs: 500 }),
    failed((e) => e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && e.killed === true)
  )
})

test('closeStdin ends stdin, so a program reading it does not wait', async () => {
  if (!posix) return
  assert.equal(await runFile('/bin/cat', [], { timeoutMs: 2_000, closeStdin: true }), '')
})
