// The few Node APIs the worker uses; the plugin's tsconfig has no @types/node.
declare module 'node:child_process' {
  type Readable = { setEncoding(encoding: 'utf8'): void; on(event: 'data', listener: (chunk: unknown) => void): void; destroy(): void }
  export function spawn(
    file: string,
    args: readonly string[],
    options: {
      stdio?: readonly ('pipe' | 'ignore')[]
      env?: Record<string, string | undefined>
      cwd?: string
      detached?: boolean
      windowsHide?: boolean
    }
  ): {
    pid?: number
    stdin: { end(): void; on(event: 'error', listener: (error: unknown) => void): void } | null
    stdout: Readable | null
    stderr: Readable | null
    kill(signal?: string): boolean
    on(event: 'error', listener: (error: { message?: unknown; code?: unknown }) => void): void
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): void
  }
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
  argv: string[]
  kill(pid: number, signal: number | string): boolean
  listeners(event: string): ((...args: any[]) => void)[]
  on(event: string, listener: (...args: any[]) => void): unknown
  removeListener(event: string, listener: (...args: any[]) => void): unknown
}
