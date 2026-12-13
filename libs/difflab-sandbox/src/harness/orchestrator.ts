import { spawn } from 'node:child_process'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  defaultUserConfig,
  type CodingHarnessEntryConfig,
  type CodingHarnessesConfig,
  type CodingHarnessKind,
  type HarnessPostRunMode,
} from 'difflab-config'
import { createLibLogger } from 'utils/logx'
import {
  getHarnessAdapter,
  resolveHarnessEntryConfig,
  resolveHarnessKind,
  type HarnessCommandSpec,
  type ResolvedHarnessKind,
} from './adapter.js'

// Constants -------------------------------------------------------------------
const logger = createLibLogger('sandbox')

// Types -----------------------------------------------------------------------
/** Metadata written to `<jobDir>/meta.json` while a harness turn executes. */
export type HarnessRunMeta = {
  readonly jobId?: string
  readonly harnessKind: ResolvedHarnessKind
  readonly conversationId: string | null
  readonly pid: number | null
  readonly cwd: string
  readonly startedAt: string
}

/** Completion payload written to `<jobDir>/exit.json` strictly after final sync and before optional interactive resume. */
export type HarnessRunExit = {
  readonly exitCode: number
  readonly harnessKind: ResolvedHarnessKind
  readonly conversationId: string | null
  readonly synced: boolean
  readonly completedAt: string
}

/** Input options for `HarnessOrchestrator.run`. */
export type HarnessOrchestratorRunOptions = {
  readonly jobId?: string
  readonly harness?: CodingHarnessKind
  readonly harnessesConfig?: CodingHarnessesConfig
  readonly prompt?: string
  readonly promptFile?: string
  readonly command?: string
  readonly jobDir: string
  readonly cwd: string
  readonly flowFile?: string
  readonly postRun?: HarnessPostRunMode
  readonly ephemeral?: boolean
  readonly syncEnabled?: boolean
  readonly syncCommand?: string
  readonly env?: NodeJS.ProcessEnv
  readonly writeOutput?: (chunk: string) => void
  readonly runSync?: () => Promise<void>
  readonly spawnResume?: (spec: HarnessCommandSpec, cwd: string) => Promise<number>
}

/** Result returned after `HarnessOrchestrator.run` finishes (including optional resume handoff). */
export type HarnessOrchestratorRunResult = {
  readonly exitCode: number
  readonly harnessKind: ResolvedHarnessKind
  readonly conversationId: string | null
  readonly synced: boolean
  readonly resumed: boolean
  readonly resumeCommand: HarnessCommandSpec | null
  readonly metaPath: string
  readonly exitPath: string
  readonly eventsPath: string
  readonly outputPath: string
}

// API -------------------------------------------------------------------------
/** Executes a configured coding harness, formats stream-JSON live, captures `conversationId`, syncs, writes `exit.json`, and optionally hands off to interactive resume. */
export class HarnessOrchestrator {
  private constructor() {}

  /** Construct a `HarnessOrchestrator` instance. */
  static create(): HarnessOrchestrator {
    return new HarnessOrchestrator()
  }

  /** Run a single harness turn (or direct shell command) and persist structured artifacts into `options.jobDir`. */
  async run(options: HarnessOrchestratorRunOptions): Promise<HarnessOrchestratorRunResult> {
    await mkdir(options.jobDir, { recursive: true })
    const metaPath = join(options.jobDir, 'meta.json')
    const exitPath = join(options.jobDir, 'exit.json')
    const eventsPath = join(options.jobDir, 'events.jsonl')
    const outputPath = join(options.jobDir, 'output.log')

    const harnessesConfig = options.harnessesConfig ?? defaultUserConfig().harnesses
    const harnessKind = resolveHarnessKind(options.harness ?? 'auto', harnessesConfig)
    const adapter = getHarnessAdapter(harnessKind)
    const entryConfig: CodingHarnessEntryConfig = resolveHarnessEntryConfig(
      harnessKind,
      harnessesConfig,
    )
    const effectivePostRun: HarnessPostRunMode = options.ephemeral
      ? 'exit'
      : (options.postRun ?? entryConfig.postRun ?? 'exit')

    const prompt =
      options.prompt ?? (options.promptFile ? await readFile(options.promptFile, 'utf8') : '')

    const startedAt = new Date().toISOString()
    let conversationId: string | null = null

    const writeMeta = async (pid: number | null) => {
      const meta: HarnessRunMeta = {
        jobId: options.jobId,
        harnessKind,
        conversationId,
        pid,
        cwd: options.cwd,
        startedAt,
      }
      await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
    }

    await writeFile(eventsPath, '', 'utf8')
    await writeFile(outputPath, '', 'utf8')
    await writeMeta(null)

    const spec: HarnessCommandSpec = options.command
      ? { bin: 'bash', args: ['-lc', options.command] }
      : adapter.buildExecCommand({ prompt, config: entryConfig })

    const writeOut = options.writeOutput ?? ((chunk: string) => process.stdout.write(chunk))
    const childEnv = options.env ? { ...process.env, ...options.env } : process.env

    const exitCode = await new Promise<number>((resolveExit, reject) => {
      const child = spawn(spec.bin, [...spec.args], {
        cwd: options.cwd,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      void writeMeta(child.pid ?? null)

      let stdoutBuf = ''
      let lineChain = Promise.resolve()

      const handleLine = async (rawLine: string) => {
        await appendFile(eventsPath, `${rawLine}\n`, 'utf8')
        const parsed = adapter.parseStreamLine(rawLine)
        if (parsed) {
          if (parsed.type === 'init' && parsed.conversationId && !conversationId) {
            conversationId = parsed.conversationId
            await writeMeta(child.pid ?? null)
            if (options.flowFile) {
              await recordConversationInFlowFile(options.flowFile, harnessKind, conversationId)
            }
          }
          const formatted = adapter.formatDisplayEvent(parsed)
          if (formatted) {
            await appendFile(outputPath, formatted, 'utf8')
            writeOut(formatted)
          }
          return
        }
        const plain = `${rawLine}\n`
        await appendFile(outputPath, plain, 'utf8')
        writeOut(plain)
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8')
        let idx = stdoutBuf.indexOf('\n')
        while (idx !== -1) {
          const line = stdoutBuf.slice(0, idx)
          stdoutBuf = stdoutBuf.slice(idx + 1)
          lineChain = lineChain.then(() => handleLine(line))
          idx = stdoutBuf.indexOf('\n')
        }
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        lineChain = lineChain.then(async () => {
          await appendFile(outputPath, text, 'utf8')
          writeOut(text)
        })
      })

      child.on('error', (error) => {
        reject(error)
      })

      child.on('close', (code) => {
        if (stdoutBuf.length > 0) {
          const remaining = stdoutBuf
          stdoutBuf = ''
          lineChain = lineChain.then(() => handleLine(remaining))
        }
        void lineChain.then(() => resolveExit(code ?? 1))
      })
    })

    // 1. Blocking final sync before writing exit.json.
    let synced = false
    if (options.syncEnabled !== false) {
      try {
        if (options.runSync) {
          await options.runSync()
        } else {
          await runDefaultSyncCommand(options.syncCommand ?? 'difflab sync', options.cwd, childEnv)
        }
        synced = true
      } catch (error) {
        logger.warn('Final sync command failed after harness exit', {
          jobId: options.jobId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    // 2. Write exit.json so the daemon records completion and frees the concurrency slot immediately.
    const exitPayload: HarnessRunExit = {
      exitCode,
      harnessKind,
      conversationId,
      synced,
      completedAt: new Date().toISOString(),
    }
    await writeFile(exitPath, `${JSON.stringify(exitPayload, null, 2)}\n`, 'utf8')

    // 3. Optional interactive resume handoff (persistent tabs only; never in ephemeral/--once mode).
    let resumed = false
    let resumeCommand: HarnessCommandSpec | null = null
    if (
      !options.ephemeral &&
      effectivePostRun === 'resume-interactive' &&
      exitCode === 0 &&
      conversationId
    ) {
      resumeCommand = adapter.buildResumeCommand(conversationId, entryConfig)
      if (resumeCommand) {
        resumed = true
        if (options.spawnResume) {
          await options.spawnResume(resumeCommand, options.cwd)
        } else {
          await spawnInteractiveCommand(resumeCommand, options.cwd, childEnv)
        }
      }
    }

    return {
      exitCode,
      harnessKind,
      conversationId,
      synced,
      resumed,
      resumeCommand,
      metaPath,
      exitPath,
      eventsPath,
      outputPath,
    }
  }
}

// Helpers ---------------------------------------------------------------------
async function recordConversationInFlowFile(
  flowFile: string,
  harnessKind: ResolvedHarnessKind,
  conversationId: string,
): Promise<void> {
  try {
    const content = await readFile(flowFile, 'utf8')
    if (content.includes(conversationId)) return
    await appendFile(
      flowFile,
      `- **Harness:** \`${harnessKind}\` (conversation \`${conversationId}\`)\n`,
      'utf8',
    )
  } catch {
    // FLOW.md may not exist yet for ad-hoc commands.
  }
}

async function runDefaultSyncCommand(
  syncCommand: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await new Promise<void>((resolveSync, rejectSync) => {
    const child = spawn('bash', ['-lc', syncCommand], {
      cwd,
      env,
      stdio: 'ignore',
    })
    child.on('error', rejectSync)
    child.on('exit', (code) => {
      if (code === 0) resolveSync()
      else rejectSync(new Error(`Sync command exited with code ${code ?? 1}`))
    })
  })
}

async function spawnInteractiveCommand(
  spec: HarnessCommandSpec,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  return await new Promise<number>((resolveExit, reject) => {
    const child = spawn(spec.bin, [...spec.args], {
      cwd,
      env,
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('exit', (code) => resolveExit(code ?? 0))
  })
}
