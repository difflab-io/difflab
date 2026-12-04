import { execFileSync } from 'node:child_process'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { OUTPUTS_ROOT } from '../../common/test-harness.js'

// Constants -------------------------------------------------------------------
const NPM_REGISTRY_TARBALL_BASE = 'https://registry.npmjs.org/@difflab/difflab-cli/-'
const CACHE_ROOT = join(OUTPUTS_ROOT, 'migrations', '.cache')

// API -------------------------------------------------------------------------
/** Download and cache a published `@difflab/difflab-cli` version tarball, returning its `dist/index.js` entrypoint. */
export async function installOldDifflabCli(version: string): Promise<string> {
  const versionDir = join(CACHE_ROOT, `difflab-cli-${version}`)
  const entrypoint = join(versionDir, 'package', 'dist', 'index.js')

  if (await fileExists(entrypoint)) {
    return entrypoint
  }

  const tarballUrl = `${NPM_REGISTRY_TARBALL_BASE}/difflab-cli-${version}.tgz`
  const response = await fetch(tarballUrl)
  if (!response.ok) {
    throw new Error(
      `Failed to fetch published @difflab/difflab-cli@${version} from ${tarballUrl}: HTTP ${response.status}`,
    )
  }

  const tarballBytes = new Uint8Array(await response.arrayBuffer())
  const tmpDir = `${versionDir}.tmp-${process.pid}-${Date.now()}`
  const tmpTarball = join(tmpDir, `difflab-cli-${version}.tgz`)

  await rm(tmpDir, { recursive: true, force: true })
  await mkdir(tmpDir, { recursive: true })
  try {
    await writeFile(tmpTarball, tarballBytes)
    execFileSync('tar', ['-xzf', tmpTarball, '-C', tmpDir], { stdio: 'pipe' })
    await rm(tmpTarball, { force: true })
    await rm(versionDir, { recursive: true, force: true })
    await mkdir(CACHE_ROOT, { recursive: true })
    execFileSync('mv', [tmpDir, versionDir], { stdio: 'pipe' })
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true })
    throw error
  }

  if (!(await fileExists(entrypoint))) {
    throw new Error(`Extracted @difflab/difflab-cli@${version} did not contain ${entrypoint}`)
  }
  return entrypoint
}

// Helpers ---------------------------------------------------------------------
async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}
