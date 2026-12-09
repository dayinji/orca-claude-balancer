// The real StuckIo (stuck.ts): reads processes with `ps` and where their background shells write
// with `lsof`, ends a process with SIGTERM (or SIGKILL, so its background commands live on), stops
// a shell's process group, messages a chat with the `orca agent send` CLI, and keeps time with
// setTimeout. Only stuck.ts's rules decide which process; this file checks once more, right before
// each signal, that the pid is still that same process.
import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import {
  chatProcessesOf,
  classifyShell,
  configDirOf,
  parseLsof,
  parsePs,
  sessionOf,
  shellProcsUnder,
  type ChatProcess,
  type Proc,
  type Shell,
  type StuckIo
} from './stuck'
import { orcaCli } from './platform'

const SIGTERM = 15
const SIGKILL = 9

/** Runs `file`; its output, or an error. With `partial`, output it printed before failing counts
 *  (lsof exits 1 when one of the processes asked about is gone). */
function run(file: string, args: string[], timeoutMs = 15_000, partial = false): Promise<string> {
  return new Promise((resolve, reject) => {
    // LC_ALL=C keeps `ps`'s start times in one fixed format.
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
      if (error && !(partial && String(stdout).trim())) reject(error)
      else resolve(String(stdout))
    })
  })
}

async function processes(): Promise<Proc[]> {
  return parsePs(await run('ps', ['-A', '-ww', '-o', 'pid=,ppid=,lstart=,command=']))
}

/** The process's CLAUDE_CONFIG_DIR, read from its environment. */
async function configDir(proc: Proc): Promise<string | null> {
  try {
    const withEnv = (await run('ps', ['eww', '-o', 'command=', '-p', String(proc.pid)])).replace(/\n+$/, '')
    return configDirOf(withEnv, proc.command)
  } catch {
    return null
  }
}

/** Where each of `pids` writes its standard output; empty when lsof could not tell. */
async function stdoutOf(pids: number[]): Promise<Map<number, { type: string; name: string }>> {
  if (pids.length === 0) return new Map()
  try {
    return parseLsof(await run('/usr/sbin/lsof', ['-w', '-a', '-p', pids.join(','), '-d', '1', '-Fptn'], 15_000, true))
  } catch {
    return new Map()
  }
}

async function describe(proc: Proc, all: readonly Proc[]): Promise<ChatProcess> {
  const model = /\s--model[= ](\S+)/.exec(proc.command)?.[1] ?? null
  const shells = shellProcsUnder(all, proc.pid)
  const out = await stdoutOf(shells.map((s) => s.pid))
  return {
    ...proc,
    sessionId: sessionOf(proc.command) ?? '',
    configDir: await configDir(proc),
    model,
    shells: shells.length,
    background: shells.map((s) => classifyShell(s, out.get(s.pid)))
  }
}

/** `proc` as it is now, if its pid is still that same process with the same config dir. */
async function stillSame(proc: ChatProcess): Promise<boolean> {
  const now = (await processes()).find((p) => p.pid === proc.pid)
  if (!now || !same(now, proc)) return false
  return (await configDir(now)) === proc.configDir
}

/** The process group of `pid`, from `ps -o pgid=`; null when it is gone. */
async function groupOf(pid: number): Promise<number | null> {
  try {
    const out = (await run('ps', ['-o', 'pgid=', '-p', String(pid)])).trim()
    return /^\d+$/.test(out) ? Number(out) : null
  } catch {
    return null
  }
}

/** The same process: same pid, start time and command line. */
function same(a: Proc, b: Proc): boolean {
  return a.pid === b.pid && a.started === b.started && a.command === b.command
}

/** Whether `pid` runs (EPERM: it does, but is not ours to signal). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: unknown })?.code === 'EPERM'
  }
}

/** Which of `homes` a live Claude Code process runs `sessionId` from. Claude Code lists each
 *  running session as `<home>/sessions/<pid>.json` holding its `sessionId`; a file whose pid no
 *  longer runs is left over and does not count. Reads only that field. */
export async function sessionHomes(sessionId: string, homes: readonly string[], alive: (pid: number) => boolean = pidAlive): Promise<string[]> {
  const found: string[] = []
  for (const home of homes) {
    let names: string[]
    try {
      names = await readdir(`${home}/sessions`)
    } catch {
      continue
    }
    for (const name of names) {
      const m = /^(\d+)\.json$/.exec(name)
      if (!m) continue
      let listed: unknown
      try {
        listed = JSON.parse(await readFile(`${home}/sessions/${name}`, 'utf8'))?.sessionId
      } catch {
        continue
      }
      if (listed === sessionId && alive(Number(m[1]))) {
        found.push(home)
        break
      }
    }
  }
  return found
}

export const realStuckIo: StuckIo = {
  sessionHomes: (sessionId, homes) => sessionHomes(sessionId, homes),

  async find(sessionId) {
    const all = await processes()
    return await Promise.all(chatProcessesOf(all, sessionId).map((p) => describe(p, all)))
  },

  async terminate(proc) {
    if (!(await stillSame(proc))) return false
    process.kill(proc.pid, SIGTERM)
    return true
  },

  async kill(proc) {
    if (!(await stillSame(proc))) return false
    process.kill(proc.pid, SIGKILL)
    return true
  },

  async stop(shell: Shell) {
    const now = (await processes()).find((p) => p.pid === shell.pid)
    if (!now || !same(now, shell)) return false
    // Claude Code starts each shell as the leader of its own group; anything else is left alone.
    if ((await groupOf(shell.pid)) !== shell.pid) return false
    try {
      process.kill(-shell.pid, SIGTERM)
      return true
    } catch {
      return false
    }
  },

  async alive(proc) {
    const now = (await processes()).find((p) => p.pid === proc.pid)
    return !!now && same(now, proc)
  },

  async send(orcaSessionId, text) {
    const cli = orcaCli()
    const out = await run(cli, ['agent', 'send', `orca_session_id:${orcaSessionId}`, text, '--json'], 30_000)
    const parsed = JSON.parse(out)
    if (!parsed.ok) throw new Error(parsed.error?.message ?? 'orca agent send failed')
  },

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  },

  later(ms, fn) {
    const timer = setTimeout(fn, ms)
    return () => clearTimeout(timer)
  }
}
