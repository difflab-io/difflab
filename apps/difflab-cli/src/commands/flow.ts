import type { MuxBackend } from 'difflab-db'
import { dispatchFlowToSandbox } from '../services/sandbox.js'

// API -------------------------------------------------------------------------

/**
 * Builds the default `agy -p ...` command for a flow launch, safely single-quoting
 * any multi-line prompt text for POSIX shells.
 */
export function buildFlowCommand(flowName: string, prompt?: string): string {
  const trimmed = prompt?.trim()
  const header = `/difflab-flow go ${flowName}`
  const fullPrompt = trimmed ? `${header}\n\n${trimmed}` : header
  return `agy -p '${fullPrompt.replace(/'/g, "'\\''")}'`
}

/**
 * Reads a multi-line prompt from stdin (interactive TTY or piped/heredoc).
 */
export async function readPromptFromStdin(
  stdin: NodeJS.ReadableStream = process.stdin,
  stderr: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  if ('isTTY' in stdin && (stdin as NodeJS.ReadStream).isTTY) {
    stderr.write('Enter prompt (press Ctrl-D when done):\n')
  }
  const chunks: Buffer[] = []
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

/** Thin CLI handler for `difflab flow go <flow> [prompt...] [-p [text]] [--remote] [--local-mode host|docker] [--mux herdr|tmux]`. */
export async function runFlowGo(options: {
  flowName: string
  command?: string
  prompt?: string | boolean
  positionalPrompt?: string[]
  cwd: string
  remote: boolean
  localMode: 'host' | 'docker'
  muxBackend: MuxBackend
  dockerImage?: string
  home?: string
  apiUrl?: string
  token?: string
  orgSlug?: string
  workspaceKey?: string
  write: (message: string) => void
}): Promise<void> {
  let resolvedPrompt: string | undefined
  if (options.prompt === true || options.prompt === '-') {
    resolvedPrompt = await readPromptFromStdin()
  } else if (typeof options.prompt === 'string' && options.prompt.trim()) {
    resolvedPrompt = options.prompt
  } else if (options.positionalPrompt && options.positionalPrompt.length > 0) {
    resolvedPrompt = options.positionalPrompt.join(' ')
  }

  const command = options.command ?? buildFlowCommand(options.flowName, resolvedPrompt)

  const result = await dispatchFlowToSandbox({
    flowName: options.flowName,
    command,
    cwd: options.cwd,
    remote: options.remote,
    localMode: options.localMode,
    muxBackend: options.muxBackend,
    dockerImage: options.dockerImage,
    home: options.home,
    remoteConfig:
      options.remote && options.apiUrl && options.token && options.orgSlug && options.workspaceKey
        ? {
            apiUrl: options.apiUrl,
            token: options.token,
            orgSlug: options.orgSlug,
            workspaceKey: options.workspaceKey,
          }
        : undefined,
  })
  options.write(`Launched flow ${options.flowName} (${result.session}) -> ${result.flowFile}`)
}
