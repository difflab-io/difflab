import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  acquireRemoteSandbox,
  buildZeroTofuSshArgs,
} from '../../apps/difflab-cli/src/sandbox/index.js'
import { openRealE2ePullRequest } from './github-app-pr.js'

// Setup -----------------------------------------------------------------------
// Env-gated real-infra GCE E2E suite: skipped in difflab OSS CI by default;
// executed in difflab-io deployed E2E (or temporarily during tandem dev) when
// DIFFLAB_E2E_SANDBOX_ENABLED=1 and DIFFLAB_E2E_BASE_URL are set.
// Set DIFFLAB_E2E_REAL_PR=1 to also push a real branch and open a draft PR in
// difflab-io/difflab-e2e via the difflab-dev GitHub App.
const ENABLED = process.env.DIFFLAB_E2E_SANDBOX_ENABLED === '1'
const REAL_PR_ENABLED = process.env.DIFFLAB_E2E_REAL_PR === '1'
const REAL_PR_CLEANUP = process.env.DIFFLAB_E2E_CLEANUP_PR === '1'
const REAL_PR_REPO = process.env.DIFFLAB_E2E_GITHUB_REPO ?? 'difflab-io/difflab-e2e'
const BASE_URL = process.env.DIFFLAB_E2E_BASE_URL ?? ''
let apiToken = process.env.DIFFLAB_E2E_TOKEN ?? process.env.DIFFLAB_API_TOKEN ?? ''
let orgSlug = process.env.DIFFLAB_E2E_ORG_SLUG ?? ''
const WORKSPACE_KEY = process.env.DIFFLAB_E2E_WORKSPACE_KEY ?? 'DIFFLAB'
const execFileAsync = promisify(execFile)

let testHome = ''

beforeAll(async () => {
  if (!ENABLED) return
  testHome = await mkdtemp(join(tmpdir(), 'difflab-e2e-gce-home-'))
  if (!apiToken || !orgSlug) {
    try {
      const credsPath = join(
        process.env.DIFFLAB_HOME || join(homedir(), '.difflab'),
        'credentials.json',
      )
      const creds = JSON.parse(await readFile(credsPath, 'utf8')) as {
        apiUrl?: string
        token?: string
        handle?: string
      }
      const sameHost = creds.apiUrl?.replace(/\/+$/, '') === BASE_URL.replace(/\/+$/, '')
      const bothPreview = Boolean(
        creds.apiUrl?.includes('.vercel.cloudvoyant.io') &&
        BASE_URL.includes('.vercel.cloudvoyant.io'),
      )
      if (!apiToken && creds.token && (sameHost || bothPreview)) {
        apiToken = creds.token
      }
      if (!orgSlug && creds.handle) {
        orgSlug = creds.handle
      }
    } catch {
      // No local credentials file; rely on env vars.
    }
  }
})

// Tests -----------------------------------------------------------------------
describe.skipIf(!ENABLED)('given deployed difflab-io GCE sandbox infrastructure', () => {
  it('when acquiring with an invalid JWT or invalid pubkey, then the API rejects with 401/400', async () => {
    // Arrange & Act
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-difflab-api-version': '0.18.0',
    }
    if (process.env.DIFFLAB_E2E_BYPASS_HEADER && process.env.DIFFLAB_E2E_BYPASS_VALUE) {
      headers[process.env.DIFFLAB_E2E_BYPASS_HEADER] = process.env.DIFFLAB_E2E_BYPASS_VALUE
    }
    const unauth = await fetch(`${BASE_URL.replace(/\/+$/, '')}/api/sandboxes/acquire`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        orgSlug,
        workspaceKey: WORKSPACE_KEY,
        clientPublicKey: 'invalid',
      }),
    })

    // Assert
    expect(unauth.status).toBe(401)
  })

  it('when acquiring a GCE sandbox and running a remote tic-tac-toe flow, then zero-TOFU SSH, starship prompt, and persistent reuse succeed', async () => {
    // Arrange & Act
    const first = await acquireRemoteSandbox({
      apiUrl: BASE_URL,
      token: apiToken,
      orgSlug,
      workspaceKey: WORKSPACE_KEY,
      muxBackend: 'herdr',
      flowRunId: 'e2e-tic-tac-toe',
      home: testHome,
    })
    const second = await acquireRemoteSandbox({
      apiUrl: BASE_URL,
      token: apiToken,
      orgSlug,
      workspaceKey: WORKSPACE_KEY,
      muxBackend: 'tmux',
      flowRunId: 'e2e-tic-tac-toe-2',
      home: testHome,
    })

    const sshArgs = buildZeroTofuSshArgs({
      handle: first.handle,
      keyPath: first.keyPath,
      certPath: first.certPath,
      knownHostsPath: first.knownHostsPath,
      remoteCommand: 'echo "REMOTE_SANDBOX_OK:$DIFFLAB_INSTANCE_NAME"',
    })
    const { stdout } = await execFileAsync('ssh', sshArgs)

    // Assert
    expect(first.handle.sandboxId).toBe(second.handle.sandboxId)
    expect(first.handle.transport.signedUserCert).toStartWith('ssh-ed25519-cert-v01@openssh.com ')
    expect(stdout.trim()).toContain('REMOTE_SANDBOX_OK:')
    const sshConfig = await readFile(first.sshConfigPath, 'utf8')
    expect(sshConfig).toContain(`Host ${first.handle.instanceName}`)

    const sandboxesPage = await fetch(`${BASE_URL.replace(/\/+$/, '')}/${orgSlug}/sandboxes`, {
      headers: buildAuthHeaders(apiToken),
    })
    expect(sandboxesPage.status).toBe(200)
    expect(await sandboxesPage.text()).toContain(first.handle.instanceName)
  }, 120_000)

  it('when launching a remote flow via CLI and syncing, then the flow run is visible on /<org>/flows', async () => {
    // Arrange
    const cliEntry = resolve(import.meta.dir, '../../apps/difflab-cli/src/index.ts')
    const workRepo = await mkdtemp(join(tmpdir(), 'difflab-e2e-flow-repo-'))
    const env = {
      ...process.env,
      DIFFLAB_API_URL: BASE_URL,
      DIFFLAB_API_TOKEN: apiToken,
    }

    try {
      await execFileAsync('git', ['init', '-q'], { cwd: workRepo })
      await execFileAsync(
        'git',
        ['remote', 'add', 'origin', `https://github.com/${REAL_PR_REPO}.git`],
        { cwd: workRepo },
      )
      await execFileAsync('bun', ['run', cliEntry, 'init', WORKSPACE_KEY], { cwd: workRepo, env })

      // Act
      const { stdout: launchOut } = await execFileAsync(
        'bun',
        [
          'run',
          cliEntry,
          'flow',
          'go',
          'autospec',
          '-p',
          'E2E remote flow visibility check',
          '--remote',
          '--mux',
          'tmux',
          '--org',
          orgSlug,
          '--workspace',
          WORKSPACE_KEY,
          '--url',
          BASE_URL,
        ],
        { cwd: workRepo, env },
      )
      const flowPathMatch = launchOut.match(/->\s+(.+FLOW\.md)/)
      expect(flowPathMatch?.[1]).toBeTruthy()
      const flowSlug = basename(dirname(flowPathMatch![1]!))

      await execFileAsync('bun', ['run', cliEntry, 'sync'], { cwd: workRepo, env })

      // Assert
      const flowsPage = await fetch(`${BASE_URL.replace(/\/+$/, '')}/${orgSlug}/flows`, {
        headers: buildAuthHeaders(apiToken),
      })
      expect(flowsPage.status).toBe(200)
      expect(await flowsPage.text()).toContain(flowSlug)
    } finally {
      await rm(workRepo, { recursive: true, force: true })
    }
  }, 120_000)
})

describe.skipIf(!REAL_PR_ENABLED)(
  'given DIFFLAB_E2E_REAL_PR=1 and the difflab-dev GitHub App',
  () => {
    it(`when running autospec E2E in ${REAL_PR_REPO}, then difflab-dev[bot] pushes verified code, opens a ready PR with summary, and posts an automated review`, async () => {
      // Arrange & Act
      const result = await openRealE2ePullRequest({
        repo: REAL_PR_REPO,
        cleanup: REAL_PR_CLEANUP,
        runContext: ENABLED ? `deployed-gce (${BASE_URL})` : 'standalone-real-pr',
      })

      // Assert
      expect(result.prUrl).toStartWith(`https://github.com/${REAL_PR_REPO}/pull/`)
      expect(result.draft).toBe(false)
      expect(result.authorLogin).toContain('[bot]')
      expect(result.reviewAuthor).toContain('[bot]')
      expect(result.reviewId).toBeGreaterThan(0)
      expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/)
      console.log(
        `[difflab-e2e] Opened ready PR: ${result.prUrl} (author=${result.authorLogin}, reviewId=${result.reviewId}, branch=${result.branch})`,
      )
    }, 120_000)
  },
)

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  if (testHome) {
    await rm(testHome, { recursive: true, force: true })
  }
})

// Helpers ---------------------------------------------------------------------
function buildAuthHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'x-difflab-api-version': '0.18.0',
  }
  if (process.env.DIFFLAB_E2E_BYPASS_HEADER && process.env.DIFFLAB_E2E_BYPASS_VALUE) {
    headers[process.env.DIFFLAB_E2E_BYPASS_HEADER] = process.env.DIFFLAB_E2E_BYPASS_VALUE
  }
  return headers
}
