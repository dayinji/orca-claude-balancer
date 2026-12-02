// The few Node APIs the worker uses; the plugin's tsconfig has no @types/node.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number; env?: Record<string, string | undefined> },
    callback: (error: (Error & { code?: string | number }) | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: string): { digest(encoding: 'hex'): string }
  }
}

declare const process: { env: Record<string, string | undefined>; platform: string }
