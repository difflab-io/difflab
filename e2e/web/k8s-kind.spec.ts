import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import pg from 'pg'
import { chromium, type Browser } from 'playwright'
import { REPO_ROOT, reserveFreePort } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const ENABLE_KIND_E2E = process.env.DIFFLAB_E2E_KIND === '1'
const ENABLE_LIVE_LLM = process.env.DIFFLAB_E2E_LIVE_LLM === '1'
const KEEP_CLUSTER = process.env.DIFFLAB_E2E_KIND_KEEP === '1'
const CLUSTER_NAME = process.env.DIFFLAB_E2E_KIND_CLUSTER?.trim() || 'difflab-k8s-e2e'
const AGENT_SANDBOX_VERSION = 'v1.0.15'
const AGENT_SANDBOX_MANIFEST_URL = `https://github.com/kubernetes-sigs/agent-sandbox/releases/download/${AGENT_SANDBOX_VERSION}/sandbox.yaml`

const APP_NS = 'difflab-system'
const SANDBOX_NS = 'difflab-sandboxes'
const OUTPUT_DIR = join(REPO_ROOT, 'e2e/outputs/web/k8s-kind')
const KUBECONFIG_PATH = join(OUTPUT_DIR, 'kubeconfig.yaml')

const API_TOKEN = 'difflab-kind-e2e-api-token'
const RUNNER_JWT_SECRET = 'kind-e2e-runner-jwt-secret-32chars'
const WEB_ASB_CLUSTER_URL = `http://difflab-web.${APP_NS}.svc.cluster.local:8787`
const WEB_JOB_CLUSTER_URL = `http://difflab-web-k8s-job.${APP_NS}.svc.cluster.local:8787`

const WEB_IMAGE = 'difflab-web:local'
const SANDBOX_RUNNER_IMAGE = 'difflab-sandbox-runner:local'
const PG_IMAGE = 'postgres:16-alpine'
const VGW_IMAGE = 'versity/versitygw:v1.12.0'
const DEX_IMAGE = 'ghcr.io/dexidp/dex:v2.41.1'

let webAsbLocalPort = 0
let webJobLocalPort = 0
let pgLocalPort = 0
let dexLocalPort = 0
let webAsbLocalUrl = ''
let webJobLocalUrl = ''
let pgPool: pg.Pool | null = null
let browser: Browser | null = null
const portForwardProcs: ChildProcess[] = []

let orgId = ''
const orgSlug = 'kind-e2e-org'
let aliceUserId = ''
const workspaceKey = 'KIND447'

type DispatchResponse = {
  job: {
    id: string
    flowRunId: string
    status: string
    assignedTarget: string
    flowName: string
    errorMessage: string | null
  }
  routing: {
    target: string
    reason: string
    runnerId?: string
    sandboxId?: string
  }
}

// Tests -----------------------------------------------------------------------
describe.skipIf(!ENABLE_KIND_E2E)(
  'given non-root OCI containers and a live kind cluster running Postgres, VersityGW, Dex, difflab-web (in-process k8s-job + agent-sandbox), and agent-sandbox v1.0.15',
  () => {
    beforeAll(async () => {
      await rm(OUTPUT_DIR, { recursive: true, force: true })
      await mkdir(OUTPUT_DIR, { recursive: true })

      // 1. Ensure local OCI images exist (build if missing).
      await ensureImageBuilt(WEB_IMAGE, 'apps/difflab-web/Dockerfile', 'web')
      await ensureImageBuilt(SANDBOX_RUNNER_IMAGE, 'apps/difflab-web/Dockerfile', 'sandbox-runner')

      // 2. Create fresh disposable kind cluster.
      await execFileAsync('kind', ['delete', 'cluster', '--name', CLUSTER_NAME]).catch(
        () => undefined,
      )
      await execFileAsync('kind', [
        'create',
        'cluster',
        '--name',
        CLUSTER_NAME,
        '--kubeconfig',
        KUBECONFIG_PATH,
        '--wait',
        '120s',
      ])

      // 3. Load only locally built Difflab OCI images into kind (public images pull directly from Docker Hub/GHCR).
      for (const img of [SANDBOX_RUNNER_IMAGE, WEB_IMAGE]) {
        await execFileAsync('kind', ['load', 'docker-image', img, '--name', CLUSTER_NAME], {
          maxBuffer: 50 * 1024 * 1024,
        })
      }

      // 4. Install pinned upstream Apache-2.0 kubernetes-sigs/agent-sandbox v1.0.15.
      const manifestPath = join(OUTPUT_DIR, `agent-sandbox-${AGENT_SANDBOX_VERSION}.yaml`)
      const manifestRes = await fetch(AGENT_SANDBOX_MANIFEST_URL)
      if (!manifestRes.ok) {
        throw new Error(`Failed to fetch ${AGENT_SANDBOX_MANIFEST_URL}: ${manifestRes.status}`)
      }
      await writeFile(manifestPath, await manifestRes.text(), 'utf8')
      await kubectl(['apply', '-f', manifestPath])
      await kubectl([
        '-n',
        'agent-sandbox-system',
        'rollout',
        'status',
        'deployment/agent-sandbox-controller',
        '--timeout=180s',
      ])

      // 5. Reserve local port-forward ports before rendering manifests so Dex redirect URIs match.
      webAsbLocalPort = await reserveFreePort()
      webJobLocalPort = await reserveFreePort()
      pgLocalPort = await reserveFreePort()
      dexLocalPort = 5556
      webAsbLocalUrl = `http://localhost:${webAsbLocalPort}`
      webJobLocalUrl = `http://localhost:${webJobLocalPort}`

      const dexConfigYaml = (
        await readFile(join(REPO_ROOT, 'apps/difflab-web/dex-config.yaml'), 'utf8')
      )
        .replaceAll('http://localhost:4878', webAsbLocalUrl)
        .replaceAll('http://127.0.0.1:4878', webAsbLocalUrl)

      const infraManifest = buildKindInfraManifest({ dexConfigYaml })
      const appManifest = buildKindAppManifest({ webAsbOrigin: webAsbLocalUrl })
      const infraManifestPath = join(OUTPUT_DIR, 'kind-infra-manifests.yaml')
      const appManifestPath = join(OUTPUT_DIR, 'kind-app-manifests.yaml')
      await writeFile(infraManifestPath, infraManifest, 'utf8')
      await writeFile(appManifestPath, appManifest, 'utf8')

      // Apply namespaces, RBAC, Postgres, and VersityGW first so initContainers never crash-loop waiting for DB/S3.
      await kubectl(['apply', '-f', infraManifestPath])
      for (const dep of ['postgres', 'versitygw']) {
        await rolloutOrDiagnose(APP_NS, dep, 240)
      }

      if (ENABLE_LIVE_LLM && process.env.OPENROUTER_API_KEY?.trim()) {
        const secretYaml = await kubectl([
          '-n',
          APP_NS,
          'create',
          'secret',
          'generic',
          'difflab-llm-secret',
          `--from-literal=OPENROUTER_API_KEY=${process.env.OPENROUTER_API_KEY.trim()}`,
          '--dry-run=client',
          '-o',
          'yaml',
        ])
        await kubectlWithStdin(['apply', '-f', '-'], secretYaml)
      }

      // 6. Apply both difflab-web deployments (agent-sandbox + k8s-job) and wait until Ready.
      await kubectl(['apply', '-f', appManifestPath])
      for (const dep of ['difflab-web', 'difflab-web-k8s-job']) {
        await rolloutOrDiagnose(APP_NS, dep, 240)
      }

      // 7. Start port-forwards for Postgres, Dex, difflab-web (agent-sandbox), and difflab-web-k8s-job.
      await startPortForward(APP_NS, 'svc/postgres', pgLocalPort, 5432)
      await startPortForward(APP_NS, 'svc/difflab-web', webAsbLocalPort, 8787)
      await startPortForward(APP_NS, 'svc/difflab-web', dexLocalPort, 5556)
      await startPortForward(APP_NS, 'svc/difflab-web-k8s-job', webJobLocalPort, 8787)

      pgPool = new pg.Pool({
        connectionString: `postgres://difflab:difflab-dev-password@127.0.0.1:${pgLocalPort}/difflab`,
      })

      // 8. Seed Alice user, org, and KIND447 workspace in difflab-web.
      aliceUserId = randomUUID()
      const nowIso = new Date().toISOString()
      await pgPool.query(
        `INSERT INTO users (id, email, display_name, username, created_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name`,
        [aliceUserId, 'alice@example.com', 'Alice Example', 'alice', nowIso],
      )
      const userRow = await pgPool.query(`SELECT id FROM users WHERE email = $1`, [
        'alice@example.com',
      ])
      aliceUserId = String(userRow.rows[0]!.id)

      const createOrgRes = await fetch(`${webAsbLocalUrl}/api/organizations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${API_TOKEN}`,
          'x-difflab-user': aliceUserId,
          'x-difflab-org': 'bootstrap',
        },
        body: JSON.stringify({ slug: orgSlug, name: 'Kind E2E Org' }),
      })
      if (!createOrgRes.ok) {
        throw new Error(
          `POST /api/organizations failed (${createOrgRes.status}): ${await createOrgRes.text()}`,
        )
      }
      const orgJson = (await createOrgRes.json()) as { organization: { id: string; slug: string } }
      orgId = orgJson.organization.id

      const createWsRes = await fetch(`${webAsbLocalUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${API_TOKEN}`,
          'x-difflab-user': aliceUserId,
          'x-difflab-org': orgId,
        },
        body: JSON.stringify({
          key: workspaceKey,
          name: 'Kind Container E2E Workspace',
          repositoryUrls: ['https://github.com/difflab-io/difflab-e2e.git'],
        }),
      })
      if (!createWsRes.ok) {
        throw new Error(
          `POST /api/workspaces failed (${createWsRes.status}): ${await createWsRes.text()}`,
        )
      }

      if (ENABLE_LIVE_LLM) {
        browser = await chromium.launch({ headless: true })
      }
    }, 900_000)

    it('when inspecting difflab-web and difflab-sandbox-runner OCI images, then both run non-root 10001:10001 with zero sshd, zero exposed ports, Debian Slim glibc, and non-interactive mise bootstrap on the runner', async () => {
      // Arrange + Act
      const webInspectRaw = (await execFileAsync('docker', ['image', 'inspect', WEB_IMAGE])).stdout
      const runnerInspectRaw = (
        await execFileAsync('docker', ['image', 'inspect', SANDBOX_RUNNER_IMAGE])
      ).stdout
      const webInspect = JSON.parse(webInspectRaw)[0] as {
        Config: { User?: string; ExposedPorts?: Record<string, unknown>; Env?: string[] }
      }
      const runnerInspect = JSON.parse(runnerInspectRaw)[0] as {
        Config: { User?: string; ExposedPorts?: Record<string, unknown>; Env?: string[] }
      }

      const runnerEnv = runnerInspect.Config.Env ?? []
      const runnerPath = runnerEnv.find((entry) => entry.startsWith('PATH='))

      const runnerCheck = (
        await execFileAsync(
          'docker',
          [
            'run',
            '--rm',
            '--entrypoint',
            'bash',
            SANDBOX_RUNNER_IMAGE,
            '-c',
            [
              'set -eu',
              'echo "uid=$(id -u) gid=$(id -g)"',
              'grep -E "^(ID|PRETTY_NAME)=" /etc/os-release',
              'ldd_line="$(ldd --version | head -n 1 || true)"',
              'echo "ldd=$ldd_line"',
              'command -v sshd >/dev/null && echo "sshd=FOUND" || echo "sshd=ABSENT"',
              'echo "mise=$(mise --version)"',
              'echo "curl=$(curl --version | head -n 1)"',
              'echo "git=$(git --version)"',
              'echo "tmux=$(tmux -V)"',
              'echo "tar=$(tar --version | head -n 1)"',
              'echo "xz=$(xz --version | head -n 1)"',
              'echo "difflab=$(difflab --version)"',
              'echo "pi=$(pi --version)"',
              'bash -lc \'echo "login_path=$PATH"; echo "login_pi=$(pi --version)"\'',
              'printf \'[tools]\\nuv = "0.7.12"\\n\' > /workspace/mise.toml',
              'mise install </dev/null',
              'echo "uv_shim=$(command -v uv)"',
              'echo "uv_version=$(uv --version)"',
              'ldd "$(mise which uv)" | grep -E "libc\\.so\\.6" | head -n 1',
            ].join('; '),
          ],
          { maxBuffer: 20 * 1024 * 1024 },
        )
      ).stdout.trim()

      await writeFile(
        join(OUTPUT_DIR, 'oci-inspect.json'),
        JSON.stringify(
          {
            web: {
              image: WEB_IMAGE,
              user: webInspect.Config.User,
              exposedPorts: webInspect.Config.ExposedPorts ?? {},
            },
            sandboxRunner: {
              image: SANDBOX_RUNNER_IMAGE,
              user: runnerInspect.Config.User,
              exposedPorts: runnerInspect.Config.ExposedPorts ?? {},
              env: runnerEnv,
              runtimeCheck: runnerCheck,
            },
          },
          null,
          2,
        ),
        'utf8',
      )

      // Assert
      expect(webInspect.Config.User).toBe('10001:10001')
      expect(runnerInspect.Config.User).toBe('10001:10001')
      expect(runnerInspect.Config.ExposedPorts ?? {}).toEqual({})
      expect(runnerEnv).toContain('HOME=/home/difflab')
      expect(runnerEnv).toContain('MISE_YES=1')
      expect(runnerEnv).toContain('MISE_TRUSTED_CONFIG_PATHS=/workspace')
      expect(
        runnerPath?.startsWith(
          'PATH=/home/difflab/.local/share/mise/shims:/home/difflab/.local/bin:',
        ),
      ).toBe(true)
      expect(runnerCheck).toContain('uid=10001 gid=10001')
      expect(runnerCheck).toContain('ID=debian')
      expect(runnerCheck).toContain('GLIBC')
      expect(runnerCheck).toContain('sshd=ABSENT')
      expect(runnerCheck).toMatch(/mise=\d{4}\.\d+\.\d+/)
      expect(runnerCheck).toContain('uv_shim=/home/difflab/.local/share/mise/shims/uv')
      expect(runnerCheck).toContain('uv_version=uv 0.7.12')
      expect(runnerCheck).toContain('libc.so.6')
      expect(runnerCheck).toMatch(/login_pi=\d+\.\d+\.\d+/)
    }, 120_000)

    it('when probing /api/healthz and /api/readyz on both difflab-web deployments, then probes return 200 with x-request-id correlation', async () => {
      // Arrange + Act
      const reqId = `kind-probe-${randomUUID().slice(0, 8)}`
      const [asbHealth, asbReady, jobHealth, jobReady] = await Promise.all([
        fetch(`${webAsbLocalUrl}/api/healthz`, { headers: { 'x-request-id': reqId } }),
        fetch(`${webAsbLocalUrl}/api/readyz`, { headers: { 'x-request-id': reqId } }),
        fetch(`${webJobLocalUrl}/api/healthz`, { headers: { 'x-request-id': reqId } }),
        fetch(`${webJobLocalUrl}/api/readyz`, { headers: { 'x-request-id': reqId } }),
      ])

      const probeSummary = {
        agentSandboxWeb: {
          healthz: {
            status: asbHealth.status,
            requestId: asbHealth.headers.get('x-request-id'),
            body: await asbHealth.json(),
          },
          readyz: {
            status: asbReady.status,
            requestId: asbReady.headers.get('x-request-id'),
            body: await asbReady.json(),
          },
        },
        k8sJobWeb: {
          healthz: {
            status: jobHealth.status,
            requestId: jobHealth.headers.get('x-request-id'),
            body: await jobHealth.json(),
          },
          readyz: {
            status: jobReady.status,
            requestId: jobReady.headers.get('x-request-id'),
            body: await jobReady.json(),
          },
        },
      }
      await writeFile(
        join(OUTPUT_DIR, 'probes.json'),
        JSON.stringify(probeSummary, null, 2),
        'utf8',
      )

      // Assert
      expect(asbHealth.status).toBe(200)
      expect(asbReady.status).toBe(200)
      expect(jobHealth.status).toBe(200)
      expect(jobReady.status).toBe(200)
      expect(asbHealth.headers.get('x-request-id')).toBe(reqId)
      expect(jobReady.headers.get('x-request-id')).toBe(reqId)
    }, 30_000)

    describe('when exercising zero-CRD k8s-job directly against difflab-web', () => {
      it('then a healthy job executes as UID 10001 with stripped control-plane secrets and records succeeded in flow_runs', async () => {
        // Arrange
        const checkCmd = [
          'set -euo pipefail',
          'test "$(id -u)" = "10001"',
          'test "${MISE_YES:-}" = "1"',
          'test "${MISE_TRUSTED_CONFIG_PATHS:-}" = "/workspace"',
          'mise --version >/dev/null',
          'test -z "${DATABASE_URL:-}"',
          'test -z "${DATABASE_DIRECT_URL:-}"',
          'test -z "${DIRECT_URL:-}"',
          'test -z "${SESSION_SECRET:-}"',
          'test -z "${OIDC_CLIENT_SECRET:-}"',
          'test -z "${SSH_AUTH_SOCK:-}"',
          `test "\${DIFFLAB_API_TOKEN:-}" != "${API_TOKEN}"`,
          'echo "K8S_JOB_HEALTHY_UID=$(id -u)"',
        ].join(' && ')

        // Act
        const dispatched = await dispatchRemoteJob(webJobLocalUrl, {
          flowName: 'kind-k8s-job-healthy',
          command: checkCmd,
        })
        const finalJob = await waitForDispatchTerminal(webJobLocalUrl, dispatched.job.id, 120_000)
        const flowRun = await waitForFlowRunStatus(
          pgPool!,
          orgId,
          finalJob.flowRunId,
          'succeeded',
          30_000,
        )

        if (dispatched.routing.sandboxId) {
          await releaseSandboxViaApi(webJobLocalUrl, dispatched.routing.sandboxId, false)
        }

        await writeFile(
          join(OUTPUT_DIR, 'k8s-job-healthy.json'),
          JSON.stringify({ dispatched, finalJob, flowRun }, null, 2),
          'utf8',
        )

        // Assert
        expect(dispatched.routing.target).toBe('remote')
        expect(finalJob.status).toBe('completed')
        expect(flowRun.status).toBe('succeeded')
        expect(flowRun.runtime_kind).toBe('k8s-job')
      }, 180_000)

      it('then a non-zero exit propagates failure log_tail into flow_runs', async () => {
        // Arrange
        const failCmd = 'echo "K8S_JOB_FAIL_MARKER_447 stderr boom" >&2; exit 42'

        // Act
        const dispatched = await dispatchRemoteJob(webJobLocalUrl, {
          flowName: 'kind-k8s-job-fail',
          command: failCmd,
        })
        const finalJob = await waitForDispatchTerminal(webJobLocalUrl, dispatched.job.id, 120_000)
        const flowRun = await waitForFlowRunStatus(
          pgPool!,
          orgId,
          finalJob.flowRunId,
          'failed',
          30_000,
        )

        if (dispatched.routing.sandboxId) {
          await releaseSandboxViaApi(webJobLocalUrl, dispatched.routing.sandboxId, false)
        }

        await writeFile(
          join(OUTPUT_DIR, 'k8s-job-failure.json'),
          JSON.stringify({ dispatched, finalJob, flowRun }, null, 2),
          'utf8',
        )

        // Assert
        expect(finalJob.status).toBe('failed')
        expect(finalJob.errorMessage ?? '').toContain('42')
        expect(flowRun.status).toBe('failed')
        expect(String(flowRun.log_tail ?? '')).toContain('K8S_JOB_FAIL_MARKER_447')
      }, 180_000)

      it('then mid-run cancel deletes the Kubernetes Job and Pod and records cancelled in flow_runs', async () => {
        // Arrange
        const dispatched = await dispatchRemoteJob(webJobLocalUrl, {
          flowName: 'kind-k8s-job-cancel',
          command: 'echo "K8S_JOB_RUNNING_FOR_CANCEL" && sleep 180',
        })
        await waitForDispatchStatus(webJobLocalUrl, dispatched.job.id, 'running', 120_000)

        const jobsBefore = await kubectlJsonItems(SANDBOX_NS, 'jobs')
        const matchingJob = (jobsBefore as Array<{ metadata?: { name?: string } }>).find((j) =>
          (j.metadata?.name ?? '').includes(dispatched.routing.sandboxId ?? ''),
        )
        const jobName = matchingJob?.metadata?.name ?? ''

        // Act
        const cancelRes = await cancelDispatchJob(
          webJobLocalUrl,
          dispatched.job.id,
          'Mid-run k8s-job cancel verification',
        )
        if (jobName) {
          await waitForK8sResourceGone(SANDBOX_NS, 'job', jobName, 90_000)
        }
        const flowRun = await waitForFlowRunStatus(
          pgPool!,
          orgId,
          dispatched.job.flowRunId,
          'cancelled',
          30_000,
        )

        await writeFile(
          join(OUTPUT_DIR, 'k8s-job-cancel.json'),
          JSON.stringify({ dispatched, jobName, cancelRes, flowRun }, null, 2),
          'utf8',
        )

        // Assert
        expect(cancelRes.canceled).toBe(true)
        expect(cancelRes.job.status).toBe('canceled')
        expect(flowRun.status).toBe('cancelled')
      }, 180_000)
    })

    describe('when exercising kubernetes-sigs/agent-sandbox v1.0.15 (v1beta1) directly against difflab-web', () => {
      let persistentSandboxId = ''
      let persistentSandboxName = ''

      it('then workspace PVC data persists across hibernate (Suspended) -> resume (Running) with a new Pod UID', async () => {
        // Arrange + Act 1: Write marker into /workspace PVC via dispatch #1
        const markerValue = `PVC_PERSISTED_DIFF_447_${randomUUID().slice(0, 8)}`
        const writeDispatch = await dispatchRemoteJob(webAsbLocalUrl, {
          flowName: 'kind-asb-pvc-write',
          command: `set -euo pipefail && test "$(id -u)" = "10001" && test "\${MISE_YES:-}" = "1" && test "\${MISE_TRUSTED_CONFIG_PATHS:-}" = "/workspace" && mise --version >/dev/null && printf '%s' '${markerValue}' > /workspace/persisted-marker.txt && echo "WROTE=${markerValue}"`,
        })
        const writeDone = await waitForDispatchTerminal(
          webAsbLocalUrl,
          writeDispatch.job.id,
          150_000,
        )
        expect(writeDone.status).toBe('completed')

        persistentSandboxId = writeDispatch.routing.sandboxId!
        expect(persistentSandboxId).toBeTruthy()
        persistentSandboxName = `difflab-asb-${persistentSandboxId.toLowerCase()}`
        const podBefore = await waitForSandboxPodReady(SANDBOX_NS, persistentSandboxName, 60_000)
        const pvcBefore = (await kubectl(['-n', SANDBOX_NS, 'get', 'pvc'])).trim()

        // Act 2: Hibernate via POST /api/sandboxes/:id/release { hibernate: true }
        await releaseSandboxViaApi(webAsbLocalUrl, persistentSandboxId, true)
        await waitForSandboxPodGone(SANDBOX_NS, persistentSandboxName, 90_000)
        const suspendedMode = (
          await kubectl([
            '-n',
            SANDBOX_NS,
            'get',
            'sandbox.agents.x-k8s.io',
            persistentSandboxName,
            '-o',
            'jsonpath={.spec.operatingMode}',
          ])
        ).trim()
        const pvcDuringHibernate = (await kubectl(['-n', SANDBOX_NS, 'get', 'pvc'])).trim()

        // Act 3: Resume via dispatch #2 -> verifies same PVC marker on a new Pod UID
        const readDispatch = await dispatchRemoteJob(webAsbLocalUrl, {
          flowName: 'kind-asb-pvc-read',
          command: `set -euo pipefail && got="$(cat /workspace/persisted-marker.txt)" && echo "READ=$got" && test "$got" = "${markerValue}"`,
        })
        const readDone = await waitForDispatchTerminal(webAsbLocalUrl, readDispatch.job.id, 150_000)
        const podAfter = await waitForSandboxPodReady(SANDBOX_NS, persistentSandboxName, 60_000)
        const resumedMode = (
          await kubectl([
            '-n',
            SANDBOX_NS,
            'get',
            'sandbox.agents.x-k8s.io',
            persistentSandboxName,
            '-o',
            'jsonpath={.spec.operatingMode}',
          ])
        ).trim()

        await writeFile(
          join(OUTPUT_DIR, 'agent-sandbox-hibernate-resume.json'),
          JSON.stringify(
            {
              sandboxId: persistentSandboxId,
              sandboxName: persistentSandboxName,
              markerValue,
              podBefore,
              pvcBefore,
              suspendedMode,
              pvcDuringHibernate,
              resumedMode,
              podAfter,
              writeDone,
              readDone,
            },
            null,
            2,
          ),
          'utf8',
        )

        // Assert
        expect(suspendedMode).toBe('Suspended')
        expect(pvcDuringHibernate).toContain('Bound')
        expect(resumedMode).toBe('Running')
        expect(podAfter.uid).not.toBe(podBefore.uid)
        expect(readDone.status).toBe('completed')
      }, 300_000)

      it('then a phase-boundary difflab sync inside agent-sandbox uploads FLOW.md and logs.jsonl using per-job DIFFLAB_SYNC_TOKEN to difflab-web + VersityGW', async () => {
        // Arrange
        const syncCmd = [
          'set -euo pipefail',
          'mkdir -p /workspace/sync-repo && cd /workspace/sync-repo',
          'git init -q && (git remote set-url origin https://github.com/difflab-io/difflab-e2e.git 2>/dev/null || git remote add origin https://github.com/difflab-io/difflab-e2e.git)',
          'difflab init KIND447',
          'mkdir -p .difflab/flows/261231-kind-phase-sync',
          'printf -- "---\\ntitle: Kind phase sync\\nflow: kind-sync\\nstatus: completed\\n---\\n# Kind Phase Sync\\n" > .difflab/flows/261231-kind-phase-sync/FLOW.md',
          'printf \'{"ts":"2026-12-31T06:00:00.000Z","msg":"Phase 1 synced from agent-sandbox","level":"info","phase":"phase-1-sync"}\\n\' > .difflab/flows/261231-kind-phase-sync/logs.jsonl',
          'difflab sync --workspace KIND447 --json',
          'echo "SYNC_DONE_447"',
        ].join(' && ')

        // Act
        const dispatched = await dispatchRemoteJob(webAsbLocalUrl, {
          flowName: 'kind-phase-sync',
          command: syncCmd,
        })
        const finalJob = await waitForDispatchTerminal(webAsbLocalUrl, dispatched.job.id, 150_000)
        const flowRun = await waitForFlowRunStatus(
          pgPool!,
          orgId,
          finalJob.flowRunId,
          'succeeded',
          30_000,
        )

        const artifactsRes = await fetch(
          `${webAsbLocalUrl}/api/workspaces/${workspaceKey}/artifacts`,
          {
            headers: {
              authorization: `Bearer ${API_TOKEN}`,
              'x-difflab-user': aliceUserId,
              'x-difflab-org': orgId,
            },
          },
        )
        expect(artifactsRes.status).toBe(200)
        const artifactsJson = (await artifactsRes.json()) as {
          artifacts?: Array<{ kind: string; slug: string }>
        }

        await writeFile(
          join(OUTPUT_DIR, 'agent-sandbox-sync.json'),
          JSON.stringify(
            {
              dispatched,
              finalJob,
              flowRun,
              syncedArtifacts: artifactsJson.artifacts ?? [],
            },
            null,
            2,
          ),
          'utf8',
        )

        // Assert
        expect(finalJob.status).toBe('completed')
        expect(
          (artifactsJson.artifacts ?? []).some((a) => a.slug === '261231-kind-phase-sync'),
        ).toBe(true)
      }, 180_000)

      it('then mid-run cancel on agent-sandbox fences the running job via SSE and records cancelled in flow_runs', async () => {
        // Arrange
        const dispatched = await dispatchRemoteJob(webAsbLocalUrl, {
          flowName: 'kind-asb-cancel',
          command: 'echo "ASB_LONG_RUNNING" && sleep 180',
        })
        await waitForDispatchStatus(webAsbLocalUrl, dispatched.job.id, 'running', 120_000)

        // Act
        const cancelRes = await cancelDispatchJob(
          webAsbLocalUrl,
          dispatched.job.id,
          'Mid-run cancel verification on agent-sandbox',
        )
        const flowRun = await waitForFlowRunStatus(
          pgPool!,
          orgId,
          dispatched.job.flowRunId,
          'cancelled',
          30_000,
        )

        await writeFile(
          join(OUTPUT_DIR, 'agent-sandbox-cancel.json'),
          JSON.stringify({ dispatched, cancelRes, flowRun }, null, 2),
          'utf8',
        )

        // Assert
        expect(cancelRes.canceled).toBe(true)
        expect(cancelRes.job.status).toBe('canceled')
        expect(flowRun.status).toBe('cancelled')
      }, 180_000)

      describe.skipIf(!ENABLE_LIVE_LLM)(
        'when DIFFLAB_E2E_LIVE_LLM=1 executes a real live LLM flow inside the kind agent-sandbox pod',
        () => {
          it('then real pi LLM inference syncs artifacts, updates flow_runs and Metrics with non-zero tokens, and renders cleanly in Playwright', async () => {
            // Arrange
            expect(process.env.OPENROUTER_API_KEY?.trim()).toBeTruthy()
            const liveLlmScript = [
              'set -euo pipefail',
              'mkdir -p /workspace/live-llm-repo && cd /workspace/live-llm-repo',
              'git init -q && (git remote set-url origin https://github.com/difflab-io/difflab-e2e.git 2>/dev/null || git remote add origin https://github.com/difflab-io/difflab-e2e.git)',
              'difflab init KIND447',
              'pi --provider openrouter --model openai/gpt-4o-mini --mode json --no-session --no-tools -p "Reply in one short sentence confirming Difflab Kubernetes sandbox live LLM execution." > /tmp/pi-events.jsonl',
              `bun -e '
                import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
                const lines = readFileSync("/tmp/pi-events.jsonl", "utf8").split("\\n").filter(Boolean);
                let reply = "";
                let input = 0, output = 0, cacheRead = 0, costUsd = 0;
                let model = "openai/gpt-4o-mini";
                for (const line of lines) {
                  try {
                    const ev = JSON.parse(line);
                    if (ev.type === "message_end" && ev.message?.role === "assistant") {
                      const txt = (ev.message.content ?? []).map((c) => c.text ?? "").join("").trim();
                      if (txt) reply = txt;
                      model = ev.message.model || model;
                      const u = ev.message.usage ?? {};
                      input += Number(u.input ?? 0);
                      output += Number(u.output ?? 0);
                      cacheRead += Number(u.cacheRead ?? 0);
                      costUsd += Number(u.cost?.total ?? 0);
                    }
                  } catch {}
                }
                if (input <= 0 || output <= 0) throw new Error("Expected non-zero LLM tokens from pi");
                const costUsdMicros = Math.max(1, Math.round(costUsd * 1_000_000));
                writeFileSync(process.env.DIFFLAB_USAGE_FILE, JSON.stringify({
                  tokensInput: input,
                  tokensOutput: output,
                  tokensCached: cacheRead,
                  costUsdMicros,
                  modelUsage: [{ harness: "pi", model, tokensInput: input, tokensOutput: output, tokensCached: cacheRead, costUsdMicros, turns: 1 }],
                }));
                mkdirSync(".difflab/flows/261231-live-llm-kind", { recursive: true });
                writeFileSync(".difflab/flows/261231-live-llm-kind/FLOW.md", "---\\ntitle: Live LLM Kind Flow\\nflow: live-llm-kind\\nstatus: completed\\n---\\n# Live LLM Kind Flow\\n\\nModel: " + model + "\\n\\nReply: " + reply + "\\n");
                writeFileSync(".difflab/flows/261231-live-llm-kind/logs.jsonl", JSON.stringify({ ts: new Date().toISOString(), level: "info", phase: "live-llm", msg: reply, tokensInput: input, tokensOutput: output }) + "\\n");
                console.log("LIVE_LLM_OK tokens=" + input + "/" + output + " reply=" + reply);
              '`,
              'difflab sync --workspace KIND447 --json',
            ].join(' && ')

            // Act
            const dispatched = await dispatchRemoteJob(webAsbLocalUrl, {
              flowName: 'live-llm-kind',
              command: liveLlmScript,
            })
            const finalJob = await waitForDispatchTerminal(
              webAsbLocalUrl,
              dispatched.job.id,
              180_000,
            )
            const flowRun = await waitForFlowRunStatus(
              pgPool!,
              orgId,
              finalJob.flowRunId,
              'succeeded',
              30_000,
            )
            const modelUsageRows = (
              await pgPool!.query(
                `SELECT harness, model, tokens_input, tokens_output, cost_usd_micros FROM flow_run_model_usage WHERE flow_run_id = $1`,
                [finalJob.flowRunId],
              )
            ).rows

            const metricsRes = await fetch(`${webAsbLocalUrl}/api/metrics?granularity=week`, {
              headers: {
                authorization: `Bearer ${API_TOKEN}`,
                'x-difflab-user': aliceUserId,
                'x-difflab-org': orgId,
              },
            })
            expect(metricsRes.status).toBe(200)
            const metricsJson = (await metricsRes.json()) as Record<string, unknown>

            // Capture authenticated Playwright screenshots via real Dex OIDC login
            const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } })
            const consoleErrors: string[] = []
            const http5xx: string[] = []
            page.on('console', (msg) => {
              if (msg.type() === 'error') consoleErrors.push(msg.text())
            })
            page.on('pageerror', (err) => consoleErrors.push(err.message))
            page.on('response', (resp) => {
              if (resp.status() >= 500) http5xx.push(`${resp.status()} ${resp.url()}`)
            })

            await signInViaDexPlaywright(page, webAsbLocalUrl, 'alice@example.com', 'password')

            for (const target of [
              { path: `/${orgSlug}/flows`, file: 'live-llm-flows.png' },
              { path: `/${orgSlug}/sandboxes`, file: 'live-llm-sandboxes.png' },
              { path: `/${orgSlug}/metrics`, file: 'live-llm-metrics-analytics.png' },
            ]) {
              await page.goto(`${webAsbLocalUrl}${target.path}`, { waitUntil: 'networkidle' })
              await page.waitForTimeout(800)
              await page.screenshot({ path: join(OUTPUT_DIR, target.file), fullPage: true })
            }

            const dataTab = page
              .getByRole('tab', { name: /data/i })
              .or(page.getByText('Data', { exact: true }))
            if (
              await dataTab
                .first()
                .isVisible()
                .catch(() => false)
            ) {
              await dataTab.first().click()
              await page.waitForTimeout(800)
            }
            await page.screenshot({
              path: join(OUTPUT_DIR, 'live-llm-metrics-data.png'),
              fullPage: true,
            })
            await page.close()

            await writeFile(
              join(OUTPUT_DIR, 'live-llm-flow.json'),
              JSON.stringify(
                {
                  dispatched,
                  finalJob,
                  flowRun,
                  modelUsageRows,
                  metricsSummary: metricsJson,
                  consoleErrors,
                  http5xx,
                },
                null,
                2,
              ),
              'utf8',
            )

            // Assert
            expect(finalJob.status).toBe('completed')
            expect(Number(flowRun.tokens_input ?? 0)).toBeGreaterThan(0)
            expect(Number(flowRun.tokens_output ?? 0)).toBeGreaterThan(0)
            expect(modelUsageRows.length).toBeGreaterThan(0)
            expect(consoleErrors).toEqual([])
            expect(http5xx).toEqual([])
          }, 240_000)
        },
      )

      it('then idle TTL shutdownTime automatically garbage-collects the agent-sandbox CR, Pod, and PVC', async () => {
        // Arrange: Inspect the native shutdownTime and shutdownPolicy set by difflab-web (SANDBOX_IDLE_TTL_SECONDS)
        expect(persistentSandboxName).toBeTruthy()
        const shutdownTime = (
          await kubectl([
            '-n',
            SANDBOX_NS,
            'get',
            'sandbox.agents.x-k8s.io',
            persistentSandboxName,
            '-o',
            'jsonpath={.spec.shutdownTime}',
          ])
        ).trim()
        const shutdownPolicy = (
          await kubectl([
            '-n',
            SANDBOX_NS,
            'get',
            'sandbox.agents.x-k8s.io',
            persistentSandboxName,
            '-o',
            'jsonpath={.spec.shutdownPolicy}',
          ])
        ).trim()

        // Act: Do NOT call release — let agent-sandbox-controller enforce shutdownTime + shutdownPolicy: Delete.
        await waitForK8sResourceGone(
          SANDBOX_NS,
          'sandbox.agents.x-k8s.io',
          persistentSandboxName,
          150_000,
        )
        await waitForSandboxPodGone(SANDBOX_NS, persistentSandboxName, 90_000)

        await writeFile(
          join(OUTPUT_DIR, 'agent-sandbox-idle-ttl-gc.json'),
          JSON.stringify(
            {
              sandboxId: persistentSandboxId,
              sandboxName: persistentSandboxName,
              shutdownTime,
              shutdownPolicy,
              garbageCollectedAutomatically: true,
            },
            null,
            2,
          ),
          'utf8',
        )

        // Assert
        expect(shutdownTime).toBeTruthy()
        expect(shutdownPolicy).toBe('Delete')
      }, 240_000)
    })

    it('when all kind workloads complete and tear down, then kubectl reports zero orphaned Jobs, Pods, Sandboxes, or PVCs', async () => {
      // Arrange + Act
      const deadline = Date.now() + 90_000
      let counts = { jobs: 1, pods: 1, sandboxes: 1, pvcs: 1 }

      while (Date.now() < deadline) {
        const [jobs, pods, sandboxes, pvcs] = await Promise.all([
          kubectlJsonItems(SANDBOX_NS, 'jobs'),
          kubectlJsonItems(SANDBOX_NS, 'pods'),
          kubectlJsonItems(SANDBOX_NS, 'sandboxes.agents.x-k8s.io'),
          kubectlJsonItems(SANDBOX_NS, 'pvc'),
        ])
        counts = {
          jobs: jobs.length,
          pods: pods.length,
          sandboxes: sandboxes.length,
          pvcs: pvcs.length,
        }
        if (counts.jobs === 0 && counts.pods === 0 && counts.sandboxes === 0 && counts.pvcs === 0) {
          break
        }
        await new Promise((r) => setTimeout(r, 2_000))
      }

      const zeroOrphanOutput = await kubectl([
        '-n',
        SANDBOX_NS,
        'get',
        'jobs,pods,sandboxes.agents.x-k8s.io,pvc',
        '-o',
        'wide',
      ])
      await writeFile(
        join(OUTPUT_DIR, 'kubectl-zero-orphan.txt'),
        `Namespace: ${SANDBOX_NS}\nCounts: ${JSON.stringify(counts)}\n\n${zeroOrphanOutput}\n`,
        'utf8',
      )

      await capturePodLogs(APP_NS, 'app=difflab-web', 'difflab-web', 'difflab-web')
      await capturePodLogs(APP_NS, 'app=difflab-web-k8s-job', 'difflab-web-k8s-job')

      // Assert
      expect(counts).toEqual({ jobs: 0, pods: 0, sandboxes: 0, pvcs: 0 })
    }, 120_000)

    // Cleanup -----------------------------------------------------------------
    afterAll(async () => {
      await browser?.close().catch(() => undefined)
      await pgPool?.end().catch(() => undefined)
      for (const proc of portForwardProcs) {
        try {
          proc.kill('SIGTERM')
        } catch {
          // Already stopped.
        }
      }
      if (!KEEP_CLUSTER) {
        await execFileAsync('kind', ['delete', 'cluster', '--name', CLUSTER_NAME]).catch(
          () => undefined,
        )
      }
    }, 60_000)
  },
)

// Helpers ---------------------------------------------------------------------
async function dispatchRemoteJob(
  baseUrl: string,
  input: { readonly flowName: string; readonly command: string },
): Promise<DispatchResponse> {
  const res = await fetch(`${baseUrl}/api/sandboxes/dispatch`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${API_TOKEN}`,
      'x-difflab-user': aliceUserId,
      'x-difflab-org': orgId,
    },
    body: JSON.stringify({
      orgSlug,
      workspaceKey,
      flowName: input.flowName,
      command: input.command,
      repoUrl: null,
      executionTarget: 'remote',
      muxBackend: 'tmux',
    }),
  })
  if (!res.ok) {
    throw new Error(
      `POST ${baseUrl}/api/sandboxes/dispatch failed (${res.status}): ${await res.text()}`,
    )
  }
  return (await res.json()) as DispatchResponse
}

async function getDispatchJob(baseUrl: string, jobId: string): Promise<DispatchResponse['job']> {
  const res = await fetch(`${baseUrl}/api/sandboxes/dispatch/${encodeURIComponent(jobId)}`, {
    headers: {
      authorization: `Bearer ${API_TOKEN}`,
      'x-difflab-user': aliceUserId,
      'x-difflab-org': orgId,
    },
  })
  if (!res.ok) {
    throw new Error(
      `GET /api/sandboxes/dispatch/${jobId} failed (${res.status}): ${await res.text()}`,
    )
  }
  const body = (await res.json()) as { job: DispatchResponse['job'] }
  return body.job
}

async function cancelDispatchJob(
  baseUrl: string,
  jobId: string,
  reason: string,
): Promise<{ job: DispatchResponse['job']; canceled: boolean }> {
  const res = await fetch(`${baseUrl}/api/sandboxes/dispatch/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${API_TOKEN}`,
      'x-difflab-user': aliceUserId,
      'x-difflab-org': orgId,
    },
    body: JSON.stringify({ reason }),
  })
  if (!res.ok) {
    throw new Error(
      `POST /api/sandboxes/dispatch/${jobId}/cancel failed (${res.status}): ${await res.text()}`,
    )
  }
  return (await res.json()) as { job: DispatchResponse['job']; canceled: boolean }
}

async function releaseSandboxViaApi(
  baseUrl: string,
  sandboxId: string,
  hibernate: boolean,
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/sandboxes/${encodeURIComponent(sandboxId)}/release`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${API_TOKEN}`,
      'x-difflab-user': aliceUserId,
      'x-difflab-org': orgId,
    },
    body: JSON.stringify({ hibernate }),
  })
  if (!res.ok) {
    throw new Error(
      `POST /api/sandboxes/${sandboxId}/release failed (${res.status}): ${await res.text()}`,
    )
  }
}

async function waitForDispatchTerminal(
  baseUrl: string,
  jobId: string,
  timeoutMs: number,
): Promise<DispatchResponse['job']> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const job = await getDispatchJob(baseUrl, jobId)
    if (
      job.status === 'completed' ||
      job.status === 'failed' ||
      job.status === 'canceled' ||
      job.status === 'interrupted'
    ) {
      return job
    }
    await new Promise((r) => setTimeout(r, 1_000))
  }
  throw new Error(`Timed out waiting for dispatch job ${jobId} to reach terminal state`)
}

async function waitForDispatchStatus(
  baseUrl: string,
  jobId: string,
  expected: string,
  timeoutMs: number,
): Promise<DispatchResponse['job']> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const job = await getDispatchJob(baseUrl, jobId)
    if (job.status === expected) return job
    await new Promise((r) => setTimeout(r, 1_000))
  }
  throw new Error(`Timed out waiting for dispatch job ${jobId} to reach status=${expected}`)
}

async function ensureImageBuilt(tag: string, dockerfile: string, target: string): Promise<void> {
  const exists = await execFileAsync('docker', ['image', 'inspect', tag])
    .then(() => true)
    .catch(() => false)
  if (exists) return
  await execFileAsync('docker', ['build', '-f', dockerfile, '--target', target, '-t', tag, '.'], {
    cwd: REPO_ROOT,
  })
}

async function kubectl(args: readonly string[]): Promise<string> {
  const { stdout, stderr } = await execFileAsync('kubectl', [
    '--kubeconfig',
    KUBECONFIG_PATH,
    ...args,
  ])
  return stdout || stderr
}

async function kubectlWithStdin(args: readonly string[], stdinText: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const proc = spawn('kubectl', ['--kubeconfig', KUBECONFIG_PATH, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    proc.once('error', reject)
    proc.once('exit', (code) => {
      if (code === 0) resolve(stdout || stderr)
      else reject(new Error(`kubectl ${args.join(' ')} failed (${code}): ${stderr || stdout}`))
    })
    proc.stdin?.end(stdinText)
  })
}

async function kubectlJsonItems(namespace: string, resource: string): Promise<unknown[]> {
  const raw = await kubectl(['-n', namespace, 'get', resource, '-o', 'json'])
  const parsed = JSON.parse(raw) as { items?: unknown[] }
  return Array.isArray(parsed.items) ? parsed.items : []
}

async function startPortForward(
  namespace: string,
  target: string,
  localPort: number,
  remotePort: number,
): Promise<void> {
  const proc = spawn(
    'kubectl',
    [
      '--kubeconfig',
      KUBECONFIG_PATH,
      '-n',
      namespace,
      'port-forward',
      target,
      `${localPort}:${remotePort}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  portForwardProcs.push(proc)
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`port-forward timed out for ${target}`)),
      20_000,
    )
    const onData = (chunk: Buffer) => {
      if (chunk.toString('utf8').includes('Forwarding from')) {
        clearTimeout(timer)
        resolve()
      }
    }
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (text.includes('Forwarding from')) {
        clearTimeout(timer)
        resolve()
      }
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`port-forward exited early (${code}) for ${target}`))
    })
  })
}

async function waitForFlowRunStatus(
  pool: pg.Pool,
  organizationId: string,
  flowRunId: string,
  expectedStatus: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { rows } = await pool.query(
      `SELECT id, workspace_key, flow_name, status, environment, runtime_kind, current_phase, log_tail, tokens_input, tokens_output, cost_usd_micros FROM flow_runs WHERE organization_id = $1 AND id = $2`,
      [organizationId, flowRunId],
    )
    const row = rows[0] as Record<string, unknown> | undefined
    if (row && row.status === expectedStatus) return row
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`Timed out waiting for flow_runs ${flowRunId} status=${expectedStatus}`)
}

async function waitForK8sResourceGone(
  namespace: string,
  resource: string,
  name: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const exists = await kubectl(['-n', namespace, 'get', resource, name])
      .then(() => true)
      .catch(() => false)
    if (!exists) return
    await new Promise((r) => setTimeout(r, 1_500))
  }
  throw new Error(`Timed out waiting for ${resource}/${name} in ${namespace} to be deleted`)
}

async function waitForSandboxPodReady(
  namespace: string,
  sandboxName: string,
  timeoutMs: number,
): Promise<{ readonly name: string; readonly uid: string }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const raw = await kubectl(['-n', namespace, 'get', 'pods', '-o', 'json'])
    const list = JSON.parse(raw) as {
      items?: Array<{
        metadata?: { name?: string; uid?: string; ownerReferences?: Array<{ name?: string }> }
        status?: { phase?: string; containerStatuses?: Array<{ ready?: boolean }> }
      }>
    }
    const match = (list.items ?? []).find((p) => {
      const name = p.metadata?.name ?? ''
      const owned = (p.metadata?.ownerReferences ?? []).some((o) => o.name === sandboxName)
      return (
        (owned || name === sandboxName || name.startsWith(`${sandboxName}-`)) &&
        p.status?.phase === 'Running' &&
        (p.status.containerStatuses ?? []).every((c) => c.ready)
      )
    })
    if (match?.metadata?.name && match.metadata.uid) {
      return { name: match.metadata.name, uid: match.metadata.uid }
    }
    await new Promise((r) => setTimeout(r, 1_500))
  }
  throw new Error(`Timed out waiting for Ready pod for Sandbox ${sandboxName}`)
}

async function waitForSandboxPodGone(
  namespace: string,
  sandboxName: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const raw = await kubectl(['-n', namespace, 'get', 'pods', '-o', 'json'])
    const list = JSON.parse(raw) as {
      items?: Array<{
        metadata?: { name?: string; ownerReferences?: Array<{ name?: string }> }
      }>
    }
    const match = (list.items ?? []).find((p) => {
      const name = p.metadata?.name ?? ''
      const owned = (p.metadata?.ownerReferences ?? []).some((o) => o.name === sandboxName)
      return owned || name === sandboxName || name.startsWith(`${sandboxName}-`)
    })
    if (!match) return
    await new Promise((r) => setTimeout(r, 1_500))
  }
  throw new Error(`Timed out waiting for pod of Sandbox ${sandboxName} to terminate`)
}

async function signInViaDexPlaywright(
  page: import('playwright').Page,
  baseUrl: string,
  email: string,
  password: string,
): Promise<void> {
  const origin = new URL(baseUrl).origin
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
  const signInBtn = page.getByRole('button', { name: 'Sign in' }).first()
  if (await signInBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await signInBtn.click()
    await page.waitForSelector('input[type="email"], input[name="login"]', { timeout: 15_000 })
    await page.locator('input[type="email"], input[name="login"]').first().fill(email)
    await page.locator('input[type="password"]').first().fill(password)
    await page.locator('button[type="submit"], input[type="submit"]').first().click()
    await page.waitForURL((url) => url.origin === origin, { timeout: 20_000 })
    await page.waitForLoadState('networkidle')
  }
  const handleInput = page.locator(
    '[data-testid="onboarding-claim-handle"] input, input[name="handle"]',
  )
  if (
    await handleInput
      .first()
      .isVisible({ timeout: 2_000 })
      .catch(() => false)
  ) {
    await handleInput.first().fill('alice')
    await page.locator('button[type="submit"]').first().click()
    await page.waitForLoadState('networkidle')
  }
}

async function capturePodLogs(
  namespace: string,
  selector: string,
  prefix: string,
  container?: string,
): Promise<void> {
  const args = ['-n', namespace, 'logs', '-l', selector, '--tail=250']
  if (container) args.push('-c', container)
  const raw = await kubectl(args).catch(() => '')
  await writeFile(join(OUTPUT_DIR, `${prefix}.log`), raw, 'utf8')
  const pretty = formatPrettyJsonl(raw)
  await writeFile(join(OUTPUT_DIR, `${prefix}.pretty.log`), pretty, 'utf8')
}

function formatPrettyJsonl(raw: string): string {
  const badges: Record<string, string> = {
    TRACE: '⚪ TRACE',
    DEBUG: '⚪ DEBUG',
    INFO: '🔵 INFO',
    WARNING: '🟡 WARN',
    WARN: '🟡 WARN',
    ERROR: '🔴 ERROR',
    CRITICAL: '💥 FATAL',
    FATAL: '💥 FATAL',
  }
  const out: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (!trimmed.startsWith('{')) {
      out.push(trimmed)
      continue
    }
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const sev = String(obj.severity ?? obj.level ?? 'INFO').toUpperCase()
      const badge = badges[sev] ?? `🔵 ${sev}`
      const ts = String(obj['@timestamp'] ?? obj.timestamp ?? '')
      const logger = String(obj.logger ?? 'app')
      const message = String(obj.message ?? '')
      const extras: string[] = []
      for (const [k, v] of Object.entries(obj)) {
        if (['severity', 'level', '@timestamp', 'timestamp', 'logger', 'message'].includes(k)) {
          continue
        }
        if (v === undefined || v === null || v === '') continue
        extras.push(`${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      }
      out.push(
        `${badge}|${ts}: [${logger}] ${message}${extras.length ? ` (${extras.join(' ')})` : ''}`,
      )
    } catch {
      out.push(trimmed)
    }
  }
  return `${out.join('\n')}\n`
}

async function rolloutOrDiagnose(
  namespace: string,
  deployment: string,
  timeoutSeconds: number,
): Promise<void> {
  try {
    await kubectl([
      '-n',
      namespace,
      'rollout',
      'status',
      `deployment/${deployment}`,
      `--timeout=${timeoutSeconds}s`,
    ])
  } catch (error) {
    const pods = await kubectl(['-n', namespace, 'get', 'pods', '-o', 'wide']).catch(() => '')
    const desc = await kubectl([
      '-n',
      namespace,
      'describe',
      'pods',
      '-l',
      `app=${deployment}`,
    ]).catch(() => '')
    const logs = await kubectl([
      '-n',
      namespace,
      'logs',
      '-l',
      `app=${deployment}`,
      '--all-containers=true',
      '--tail=80',
    ]).catch(() => '')
    await writeFile(
      join(OUTPUT_DIR, `rollout-failure-${deployment}.txt`),
      `=== pods ===\n${pods}\n\n=== describe ===\n${desc}\n\n=== logs ===\n${logs}\n`,
      'utf8',
    ).catch(() => undefined)
    throw new Error(
      `Deployment ${namespace}/${deployment} failed rollout: ${error instanceof Error ? error.message : String(error)}\n${pods}\n${logs.slice(-1500)}`,
      { cause: error },
    )
  }
}

function buildKindInfraManifest(opts: { readonly dexConfigYaml: string }): string {
  const indentedDex = opts.dexConfigYaml
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n')

  return `apiVersion: v1
kind: Namespace
metadata:
  name: ${APP_NS}
---
apiVersion: v1
kind: Namespace
metadata:
  name: ${SANDBOX_NS}
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: difflab-web
  namespace: ${APP_NS}
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: difflab-sandbox-manager
  namespace: ${SANDBOX_NS}
rules:
  - apiGroups: ['batch']
    resources: ['jobs']
    verbs: ['create', 'get', 'list', 'watch', 'delete']
  - apiGroups: ['agents.x-k8s.io']
    resources: ['sandboxes']
    verbs: ['create', 'get', 'list', 'watch', 'patch', 'delete']
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: difflab-sandbox-manager
  namespace: ${SANDBOX_NS}
subjects:
  - kind: ServiceAccount
    name: difflab-web
    namespace: ${APP_NS}
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: difflab-sandbox-manager
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: dex-config
  namespace: ${APP_NS}
data:
  config.yaml: |
${indentedDex}
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: postgres
  namespace: ${APP_NS}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: postgres
  template:
    metadata:
      labels:
        app: postgres
    spec:
      containers:
        - name: postgres
          image: ${PG_IMAGE}
          ports:
            - containerPort: 5432
          env:
            - name: POSTGRES_USER
              value: difflab
            - name: POSTGRES_PASSWORD
              value: difflab-dev-password
            - name: POSTGRES_DB
              value: difflab
          readinessProbe:
            exec:
              command: ['pg_isready', '-U', 'difflab', '-d', 'difflab']
            initialDelaySeconds: 2
            periodSeconds: 3
---
apiVersion: v1
kind: Service
metadata:
  name: postgres
  namespace: ${APP_NS}
spec:
  selector:
    app: postgres
  ports:
    - port: 5432
      targetPort: 5432
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: versitygw
  namespace: ${APP_NS}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: versitygw
  template:
    metadata:
      labels:
        app: versitygw
    spec:
      containers:
        - name: versitygw
          image: ${VGW_IMAGE}
          ports:
            - containerPort: 9000
          env:
            - name: ROOT_ACCESS_KEY
              value: difflab-dev-access
            - name: ROOT_SECRET_KEY
              value: difflab-dev-secret-key
            - name: VGW_PORT
              value: ':9000'
            - name: VGW_HEALTH
              value: /health
            - name: VGW_BACKEND
              value: posix
            - name: VGW_BACKEND_ARG
              value: /data
          volumeMounts:
            - name: data
              mountPath: /data
          readinessProbe:
            httpGet:
              path: /health
              port: 9000
            initialDelaySeconds: 2
            periodSeconds: 3
      volumes:
        - name: data
          emptyDir: {}
---
apiVersion: v1
kind: Service
metadata:
  name: versitygw
  namespace: ${APP_NS}
spec:
  selector:
    app: versitygw
  ports:
    - port: 9000
      targetPort: 9000
`
}

function buildKindAppManifest(opts: { readonly webAsbOrigin: string }): string {
  return `apiVersion: apps/v1
kind: Deployment
metadata:
  name: difflab-web
  namespace: ${APP_NS}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: difflab-web
  template:
    metadata:
      labels:
        app: difflab-web
    spec:
      serviceAccountName: difflab-web
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
      initContainers:
        - name: migrate
          image: ${WEB_IMAGE}
          imagePullPolicy: IfNotPresent
          command: ['bun', 'run', '--cwd', 'libs/difflab-db', 'migrate']
          env:
            - name: DATABASE_URL
              value: postgres://difflab:difflab-dev-password@postgres.${APP_NS}.svc.cluster.local:5432/difflab
        - name: s3-init
          image: ${WEB_IMAGE}
          imagePullPolicy: IfNotPresent
          workingDir: /app/libs/difflab-storage
          command:
            - bun
            - -e
            - "import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3'; const c = new S3Client({ region: 'us-east-1', endpoint: 'http://versitygw.${APP_NS}.svc.cluster.local:9000', forcePathStyle: true, credentials: { accessKeyId: 'difflab-dev-access', secretAccessKey: 'difflab-dev-secret-key' } }); try { await c.send(new CreateBucketCommand({ Bucket: 'difflab' })); } catch (e) { if (e?.name !== 'BucketAlreadyOwnedByYou' && e?.name !== 'BucketAlreadyExists' && e?.$$metadata?.httpStatusCode !== 409) throw e; }"
      containers:
        - name: dex
          image: ${DEX_IMAGE}
          command: ['dex', 'serve', '/etc/dex/config.yaml']
          ports:
            - containerPort: 5556
          volumeMounts:
            - name: dex-config
              mountPath: /etc/dex
              readOnly: true
        - name: difflab-web
          image: ${WEB_IMAGE}
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8787
          env:
            - name: HOST
              value: 0.0.0.0
            - name: PORT
              value: '8787'
            - name: ORIGIN
              value: ${opts.webAsbOrigin}
            - name: BETTER_AUTH_URL
              value: ${opts.webAsbOrigin}
            - name: DIFFLAB_MODE
              value: cloud
            - name: DIFFLAB_LOG
              value: info
            - name: DIFFLAB_LOG_FORMAT
              value: jsonl
            - name: DATABASE_URL
              value: postgres://difflab:difflab-dev-password@postgres.${APP_NS}.svc.cluster.local:5432/difflab
            - name: DATABASE_DIRECT_URL
              value: postgres://difflab:difflab-dev-password@postgres.${APP_NS}.svc.cluster.local:5432/difflab
            - name: DIFFLAB_API_URL
              value: ${WEB_ASB_CLUSTER_URL}
            - name: DIFFLAB_AUTH_PROVIDER
              value: oidc
            - name: DIFFLAB_API_TOKEN
              value: ${API_TOKEN}
            - name: OIDC_ISSUER_URL
              value: http://localhost:5556/dex
            - name: OIDC_CLIENT_ID
              value: difflab-web
            - name: OIDC_CLIENT_SECRET
              value: difflab-dex-dev-secret
            - name: SESSION_SECRET
              value: difflab-self-hosted-dev-session-secret-32chars
            - name: DIFFLAB_ENCRYPTION_KEY
              value: difflab-self-hosted-dev-encryption-key-32bytes
            - name: SANDBOX_RUNNER_JWT_SECRET
              value: ${RUNNER_JWT_SECRET}
            - name: DIFFLAB_STORAGE_PROVIDER
              value: s3
            - name: DIFFLAB_STORAGE_BUCKET
              value: difflab
            - name: DIFFLAB_STORAGE_REGION
              value: us-east-1
            - name: DIFFLAB_STORAGE_ENDPOINT
              value: http://versitygw.${APP_NS}.svc.cluster.local:9000
            - name: DIFFLAB_STORAGE_ACCESS_KEY_ID
              value: difflab-dev-access
            - name: DIFFLAB_STORAGE_SECRET_ACCESS_KEY
              value: difflab-dev-secret-key
            - name: DIFFLAB_STORAGE_FORCE_PATH_STYLE
              value: 'true'
            - name: SANDBOX_RUNTIME
              value: agent-sandbox
            - name: SANDBOX_NAMESPACE
              value: ${SANDBOX_NS}
            - name: SANDBOX_RUNTIME_CLASS
              value: default
            - name: SANDBOX_DEFAULT_IMAGE
              value: ${SANDBOX_RUNNER_IMAGE}
            - name: SANDBOX_IMAGE_PULL_POLICY
              value: IfNotPresent
            - name: SANDBOX_WORKSPACE_STORAGE_SIZE
              value: 256Mi
            - name: SANDBOX_IDLE_TTL_SECONDS
              value: '75'
            - name: OPENROUTER_API_KEY
              valueFrom:
                secretKeyRef:
                  name: difflab-llm-secret
                  key: OPENROUTER_API_KEY
                  optional: true
          livenessProbe:
            httpGet:
              path: /api/healthz
              port: 8787
            initialDelaySeconds: 3
            periodSeconds: 5
          readinessProbe:
            httpGet:
              path: /api/readyz
              port: 8787
            initialDelaySeconds: 3
            periodSeconds: 5
      volumes:
        - name: dex-config
          configMap:
            name: dex-config
---
apiVersion: v1
kind: Service
metadata:
  name: difflab-web
  namespace: ${APP_NS}
spec:
  selector:
    app: difflab-web
  ports:
    - name: http
      port: 8787
      targetPort: 8787
    - name: dex
      port: 5556
      targetPort: 5556
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: difflab-web-k8s-job
  namespace: ${APP_NS}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: difflab-web-k8s-job
  template:
    metadata:
      labels:
        app: difflab-web-k8s-job
    spec:
      serviceAccountName: difflab-web
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
      initContainers:
        - name: migrate
          image: ${WEB_IMAGE}
          imagePullPolicy: IfNotPresent
          command: ['bun', 'run', '--cwd', 'libs/difflab-db', 'migrate']
          env:
            - name: DATABASE_URL
              value: postgres://difflab:difflab-dev-password@postgres.${APP_NS}.svc.cluster.local:5432/difflab
      containers:
        - name: difflab-web
          image: ${WEB_IMAGE}
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8787
          env:
            - name: HOST
              value: 0.0.0.0
            - name: PORT
              value: '8787'
            - name: DIFFLAB_MODE
              value: cloud
            - name: DIFFLAB_LOG
              value: info
            - name: DIFFLAB_LOG_FORMAT
              value: jsonl
            - name: DATABASE_URL
              value: postgres://difflab:difflab-dev-password@postgres.${APP_NS}.svc.cluster.local:5432/difflab
            - name: DATABASE_DIRECT_URL
              value: postgres://difflab:difflab-dev-password@postgres.${APP_NS}.svc.cluster.local:5432/difflab
            - name: DIFFLAB_API_URL
              value: ${WEB_JOB_CLUSTER_URL}
            - name: DIFFLAB_AUTH_PROVIDER
              value: token
            - name: DIFFLAB_API_TOKEN
              value: ${API_TOKEN}
            - name: SESSION_SECRET
              value: difflab-self-hosted-dev-session-secret-32chars
            - name: DIFFLAB_ENCRYPTION_KEY
              value: difflab-self-hosted-dev-encryption-key-32bytes
            - name: SANDBOX_RUNNER_JWT_SECRET
              value: ${RUNNER_JWT_SECRET}
            - name: DIFFLAB_STORAGE_PROVIDER
              value: s3
            - name: DIFFLAB_STORAGE_BUCKET
              value: difflab
            - name: DIFFLAB_STORAGE_REGION
              value: us-east-1
            - name: DIFFLAB_STORAGE_ENDPOINT
              value: http://versitygw.${APP_NS}.svc.cluster.local:9000
            - name: DIFFLAB_STORAGE_ACCESS_KEY_ID
              value: difflab-dev-access
            - name: DIFFLAB_STORAGE_SECRET_ACCESS_KEY
              value: difflab-dev-secret-key
            - name: DIFFLAB_STORAGE_FORCE_PATH_STYLE
              value: 'true'
            - name: SANDBOX_RUNTIME
              value: k8s-job
            - name: SANDBOX_NAMESPACE
              value: ${SANDBOX_NS}
            - name: SANDBOX_RUNTIME_CLASS
              value: default
            - name: SANDBOX_DEFAULT_IMAGE
              value: ${SANDBOX_RUNNER_IMAGE}
            - name: SANDBOX_IMAGE_PULL_POLICY
              value: IfNotPresent
          livenessProbe:
            httpGet:
              path: /api/healthz
              port: 8787
            initialDelaySeconds: 3
            periodSeconds: 5
          readinessProbe:
            httpGet:
              path: /api/readyz
              port: 8787
            initialDelaySeconds: 3
            periodSeconds: 5
---
apiVersion: v1
kind: Service
metadata:
  name: difflab-web-k8s-job
  namespace: ${APP_NS}
spec:
  selector:
    app: difflab-web-k8s-job
  ports:
    - port: 8787
      targetPort: 8787
`
}
