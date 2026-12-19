import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DIFFLAB_FLOWS_SESSION,
  HerdrMuxAdapter,
  TmuxMuxAdapter,
  type MuxCommandRunner,
} from './adapter.js'

// Setup -----------------------------------------------------------------------
type RecordedCall = { file: string; args: readonly string[] }

// Tests -----------------------------------------------------------------------
describe('given HerdrMuxAdapter and TmuxMuxAdapter', () => {
  describe('when launching a repository flow inside difflab-flows', () => {
    it('then Herdr ensures the parent project workspace for repoRoot in difflab-flows and runs nested worktree create with --no-focus', async () => {
      // Arrange
      const calls: RecordedCall[] = []
      const runCommand: MuxCommandRunner = async (file, args) => {
        calls.push({ file, args })
        if (args.includes('workspace') && args.includes('list')) {
          return { stdout: JSON.stringify({ result: { workspaces: [] } }), stderr: '' }
        }
        if (args.includes('workspace') && args.includes('create')) {
          return {
            stdout: JSON.stringify({
              result: { workspace_id: 'ws-parent-1', cwd: '/Users/dev/Projects/difflab' },
            }),
            stderr: '',
          }
        }
        if (args.includes('worktree') && args.includes('create')) {
          return {
            stdout: JSON.stringify({
              result: {
                workspace_id: 'ws-wt-42',
                pane_id: 'p-42',
                cwd: '/Users/dev/.herdr/worktrees/difflab/autoreview-pr42',
              },
            }),
            stderr: '',
          }
        }
        return { stdout: '{}', stderr: '' }
      }
      const herdr = new HerdrMuxAdapter({ runCommand, fallbackToShell: false })

      // Act
      const launched = await herdr.launchWindow({
        session: DIFFLAB_FLOWS_SESSION,
        windowName: 'autoreview-pr42',
        command: 'echo review',
        cwd: '/Users/dev/Projects/difflab',
        repoRoot: '/Users/dev/Projects/difflab',
        repoName: 'difflab',
        branchName: 'difflab/autoreview-pr42',
        baseRef: 'main',
      })

      // Assert
      expect(launched.session).toBe('difflab-flows')
      expect(launched.targetId).toBe('ws-wt-42')
      expect(launched.worktreeCwd).toBe('/Users/dev/.herdr/worktrees/difflab/autoreview-pr42')
      expect(launched.attachCommand).toBe('herdr session attach difflab-flows')
      expect(
        calls.some(
          (c) =>
            c.file === 'herdr' &&
            c.args.join(' ') ===
              '--session difflab-flows workspace create --label difflab --cwd /Users/dev/Projects/difflab --no-focus',
        ),
      ).toBe(true)
      expect(
        calls.some(
          (c) =>
            c.file === 'herdr' &&
            c.args.join(' ') ===
              '--session difflab-flows worktree create --workspace ws-parent-1 --branch difflab/autoreview-pr42 --base main --label autoreview-pr42 --no-focus --trust-repository',
        ),
      ).toBe(true)
      expect(
        calls.some(
          (c) =>
            c.file === 'herdr' &&
            c.args.join(' ') === '--session difflab-flows pane run p-42 echo review',
        ),
      ).toBe(true)
    })

    it('then Tmux creates a Git worktree under runner.worktreesDir and launches a detached <repo>/<label> window with remain-on-exit on', async () => {
      // Arrange
      const tempWorktrees = await mkdtemp(join(tmpdir(), 'difflab-tmux-wt-'))
      try {
        const calls: RecordedCall[] = []
        const runCommand: MuxCommandRunner = async (file, args) => {
          calls.push({ file, args })
          if (file === 'tmux' && args[0] === 'has-session') {
            throw new Error('no session')
          }
          if (file === 'tmux' && args[0] === 'new-window') {
            return { stdout: '@7\n', stderr: '' }
          }
          return { stdout: '', stderr: '' }
        }
        const tmux = new TmuxMuxAdapter({
          runCommand,
          worktreesDir: tempWorktrees,
          fallbackToShell: false,
        })

        // Act
        const launched = await tmux.launchWindow({
          session: DIFFLAB_FLOWS_SESSION,
          windowName: 'autoreview-pr42',
          command: 'echo review',
          cwd: '/Users/dev/Projects/difflab',
          repoRoot: '/Users/dev/Projects/difflab',
          repoName: 'difflab',
          branchName: 'difflab/autoreview-pr42',
          baseRef: 'main',
        })

        // Assert
        expect(launched.session).toBe('difflab-flows')
        expect(launched.windowName).toBe('difflab/autoreview-pr42')
        expect(launched.targetId).toBe('@7')
        expect(launched.worktreeCwd).toBe(join(tempWorktrees, 'difflab', 'autoreview-pr42'))
        expect(launched.attachCommand).toBe('tmux new-session -A -s difflab-flows')
        expect(
          calls.some(
            (c) =>
              c.file === 'git' &&
              c.args.join(' ') ===
                `-C /Users/dev/Projects/difflab worktree add -B difflab/autoreview-pr42 ${join(tempWorktrees, 'difflab', 'autoreview-pr42')} main`,
          ),
        ).toBe(true)
        expect(
          calls.some(
            (c) =>
              c.file === 'tmux' &&
              c.args.includes('new-window') &&
              c.args.includes('-d') &&
              c.args.includes('difflab/autoreview-pr42'),
          ),
        ).toBe(true)
        expect(
          calls.some(
            (c) => c.file === 'tmux' && c.args.join(' ') === 'set-option -t @7 remain-on-exit on',
          ),
        ).toBe(true)
      } finally {
        await rm(tempWorktrees, { recursive: true, force: true })
      }
    })
  })

  describe('when generating attach commands', () => {
    it('then Herdr builds herdr session attach difflab-flows', () => {
      const herdr = new HerdrMuxAdapter()
      expect(herdr.attachCommand(DIFFLAB_FLOWS_SESSION)).toBe('herdr session attach difflab-flows')
    })

    it('then Tmux builds tmux new-session -A -s difflab-flows', () => {
      const tmux = new TmuxMuxAdapter()
      expect(tmux.attachCommand(DIFFLAB_FLOWS_SESSION)).toBe('tmux new-session -A -s difflab-flows')
    })
  })

  describe('when renaming or closing a finished run', () => {
    it('then Herdr uses workspace rename/close and Tmux uses rename-window/kill-window without deleting Git worktrees', async () => {
      // Arrange
      const calls: RecordedCall[] = []
      const runCommand: MuxCommandRunner = async (file, args) => {
        calls.push({ file, args })
        return { stdout: '', stderr: '' }
      }
      const herdr = new HerdrMuxAdapter({ runCommand })
      const tmux = new TmuxMuxAdapter({ runCommand })

      // Act
      await herdr.renameWindow(DIFFLAB_FLOWS_SESSION, 'ws-wt-42', 'ok:autoreview-pr42')
      await herdr.closeWindow(DIFFLAB_FLOWS_SESSION, 'ws-wt-42')
      await tmux.renameWindow(DIFFLAB_FLOWS_SESSION, '@7', 'ok:difflab/autoreview-pr42')
      await tmux.closeWindow(DIFFLAB_FLOWS_SESSION, '@7')

      // Assert
      expect(calls).toEqual([
        {
          file: 'herdr',
          args: [
            '--session',
            'difflab-flows',
            'workspace',
            'rename',
            'ws-wt-42',
            'ok:autoreview-pr42',
          ],
        },
        { file: 'herdr', args: ['--session', 'difflab-flows', 'workspace', 'close', 'ws-wt-42'] },
        { file: 'tmux', args: ['rename-window', '-t', '@7', 'ok:difflab/autoreview-pr42'] },
        { file: 'tmux', args: ['kill-window', '-t', '@7'] },
      ])
      expect(calls.some((c) => c.args.includes('worktree') && c.args.includes('remove'))).toBe(
        false,
      )
    })

    it('then Herdr uses tab rename and tab close when targetId is a Herdr tab inside a reused branch workspace', async () => {
      // Arrange
      const calls: RecordedCall[] = []
      const runCommand: MuxCommandRunner = async (file, args) => {
        calls.push({ file, args })
        return { stdout: '', stderr: '' }
      }
      const herdr = new HerdrMuxAdapter({ runCommand })

      // Act
      await herdr.renameWindow(DIFFLAB_FLOWS_SESSION, 'wD:t2', 'ok:autoreview-ef4b')
      await herdr.closeWindow(DIFFLAB_FLOWS_SESSION, 'wD:t2')

      // Assert
      expect(calls).toEqual([
        {
          file: 'herdr',
          args: ['--session', 'difflab-flows', 'tab', 'rename', 'wD:t2', 'ok:autoreview-ef4b'],
        },
        { file: 'herdr', args: ['--session', 'difflab-flows', 'tab', 'close', 'wD:t2'] },
      ])
    })
  })

  describe('when targeting a branch that already has a worktree or existing Git ref', () => {
    it('then Herdr opens a new tab inside the existing branch workspace instead of duplicating the worktree', async () => {
      // Arrange
      const calls: RecordedCall[] = []
      const existingWorktree = '/Users/dev/.herdr/worktrees/difflab/feature-diff-123'
      const runCommand: MuxCommandRunner = async (file, args) => {
        calls.push({ file, args })
        if (file === 'git' && args.includes('worktree') && args.includes('list')) {
          return {
            stdout: [
              'worktree /Users/dev/Projects/difflab',
              'branch refs/heads/main',
              '',
              `worktree ${existingWorktree}`,
              'branch refs/heads/feature/diff-123',
              '',
            ].join('\n'),
            stderr: '',
          }
        }
        if (file === 'herdr' && args.includes('workspace') && args.includes('list')) {
          return {
            stdout: JSON.stringify({
              result: {
                workspaces: [
                  {
                    workspace_id: 'w1',
                    label: 'difflab',
                    worktree: { checkout_path: '/Users/dev/Projects/difflab' },
                  },
                  {
                    workspace_id: 'wD',
                    label: 'autospec-1111',
                    worktree: { checkout_path: existingWorktree },
                  },
                ],
              },
            }),
            stderr: '',
          }
        }
        if (file === 'herdr' && args.includes('tab') && args.includes('create')) {
          return {
            stdout: JSON.stringify({
              result: { tab_id: 'wD:t2', pane_id: 'wD:p2', cwd: existingWorktree },
            }),
            stderr: '',
          }
        }
        return { stdout: '{}', stderr: '' }
      }
      const herdr = new HerdrMuxAdapter({ runCommand, fallbackToShell: false })

      // Act
      const launched = await herdr.launchWindow({
        session: DIFFLAB_FLOWS_SESSION,
        windowName: 'autoreview-2222',
        command: 'echo review',
        cwd: '/Users/dev/Projects/difflab',
        repoRoot: '/Users/dev/Projects/difflab',
        repoName: 'difflab',
        branchName: 'feature/diff-123',
      })

      // Assert
      expect(launched.targetId).toBe('wD:t2')
      expect(launched.worktreeCwd).toBe(existingWorktree)
      expect(calls.some((c) => c.args.includes('worktree') && c.args.includes('create'))).toBe(
        false,
      )
      expect(
        calls.some(
          (c) =>
            c.file === 'herdr' &&
            c.args.join(' ') ===
              `--session difflab-flows tab create --workspace wD --cwd ${existingWorktree} --label autoreview-2222 --no-focus`,
        ),
      ).toBe(true)
      expect(
        calls.some(
          (c) =>
            c.file === 'herdr' &&
            c.args.join(' ') === '--session difflab-flows pane run wD:p2 echo review',
        ),
      ).toBe(true)
    })

    it('then Herdr checks out origin/<branch> when the branch exists only on origin', async () => {
      // Arrange
      const calls: RecordedCall[] = []
      const runCommand: MuxCommandRunner = async (file, args) => {
        calls.push({ file, args })
        if (file === 'git' && args.includes('show-ref')) {
          if (args.includes('refs/remotes/origin/feature/diff-456')) {
            return { stdout: 'deadbeef refs/remotes/origin/feature/diff-456\n', stderr: '' }
          }
          throw new Error('not found')
        }
        if (file === 'herdr' && args.includes('workspace') && args.includes('list')) {
          return {
            stdout: JSON.stringify({
              result: {
                workspaces: [
                  { workspace_id: 'w1', label: 'difflab', cwd: '/Users/dev/Projects/difflab' },
                ],
              },
            }),
            stderr: '',
          }
        }
        if (file === 'herdr' && args.includes('worktree') && args.includes('create')) {
          return {
            stdout: JSON.stringify({
              result: {
                workspace_id: 'ws-456',
                pane_id: 'p-456',
                cwd: '/Users/dev/.herdr/worktrees/difflab/feature-diff-456',
              },
            }),
            stderr: '',
          }
        }
        return { stdout: '{}', stderr: '' }
      }
      const herdr = new HerdrMuxAdapter({ runCommand, fallbackToShell: false })

      // Act
      await herdr.launchWindow({
        session: DIFFLAB_FLOWS_SESSION,
        windowName: 'autoreview-456',
        command: 'echo review',
        cwd: '/Users/dev/Projects/difflab',
        repoRoot: '/Users/dev/Projects/difflab',
        repoName: 'difflab',
        branchName: 'feature/diff-456',
      })

      // Assert
      expect(
        calls.some(
          (c) =>
            c.file === 'herdr' &&
            c.args.join(' ') ===
              '--session difflab-flows worktree create --workspace w1 --branch feature/diff-456 --base origin/feature/diff-456 --label autoreview-456 --no-focus --trust-repository',
        ),
      ).toBe(true)
    })

    it('then Tmux checks out an existing local branch without -B and reuses an already checked-out worktree', async () => {
      // Arrange
      const tempWorktrees = await mkdtemp(join(tmpdir(), 'difflab-tmux-existing-'))
      try {
        const calls: RecordedCall[] = []
        const runCommand: MuxCommandRunner = async (file, args) => {
          calls.push({ file, args })
          if (file === 'git' && args.includes('show-ref')) {
            if (args.includes('refs/heads/feature/diff-789')) {
              return { stdout: 'cafebabe refs/heads/feature/diff-789\n', stderr: '' }
            }
            throw new Error('not found')
          }
          if (file === 'tmux' && args[0] === 'new-window') {
            return { stdout: '@9\n', stderr: '' }
          }
          return { stdout: '', stderr: '' }
        }
        const tmux = new TmuxMuxAdapter({
          runCommand,
          worktreesDir: tempWorktrees,
          fallbackToShell: false,
        })

        // Act
        await tmux.launchWindow({
          session: DIFFLAB_FLOWS_SESSION,
          windowName: 'autoreview-789',
          command: 'echo review',
          cwd: '/Users/dev/Projects/difflab',
          repoRoot: '/Users/dev/Projects/difflab',
          repoName: 'difflab',
          branchName: 'feature/diff-789',
        })

        // Assert
        expect(
          calls.some(
            (c) =>
              c.file === 'git' &&
              c.args.join(' ') ===
                `-C /Users/dev/Projects/difflab worktree add ${join(tempWorktrees, 'difflab', 'autoreview-789')} feature/diff-789`,
          ),
        ).toBe(true)
        expect(calls.some((c) => c.file === 'git' && c.args.includes('-B'))).toBe(false)
      } finally {
        await rm(tempWorktrees, { recursive: true, force: true })
      }
    })
  })
})
