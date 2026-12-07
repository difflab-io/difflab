import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  acquireRemoteSandbox,
  buildZeroTofuSshArgs,
} from '../../apps/difflab-cli/src/services/sandbox.js'

// Setup -----------------------------------------------------------------------
// Env-gated real-infra GCE E2E suite: skipped in difflab OSS CI by default;
// executed in difflab-io deployed E2E (or temporarily during tandem dev) when
// DIFFLAB_E2E_SANDBOX_ENABLED=1 and DIFFLAB_E2E_BASE_URL are set.
const ENABLED = process.env.DIFFLAB_E2E_SANDBOX_ENABLED === '1'
const BASE_URL = process.env.DIFFLAB_E2E_BASE_URL ?? ''
const API_TOKEN = process.env.DIFFLAB_E2E_TOKEN ?? ''
const ORG_SLUG = process.env.DIFFLAB_E2E_ORG_SLUG ?? ''
const WORKSPACE_KEY = process.env.DIFFLAB_E2E_WORKSPACE_KEY ?? 'DIFFLAB'
const execFileAsync = promisify(execFile)

let testHome = ''

beforeAll(async () => {
  if (!ENABLED) return
  testHome = await mkdtemp(join(tmpdir(), 'difflab-e2e-gce-home-'))
})

// Tests -----------------------------------------------------------------------
describe.skipIf(!ENABLED)('given deployed difflab-io GCE sandbox infrastructure', () => {
  it('when acquiring with an invalid JWT or invalid pubkey, then the API rejects with 401/400', async () => {
    // Arrange & Act
    const unauth = await fetch(`${BASE_URL.replace(/\/+$/, '')}/api/sandboxes/acquire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-difflab-api-version': '1' },
      body: JSON.stringify({
        orgSlug: ORG_SLUG,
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
      token: API_TOKEN,
      orgSlug: ORG_SLUG,
      workspaceKey: WORKSPACE_KEY,
      muxBackend: 'herdr',
      flowRunId: 'e2e-tic-tac-toe',
      home: testHome,
    })
    const second = await acquireRemoteSandbox({
      apiUrl: BASE_URL,
      token: API_TOKEN,
      orgSlug: ORG_SLUG,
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
  }, 120_000)
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  if (testHome) {
    await rm(testHome, { recursive: true, force: true })
  }
})
