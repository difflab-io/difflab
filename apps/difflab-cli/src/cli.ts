import { join } from 'node:path'
import { Command, Option } from 'commander'
import { DifflabApiError, DifflabUpgradeRequiredError, type DifflabClient } from 'difflab-client-ts'
import {
  readRepoConfig,
  resolveDifflabPaths,
  validateWorkspaceKey,
  writeRepoConfig,
} from 'difflab-config'
import { DifflabDbError } from 'difflab-db'
import { canonicalGitUrl, discoverGitRepository, repositorySlug } from 'utils/gitx'
import type { ILogLayer } from 'utils/logx'
import {
  createCliContext,
  getWorkspaceContext,
  withWorkspaceBackend,
  type CliContext,
} from './context.js'
import { ProjectSetupError, RepoStoreError } from './errors.js'
import { buildFlowCommand, readPromptFromStdin, type FlowAgentKind } from './sandbox/index.js'
import { HarnessHookService } from './services/harness-hooks.js'
import { normalizeHarnessId, runMetricsHook, SUPPORTED_HARNESSES } from './services/metrics-hook.js'
import type { TemplateService } from './templates/service.js'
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
    .description('Inspect missing machine prerequisites, templates, and hooks')
    .action(async () => {
      const { runSetupReport } = await import('./setup/index.js')
      await runSetupReport(write, {
        home: options.home,
        templateService: options.templateService,
      })
    })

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
      'Inspect or apply local Difflab taxonomy migrations and push local workspaces to a remote org',
    )
    .option('--check', 'Report pending migrations without modifying disk')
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
    .action(async (flags: { check?: boolean; push?: boolean; map: string[] }) => {
      const { runDifflabMigrate } = await import('./commands/migrate.js')
      await runDifflabMigrate({
        home: options.home,
        cwd: options.cwd,
        check: flags.check,
        push: flags.push,
        workspaceMap: flags.map,
        client: options.client,
        clientVersion: version,
        write,
      })
    })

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
  const service = async () =>
    options.templateService ??
    new (await import('./templates/service.js')).TemplateService({ home: options.home })

  templates
    .command('list')
    .description('List available document templates')
    .action(async () => {
      const templatesService = await service()
      for (const template of await templatesService.listTemplates()) {
        write(`${template.name} — ${template.description}`)
      }
    })

  templates
    .command('scaffold <name> <path> <filename>')
    .description('Copy a template into a new document inside a directory; never overwrite')
    .option('--cwd <directory>', 'absolute base directory for the relative destination path')
    .action(async (name: string, path: string, filename: string, flags: { cwd?: string }) => {
      const templatesService = await service()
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
    .description('Bootstrap and attach to Difflab sandboxes')

  sandbox
    .command('bootstrap')
    .description('Bootstrap mandatory base tools, org mise.toml, fnox.toml, and starship prompt')
    .option('--instance-name <name>', 'Workstation instance name rendered in starship prompt')
    .option('--mise-toml <path>', 'Path to organization mise.toml file')
    .option('--fnox-toml <path>', 'Path to optional fnox.toml secret references file')
    .option('--ca-pub <path>', 'Path to OpenSSH User CA public key')
    .option('--skip-install', 'Write config files without running mise install')
    .action(
      async (flags: {
        instanceName?: string
        miseToml?: string
        fnoxToml?: string
        caPub?: string
        skipInstall?: boolean
      }) => {
        const ctx =
          options.cliContext ?? createCliContext({ home: options.home, logger: options.logger })
        const result = await ctx.sandbox.bootstrap({
          instanceName: flags.instanceName,
          miseTomlPath: flags.miseToml,
          fnoxTomlPath: flags.fnoxToml,
          caPubPath: flags.caPub,
          skipInstall: flags.skipInstall,
        })
        write(
          `Bootstrapped workstation ${result.instanceName} (${result.miseConfigPath}, ${result.starshipConfigPath})`,
        )
      },
    )

  sandbox
    .command('attach [session]')
    .description('Attach interactively to a remote sandbox mux session over SSH')
    .option('--org <slug>', 'Organization slug')
    .option('--workspace <key>', 'Workspace key')
    .option('--mux <backend>', 'Mux backend: herdr|tmux', 'herdr')
    .option('--url <url>', 'Difflab API URL (defaults to DIFFLAB_API_URL)')
    .option('--direct-ssh', 'Force direct ssh -t attach instead of local Herdr remote machine')
    .action(
      async (
        session: string | undefined,
        flags: {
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
    .description('Launch a Difflab flow locally (host or Docker) or remotely (--remote)')
    .option(
      '-p, --prompt [text]',
      'Prompt text (omit value or pass - to enter/pipe a multi-line prompt via stdin)',
    )
    .option('--remote', 'Launch the flow inside a remote sandbox over SSH', false)
    .option('--local-mode <mode>', 'Local workstation mode: host|docker', 'host')
    .option('--mux <backend>', 'Mux backend: herdr|tmux', 'herdr')
    .option('--agent <agent>', 'Coding agent CLI: auto|agy|opencode|codex|claude|cursor', 'auto')
    .option('--command <cmd>', 'Command to execute inside the flow session (overrides -p/--prompt)')
    .option('--org <slug>', 'Organization slug (required with --remote)')
    .option('--workspace <key>', 'Workspace key (required with --remote)')
    .option('--url <url>', 'Difflab API URL (defaults to DIFFLAB_API_URL)')
    .option('--docker-image <image>', 'Docker image for --local-mode docker')
    .action(
      async (
        flowName: string,
        positionalPrompt: string[],
        flags: {
          prompt?: string | boolean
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

        const agent: FlowAgentKind =
          flags.agent === 'agy' ||
          flags.agent === 'opencode' ||
          flags.agent === 'codex' ||
          flags.agent === 'claude' ||
          flags.agent === 'cursor'
            ? flags.agent
            : 'auto'

        const ctx =
          options.cliContext ??
          createCliContext({ home: options.home, org: flags.org, logger: options.logger })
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
