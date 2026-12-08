import { appendFile, readFile } from 'node:fs/promises'

// API -------------------------------------------------------------------------
/** Adds an entry to a Git excludes file once, preserving its newline style. */
export async function addPathToGitExcludes(path: string, entry: string): Promise<void> {
  let existing = ''
  try {
    existing = await readFile(path, 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  if (existing.split(/\r?\n/).includes(entry)) return
  const newline = existing.includes('\r\n') ? '\r\n' : '\n'
  const separator = existing && !existing.endsWith('\n') && !existing.endsWith('\r') ? newline : ''
  await appendFile(path, `${separator}${entry}${newline}`, { mode: 0o600 })
}
