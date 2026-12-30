import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { Command, Option } from 'commander'
import { DifflabApiError, DifflabUpgradeRequiredError, type DifflabClient } from 'difflab-client-ts'
import {
  readRepoConfig,
  resolveDifflabPaths,
  validateWorkspaceKey,
  writeRepoConfig,
  type CodingHarnessKind,
  type HarnessPostRunMode,
  type RunnerEnvironment,
} from 'difflab-config'
import { DifflabDbError } from 'difflab-db'
import {
  buildFlowCommand,
  readPromptFromStdin,
  readRunnerPidState,
  type FlowAgentKind,
} from 'difflab-sandbox'
import { TemplateService } from 'difflab-templates/service'
import { canonicalGitUrl, discoverGitRepository, repositorySlug } from 'utils/gitx'
import type { ILogLayer } from 'utils/logx'
import {
  createCliContext,
  getWorkspaceContext,
  withWorkspaceBackend,
  type CliContext,
} from './context.js'
import { ProjectSetupError, RepoStoreError } from './errors.js'
import { HarnessHookService } from './services/harness-hooks.js'
import { normalizeHarnessId, runMetricsHook, SUPPORTED_HARNESSES } from './services/metrics-hook.js'
import {
  ensureRepoStore,
  ensureWorkspaceStoreMigrated,
  preflightRepoStore,
} from './workspaces/repo-store.js'

// Types -----------------------------------------------------------------------
type ProgramOptions = {
  home?: string
  cwd?: string
  templateService?: TemplateService
  client?: DifflabClient
  logger?: ILogLayer
  cliContext?: CliContext
}

class DifflabCommand extends Command {
  override createCommand(name?: string): Command {
    return new DifflabCommand(name)
  }

  override action(fn: Parameters<Command['action']>[0]): this {
    return super.action(async (...args: unknown[]) => {
      try {
        await fn.apply(this, args)
      } catch (error) {
        if (error instanceof DifflabUpgradeRequiredError) {
          const hint = error.upgradeCommand ? ` Upgrade with: ${error.upgradeCommand}` : ''
          throw new ProjectSetupError(`${error.message}.${hint}`, { cause: error })
        }
        if (error instanceof DifflabApiError) {
          throw new ProjectSetupError(error.message, { cause: error })
        }
        if (error instanceof DifflabDbError) {
          throw new ProjectSetupError(error.message, { cause: error })
        }
        throw error
      }
    })
  }
}

// API -------------------------------------------------------------------------
/** Construct the `difflab` Commander program with all CLI and MCP subcommands. */
export function createProgram(
  write: (message: string) => void = console.log,
  version = '0.1.0',
  options: ProgramOptions = {},
): Command {
  const program = new DifflabCommand()
    .name('difflab')
    .description('Difflab CLI and local MCP server')
    .version(version)
    .option('-v, --verbose', 'Enable verbose debug logging')
    .option('--log <level>', 'Log level: trace|debug|info|warning|error|fatal')

  program.action(() => program.outputHelp())

  program
    .command('login')
    .description('Authenticate with a Difflab server via browser-based OIDC login')
    .option(
      '--url <url>',
      'Difflab server URL (defaults to DIFFLAB_API_URL or https://app.difflab.io)',
    )
    .option('--no-open', 'Print the login URL without opening a browser automatically')
    .action(async (flags: { url?: string; open: boolean }) => {
      const { runDifflabLogin } = await import('./commands/auth.js')
      await runDifflabLogin({
        home: options.home,
        url: flags.url,
        open: flags.open,
        logger: options.logger,
        context:
          options.cliContext ??
          createCliContext({
            home: options.home,
            client: options.client,
            clientVersion: version,
            logger: options.logger,
          }),
        write,
      })
    })

  program
    .command('logout')
    .description('Remove stored Difflab CLI session credentials')
    .action(async () => {
      const { runDifflabLogout } = await import('./commands/auth.js')
      await runDifflabLogout({
        home: options.home,
        logger: options.logger,
        context:
          options.cliContext ??
          createCliContext({
            home: options.home,
            client: options.client,
            clientVersion: version,
            logger: options.logger,
          }),
        write,
      })
    })

  program
    .command('sync')
    .description(
      'Run non-destructive two-way sync across ~/.difflab/workspaces (auto-creating missing remote workspaces)',
    )
    .option('--org <handle>', 'Target organization handle or ID (overrides DIFFLAB_ORG)')
    .option('--workspace <key>', 'Limit sync to a single workspace key')
    .option('--repo <slug>', 'Limit sync to a single repository slug or owner/repo')
    .option('--dry-run', 'Preview uploads, downloads, and conflicts without modifying files')
    .addOption(
      new Option('--prefer <side>', 'Resolve two-sided conflicts using local or remote').choices([
        'local',
        'remote',
      ]),
    )
    .option('--json', 'Output machine-readable JSON summary')
    .action(
      async (flags: {
        org?: string
        workspace?: string
        repo?: string
        dryRun?: boolean
        prefer?: 'local' | 'remote'
        json?: boolean
      }) => {
        const { runDifflabSync } = await import('./commands/sync.js')
        await runDifflabSync({
          home: options.home,
          cwd: options.cwd,
          org: flags.org,
          workspace: flags.workspace,
          repo: flags.repo,
          dryRun: flags.dryRun,
          prefer: flags.prefer,
          json: flags.json,
          client: options.client,
          clientVersion: version,
          logger: options.logger,
          context:
            options.cliContext ??
            createCliContext({
              home: options.home,
              org: flags.org,
              client: options.client,
              clientVersion: version,
              logger: options.logger,
            }),
          write,
        })
      },
    )

  program
    .command('setup')
    .description(
      'Inspect machine readiness or install config.yaml, default flows, and hooks (--install)',
    )
    .option(
      '--install',
      'Write $DIFFLAB_HOME/config.yaml, bundled flows, and mux/agent hooks',
      false,
    )
    .option('--mux <backend>', 'Preferred multiplexer: herdr|tmux')
    .option('--agent <kind>', 'Preferred coding harness: auto|agy|claude|codex|opencode|pi|cursor')
    .option('--max-concurrency <n>', 'Local runner concurrency limit')
    .option(
      '--projects-dir <dir>',
      'Base directory for Difflab-owned repository checkouts (default ~/.difflab/checkouts)',
    )
    .option('--flows', 'Install bundled autoreview and autoaddress flows', false)
    .option('--hooks', 'Install tailored on-request-worktree and on-remote-delegation hooks', false)
    .option('--force', 'Overwrite existing customized flows and hooks', false)
    .action(
      async (flags: {
        install?: boolean
        mux?: string
        agent?: string
        maxConcurrency?: string
        projectsDir?: string
        flows?: boolean
        hooks?: boolean
        force?: boolean
      }) => {
        if (flags.install) {
          const { runSetupInstall } = await import('./setup/index.js')
          await runSetupInstall(write, {
            home: options.home,
            templateService: options.templateService,
            mux: flags.mux === 'tmux' ? 'tmux' : flags.mux === 'herdr' ? 'herdr' : undefined,
            agent: parseHarnessKind(flags.agent),
            maxConcurrency: flags.maxConcurrency
              ? Number.parseInt(flags.maxConcurrency, 10)
              : undefined,
            projectsDir: flags.projectsDir,
            flows: flags.flows,
            hooks: flags.hooks,
            force: flags.force,
          })
          return
        }
        const { runSetupReport } = await import('./setup/index.js')
        await runSetupReport(write, {
          home: options.home,
          templateService: options.templateService,
        })
      },
    )

  program
    .command('doctor')
    .description(
      'Diagnose Difflab prerequisites, templates, and native harness usage hooks; pass --fix for scoped repairs',
    )
    .option(
      '--fix',
      'Idempotently unpack missing templates and install/upgrade usage hooks for detected coding harnesses',
    )
    .option('--json', 'Output machine-readable JSON diagnostic and repair report')
    .action(async (flags: { fix?: boolean; json?: boolean }) => {
      const { runDifflabDoctor } = await import('./commands/doctor.js')
      await runDifflabDoctor({
        home: options.home,
        fix: flags.fix,
        json: flags.json,
        templateService: options.templateService,
        write,
      })
    })

  const server = program.command('server').description('Run the embedded Difflab web server')
  server
    .command('up')
    .description(
      'Start the embedded difflab-web server (no auth on 127.0.0.1 by default; honors auth/DB env vars)',
    )
    .option('--host <host>', 'Host to bind (defaults to HOST or 127.0.0.1)')
    .option('--port <port>', 'Port to bind (defaults to a free port)')
    .option('-d, --detach', 'Run the server in the background and return once healthy')
    .option('--no-open', 'Do not open the browser automatically')
    .action(async (flags: { host?: string; port?: string; detach?: boolean; open: boolean }) => {
      const { runDifflabServerUp } = await import('./commands/server.js')
      await runDifflabServerUp({
        home: options.home,
        host: flags.host,
        port: flags.port ? Number.parseInt(flags.port, 10) : undefined,
        detach: flags.detach,
        open: flags.open,
        version,
        write,
      })
    })
  server
    .command('down')
    .description('Stop the running local Difflab server')
    .action(async () => {
      const { runDifflabServerDown } = await import('./commands/server.js')
      await runDifflabServerDown({
        home: options.home,
        write,
      })
    })

  const workspace = program.command('workspace').description('Inspect Difflab workspaces')
  workspace
    .command('list')
    .description('List workspaces and associated Git repositories')
    .action(async () => {
      const workspaces = await withWorkspaceBackend(
        { home: options.home, client: options.client, clientVersion: version },
        (backend) => backend.listWorkspaces(),
      )
      if (!workspaces.length) {
        write('No workspaces yet.')
        return
      }
      for (const item of workspaces) {
        write(`${item.key}\t${item.name}`)
        for (const repo of item.gitRemotes) write(`  ${repo.remoteUrl}`)
      }
    })

  program
    .command('migrate')
    .description(
      'Inspect or apply local Difflab taxonomy migrations, optional progress-log JSONL conversion (--logs), and remote workspace push (--push)',
    )
    .option('--check', 'Report pending migrations without modifying disk')
    .option('--logs', 'Convert legacy logs.txt files to sibling UTC logs.jsonl files (opt-in)')
    .option(
      '--remove-legacy',
      'With --logs, remove legacy logs.txt files after verifying converted logs.jsonl',
    )
    .option(
      '--push',
      'Idempotently import local SQLite workspaces into the signed-in remote organization',
    )
    .option(
      '--map <local=remote>',
      'Remap a local workspace key to an existing remote workspace key during --push (repeatable)',
      (value: string, all: string[]) => [...all, value],
      [],
    )
    .action(
      async (flags: {
        check?: boolean
        logs?: boolean
        removeLegacy?: boolean
        push?: boolean
        map: string[]
      }) => {
        const { runDifflabMigrate } = await import('./commands/migrate.js')
        await runDifflabMigrate({
          home: options.home,
          cwd: options.cwd,
          check: flags.check,
          logs: flags.logs,
          removeLegacy: flags.removeLegacy,
          push: flags.push,
          workspaceMap: flags.map,
          client: options.client,
          clientVersion: version,
          write,
        })
      },
    )

  const project = program
    .command('project')
    .description('Deprecated aliases for workspace commands (removed in DIFF-333)')
  project
    .command('add [project-key]')
    .option('--name <name>', 'Workspace name when creating a workspace')
    .option(
      '--repo <origin>',
      'Git repository origin (repeatable)',
      (value: string, all: string[]) => [...all, value],
      [],
    )
    .action(async (projectKey: string | undefined, flags: { name?: string; repo: string[] }) => {
      process.stderr.write(
        'Warning: `difflab project add` is deprecated (removed in DIFF-333); create workspaces via the Difflab API or Web UI.\n',
      )
      const name = flags.name
      const repositories = flags.repo
      if (!projectKey || !name?.trim() || !repositories.length) {
        throw new ProjectSetupError(
          'project add requires a workspace key, --name, and at least one --repo; use project add <key> --name <name> --repo <origin>',
        )
      }
      const key = validateWorkspaceKey(projectKey)
      repositories.forEach(canonicalGitUrl)
      const created = await withWorkspaceBackend(
        { home: options.home, client: options.client, clientVersion: version },
        (backend) =>
          backend.createWorkspace({
            key,
            name: name.trim(),
            repositoryUrls: repositories,
          }),
      )
      write(`Created workspace ${created.name} (${created.key})`)
    })

  project
    .command('list')
    .description('Deprecated alias for `difflab workspace list` (removed in DIFF-333)')
    .action(async () => {
      process.stderr.write(
        'Warning: `difflab project list` is deprecated (removed in DIFF-333); use `difflab workspace list` instead.\n',
      )
      const workspaces = await withWorkspaceBackend(
        { home: options.home, client: options.client, clientVersion: version },
        (backend) => backend.listWorkspaces(),
      )
      if (!workspaces.length) {
        write('No workspaces yet.')
        return
      }
      for (const item of workspaces) {
        write(`${item.key}\t${item.name}`)
        for (const repo of item.gitRemotes) write(`  ${repo.remoteUrl}`)
      }
    })

  program
    .command('init <workspace>')
    .description('Associate this Git repository with an existing workspace')
    .action(async (workspaceId: string) => {
      const cwd = options.cwd ?? process.cwd()
      const git = discoverGitRepository(cwd)
      const key = validateWorkspaceKey(workspaceId)
      const config = await readRepoConfig(git.root)
      if (config && config.workspace.id !== key) {
        throw new RepoStoreError(
          `Repository already belongs to workspace ${config.workspace.id}; requested ${key}`,
        )
      }
      const paths = resolveDifflabPaths(options.home)
      await ensureWorkspaceStoreMigrated(paths)
      const origin = canonicalGitUrl(git.originUrl)
      const slug = repositorySlug(origin)
      const target = join(paths.workspaces, key, slug)
      const legacyTarget = join(paths.legacyProjects, key, slug)
      await preflightRepoStore(git.root, target, legacyTarget)

      const foundWorkspace = await withWorkspaceBackend(
        { home: options.home, client: options.client, clientVersion: version },
        async (backend) => {
          const existing = await backend.getWorkspace(key)
          if (!existing) throw new ProjectSetupError(`Workspace not found: ${key}`)
          await backend.linkRepository({
            workspaceKey: existing.key,
            remoteUrl: origin,
          })
          return existing
        },
      )

      await ensureRepoStore(git.root, target, git.excludePath, legacyTarget)
      if (!config) {
        try {
          await writeRepoConfig(
            { schemaVersion: 2, workspace: { id: foundWorkspace.key } },
            git.root,
          )
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
          const existing = await readRepoConfig(git.root)
          if (!existing || existing.workspace.id !== foundWorkspace.key) {
            throw new RepoStoreError(`Repository config conflicts at ${git.root}`)
          }
        }
      }
      const context = await getWorkspaceContext(git, key, options.home, options.client)
      write(
        `Initialized ${context.repository.origin} in workspace ${context.workspace.name} (${context.workspace.id})`,
      )
      try {
        const hookResults = await HarnessHookService.withOptions({
          home: options.home,
        }).installDetected()
        for (const hook of hookResults) {
          if (hook.status === 'installed') {
            write(`Installed ${hook.harness} usage hook: ${hook.file}`)
          } else if (hook.status === 'updated') {
            write(`Updated ${hook.harness} usage hook: ${hook.file}`)
          } else if (hook.status === 'skipped_invalid') {
            write(
              `Warning: skipped ${hook.harness} usage hook (${hook.detail ?? hook.file}); run \`difflab doctor\` for details`,
            )
          }
        }
      } catch {
        // Strictly fail-open: host hook registration must never block repository initialization.
      }
    })

  const mcp = program.command('mcp').description('Difflab MCP server commands')
  mcp
    .command('serve')
    .description('Serve Difflab tools over MCP stdio')
    .action(async () => {
      const { serveMcp } = await import('./mcp/index.js')
      await serveMcp(version)
    })
  mcp
    .command('setup')
    .description('Register the installed Difflab MCP server in selected user-level clients')
    .option(
      '--client <name>',
      'pi, cursor, codex, claude-code, or claude-desktop (repeatable)',
      (name: string, selected: string[]) => [...selected, name],
      [],
    )
    .action(async ({ client }: { client: string[] }) => {
      const { setupMcpClients } = await import('./mcp/index.js')
      await setupMcpClients(client, write)
    })

  const templates = program.command('templates').description('List and scaffold documents')
  const service = () => options.templateService ?? new TemplateService({ home: options.home })

  templates
    .command('list')
    .description('List available document templates')
    .action(async () => {
      const templatesService = service()
      for (const template of await templatesService.listTemplates()) {
        write(`${template.name} — ${template.description}`)
      }
    })

  templates
    .command('scaffold <name> <path> <filename>')
    .description('Copy a template into a new document inside a directory; never overwrite')
    .option('--cwd <directory>', 'absolute base directory for the relative destination path')
    .action(async (name: string, path: string, filename: string, flags: { cwd?: string }) => {
      const templatesService = service()
      const destination = await templatesService.scaffoldFromTemplate(
        name,
        flags.cwd ?? options.cwd ?? process.cwd(),
        path,
        filename,
      )
      write(destination)
    })

  const sandbox = program
    .command('sandbox')
    .description('Manage Difflab runner daemons, local/remote sandboxes, and harnesses')

  sandbox
    .command('up')
    .description(
      'Start the outbound Difflab sandbox runner daemon (local workstation or remote sandbox)',
    )
    .option('-d, --detach', 'Run the runner daemon in the background')
    .option('--env <mode>', 'Runner environment: auto|local|remote', 'auto')
    .option('--org <slug>', 'Organization slug')
    .option('--url <url>', 'Difflab server API URL')
    .option('--ws-url <url>', 'Explicit WebSocket runner hub URL')
    .option('--sandbox-id <id>', 'Explicit remote sandbox ID')
    .option('--mux <backend>', 'Mux backend: herdr|tmux')
    .option('--session <name>', 'Dedicated mux session name (default difflab-flows)')
    .option('--projects-dir <dir>', 'Base directory for repository checkouts')
    .option('--max-concurrency <n>', 'Maximum concurrent flow runs')
    .option('--name <label>', 'Human-readable display name for this runner')
    .option('--cwd <dir>', 'Default working directory for flow runs')
    .option('--agent <kind>', 'Default coding harness: auto|agy|claude|codex|opencode|pi|cursor')
    .option('--post-run <mode>', 'Post-run behavior: resume-interactive|exit')
    .option('--once', 'Ephemeral mode: run at most one queued job synchronously and exit', false)
    .option('--claim-timeout-ms <ms>', 'Ephemeral --once claim timeout in milliseconds')
    .option('--exit-on-job-failure', 'Exit with status 1 when a job fails')
    .option('--transport <mode>', 'Transport mode: auto|ws|http', 'auto')
    .action(
      async (flags: {
        detach?: boolean
        env: string
        org?: string
        url?: string
        wsUrl?: string
        sandboxId?: string
        mux?: string
        session?: string
        projectsDir?: string
        maxConcurrency?: string
        name?: string
        cwd?: string
        agent?: string
        postRun?: string
        once?: boolean
        claimTimeoutMs?: string
        exitOnJobFailure?: boolean
        transport?: string
      }) => {
        if (flags.detach) {
          const paths = resolveDifflabPaths(options.home)
          const args = [process.argv[1]!, 'sandbox', 'up', '--env', flags.env]
          if (flags.org) args.push('--org', flags.org)
          if (flags.url) args.push('--url', flags.url)
          if (flags.wsUrl) args.push('--ws-url', flags.wsUrl)
          if (flags.sandboxId) args.push('--sandbox-id', flags.sandboxId)
          if (flags.mux) args.push('--mux', flags.mux)
          if (flags.session) args.push('--session', flags.session)
          if (flags.projectsDir) args.push('--projects-dir', flags.projectsDir)
          if (flags.maxConcurrency) args.push('--max-concurrency', flags.maxConcurrency)
          if (flags.name) args.push('--name', flags.name)
          if (flags.cwd) args.push('--cwd', flags.cwd)
          if (flags.agent) args.push('--agent', flags.agent)
          if (flags.postRun) args.push('--post-run', flags.postRun)
          if (flags.transport) args.push('--transport', flags.transport)

          const child = spawn(process.execPath, args, {
            detached: true,
            stdio: 'ignore',
            env: {
              ...process.env,
              ...(options.home ? { DIFFLAB_HOME: paths.root } : {}),
            },
          })
          child.unref()
          // Wait briefly for runner.json registration to appear.
          const deadline = Date.now() + 5_000
          while (Date.now() < deadline) {
            const pidState = await readRunnerPidState(paths.root)
            if (pidState && pidState.pid === child.pid) break
            await new Promise((r) => setTimeout(r, 80))
          }
          write(`Started Difflab sandbox runner daemon (pid=${child.pid ?? 0})`)
          return
        }

        const ctx =
          options.cliContext ??
          createCliContext({ home: options.home, org: flags.org, logger: options.logger })
        const envMode: RunnerEnvironment =
          flags.env === 'local' || flags.env === 'remote' ? flags.env : 'auto'
        const result = await ctx.sandbox.up({
          apiUrl: flags.url,
          wsUrl: flags.wsUrl,
          orgSlug: flags.org,
          environment: envMode,
          sandboxId: flags.sandboxId,
          muxBackend: flags.mux === 'tmux' ? 'tmux' : flags.mux === 'herdr' ? 'herdr' : undefined,
          muxSession: flags.session,
          projectsDir: flags.projectsDir,
          maxConcurrency: flags.maxConcurrency
            ? Number.parseInt(flags.maxConcurrency, 10)
            : undefined,
          displayName: flags.name,
          cwd: flags.cwd ?? options.cwd,
          harness: parseHarnessKind(flags.agent),
          postRun:
            flags.postRun === 'exit' || flags.postRun === 'resume-interactive'
              ? (flags.postRun as HarnessPostRunMode)
              : undefined,
          once: flags.once,
          claimTimeoutMs: flags.claimTimeoutMs
            ? Number.parseInt(flags.claimTimeoutMs, 10)
            : undefined,
          exitOnJobFailure: flags.exitOnJobFailure,
          transport:
            flags.transport === 'ws' || flags.transport === 'http' ? flags.transport : 'auto',
        })
        write(
          `Sandbox runner exited (reason=${result.reason}, processed=${result.jobsProcessed}, failed=${result.jobsFailed}, transport=${result.transport})`,
        )
        if (result.exitCode !== 0) {
          process.exitCode = result.exitCode
        }
      },
    )

  sandbox
    .command('down')
    .description('Stop the detached background Difflab sandbox runner daemon')
    .option('--clean', 'Also close finished ok:/fail: tabs in difflab-flows')
    .action(async (flags: { clean?: boolean }) => {
      const ctx =
        options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
      const res = await ctx.sandbox.down({ clean: flags.clean })
      if (!res.stopped) {
        write('No running Difflab sandbox runner found.')
        return
      }
      write(`Stopped Difflab sandbox runner (pid=${res.pid}).`)
      if (res.closedWindows.length > 0) {
        write(`Closed finished tabs: ${res.closedWindows.join(', ')}`)
      }
    })

  sandbox
    .command('status')
    .description('Show local sandbox runner daemon status, active jobs, and attach command')
    .option('--json', 'Output machine-readable JSON')
    .action(async (flags: { json?: boolean }) => {
      const ctx =
        options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
      const snapshot = await ctx.sandbox.status()
      if (flags.json) {
        write(JSON.stringify(snapshot, null, 2))
        return
      }
      write(`Runner: ${snapshot.running ? `online (pid=${snapshot.pidState?.pid})` : 'offline'}`)
      write(
        `Session: ${snapshot.pidState?.muxBackend ?? snapshot.userConfig.runner.mux}:${snapshot.pidState?.muxSession ?? snapshot.userConfig.runner.session}`,
      )
      write(`Attach: ${snapshot.attachCommand}`)
      write(`Active jobs: ${snapshot.runtimeState?.activeJobs.length ?? 0}`)
    })

  sandbox
    .command('logs <jobId>')
    .description('Display formatted output logs for a local daemon job')
    .option('-f, --follow', 'Follow log output until interrupted')
    .action(async (jobId: string, flags: { follow?: boolean }) => {
      const ctx =
        options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
      if (flags.follow) {
        const paths = resolveDifflabPaths(options.home)
        const logPath = join(paths.root, 'runners', 'jobs', jobId, 'output.log')
        await new Promise<void>((resolveTail) => {
          const child = spawn('tail', ['-n', '+1', '-f', logPath], { stdio: 'inherit' })
          child.on('exit', () => resolveTail())
          child.on('error', () => resolveTail())
        })
        return
      }
      const content = await ctx.sandbox.readJobLogs(jobId)
      write(content)
    })

  sandbox
    .command('clean')
    .description('Close finished ok:/fail: tabs in difflab-flows')
    .option('--worktrees', 'Also remove Git worktrees for finished tabs')
    .action(async (flags: { worktrees?: boolean }) => {
      const ctx =
        options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
      const res = await ctx.sandbox.clean({ removeWorktrees: flags.worktrees })
      write(
        res.closedWindows.length > 0
          ? `Cleaned ${res.closedWindows.length} finished tabs: ${res.closedWindows.join(', ')}`
          : 'No finished tabs to clean.',
      )
    })

  sandbox
    .command('config')
    .description('Read or update local runner and coding harness preferences in config.yaml')
    .option('--max-concurrency <n>', 'Maximum concurrent flow runs')
    .option('--mux <backend>', 'Mux backend: herdr|tmux')
    .option('--projects-dir <dir>', 'Base directory for repository checkouts')
    .option('--agent <kind>', 'Default coding harness: auto|agy|claude|codex|opencode|pi|cursor')
    .option('--post-run <mode>', 'Post-run mode: resume-interactive|exit')
    .option('--session <name>', 'Dedicated mux session name')
    .option('--show', 'Print current configuration as JSON')
    .action(
      async (flags: {
        maxConcurrency?: string
        mux?: string
        projectsDir?: string
        agent?: string
        postRun?: string
        session?: string
        show?: boolean
      }) => {
        const ctx =
          options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
        const hasMutations = Boolean(
          flags.maxConcurrency ||
          flags.mux ||
          flags.projectsDir ||
          flags.agent ||
          flags.postRun ||
          flags.session,
        )
        if (!hasMutations || flags.show) {
          const snapshot = await ctx.sandbox.status()
          write(JSON.stringify(snapshot.userConfig, null, 2))
          return
        }
        const updated = await ctx.sandbox.updateConfig({
          maxConcurrency: flags.maxConcurrency
            ? Number.parseInt(flags.maxConcurrency, 10)
            : undefined,
          mux: flags.mux === 'tmux' ? 'tmux' : flags.mux === 'herdr' ? 'herdr' : undefined,
          projectsDir: flags.projectsDir,
          agent: parseHarnessKind(flags.agent),
          postRun:
            flags.postRun === 'exit' || flags.postRun === 'resume-interactive'
              ? (flags.postRun as HarnessPostRunMode)
              : undefined,
          session: flags.session,
        })
        write(`Updated ${updated.path}`)
      },
    )

  sandbox
    .command('run-harness')
    .description('Execute a coding harness turn with stream-JSON logging and sync orchestration')
    .requiredOption('--harness <kind>', 'Harness: auto|agy|claude|codex|opencode|pi|cursor')
    .requiredOption('--prompt-file <path>', 'Path to prompt text file')
    .requiredOption(
      '--job-dir <dir>',
      'Job artifact directory for events.jsonl, output.log, meta.json, exit.json',
    )
    .option('--job-id <id>', 'Dispatch job ID')
    .option('--post-run <mode>', 'Post-run mode: resume-interactive|exit')
    .option('--ephemeral', 'Force clean exit without interactive resume', false)
    .action(
      async (flags: {
        harness: string
        promptFile: string
        jobDir: string
        jobId?: string
        postRun?: string
        ephemeral?: boolean
      }) => {
        const ctx =
          options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
        const res = await ctx.sandbox.runHarness({
          jobId: flags.jobId,
          harness: parseHarnessKind(flags.harness) ?? 'auto',
          promptFile: flags.promptFile,
          jobDir: flags.jobDir,
          cwd: options.cwd ?? process.cwd(),
          postRun:
            flags.postRun === 'exit' || flags.postRun === 'resume-interactive'
              ? (flags.postRun as HarnessPostRunMode)
              : undefined,
          ephemeral: flags.ephemeral,
        })
        if (res.exitCode !== 0) {
          process.exitCode = res.exitCode
        }
      },
    )

  sandbox
    .command('bootstrap')
    .description('Bootstrap mandatory base tools, org mise.toml, fnox.toml, and starship prompt')
    .option('--instance-name <name>', 'Workstation instance name rendered in starship prompt')
    .option('--mise-toml <path>', 'Path to organization mise.toml file')
    .option('--fnox-toml <path>', 'Path to optional fnox.toml secret references file')
    .option('--ca-pub <path>', 'Path to OpenSSH User CA public key')
    .option('--skip-install', 'Write config files without running mise install')
    .option('--runner-service', 'Write systemd user unit for difflab sandbox up --env remote')
    .action(
      async (flags: {
        instanceName?: string
        miseToml?: string
        fnoxToml?: string
        caPub?: string
        skipInstall?: boolean
        runnerService?: boolean
      }) => {
        const ctx =
          options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
        const result = await ctx.sandbox.bootstrap({
          instanceName: flags.instanceName,
          miseTomlPath: flags.miseToml,
          fnoxTomlPath: flags.fnoxToml,
          caPubPath: flags.caPub,
          skipInstall: flags.skipInstall,
          runnerService: flags.runnerService,
        })
        write(
          `Bootstrapped workstation ${result.instanceName} (${result.miseConfigPath}, ${result.starshipConfigPath})`,
        )
      },
    )

  sandbox
    .command('attach [session]')
    .description(
      'Attach interactively to local difflab-flows (--local) or a remote sandbox mux session',
    )
    .option('--local', 'Attach to the local difflab-flows mux session instead of remote SSH')
    .option('--org <slug>', 'Organization slug')
    .option('--workspace <key>', 'Workspace key')
    .option('--mux <backend>', 'Mux backend: herdr|tmux', 'herdr')
    .option('--url <url>', 'Difflab API URL (defaults to DIFFLAB_API_URL)')
    .option('--direct-ssh', 'Force direct ssh -t attach instead of local Herdr remote machine')
    .action(
      async (
        session: string | undefined,
        flags: {
          local?: boolean
          org?: string
          workspace?: string
          mux: string
          url?: string
          directSsh?: boolean
        },
      ) => {
        const ctx =
          options.cliContext ??
          createCliContext({ home: options.home, org: flags.org, logger: options.logger })
        if (flags.local || (!flags.workspace && !flags.org)) {
          const attached = await ctx.sandbox.attachLocal({
            jobOrWindow: session,
            muxBackend: flags.mux === 'tmux' ? 'tmux' : 'herdr',
          })
          write(`Attached locally via ${attached.command}`)
          return
        }
        const { handle } = await ctx.sandbox.attach({
          apiUrl: flags.url,
          orgSlug: flags.org,
          workspaceKey: flags.workspace ?? '',
          muxBackend: flags.mux === 'tmux' ? 'tmux' : 'herdr',
          flowRunId: session,
          directSsh: flags.directSsh,
        })
        write(`Attached to ${handle.instanceName} (${handle.mux.backend}:${handle.mux.session}).`)
      },
    )

  const flow = program.command('flow').description('Run local or remote Difflab flows')

  flow
    .command('go <flow> [prompt...]')
    .description(
      'Launch a Difflab flow locally, remotely (--remote), or via the control-plane queue (--dispatch)',
    )
    .option(
      '-p, --prompt [text]',
      'Prompt text (omit value or pass - to enter/pipe a multi-line prompt via stdin)',
    )
    .option(
      '--dispatch',
      'Queue the flow through POST /api/sandboxes/dispatch for local-first routing',
      false,
    )
    .option('--target <target>', 'Dispatch execution target: auto|local|remote', 'auto')
    .option('--branch <name>', 'Target Git branch for a dispatched flow (e.g. feature/diff-123)')
    .option('--parent-flow-run-id <id>', 'Link a dispatched child flow to its parent flow run ID')
    .option('--remote', 'Launch the flow inside a remote sandbox over SSH', false)
    .option('--local-mode <mode>', 'Local workstation mode: host|docker', 'host')
    .option('--mux <backend>', 'Mux backend: herdr|tmux', 'herdr')
    .option('--agent <agent>', 'Coding agent CLI: auto|agy|opencode|codex|claude|pi|cursor', 'auto')
    .option('--command <cmd>', 'Command to execute inside the flow session (overrides -p/--prompt)')
    .option('--org <slug>', 'Organization slug')
    .option('--workspace <key>', 'Workspace key')
    .option('--url <url>', 'Difflab API URL (defaults to DIFFLAB_API_URL)')
    .option('--docker-image <image>', 'Docker image for --local-mode docker')
    .action(
      async (
        flowName: string,
        positionalPrompt: string[],
        flags: {
          prompt?: string | boolean
          dispatch?: boolean
          target: string
          branch?: string
          parentFlowRunId?: string
          remote: boolean
          localMode: string
          mux: string
          agent: string
          command?: string
          org?: string
          workspace?: string
          url?: string
          dockerImage?: string
        },
      ) => {
        let resolvedPrompt: string | undefined
        if (flags.prompt === true || flags.prompt === '-') {
          resolvedPrompt = await readPromptFromStdin()
        } else if (typeof flags.prompt === 'string' && flags.prompt.trim()) {
          resolvedPrompt = flags.prompt
        } else if (positionalPrompt.length > 0) {
          resolvedPrompt = positionalPrompt.join(' ')
        }

        const agent: FlowAgentKind = parseHarnessKind(flags.agent) ?? 'auto'
        const ctx =
          options.cliContext ??
          createCliContext({ home: options.home, org: flags.org, logger: options.logger })

        if (flags.dispatch) {
          let workspaceKey = flags.workspace?.trim()
          if (!workspaceKey) {
            try {
              const git = discoverGitRepository(options.cwd ?? process.cwd())
              const repoCfg = await readRepoConfig(git.root)
              workspaceKey = repoCfg?.workspace.id
            } catch {
              // Workspace must be supplied explicitly outside a Difflab repo.
            }
          }
          if (!workspaceKey) {
            throw new ProjectSetupError(
              '`difflab flow go --dispatch` requires --workspace <key> or a difflab.yaml in cwd',
            )
          }
          const executionTarget =
            flags.target === 'local' || flags.target === 'remote' ? flags.target : 'auto'
          const queued = await ctx.sandbox.dispatchToQueue({
            flowName,
            workspaceKey,
            prompt: resolvedPrompt,
            command: flags.command,
            branchName: flags.branch,
            executionTarget,
            parentFlowRunId: flags.parentFlowRunId,
            muxBackend: flags.mux === 'tmux' ? 'tmux' : 'herdr',
            orgSlug: flags.org,
            apiUrl: flags.url,
          })
          write(
            `Dispatched flow ${flowName} (job=${queued.job.id}, target=${queued.routing.target}, reason=${queued.routing.reason})`,
          )
          return
        }

        const result = await ctx.sandbox.dispatchFlow({
          flowName,
          command: flags.command ?? buildFlowCommand(flowName, resolvedPrompt, agent),
          cwd: options.cwd ?? process.cwd(),
          remote: flags.remote,
          localMode: flags.localMode === 'docker' ? 'docker' : 'host',
          muxBackend: flags.mux === 'tmux' ? 'tmux' : 'herdr',
          dockerImage: flags.dockerImage,
          apiUrl: flags.url,
          orgSlug: flags.org,
          workspaceKey: flags.workspace,
        })
        write(`Launched flow ${flowName} (${result.session}) -> ${result.flowFile}`)
      },
    )

  const metrics = program.command('metrics').description('Flow metrics and harness usage hooks')

  metrics
    .command('hook')
    .description(
      'Attach host-level harness token and USD spend metadata to the active local flow run',
    )
    .requiredOption('--harness <name>', 'Harness name: agy|claude-code|codex|cursor|opencode|pi')
    .option(
      '--flow-run-id <uuid>',
      'Explicit flow run UUID to enrich (defaults to most recent local run)',
    )
    .action(async (flags: { harness: string; flowRunId?: string }) => {
      const harness = normalizeHarnessId(flags.harness)
      if (!harness) {
        throw new ProjectSetupError(
          `Unsupported harness: ${flags.harness}. Expected one of: ${SUPPORTED_HARNESSES.join(', ')}`,
        )
      }
      await runMetricsHook({
        harness,
        flowRunId: flags.flowRunId ?? process.env.DIFFLAB_FLOW_RUN_ID,
        jobDir: process.env.DIFFLAB_JOB_DIR,
        home: options.home,
      })
    })

  return program
}

// Helpers ---------------------------------------------------------------------
function parseHarnessKind(raw?: string): CodingHarnessKind | undefined {
  if (!raw) return undefined
  if (
    raw === 'auto' ||
    raw === 'agy' ||
    raw === 'claude' ||
    raw === 'codex' ||
    raw === 'opencode' ||
    raw === 'pi' ||
    raw === 'cursor'
  ) {
    return raw
  }
  return undefined
}
