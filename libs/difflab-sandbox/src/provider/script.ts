import { execFile } from 'node:child_process'
import type { SandboxProviderKind } from 'difflab-db'
import { SandboxProviderUnavailableError } from '../errors.js'
import type { ProviderAcquireInput, ProviderAcquireResult, SandboxProvider } from './contract.js'

// Types -----------------------------------------------------------------------
/** Configuration options for `ScriptSandboxProvider`. */
export type ScriptSandboxProviderOptions = {
  readonly command: string
  readonly timeoutMs?: number
}

// API -------------------------------------------------------------------------
/** Local CLI script hook provider reading JSON actions on stdin and returning JSON on stdout. */
export class ScriptSandboxProvider implements SandboxProvider {
  readonly kind: SandboxProviderKind = 'script'
  private readonly command: string
  private readonly timeoutMs: number

  constructor(options: ScriptSandboxProviderOptions) {
    this.command = options.command
    this.timeoutMs = options.timeoutMs ?? 60_000
  }

  /** Invoke the configured script with `{ action: 'acquire', ...input }` on stdin. */
  async acquire(input: ProviderAcquireInput): Promise<ProviderAcquireResult> {
    return (await this.runHook({ action: 'acquire', ...input })) as ProviderAcquireResult
  }

  /** Invoke the configured script with `{ action: 'status', externalId }` on stdin. */
  async status(externalId: string): Promise<'ready' | 'stopped' | 'missing'> {
    const res = (await this.runHook({ action: 'status', externalId })) as {
      status: 'ready' | 'stopped' | 'missing'
    }
    return res.status
  }

  /** Invoke the configured script with `{ action: 'release', externalId }` on stdin. */
  async release(externalId: string): Promise<void> {
    await this.runHook({ action: 'release', externalId })
  }

  private runHook(payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.command,
        [],
        { timeout: this.timeoutMs },
        (error, stdout, stderr) => {
          if (error) {
            reject(
              new SandboxProviderUnavailableError(
                `Sandbox script hook failed: ${stderr.trim() || error.message}`,
                { cause: error },
              ),
            )
            return
          }
          try {
            resolve(JSON.parse(stdout))
          } catch (parseErr) {
            reject(
              new SandboxProviderUnavailableError('Sandbox script hook returned invalid JSON', {
                cause: parseErr,
              }),
            )
          }
        },
      )
      child.stdin?.end(JSON.stringify(payload))
    })
  }
}
