import { execFile } from 'node:child_process'
import { createSign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

// Constants -------------------------------------------------------------------

const DEFAULT_REPO = 'difflab-io/difflab-e2e'
const DEFAULT_GCP_PROJECT = 'devops-466002'
const DEFAULT_SECRET_NAME = 'difflab-dev-github-app'
const GITHUB_API = 'https://api.github.com'
const execFileAsync = promisify(execFile)

// Types -----------------------------------------------------------------------

/** Credentials required to mint a GitHub App installation token. */
export interface GitHubAppCredentials {
  appId: string
  privateKeyPem: string
}

/** Options for opening a real E2E draft PR via a GitHub App installation. */
export interface RealPrOptions {
  /** Target repository in `owner/repo` format (default: `difflab-io/difflab-e2e`). */
  repo?: string
  /** Optional prefix for the created branch name. */
  branchPrefix?: string
  /** Optional body note describing the E2E run context. */
  runContext?: string
  /** Close the PR and delete its branch after verification when true. */
  cleanup?: boolean
}

/** Result returned after opening a real draft PR on GitHub. */
export interface RealPrResult {
  repo: string
  branch: string
  prNumber: number
  prUrl: string
  authorLogin: string
  commitSha: string
}

// API -------------------------------------------------------------------------

/**
 * Resolves GitHub App credentials from env vars (`GITHUB_APP_ID` +
 * `GITHUB_APP_PRIVATE_KEY[_PATH]`), `DIFFLAB_E2E_GITHUB_SECRET_JSON`, or GCP
 * Secret Manager (`devops-466002/difflab-dev-github-app`).
 */
export async function loadGitHubAppCredentials(): Promise<GitHubAppCredentials> {
  if (process.env.GITHUB_APP_ID && (process.env.GITHUB_APP_PRIVATE_KEY || process.env.GITHUB_APP_PRIVATE_KEY_PATH)) {
    const privateKeyPem = process.env.GITHUB_APP_PRIVATE_KEY
      ?? await readFile(process.env.GITHUB_APP_PRIVATE_KEY_PATH!, 'utf8')
    return { appId: process.env.GITHUB_APP_ID.trim(), privateKeyPem }
  }

  let rawJson = process.env.DIFFLAB_E2E_GITHUB_SECRET_JSON
  if (!rawJson) {
    const project = process.env.DIFFLAB_E2E_GCP_SECRET_PROJECT ?? DEFAULT_GCP_PROJECT
    const secretName = process.env.DIFFLAB_E2E_GITHUB_SECRET_NAME ?? DEFAULT_SECRET_NAME
    const { stdout } = await execFileAsync('gcloud', [
      'secrets', 'versions', 'access', 'latest',
      `--secret=${secretName}`,
      `--project=${project}`,
    ])
    rawJson = stdout
  }

  const parsed = JSON.parse(rawJson) as Record<string, string>
  const appId = (parsed.GITHUB_APP_ID ?? '').trim()
  const privateKeyPem = parsed.GITHUB_APP_PRIVATE_KEY ?? ''
  if (!appId || !privateKeyPem) {
    throw new Error('GitHub App secret JSON is missing GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY')
  }
  return { appId, privateKeyPem }
}

/**
 * Mints a GitHub App installation token for the target repository, pushes a
 * commit on a new branch as the app bot, and opens a real draft pull request.
 */
export async function openRealE2ePullRequest(options: RealPrOptions = {}): Promise<RealPrResult> {
  const repo = options.repo ?? process.env.DIFFLAB_E2E_GITHUB_REPO ?? DEFAULT_REPO
  const [owner, name] = repo.split('/')
  if (!owner || !name) {
    throw new Error(`Invalid GitHub repo "${repo}"; expected owner/repo`)
  }

  const creds = await loadGitHubAppCredentials()
  const jwt = signGitHubAppJwt(creds.appId, creds.privateKeyPem)
  const appInfo = await githubRequest<{ slug: string }>('/app', jwt)
  const botLogin = `${appInfo.slug}[bot]`

  const installation = await githubRequest<{ id: number }>(`/repos/${owner}/${name}/installation`, jwt)
  const tokenRes = await githubRequest<{ token: string }>(
    `/app/installations/${installation.id}/access_tokens`,
    jwt,
    { method: 'POST', body: JSON.stringify({ repositories: [name] }) },
  )
  const repoInfo = await githubRequest<{ default_branch: string }>(`/repos/${owner}/${name}`, tokenRes.token)
  const baseBranch = repoInfo.default_branch || 'main'

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const branch = `${options.branchPrefix ?? 'e2e/sandbox'}-${stamp}`
  const workDir = await mkdtemp(join(tmpdir(), 'difflab-e2e-pr-'))

  try {
    const remoteUrl = `https://x-access-token:${tokenRes.token}@github.com/${owner}/${name}.git`
    await execFileAsync('git', ['clone', '--depth=1', '--branch', baseBranch, remoteUrl, workDir])
    await execFileAsync('git', ['-C', workDir, 'checkout', '-b', branch])
    await execFileAsync('git', ['-C', workDir, 'config', 'user.name', botLogin])
    await execFileAsync('git', ['-C', workDir, 'config', 'user.email', `${botLogin}@users.noreply.github.com`])

    const runDir = join(workDir, 'e2e-runs')
    await mkdir(runDir, { recursive: true })
    await writeFile(
      join(runDir, `${stamp}.md`),
      `# Difflab Sandbox E2E Run\n\n- Timestamp: ${new Date().toISOString()}\n- Branch: \`${branch}\`\n- Context: ${options.runContext ?? 'gce-sandbox.spec.ts'}\n`,
      'utf8',
    )

    await execFileAsync('git', ['-C', workDir, 'add', '.'])
    await execFileAsync('git', ['-C', workDir, 'commit', '-m', `chore(e2e): verify ${botLogin} sandbox PR flow (${stamp})`])
    const { stdout: shaOut } = await execFileAsync('git', ['-C', workDir, 'rev-parse', 'HEAD'])
    const commitSha = shaOut.trim()
    await execFileAsync('git', ['-C', workDir, 'push', '-u', 'origin', branch])

    const pr = await githubRequest<{ number: number; html_url: string; user: { login: string } }>(
      `/repos/${owner}/${name}/pulls`,
      tokenRes.token,
      {
        method: 'POST',
        body: JSON.stringify({
          title: `chore(e2e): sandbox verification (${stamp})`,
          head: branch,
          base: baseBranch,
          draft: true,
          body: `Automated E2E verification opened by \`${botLogin}\`.\n\n- Commit: \`${commitSha}\`\n- Context: ${options.runContext ?? 'gce-sandbox.spec.ts'}`,
        }),
      },
    )

    if (options.cleanup) {
      await githubRequest(`/repos/${owner}/${name}/pulls/${pr.number}`, tokenRes.token, {
        method: 'PATCH',
        body: JSON.stringify({ state: 'closed' }),
      })
      await githubRequest(`/repos/${owner}/${name}/git/refs/heads/${encodeURIComponent(branch)}`, tokenRes.token, {
        method: 'DELETE',
      })
    }

    return {
      repo,
      branch,
      prNumber: pr.number,
      prUrl: pr.html_url,
      authorLogin: pr.user.login,
      commitSha,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

// Helpers ---------------------------------------------------------------------

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function signGitHubAppJwt(appId: string, privateKeyPem: string): string {
  const now = Math.floor(Date.now() / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64Url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }))
  const signingInput = `${header}.${payload}`
  const signature = createSign('RSA-SHA256').update(signingInput).sign(privateKeyPem)
  return `${signingInput}.${base64Url(signature)}`
}

async function githubRequest<T = unknown>(
  path: string,
  bearerToken: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${bearerToken}`,
      'content-type': 'application/json',
      'user-agent': 'difflab-e2e',
      'x-github-api-version': '2022-11-28',
      ...(init.headers ?? {}),
    },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`GitHub API ${init.method ?? 'GET'} ${path} failed (${res.status}): ${text}`)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}
