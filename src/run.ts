// Running another program with a deadline that holds. Node's own `timeout` (execFile) only sends
// SIGTERM and then waits for the program to exit: a program that does not end on SIGTERM keeps its
// caller waiting for as long as it runs. Here the program gets SIGTERM at the deadline (its whole
// process group, off Windows), SIGKILL a few seconds later, and the caller has its answer then at
// the latest. Used for every program the plugin runs: Claude Code, `orca`, `security`, `ps`, `lsof`.
import { spawn } from 'node:child_process'

/** Between the deadline's SIGTERM and SIGKILL; the answer comes by then at the latest. */
export const KILL_GRACE_MS = 3_000

export type RunOptions = {
  timeoutMs: number
  env?: Record<string, string | undefined>
  cwd?: string
  /** The most stdout (and, apart, stderr) kept, in characters; past it the program is ended. */
  maxBuffer?: number
  /** End its stdin at once (Claude Code waits on an open stdin before a print-mode turn). */
  closeStdin?: boolean
  /** Test hooks: the system (`process.platform`), and the wait between SIGTERM and SIGKILL. */
  platform?: string
  graceMs?: number
}

/** How a run failed, with what the program printed: `code` is its exit code, or Node's code
 *  (`ENOENT`, `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`); `killed` when the deadline ended it (or its
 *  output outgrew the buffer); `signal` what ended it. */
export type RunFailure = Error & {
  code: string | number | null
  killed: boolean
  signal: string | null
  stdout: string
  stderr: string
}

function failure(message: string, fields: { code?: string | number | null; killed?: boolean; signal?: string | null; stdout?: string; stderr?: string }): RunFailure {
  return Object.assign(new Error(message), {
    code: fields.code ?? null,
    killed: fields.killed === true,
    signal: fields.signal ?? null,
    stdout: fields.stdout ?? '',
    stderr: fields.stderr ?? ''
  })
}

/** Runs `file` with `args` (no shell); resolves with its stdout, rejects with a RunFailure.
 *  Settles within `timeoutMs` plus the grace period whatever the program does. */
export function runFile(file: string, args: readonly string[], options: RunOptions): Promise<string> {
  const posix = (options.platform ?? process.platform) !== 'win32'
  const graceMs = options.graceMs ?? KILL_GRACE_MS
  const maxBuffer = options.maxBuffer ?? 4 * 1024 * 1024
  const name = file.split(/[\\/]/).pop() || file
  return new Promise((resolve, reject) => {
    let settled = false
    let timedOut = false
    let overflow = false
    let stdout = ''
    let stderr = ''
    let deadline: ReturnType<typeof setTimeout> | undefined
    let grace: ReturnType<typeof setTimeout> | undefined
    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      clearTimeout(grace)
      done()
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(options.env ? { env: options.env } : {}),
        ...(options.cwd ? { cwd: options.cwd } : {}),
        // Its own process group, so the deadline ends whatever it started too. Not on Windows,
        // where a detached program gets a console window of its own.
        ...(posix ? { detached: true } : { windowsHide: true })
      })
    } catch (error) {
      const e = error as { message?: unknown; code?: unknown }
      reject(failure(String(e?.message ?? error), { code: typeof e?.code === 'string' ? e.code : null }))
      return
    }
    const signal = (sig: 'SIGTERM' | 'SIGKILL') => {
      if (posix && child.pid) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch {
          // The group is gone: signal the program itself.
        }
      }
      try {
        child.kill(sig)
      } catch {
        // Already gone.
      }
    }
    const stop = () => {
      signal('SIGTERM')
      grace = setTimeout(() => {
        signal('SIGKILL')
        child.stdout?.destroy()
        child.stderr?.destroy()
        settle(() =>
          reject(
            failure(`${name} did not end within ${graceMs / 1000}s of being stopped`, {
              code: overflow ? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' : null,
              killed: true,
              signal: 'SIGKILL',
              stdout,
              stderr
            })
          )
        )
      }, graceMs)
    }
    const collect = (which: 'out' | 'err') => (chunk: unknown) => {
      if (overflow) return
      const text = String(chunk)
      if (which === 'out') stdout += text
      else stderr += text
      if ((which === 'out' ? stdout : stderr).length > maxBuffer) {
        overflow = true
        stop()
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', collect('out'))
    child.stderr?.on('data', collect('err'))
    // A program that ends before reading its stdin must not make the pipe's EPIPE an uncaught error.
    child.stdin?.on('error', () => {})
    child.on('error', (error: { message?: unknown; code?: unknown }) => {
      settle(() => reject(failure(String(error?.message ?? error), { code: typeof error?.code === 'string' ? error.code : null, stdout, stderr })))
    })
    child.on('close', (code: number | null, sig: string | null) => {
      if (code === 0 && !overflow) return settle(() => resolve(stdout))
      const why = overflow ? `${name}: output over ${maxBuffer} characters` : timedOut ? `${name} timed out after ${options.timeoutMs / 1000}s` : `${name} failed (${code !== null ? `exit ${code}` : `signal ${sig}`})`
      settle(() =>
        reject(
          failure(`${why}${stderr.trim() ? `\n${stderr.trim()}` : ''}`, {
            code: overflow ? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' : code,
            killed: timedOut || overflow,
            signal: sig,
            stdout,
            stderr
          })
        )
      )
    })
    deadline = setTimeout(() => {
      timedOut = true
      stop()
    }, options.timeoutMs)
    if (options.closeStdin) child.stdin?.end()
  })
}
