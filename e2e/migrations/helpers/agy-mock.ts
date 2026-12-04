import { spawn } from 'node:child_process'
import { appendFile, chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CliResult, E2ETestContext } from '../../common/test-harness.js'

// Constants -------------------------------------------------------------------
const CURRENT_DIR = dirname(fileURLToPath(import.meta.url))
const RECORDINGS_PATH = join(CURRENT_DIR, '..', 'fixtures', 'agy-recordings.json')

// Types -----------------------------------------------------------------------
/** Executable recorded `agy` CLI mock installed for a single E2E test run. */
export type RecordedAgyMock = {
  binPath: string
  logPath: string
  runRecording: (recordingId: string, cwd: string) => Promise<CliResult>
}

// API -------------------------------------------------------------------------
/** Install a deterministic `agy` CLI mock script backed by `fixtures/agy-recordings.json`. */
export async function createRecordedAgyMock(ctx: E2ETestContext): Promise<RecordedAgyMock> {
  const binDir = join(ctx.rootDir, 'bin')
  const binPath = join(binDir, 'agy')
  const logPath = join(ctx.rootDir, 'agy.log')

  await mkdir(binDir, { recursive: true })
  await writeFile(logPath, '', 'utf8')
  await writeFile(binPath, buildMockAgyScript(), 'utf8')
  await chmod(binPath, 0o755)

  const runRecording = async (recordingId: string, cwd: string): Promise<CliResult> => {
    const args = ['--recording', recordingId]
    const result = await spawnAgy(binPath, args, {
      cwd,
      env: {
        ...process.env,
        AGY_RECORDINGS_FILE: RECORDINGS_PATH,
        DIFFLAB_HOME: ctx.difflabHome,
      },
    })
    const transcript = [
      `$ agy ${args.join(' ')}  # cwd=${cwd}`,
      `exitCode=${result.exitCode}`,
      result.stdout ? `--- stdout ---\n${result.stdout}` : '',
      result.stderr ? `--- stderr ---\n${result.stderr}` : '',
      '',
    ]
      .filter(Boolean)
      .join('\n')
    await appendFile(logPath, `${transcript}\n`, 'utf8')
    await ctx.appendCliLog(`${transcript}\n`)
    return result
  }

  return { binPath, logPath, runRecording }
}

// Helpers ---------------------------------------------------------------------
function buildMockAgyScript(): string {
  return `#!/usr/bin/env bun
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const args = process.argv.slice(2)
const recIndex = args.indexOf('--recording')
const recordingId = recIndex >= 0 ? args[recIndex + 1] : undefined
const recordingsPath = process.env.AGY_RECORDINGS_FILE

if (!recordingsPath || !recordingId) {
  console.error('Usage: agy --recording <id> (with AGY_RECORDINGS_FILE set)')
  process.exit(2)
}

const raw = JSON.parse(await readFile(recordingsPath, 'utf8'))
const entry = raw.recordings?.[recordingId]
if (!entry) {
  console.error(\`Unknown agy recording: \${recordingId}\`)
  process.exit(2)
}

for (const file of entry.files ?? []) {
  const target = join(process.cwd(), file.path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, file.content, 'utf8')
}

for (const line of entry.stdout ?? []) {
  console.log(line)
}
for (const line of entry.stderr ?? []) {
  console.error(line)
}
process.exit(entry.exitCode ?? 0)
`
}

async function spawnAgy(
  binPath: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<CliResult> {
  return await new Promise<CliResult>((resolveResult, rejectResult) => {
    const child = spawn(process.execPath, [binPath, ...args], {
      cwd: options.cwd,
      env: options.env,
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
    child.on('error', rejectResult)
    child.on('exit', (code) => {
      resolveResult({ exitCode: code ?? 1, stdout, stderr })
    })
  })
}
