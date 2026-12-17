import { execFile } from 'node:child_process'
import { homedir, userInfo } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

// Constants -------------------------------------------------------------------
const execFileAsync = promisify(execFile)
const DEFAULT_LOCAL_DOCKER_IMAGE = 'debian:bookworm-slim'

// API -------------------------------------------------------------------------
/** Ensure a persistent local Docker workstation container mounting host `~` is running. */
export async function ensureLocalDockerWorkstation(options: {
  readonly home?: string
  readonly image?: string
  readonly containerName?: string
  readonly instanceName?: string
}): Promise<{ readonly containerName: string; readonly reused: boolean }> {
  const home = resolve(options.home ?? homedir())
  const image = options.image ?? DEFAULT_LOCAL_DOCKER_IMAGE
  const username = sanitizeContainerName(userInfo().username || 'dev')
  const containerName = options.containerName ?? `difflab-workstation-${username}`
  const instanceName = options.instanceName ?? containerName

  try {
    const { stdout } = await execFileAsync('docker', [
      'inspect',
      '-f',
      '{{.State.Running}}',
      containerName,
    ])
    if (stdout.trim() === 'true') {
      return { containerName, reused: true }
    }
    await execFileAsync('docker', ['start', containerName])
    return { containerName, reused: true }
  } catch {
    // Container does not exist yet; create persistent workstation mounting host ~.
  }

  await execFileAsync('docker', [
    'run',
    '-d',
    '--name',
    containerName,
    '-v',
    `${home}:${home}`,
    '-w',
    home,
    '-e',
    `HOME=${home}`,
    '-e',
    `DIFFLAB_INSTANCE_NAME=${instanceName}`,
    image,
    'sleep',
    'infinity',
  ])
  return { containerName, reused: false }
}

// Helpers ---------------------------------------------------------------------
function sanitizeContainerName(value: string): string {
  return value.toLowerCase().replaceAll(/[^a-z0-9_.-]+/g, '-') || 'dev'
}
