import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  ensureLocalDockerWorkstation,
  dispatchFlowToSandbox,
} from '../../apps/difflab-cli/src/services/sandbox.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const DOCKER_IMAGE = process.env.DIFFLAB_E2E_DOCKER_IMAGE ?? 'oven/bun:1-debian'
let dockerAvailable = false
let testHome = ''
let repoDir = ''
const containerName = `difflab-e2e-workstation-${Date.now()}`

beforeAll(async () => {
  try {
    await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'])
    dockerAvailable = true
  } catch {
    dockerAvailable = false
  }
  testHome = await mkdtemp(join(tmpdir(), 'difflab-e2e-docker-home-'))
  repoDir = join(testHome, 'repo')
  await mkdir(repoDir, { recursive: true })
})

// Tests -----------------------------------------------------------------------
describe('given persistent local Docker workstation mode (~ mounted)', () => {
  it('when running the tic-tac-toe flow in Docker and re-running, then host ~ receives artifacts and the container is reused', async () => {
    if (!dockerAvailable) return

    // Arrange
    const first = await ensureLocalDockerWorkstation({
      home: testHome,
      image: DOCKER_IMAGE,
      containerName,
      instanceName: 'docker-e2e-box',
    })
    const second = await ensureLocalDockerWorkstation({
      home: testHome,
      image: DOCKER_IMAGE,
      containerName,
      instanceName: 'docker-e2e-box',
    })

    // Act
    const cmd = `cat > "${join(repoDir, 'tictactoe.mjs')}" <<'EOF'
const win = (b) => [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]].some(([a,x,c]) => b[a] && b[a] === b[x] && b[a] === b[c]);
if (!win(['X','X','X',null,'O','O',null,null,null])) process.exit(1);
console.log('DOCKER_TIC_TAC_TOE_OK:' + process.env.DIFFLAB_INSTANCE_NAME);
EOF
bun "${join(repoDir, 'tictactoe.mjs')}" > "${join(repoDir, 'docker-out.txt')}"`

    const run = await dispatchFlowToSandbox({
      flowName: 'tic-tac-toe-docker',
      command: cmd,
      cwd: repoDir,
      remote: false,
      localMode: 'docker',
      muxBackend: 'tmux',
      dockerImage: DOCKER_IMAGE,
      dockerContainerName: containerName,
      home: testHome,
    })

    // Assert
    expect(first.reused).toBe(false)
    expect(second.reused).toBe(true)
    const out = (await readFile(join(repoDir, 'docker-out.txt'), 'utf8')).trim()
    const flowMd = await readFile(run.flowFile, 'utf8')
    expect(out).toBe('DOCKER_TIC_TAC_TOE_OK:docker-e2e-box')
    expect(flowMd).toContain('- **Execution:** local (docker, mux `tmux`')
  }, 60_000)
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  if (dockerAvailable) {
    await execFileAsync('docker', ['rm', '-f', containerName]).catch(() => {})
  }
  if (testHome) {
    await rm(testHome, { recursive: true, force: true })
  }
})
