// The real StuckIo (stuck.ts): reads processes with `ps`, ends one with SIGTERM, messages a chat
// with the `orca agent send` CLI, and keeps time with setTimeout. Only stuck.ts's rules decide
// which process; this file checks once more, right before the signal, that the pid is still that
// same process.
import { execFile } from 'node:child_process'
import { chatProcessesOf, configDirOf, parsePs, sessionOf, shellsUnder, type ChatProcess, type Proc, type StuckIo } from './stuck'

const ORCA_FALLBACK = '/Applications/Orca.app/Contents/Resources/bin/orca'
const SIGTERM = 15

function run(file: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    // LC_ALL=C keeps `ps`'s start times in one fixed format.
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
      if (error) reject(error)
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

async function describe(proc: Proc, all: readonly Proc[]): Promise<ChatProcess> {
  const model = /\s--model[= ](\S+)/.exec(proc.command)?.[1] ?? null
  return {
    ...proc,
    sessionId: sessionOf(proc.command) ?? '',
    configDir: await configDir(proc),
    model,
    shells: shellsUnder(all, proc.pid)
  }
}

/** The same process: same pid, start time and command line. */
function same(a: Proc, b: Proc): boolean {
  return a.pid === b.pid && a.started === b.started && a.command === b.command
}

export const realStuckIo: StuckIo = {
  async find(sessionId) {
    const all = await processes()
    return await Promise.all(chatProcessesOf(all, sessionId).map((p) => describe(p, all)))
  },

  async terminate(proc) {
    const now = (await processes()).find((p) => p.pid === proc.pid)
    if (!now || !same(now, proc)) return false
    if ((await configDir(now)) !== proc.configDir) return false
    process.kill(proc.pid, SIGTERM)
    return true
  },

  async alive(proc) {
    const now = (await processes()).find((p) => p.pid === proc.pid)
    return !!now && same(now, proc)
  },

  async send(orcaSessionId, text) {
    const cli = process.env.ORCA_CLI_COMMAND || ORCA_FALLBACK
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
