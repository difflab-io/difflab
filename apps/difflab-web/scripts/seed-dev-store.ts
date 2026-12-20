import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, symlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  defaultUserConfig,
  readUserConfig,
  resolveDifflabPaths,
  writeUserConfig,
  type CodingHarnessKind,
} from 'difflab-config'
import { DifflabDb, type MuxBackend } from 'difflab-db'
import { addPathToGitExcludes, canonicalGitUrl, repositorySlug } from 'utils/gitx'

// Constants -------------------------------------------------------------------
const DEFAULT_LOCAL_PORT = 18787
const DEFAULT_DOCKER_PORT = 4878
const DEFAULT_DOCKER_TOKEN = 'difflab-self-hosted-dev-token'
const DEFAULT_DOCKER_DB_URL = 'postgres://difflab:difflab-dev-password@127.0.0.1:5432/difflab'
const DEFAULT_WORKSPACE_KEY = 'E2E'
const DEFAULT_WORKSPACE_NAME = 'Difflab E2E'
const DEFAULT_REPO_URL = 'https://github.com/difflab-io/difflab-e2e'
const DEFAULT_SESSION = 'difflab-flows-dev'
const DEFAULT_DOCKER_ORG = 'difflab-dev'

const DEFAULT_GITHUB_RULES: ReadonlyArray<{
  readonly eventType: string
  readonly flowName: string
}> = [
  { eventType: 'github.pull_request.opened', flowName: 'autoreview' },
  { eventType: 'github.pull_request_review.submitted', flowName: 'autoaddress' },
]

// Types -----------------------------------------------------------------------
type SeedOptions = {
  readonly docker: boolean
  readonly bootstrapIdentityJson: boolean
  readonly apiUrl: string
  readonly workspaceKey: string
  readonly workspaceName: string
  readonly repoUrl: string
  readonly projectsDir: string
  readonly session: string
  readonly mux: MuxBackend
  readonly agent: CodingHarnessKind
  readonly org: string
  readonly skipClone: boolean
}

type TargetAuthContext = {
  readonly headers: Record<string, string>
  readonly ownerSegment: string
  readonly userId?: string
  readonly orgId?: string
  readonly orgSlug?: string
}

type WebhookIntegrationEntry = {
  readonly integration: {
    readonly id: string
    readonly provider: string
    readonly status: string
  }
  readonly rules: ReadonlyArray<{
    readonly workspaceKey: string
    readonly eventType: string
    readonly flowName: string
  }>
}

// API -------------------------------------------------------------------------
/** Seed an isolated live dev store (local or Docker Compose) wired to `difflab-io/difflab-e2e`. */
export async function runSeedDevStore(argv: readonly string[]): Promise<void> {
  const options = parseSeedOptions(argv)

  if (options.bootstrapIdentityJson) {
    const identity = await ensureDockerIdentity(options.org)
    process.stdout.write(`${JSON.stringify(identity)}\n`)
    return
  }

  await assertServerHealthy(options.apiUrl, options.docker)

  const auth = options.docker
    ? await buildDockerAuthContext(options.org)
    : { headers: {}, ownerSegment: 'local' }

  const canonicalRepoUrl = canonicalGitUrl(options.repoUrl)
  const repoSlug = repositorySlug(canonicalRepoUrl)
  const repoName = deriveRepoName(canonicalRepoUrl)
  const repoLocalPath = join(options.projectsDir, repoName)

  await ensureRepoCheckout(options.repoUrl, repoLocalPath, options.skipClone)
  const paths = resolveDifflabPaths(undefined, process.env)
  await linkRepoStore(paths.workspaces, options.workspaceKey, repoSlug, repoLocalPath)
  await configureIsolatedRunner(paths.root, options, repoLocalPath)
  await ensureSeededWorkspace(options.apiUrl, auth.headers, options, canonicalRepoUrl)
  const webhookSummary = await ensureSeededGithubWebhook(
    options.apiUrl,
    auth.headers,
    options.workspaceKey,
    canonicalRepoUrl,
    auth.orgSlug,
    auth.userId ?? 'local',
    paths.root,
    options.docker,
  )

  printSeedSummary({
    homeRoot: paths.root,
    options,
    ownerSegment: auth.ownerSegment,
    repoLocalPath,
    repoSlug,
    webhookSummary,
  })
}

// Helpers ---------------------------------------------------------------------
function parseSeedOptions(argv: readonly string[]): SeedOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      docker: { type: 'boolean', default: false },
      'bootstrap-identity-json': { type: 'boolean', default: false },
      port: { type: 'string' },
      url: { type: 'string' },
      workspace: { type: 'string', default: DEFAULT_WORKSPACE_KEY },
      'workspace-name': { type: 'string', default: DEFAULT_WORKSPACE_NAME },
      repo: { type: 'string', default: DEFAULT_REPO_URL },
      'projects-dir': { type: 'string' },
      session: { type: 'string', default: DEFAULT_SESSION },
      mux: { type: 'string', default: 'herdr' },
      agent: { type: 'string', default: 'agy' },
      org: { type: 'string', default: process.env.DIFFLAB_ORG || DEFAULT_DOCKER_ORG },
      'skip-clone': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  })

  const docker = Boolean(values.docker)
  const defaultPort = docker
    ? Number(process.env.DIFFLAB_WEB_PORT || DEFAULT_DOCKER_PORT)
    : DEFAULT_LOCAL_PORT
  const port = values.port ? Number(values.port) : defaultPort
  const apiUrl = (values.url?.trim() || `http://127.0.0.1:${port}`).replace(/\/+$/, '')
  const mux: MuxBackend = values.mux === 'tmux' ? 'tmux' : 'herdr'
  const agent = parseHarnessKind(values.agent)
  const projectsDir = resolve(
    values['projects-dir']?.trim() || join(resolveDifflabPaths().root, 'checkouts'),
  )

  return {
    docker,
    bootstrapIdentityJson: Boolean(values['bootstrap-identity-json']),
    apiUrl,
    workspaceKey: values.workspace.trim().toUpperCase(),
    workspaceName: values['workspace-name'].trim() || DEFAULT_WORKSPACE_NAME,
    repoUrl: values.repo.trim() || DEFAULT_REPO_URL,
    projectsDir,
    session: values.session.trim() || DEFAULT_SESSION,
    mux,
    agent,
    org: values.org.trim() || DEFAULT_DOCKER_ORG,
    skipClone: Boolean(values['skip-clone']),
  }
}

function parseHarnessKind(value?: string): CodingHarnessKind {
  switch (value?.trim()) {
    case 'agy':
    case 'claude':
    case 'codex':
    case 'opencode':
    case 'pi':
    case 'cursor':
    case 'auto':
      return value.trim() as CodingHarnessKind
    default:
      return 'agy'
  }
}

async function assertServerHealthy(apiUrl: string, docker: boolean): Promise<void> {
  try {
    const res = await fetch(`${apiUrl}/api/health`)
    if (res.ok) return
  } catch {
    // Handled below.
  }
  const hint = docker ? 'mise run dev:up --docker' : 'mise run dev:up'
  throw new Error(`Difflab server is not reachable at ${apiUrl}. Start it first with: ${hint}`)
}

async function ensureDockerIdentity(orgSlugInput: string): Promise<{
  readonly userId: string
  readonly orgId: string
  readonly orgSlug: string
}> {
  const connectionString = process.env.DATABASE_URL?.trim() || DEFAULT_DOCKER_DB_URL
  const db = await DifflabDb.fromConfig({ dialect: 'postgres', connectionString })
  try {
    const user = await db.users.upsertUserByEmail({
      email: 'alice@example.com',
      displayName: 'Alice',
    })
    const personal = await db.organizations.getPersonalAccountForUser(user.id)
    if (!personal) {
      await db.organizations.createPersonalAccount({ userId: user.id, handle: 'alice' })
    }
    const targetSlug = orgSlugInput.trim() || DEFAULT_DOCKER_ORG
    let org = await db.organizations.getOrganizationBySlug(targetSlug)
    if (!org) {
      const created = await db.organizations.createOrganization({
        slug: targetSlug,
        name: targetSlug === DEFAULT_DOCKER_ORG ? 'Difflab Dev' : targetSlug,
        ownerUserId: user.id,
      })
      org = created.organization
    } else {
      await db.organizations.upsertMember({
        organizationId: org.id,
        userId: user.id,
        role: 'owner',
      })
    }
    return { userId: user.id, orgId: org.id, orgSlug: org.slug }
  } finally {
    await db.close()
  }
}

async function buildDockerAuthContext(orgSlugInput: string): Promise<TargetAuthContext> {
  const identity = await ensureDockerIdentity(orgSlugInput)
  const token = process.env.DIFFLAB_API_TOKEN?.trim() || DEFAULT_DOCKER_TOKEN
  return {
    headers: {
      authorization: `Bearer ${token}`,
      'x-difflab-user': identity.userId,
      'x-difflab-org': identity.orgId,
    },
    ownerSegment: identity.orgSlug,
    userId: identity.userId,
    orgId: identity.orgId,
    orgSlug: identity.orgSlug,
  }
}

async function ensureRepoCheckout(
  repoUrl: string,
  targetDir: string,
  skipClone: boolean,
): Promise<void> {
  await mkdir(resolve(targetDir, '..'), { recursive: true })
  if (existsSync(join(targetDir, '.git'))) {
    console.log(`Repo checkout ready: ${targetDir}`)
    return
  }
  if (skipClone) {
    console.log(`Skipping clone (--skip-clone); expected checkout at ${targetDir}`)
    return
  }
  console.log(`Cloning ${repoUrl} -> ${targetDir}...`)
  const res = spawnSync('git', ['clone', repoUrl, targetDir], { stdio: 'inherit' })
  if (res.status !== 0) {
    throw new Error(
      `Failed to clone ${repoUrl} into ${targetDir} (exit ${res.status ?? 1}). Re-run with --repo <url> or --skip-clone.`,
    )
  }
}

async function linkRepoStore(
  workspacesRoot: string,
  workspaceKey: string,
  repoSlug: string,
  repoLocalPath: string,
): Promise<void> {
  const repoStoreDir = join(workspacesRoot, workspaceKey, repoSlug)
  await mkdir(join(repoStoreDir, 'flows'), { recursive: true })
  await mkdir(join(repoStoreDir, 'plans'), { recursive: true })
  await mkdir(join(repoStoreDir, 'reviews'), { recursive: true })

  if (!existsSync(repoLocalPath)) return

  const linkPath = join(repoLocalPath, '.difflab')
  const existing = await lstat(linkPath).catch(() => null)
  if (!existing) {
    await symlink(repoStoreDir, linkPath)
  }
  const excludePath = join(repoLocalPath, '.git', 'info', 'exclude')
  if (existsSync(join(repoLocalPath, '.git'))) {
    await addPathToGitExcludes(excludePath, '/.difflab').catch(() => undefined)
  }
}

async function configureIsolatedRunner(
  homeRoot: string,
  options: SeedOptions,
  repoLocalPath: string,
): Promise<void> {
  const cliEntry = resolve(process.cwd(), 'apps/difflab-cli/src/index.ts')
  const setupRes = spawnSync(
    process.execPath,
    [
      cliEntry,
      'setup',
      '--install',
      '--mux',
      options.mux,
      '--agent',
      options.agent,
      '--projects-dir',
      options.projectsDir,
      '--flows',
      '--hooks',
    ],
    {
      env: { ...process.env, DIFFLAB_HOME: homeRoot },
      stdio: 'inherit',
    },
  )
  if (setupRes.status !== 0) {
    throw new Error(`difflab setup --install failed (exit ${setupRes.status ?? 1})`)
  }

  const current = await readUserConfig(homeRoot, { env: process.env }).catch(() =>
    defaultUserConfig(),
  )
  await writeUserConfig(homeRoot, {
    ...current,
    runner: {
      ...current.runner,
      mux: options.mux,
      agent: options.agent,
      session: options.session,
      projectsDir: options.projectsDir,
      repos: {
        ...current.runner.repos,
        [options.workspaceKey]: repoLocalPath,
      },
    },
  })
}

async function ensureSeededWorkspace(
  apiUrl: string,
  headers: Record<string, string>,
  options: SeedOptions,
  canonicalRepoUrl: string,
): Promise<void> {
  const getRes = await fetch(
    `${apiUrl}/api/workspaces/${encodeURIComponent(options.workspaceKey)}`,
    {
      headers,
    },
  )
  if (getRes.ok) {
    const existing = (await getRes.json()) as {
      workspace?: { gitRemotes?: Array<{ remoteUrl: string }> }
    }
    const alreadyLinked = existing.workspace?.gitRemotes?.some(
      (r) => canonicalGitUrl(r.remoteUrl) === canonicalRepoUrl,
    )
    if (!alreadyLinked) {
      const linkRes = await fetch(
        `${apiUrl}/api/workspaces/${encodeURIComponent(options.workspaceKey)}/repositories`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ remoteUrl: canonicalRepoUrl }),
        },
      )
      if (!linkRes.ok && linkRes.status !== 409) {
        throw new Error(
          `Failed to link repository ${canonicalRepoUrl} to workspace ${options.workspaceKey} (HTTP ${linkRes.status}): ${await linkRes.text()}`,
        )
      }
    }
    return
  }

  const createRes = await fetch(`${apiUrl}/api/workspaces`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      key: options.workspaceKey,
      name: options.workspaceName,
      visibility: 'private',
      repositoryUrls: [canonicalRepoUrl],
    }),
  })
  if (!createRes.ok && createRes.status !== 409) {
    throw new Error(
      `Failed to create workspace ${options.workspaceKey} (HTTP ${createRes.status}): ${await createRes.text()}`,
    )
  }
}

async function ensureSeededGithubWebhook(
  apiUrl: string,
  headers: Record<string, string>,
  workspaceKey: string,
  canonicalRepoUrl: string,
  orgSlug?: string,
  targetUserId?: string,
  homeRoot?: string,
  docker?: boolean,
): Promise<{
  readonly integrationId: string
  readonly webhookUrl: string
  readonly signingSecret?: string
  readonly verified: boolean
}> {
  const listUrl = orgSlug
    ? `${apiUrl}/api/webhooks/integrations?orgSlug=${encodeURIComponent(orgSlug)}`
    : `${apiUrl}/api/webhooks/integrations`
  const listRes = await fetch(listUrl, { headers })
  if (!listRes.ok) {
    throw new Error(
      `Failed to list webhook integrations (HTTP ${listRes.status}): ${await listRes.text()}`,
    )
  }
  const listed = (await listRes.json()) as { integrations: WebhookIntegrationEntry[] }
  const githubEntry = listed.integrations.find((item) => item.integration.provider === 'github')
  let integrationId = githubEntry?.integration.id ?? ''
  let webhookUrl = integrationId ? `${apiUrl}/api/webhooks/github/${integrationId}` : ''
  let signingSecret: string | undefined

  if (!githubEntry) {
    const createRes = await fetch(`${apiUrl}/api/webhooks/integrations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        ...(orgSlug ? { orgSlug } : {}),
        provider: 'github',
        mode: 'manual_webhook',
        externalAccountId: deriveOwnerRepo(canonicalRepoUrl),
      }),
    })
    if (!createRes.ok) {
      throw new Error(
        `Failed to create GitHub webhook integration (HTTP ${createRes.status}): ${await createRes.text()}`,
      )
    }
    const created = (await createRes.json()) as {
      integration: { id: string }
      webhookUrl: string
      signingSecret: string
    }
    integrationId = created.integration.id
    webhookUrl = created.webhookUrl
    signingSecret = created.signingSecret

    if (homeRoot) {
      const secretFile = join(homeRoot, `dev-webhook-${docker ? 'docker' : 'local'}.json`)
      await writeFile(
        secretFile,
        `${JSON.stringify(
          {
            integrationId,
            webhookUrl: `${apiUrl}/api/webhooks/github/${integrationId}`,
            signingSecret,
            repoFullName: deriveOwnerRepo(canonicalRepoUrl),
            repoUrl: canonicalRepoUrl,
          },
          null,
          2,
        )}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
    }
  }

  const existingRules = githubEntry?.rules ?? []
  for (const desired of DEFAULT_GITHUB_RULES) {
    const hasRule = existingRules.some(
      (r) =>
        r.workspaceKey.toUpperCase() === workspaceKey &&
        r.eventType === desired.eventType &&
        r.flowName === desired.flowName,
    )
    if (hasRule) continue
    await fetch(`${apiUrl}/api/webhooks/integrations/${encodeURIComponent(integrationId)}/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        workspaceKey,
        eventType: desired.eventType,
        flowName: desired.flowName,
        executionTarget: 'auto',
        ...(targetUserId ? { targetUserId } : {}),
      }),
    })
  }

  const testRes = await fetch(
    `${apiUrl}/api/webhooks/integrations/${encodeURIComponent(integrationId)}/test`,
    {
      method: 'POST',
      headers,
    },
  )
  return {
    integrationId,
    webhookUrl,
    signingSecret,
    verified: testRes.ok,
  }
}

function deriveRepoName(repoUrl: string): string {
  const cleaned = repoUrl.replace(/\/+$/, '').replace(/\.git$/i, '')
  const parts = cleaned.split(/[/:]/)
  return parts[parts.length - 1] || basename(cleaned) || 'repo'
}

function deriveOwnerRepo(repoUrl: string): string {
  const cleaned = repoUrl.replace(/\/+$/, '').replace(/\.git$/i, '')
  const parts = cleaned.split(/[/:]/)
  return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : cleaned
}

function printSeedSummary(args: {
  readonly homeRoot: string
  readonly options: SeedOptions
  readonly ownerSegment: string
  readonly repoLocalPath: string
  readonly repoSlug: string
  readonly webhookSummary: {
    readonly integrationId: string
    readonly webhookUrl: string
    readonly signingSecret?: string
    readonly verified: boolean
  }
}): void {
  const { homeRoot, options, ownerSegment, repoLocalPath, repoSlug, webhookSummary } = args
  const dockerFlag = options.docker ? ' --docker' : ''
  const attachCmd =
    options.mux === 'tmux'
      ? `tmux attach -t ${options.session}`
      : `herdr session attach ${options.session}`

  console.log('')
  console.log(`Seeded isolated ${options.docker ? 'Docker Compose' : 'local'} dev store:`)
  console.log(`  Store:       ${homeRoot}`)
  console.log(`  Workspace:   ${options.workspaceKey} (${options.workspaceName})`)
  console.log(`  Repository:  ${options.repoUrl}`)
  console.log(`  Checkout:    ${repoLocalPath}`)
  console.log(`  Repo store:  ${join(homeRoot, 'workspaces', options.workspaceKey, repoSlug)}`)
  console.log(
    `  Webhook:     ${webhookSummary.webhookUrl} (${webhookSummary.verified ? 'verified' : 'pending'})`,
  )
  if (webhookSummary.signingSecret) {
    console.log(`  Secret:      ${webhookSummary.signingSecret}`)
  }
  const uiUrl = options.docker
    ? options.apiUrl.replace('://127.0.0.1:', '://localhost:')
    : options.apiUrl
  console.log(`  Flows UI:    ${uiUrl}/${ownerSegment}/${options.workspaceKey}/flows`)
  console.log(`  Sandboxes:   ${uiUrl}/${ownerSegment}/sandboxes`)
  if (options.docker) {
    console.log(`  Dex login:   alice@example.com / password`)
  }
  console.log(`  Attach mux:  ${attachCmd}`)
  console.log('')
  console.log('Try dispatching:')
  console.log(`  Smoke flow:  mise run dev:dispatch${dockerFlag}`)
  console.log(
    `  Real agent:  mise run dev:dispatch${dockerFlag} -- --prompt "Run autoreview on the latest PR or inspect repo status"`,
  )
}

if (import.meta.main) {
  await runSeedDevStore(process.argv.slice(2))
}
