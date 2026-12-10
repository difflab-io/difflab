// Constants -------------------------------------------------------------------
const BARE_TOML_KEY_RE = /^[A-Za-z0-9_-]+$/
const TOOL_ENTRY_RE =
  /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9._:/@-]+))\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/

// Types -----------------------------------------------------------------------
/** Single `[tools]` entry in a `mise.toml` file. */
export type MiseToolEntry = {
  readonly name: string
  readonly version: string
}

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

/** Parse tool `name = "version"` entries from the `[tools]` section of a `mise.toml` string. */
export function parseMiseTools(toml: string): MiseToolEntry[] {
  const entries: MiseToolEntry[] = []
  let inTools = false
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      inTools = line === '[tools]'
      continue
    }
    if (!inTools) continue
    const match = TOOL_ENTRY_RE.exec(line)
    if (!match) continue
    const name = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    const version = (match[4] ?? match[5] ?? '').trim()
    if (name) entries.push({ name, version: version || 'latest' })
  }
  return entries
}

/** Serialize tool entries into a strict `[tools]`-only `mise.toml` block. */
export function serializeMiseTools(entries: readonly MiseToolEntry[]): string {
  const lines = ['[tools]']
  for (const entry of entries) {
    const name = entry.name.trim()
    const version = entry.version.trim() || 'latest'
    if (!name) continue
    const formattedKey = BARE_TOML_KEY_RE.test(name) ? name : JSON.stringify(name)
    lines.push(`${formattedKey} = ${JSON.stringify(version)}`)
  }
  return `${lines.join('\n')}\n`
}
