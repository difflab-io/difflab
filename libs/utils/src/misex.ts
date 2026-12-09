// Types -----------------------------------------------------------------------
/** Options for layering a managed base `[env]` block ahead of a user `mise.toml`. */
export type MergeMiseTomlOptions = {
  readonly baseHeaderComment?: string
  readonly env: Readonly<Record<string, string>>
  readonly overlayComment?: string
  readonly overlayToml: string
}

// API -------------------------------------------------------------------------
/** Layer managed base `[env]` key-value pairs ahead of an overlay `mise.toml` snippet. */
export function mergeMiseToml(options: MergeMiseTomlOptions): string {
  const lines: string[] = []
  if (options.baseHeaderComment) {
    lines.push(`# ${options.baseHeaderComment}`)
  }
  lines.push('[env]')
  for (const [key, value] of Object.entries(options.env)) {
    lines.push(`${key} = ${JSON.stringify(value)}`)
  }
  const baseBlock = `${lines.join('\n')}\n`
  const trimmed = options.overlayToml.trim()
  if (!trimmed) return baseBlock
  const overlayHeader = options.overlayComment ? `# ${options.overlayComment}\n` : ''
  return `${baseBlock}\n${overlayHeader}${trimmed}\n`
}
