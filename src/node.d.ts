// The few Node APIs the worker uses; the plugin's tsconfig has no @types/node.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number; env?: Record<string, string | undefined>; cwd?: string },
    callback: (
      error: (Error & { code?: string | number | null; killed?: boolean; signal?: string | null }) | null,
      stdout: string,
      stderr: string
    ) => void
  ): { stdin?: { end(): void } | null }
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: string): { digest(encoding: 'hex'): string }
  }
}

declare module 'node:fs/promises' {
  export function mkdir(path: string, options: { recursive: boolean }): Promise<unknown>
  export function readdir(path: string): Promise<string[]>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function writeFile(path: string, data: string): Promise<void>
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>
}

declare module 'node:os' {
  export function tmpdir(): string
}

declare const process: {
  env: Record<string, string | undefined>
  platform: string
  execPath: string
  pid: number
  kill(pid: number, signal: number): boolean
}
