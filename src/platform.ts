// What works on which system. The worker and the panel both ask, from the platform the worker runs
// on (`process.platform`, carried to the panel in the snapshot).

/** Whether the plugin can read each account's Claude sign-in here: from the macOS keychain, or
 *  on Windows from `.credentials.json` in the account's config dir. */
export function readsSignIn(platform: string | undefined): boolean {
  return platform === 'darwin' || platform === 'win32'
}

/** Whether "Continue stuck sessions" can run here: it reads processes with `ps` and `lsof` and
 *  ends them with POSIX signals, so macOS only for now. */
export function movesStuckSessions(platform: string | undefined): boolean {
  return platform === 'darwin'
}

/** Orca's command line when Orca does not name it (`ORCA_CLI_COMMAND`): in the app bundle on
 *  macOS; on Windows next to Orca.exe, which runs the plugin's worker (`execPath`), in its
 *  `resources\bin`, or else in the usual per-user install. Null when there is no such place to
 *  look (no LOCALAPPDATA): never a path relative to the drive root, which anyone could create. */
export function orcaCliFallback(env: Record<string, string | undefined>, platform: string, execPath: string): string | null {
  if (platform !== 'win32') return '/Applications/Orca.app/Contents/Resources/bin/orca'
  let dir: string
  if (/[\\/]orca\.exe$/i.test(execPath)) dir = execPath.replace(/[\\/][^\\/]+$/, '')
  else if (env.LOCALAPPDATA) dir = `${env.LOCALAPPDATA.replace(/[\\/]+$/, '')}\\Programs\\orca`
  else return null
  return `${dir}\\resources\\bin\\orca.exe`
}

/** Orca's command line for this worker; throws when it cannot be found. */
export function orcaCli(): string {
  const cli = process.env.ORCA_CLI_COMMAND || orcaCliFallback(process.env, process.platform, process.execPath)
  if (!cli) throw new Error("Orca's command line not found: ORCA_CLI_COMMAND is not set")
  return cli
}
