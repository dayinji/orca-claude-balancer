// The real UpdateIo (update.ts): GitHub's releases API without a sign-in, and `orca plugin list` /
// `orca plugin update` through Orca's command line tool, which the worker already runs for
// `orca account`. Nothing here sends anything about the person: the GitHub request names only the
// repository, and its User-Agent only the plugin.
import { orcaCli } from './platform'
import { runFile, type RunFailure } from './run'
import { githubRetryMs, installOf, releaseOf, type CheckResult, type CliRun, type UpdateIo } from './update'

/** The plugin's id in its manifest; Orca's key for it is `<publisher>.<id>`. */
const PLUGIN_ID = 'claude-balancer'
/** `orca plugin update` may download and check a repository: give it what Orca gives an install. */
const UPDATE_TIMEOUT_MS = 10 * 60_000
const LIST_TIMEOUT_MS = 30_000
const GITHUB_TIMEOUT_MS = 15_000
const USER_AGENT = 'claude-balancer-update-check'

function runCli(args: string[], timeoutMs: number): Promise<CliRun> {
  let cli: string
  try {
    cli = orcaCli()
  } catch (error) {
    return Promise.resolve({ exitCode: null, signal: null, timedOut: false, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
  }
  return runFile(cli, args, { timeoutMs, maxBuffer: 16 * 1024 * 1024 }).then(
    (stdout): CliRun => ({ exitCode: 0, signal: null, timedOut: false, stdout, stderr: '' }),
    (failure: RunFailure): CliRun => ({
      exitCode: typeof failure.code === 'number' ? failure.code : null,
      signal: failure.signal ?? null,
      // The CLI is ended only at the deadline here (or for a full buffer, which is no timeout).
      timedOut: failure.killed === true && failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      stdout: failure.stdout ?? '',
      stderr: failure.stderr || (typeof failure.code === 'string' ? failure.message : '')
    })
  )
}

/** This module's file on disk: Orca keeps an installed plugin in a folder named by its content hash. */
function selfPath(): string {
  try {
    return decodeURIComponent(new URL(import.meta.url).pathname)
  } catch {
    return ''
  }
}

export const realUpdateIo: UpdateIo = {
  async install() {
    const run = await runCli(['plugin', 'list', '--json'], LIST_TIMEOUT_MS)
    try {
      const json = JSON.parse(run.stdout)
      return json?.ok === true ? installOf(json.result?.plugins, { path: selfPath(), id: PLUGIN_ID }) : null
    } catch {
      return null
    }
  },

  async latest(repo, etag): Promise<CheckResult> {
    let response: Response
    try {
      response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': USER_AGENT,
          ...(etag ? { 'If-None-Match': etag } : {})
        },
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS)
      })
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    }
    if (response.status === 304) return { kind: 'not-modified' }
    if (response.status === 404) return { kind: 'none' }
    if (response.status === 403 || response.status === 429) {
      return { kind: 'limited', retryAfterMs: githubRetryMs(response.headers.get('retry-after'), response.headers.get('x-ratelimit-reset'), Date.now()) }
    }
    if (!response.ok) return { kind: 'error', message: `GitHub answered ${response.status}` }
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      return { kind: 'error', message: 'GitHub answered something that is not JSON' }
    }
    return { kind: 'release', release: releaseOf(body, repo), etag: response.headers.get('etag') }
  },

  update(pluginKey) {
    return runCli(['plugin', 'update', pluginKey, '--json'], UPDATE_TIMEOUT_MS)
  },

  later(ms, fn) {
    const timer = setTimeout(fn, ms)
    return () => clearTimeout(timer)
  }
}
