import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import {
  buildCleanEnv,
  CLI_DIST_ENTRYPOINT,
  createE2EContext,
  type E2ETestContext,
} from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const contexts: E2ETestContext[] = []
const stoppers: Array<() => void> = []

// Tests -----------------------------------------------------------------------
describe('given a built @difflab/difflab-cli with embedded dist/web/', () => {
  it('when starting the local server with difflab server up --no-open and no auth env vars, then it launches embedded dist/web on 127.0.0.1 with auth disabled', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'server', 'local-default-no-auth')
    contexts.push(ctx)

    // Act
    const url = await startServerUp(ctx, {})
    const healthRes = await fetch(`${url}/api/health`)
    const healthJson = (await healthRes.json()) as {
      ok: boolean
      mode: string
      authProvider: string
      auth: { authenticated: boolean; user: { organizationId: string; via: string } | null }
    }
    const workspacesRes = await fetch(`${url}/api/workspaces`)
    await writeFile(join(ctx.rootDir, 'health-local.json'), JSON.stringify(healthJson, null, 2))

    // Assert
    expect(healthRes.status).toBe(200)
    expect(healthJson.ok).toBe(true)
    expect(healthJson.mode).toBe('local')
    expect(healthJson.authProvider).toBe('local')
    expect(healthJson.auth.authenticated).toBe(true)
    expect(healthJson.auth.user?.organizationId).toBe('local')
    expect(healthJson.auth.user?.via).toBe('loopback')
    expect(workspacesRes.status).toBe(200)
  }, 20000)

  it('when starting the server with token auth env vars, then /api/projects enforces Bearer auth', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'server', 'env-configured-token-auth')
    contexts.push(ctx)

    // Act
    const url = await startServerUp(ctx, {
      DIFFLAB_AUTH_PROVIDER: 'token',
      DIFFLAB_API_TOKEN: 'server-up-secret',
    })
    const unauthRes = await fetch(`${url}/api/projects`)
    const authRes = await fetch(`${url}/api/projects`, {
      headers: {
        authorization: 'Bearer server-up-secret',
        'x-difflab-workspace': 'ws-self',
      },
    })

    // Assert
    expect(unauthRes.status).toBe(401)
    expect(authRes.status).toBe(200)
  }, 20000)

  it('when starting a detached server with difflab server up --detach and stopping it with difflab server down, then the server starts and stops cleanly', async () => {
    // Arrange
    const ctx = await createE2EContext('cli', 'server', 'detach-up-and-down')
    contexts.push(ctx)

    // Act
    const up = await runDistCli(ctx, ['server', 'up', '--detach', '--no-open'])
    const match = up.stdout.match(/Difflab server ready at (http:\/\/127\.0\.0\.1:\d+)/)
    expect(up.exitCode).toBe(0)
    expect(match).not.toBeNull()
    const url = match![1]!
    const healthBefore = await fetch(`${url}/api/health`)
    const down = await runDistCli(ctx, ['server', 'down'])
    const secondDown = await runDistCli(ctx, ['server', 'down'])
    let reachableAfter = true
    try {
      await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(300) })
    } catch {
      reachableAfter = false
    }

    // Assert
    expect(healthBefore.status).toBe(200)
    expect(down.exitCode).toBe(0)
    expect(down.stdout).toContain('Stopped Difflab server')
    expect(secondDown.exitCode).toBe(0)
    expect(secondDown.stdout).toContain('No running Difflab server found.')
    expect(reachableAfter).toBe(false)
  }, 20000)
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  while (stoppers.length > 0) {
    stoppers.pop()?.()
  }
  while (contexts.length > 0) {
    await contexts.pop()?.cleanup()
  }
})

// Helpers ---------------------------------------------------------------------
async function runDistCli(
  ctx: E2ETestContext,
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const result = await new Promise<{ exitCode: number; stdout: string; stderr: string }>(
    (resolveRun, rejectRun) => {
      const child = spawn(process.execPath, [CLI_DIST_ENTRYPOINT, ...args], {
        cwd: ctx.workspaceDir,
        env: buildCleanEnv({ DIFFLAB_HOME: ctx.difflabHome, DIFFLAB_LOG: 'debug' }),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.once('error', rejectRun)
      child.once('exit', (code) => resolveRun({ exitCode: code ?? 1, stdout, stderr }))
    },
  )
  const lines = [
    `=== ${new Date().toISOString()} ===`,
    `$ difflab ${args.join(' ')}`,
    `exit_code: ${result.exitCode}`,
  ]
  if (result.stdout) lines.push('--- stdout ---', result.stdout.trimEnd())
  if (result.stderr) lines.push('--- stderr ---', result.stderr.trimEnd())
  lines.push('')
  await ctx.appendCliLog(`${lines.join('\n')}\n`)
  return result
}

async function startServerUp(
  ctx: E2ETestContext,
  envOverrides: Record<string, string | undefined>,
): Promise<string> {
  const child = spawn(process.execPath, [CLI_DIST_ENTRYPOINT, 'server', 'up', '--no-open'], {
    cwd: ctx.workspaceDir,
    env: buildCleanEnv({
      DIFFLAB_HOME: ctx.difflabHome,
      DIFFLAB_LOG: 'debug',
      ...envOverrides,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  stoppers.push(() => child.kill('SIGTERM'))

  return await new Promise<string>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`Timed out. stderr=${stderr}`)), 15000)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      void ctx.appendCliLog(chunk.toString('utf8'))
      const match = stdout.match(/Difflab server ready at (http:\/\/127\.0\.0\.1:\d+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1]!)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      void ctx.appendApiLog(chunk.toString('utf8'))
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`CLI exited early (${code}). stderr=${stderr}`))
    })
  })
}
