import { execFile } from 'node:child_process'
import { defineSandboxProvider, type ProviderAcquireResult } from '../core/provider.js'
import { SandboxProviderUnavailableError } from '../errors.js'

// Types -----------------------------------------------------------------------
/** Configuration options for `scriptSandboxProvider`. */
export type ScriptSandboxProviderOptions = {
  readonly command: string
  readonly timeoutMs?: number
}

// API -------------------------------------------------------------------------
/** Local CLI script hook provider reading JSON actions on stdin and returning JSON on stdout. */
export const scriptSandboxProvider = defineSandboxProvider<ScriptSandboxProviderOptions>({
  kind: 'script',
  create(options) {
    const command = options.command
    const timeoutMs = options.timeoutMs ?? 60_000

    const runHook = (payload: Record<string, unknown>): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const child = execFile(command, [], { timeout: timeoutMs }, (error, stdout, stderr) => {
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
        })
        child.stdin?.end(JSON.stringify(payload))
      })

    return {
      async acquire(input): Promise<ProviderAcquireResult> {
        return (await runHook({ action: 'acquire', ...input })) as ProviderAcquireResult
      },

      async status(externalId): Promise<'ready' | 'stopped' | 'missing'> {
        const res = (await runHook({ action: 'status', externalId })) as {
          status: 'ready' | 'stopped' | 'missing'
        }
        return res.status
      },

      async release(externalId): Promise<void> {
        await runHook({ action: 'release', externalId })
      },
    }
  },
})
