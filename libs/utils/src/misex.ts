// Constants -------------------------------------------------------------------
const BARE_TOML_KEY_RE = /^[A-Za-z0-9_-]+$/
const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/
const TOOL_VERSION_RE = /^[A-Za-z0-9._+*^~@:/-]{1,64}$/
const TOOL_ENTRY_RE =
  /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9._:/@-]+))\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/

// Types -----------------------------------------------------------------------
/** Single `[tools]` entry in a `mise.toml` file. */
export type MiseToolEntry = {
  readonly name: string
  readonly version: string
}

/** Validation outcome for `[tools]`-only `mise.toml` input. */
export type MiseToolsValidationResult =
  | { readonly valid: true; readonly tools: MiseToolEntry[] }
  | { readonly valid: false; readonly error: string }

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

/** Validate structured tool rows before serializing to `mise.toml`. */
export function validateMiseTools(entries: readonly MiseToolEntry[]): MiseToolsValidationResult {
  const seen = new Set<string>()
  const normalized: MiseToolEntry[] = []

  for (let i = 0; i < entries.length; i++) {
    const rawName = entries[i]?.name.trim() ?? ''
    const rawVersion = entries[i]?.version.trim() ?? ''
    if (!rawName && (!rawVersion || rawVersion === 'latest')) continue
    if (!rawName) {
      return { valid: false, error: `Line ${i + 2}: tool name is required.` }
    }
    if (!TOOL_NAME_RE.test(rawName)) {
      return { valid: false, error: `Line ${i + 2}: invalid tool name "${rawName}".` }
    }
    const key = rawName.toLowerCase()
    if (seen.has(key)) {
      return { valid: false, error: `Line ${i + 2}: duplicate tool "${rawName}".` }
    }
    const version = rawVersion || 'latest'
    if (!TOOL_VERSION_RE.test(version)) {
      return {
        valid: false,
        error: `Line ${i + 2}: invalid version "${version}" for "${rawName}".`,
      }
    }
    seen.add(key)
    normalized.push({ name: rawName, version })
  }

  return { valid: true, tools: normalized }
}

/** Validate that a `mise.toml` string contains only valid `[tools]` `name = "version"` entries. */
export function validateMiseToolsToml(toml: string): MiseToolsValidationResult {
  const entries: MiseToolEntry[] = []
  const seen = new Set<string>()
  let inTools = false

  const rawLines = toml.split(/\r?\n/)
  for (let i = 0; i < rawLines.length; i++) {
    const lineNum = i + 1
    const line = rawLines[i]?.trim() ?? ''
    if (!line || line.startsWith('#')) continue

    if (line.startsWith('[')) {
      if (line === '[tools]') {
        inTools = true
        continue
      }
      return {
        valid: false,
        error: `Line ${lineNum}: only the [tools] section is allowed (found ${line}).`,
      }
    }

    if (!inTools) {
      return {
        valid: false,
        error: `Line ${lineNum}: tool entries must appear under [tools].`,
      }
    }

    const match = TOOL_ENTRY_RE.exec(line)
    if (!match) {
      return {
        valid: false,
        error: `Line ${lineNum}: expected tool = "version" syntax.`,
      }
    }

    const name = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    const version = (match[4] ?? match[5] ?? '').trim()
    if (!TOOL_NAME_RE.test(name)) {
      return { valid: false, error: `Line ${lineNum}: invalid tool name "${name}".` }
    }
    if (!version || !TOOL_VERSION_RE.test(version)) {
      return { valid: false, error: `Line ${lineNum}: invalid version "${version}" for "${name}".` }
    }
    const key = name.toLowerCase()
    if (seen.has(key)) {
      return { valid: false, error: `Line ${lineNum}: duplicate tool "${name}".` }
    }
    seen.add(key)
    entries.push({ name, version })
  }

  return { valid: true, tools: entries }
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
