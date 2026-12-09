import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  bootstrapWorkstation,
  dispatchFlowToSandbox,
} from '../../apps/difflab-cli/src/services/sandbox.js'

// Setup -----------------------------------------------------------------------
const execFileAsync = promisify(execFile)
let sandboxHome = ''
let repoDir = ''

beforeAll(async () => {
  sandboxHome = await mkdtemp(join(tmpdir(), 'difflab-e2e-host-home-'))
  repoDir = await mkdtemp(join(tmpdir(), 'difflab-e2e-host-repo-'))
})

// Tests -----------------------------------------------------------------------
describe('given local host sandbox mode with a tic-tac-toe flow', () => {
  it('when bootstrapping a local workstation, then mise.toml, fnox.toml, and starship instance prompt are configured', async () => {
    // Arrange
    const orgMise = join(repoDir, 'org-mise.toml')
    const orgFnox = join(repoDir, 'org-fnox.toml')
    await writeFile(orgMise, '[tools]\nagy = "latest"\n', 'utf8')
    await writeFile(orgFnox, '[secrets]\nOPENROUTER_API_KEY = { provider = "gcp-sm" }\n', 'utf8')

    // Act
    const result = await bootstrapWorkstation({
      instanceName: 'local-host-e2e',
      home: sandboxHome,
      miseTomlPath: orgMise,
      fnoxTomlPath: orgFnox,
      skipInstall: true,
    })

    // Assert
    const miseContent = await readFile(result.miseConfigPath, 'utf8')
    const starshipContent = await readFile(result.starshipConfigPath, 'utf8')
    expect(miseContent).toContain('DIFFLAB_INSTANCE_NAME = "local-host-e2e"')
    expect(miseContent).toContain('agy = "latest"')
    expect(starshipContent).toContain('local-host-e2e')
    expect(result.fnoxConfigPath).not.toBeNull()
  })

  it('when running the tic-tac-toe flow with --mux tmux and --mux herdr, then FLOW.md records local execution metadata and tic-tac-toe passes', async () => {
    // Arrange
    const gameScript = join(repoDir, 'tictactoe.mjs')
    const createTicTacToeCmd = `cat > "${gameScript}" <<'EOF'
export function checkWinner(board) {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,b,c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  return board.every(Boolean) ? 'DRAW' : null;
}
if (checkWinner(['X','X','X',null,'O','O',null,null,null]) !== 'X') process.exit(1);
if (checkWinner(['X','O','X','X','O','O','O','X','X']) !== 'DRAW') process.exit(1);
console.log('TIC_TAC_TOE_OK');
EOF
bun "${gameScript}" > "${join(repoDir, 'result.txt')}"`

    // Act
    const tmuxRun = await dispatchFlowToSandbox({
      flowName: 'tic-tac-toe-tmux',
      command: createTicTacToeCmd,
      cwd: repoDir,
      remote: false,
      localMode: 'host',
      muxBackend: 'tmux',
      home: sandboxHome,
    })
    await waitForFile(join(repoDir, 'result.txt'))
    const tmuxOutput = (await readFile(join(repoDir, 'result.txt'), 'utf8')).trim()
    const tmuxFlowMd = await readFile(tmuxRun.flowFile, 'utf8')

    const herdrRun = await dispatchFlowToSandbox({
      flowName: 'tic-tac-toe-herdr',
      command: `bun "${gameScript}" > "${join(repoDir, 'result-herdr.txt')}"`,
      cwd: repoDir,
      remote: false,
      localMode: 'host',
      muxBackend: 'herdr',
      home: sandboxHome,
    })
    await waitForFile(join(repoDir, 'result-herdr.txt'))
    const herdrOutput = (await readFile(join(repoDir, 'result-herdr.txt'), 'utf8')).trim()
    const herdrFlowMd = await readFile(herdrRun.flowFile, 'utf8')

    // Assert
    expect(tmuxOutput).toBe('TIC_TAC_TOE_OK')
    expect(tmuxFlowMd).toContain('- **Execution:** local (host, mux `tmux`')
    expect(herdrOutput).toBe('TIC_TAC_TOE_OK')
    expect(herdrFlowMd).toContain('- **Execution:** local (host, mux `herdr`')

    // Clean up tmux test session
    await execFileAsync('tmux', ['kill-session', '-t', tmuxRun.session]).catch(() => {})
  })
})

// Cleanup ---------------------------------------------------------------------
afterAll(async () => {
  await rm(sandboxHome, { recursive: true, force: true })
  await rm(repoDir, { recursive: true, force: true })
})

// Helpers ---------------------------------------------------------------------
async function waitForFile(path: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const content = await readFile(path, 'utf8')
      if (content.trim().length > 0) return
    } catch {
      // Wait for async mux pane command to complete.
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for ${path}`)
}
