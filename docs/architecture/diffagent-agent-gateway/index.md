# Diffagent Agent Gateway: software architecture

## Overview

`libs/diffagent-agent-gateway` is an unpublished local workspace library that isolates coding-agent harness integrations (`agy`, `claude-code`, `codex`, `cursor`, `opencode`, `pi`) from Difflab-specific runtime and persistence code. Today it owns harness identification, fast host detection, declarative CLI/stream/resume harness adapters (`defineCodingHarnessAdapter`), native hook/shim installation and inspection, normalized session/log capture, and harness-agnostic token/cost payload and JSONL transcript extraction. It is designed to grow to own agent-specific delegation (for deterministic E2E testing) and AG-UI chat adapters, and to be extracted cleanly into the `diffagent` repository without carrying Difflab database, config, or CLI dependencies. Publishing this package to npm, managing Difflab SQLite/PostgreSQL storage, and pricing-catalog lookups are out of scope.

## Requirement

### Functional

- Provide declarative `defineCodingHarnessAdapter` CLI invocation, stream-JSON parsing, display formatting, and interactive resume adapters for all six supported harnesses (`agy`, `claude`, `codex`, `cursor`, `opencode`, `pi`).
- Detect installed coding harnesses (`agy`, `claude-code`, `codex`, `cursor`, `opencode`, `pi`) on a host using config paths and `PATH` executable checks without launching interactive binaries.
- Inspect and idempotently install or upgrade native hook entries and zero-dependency local ESM shims for any caller-supplied `HarnessHookTarget` (`binary`, `args`, `id`, `shimFilename`, `shimMarkerPrefix`), preserving unrelated user settings and existing hooks.
- Extract normalized session metadata, turn/tool log entries (`HarnessSessionData`, `HarnessSessionLogEntry`), and per-model token counts and optional explicit USD costs (`ModelUsageData`, `HarnessUsageData`) from inline hook JSON payloads and harness-native JSONL transcripts (`agy`, `claude-code`, `codex`, `cursor`, `opencode`, `pi`).
- Provide clean extension seams for future harness-specific delegation runners and AG-UI chat transports so consumers (`difflab-cli`, `diffagent`, and E2E suites) depend on one shared contract.

### Non-Functional

- Remain strictly unpublished (`"private": true`, internal no-op `publish` / `publish:rc` tasks) and free of Difflab-specific package dependencies (`difflab-db`, `difflab-config`, `difflab-client-ts`) so extraction into `diffagent` requires zero import rewrites.
- Fail open on malformed JSON, non-object roots, symlinked config/shim files, unreadable transcripts, or missing binaries without corrupting user configuration files or blocking a developer's coding harness.
- Perform all config and shim writes atomically (`temp` file with `wx` + `rename`) and complete host detection in milliseconds without spawning heavy CLI processes.

## Design

### Components and Responsibilities

```mermaid
flowchart TD
  subgraph Consumers["Host Consumers"]
    CLI["apps/difflab-cli (init, doctor, setup, metrics hook)"]
    FutureDiffagent["Future diffagent repo & AG-UI chat"]
  end

  subgraph Gateway["libs/diffagent-agent-gateway (private local module)"]
    Harness["src/harness.ts (SUPPORTED_HARNESSES, normalizeHarnessId, detectHarnessPresence)"]
    Hooks["src/hooks/ (HarnessHookManager + 6 per-harness adapters)"]
    Session["src/session/ (extractHarnessSession, parseHarnessSessionPayload)"]
    Usage["src/usage/ (extractRawHarnessUsage, parseRawHarnessUsagePayload)"]
    FutureDel["Future: src/delegation/ (harness runners for E2E)"]
    FutureAgui["Future: src/agui/ (AG-UI chat adapters)"]
  end

  subgraph Host["Developer / Sandbox Host"]
    JsonCfg["Native JSON hooks (~/.gemini, ~/.claude, ~/.codex, ~/.cursor)"]
    Shims["Local ESM shims (~/.config/opencode/plugins, ~/.pi/agent/extensions)"]
    Transcripts["Harness JSONL transcripts & stdin hook payloads"]
  end

  CLI -->|"HarnessHookTarget (difflab)"| Hooks
  CLI -->|"HarnessUsageData -> difflab-db pricing & SQLite"| Usage
  FutureDiffagent -.-> Hooks
  FutureDiffagent -.-> Session
  FutureDiffagent -.-> FutureDel
  FutureDiffagent -.-> FutureAgui
  Hooks --> Harness
  Hooks --> JsonCfg
  Hooks --> Shims
  Session --> Usage
  Session --> Transcripts
  Usage --> Harness
  Usage --> Transcripts
```

- `src/harness.ts` owns canonical harness slugs (`SUPPORTED_HARNESSES`), alias normalization (`claude` -> `claude-code`), and fast `HOME` + `PATH` detection (`statOrNull` + `access(X_OK)` so symlinked directories are ignored).
- `src/hooks/adapter.ts` defines `HarnessHookTarget`, `HarnessHookAdapter`, `HarnessHookContext`, safe JSON reading (`readHookJsonConfig`), atomic file writing (`writeAtomicJsonFile`, `writeAtomicTextFile`), and shared JSON/shim inspect and install helpers.
- `src/hooks/{agy,claude-code,codex,cursor,opencode,pi}.ts` implement one native adapter per coding harness (`~/.gemini/config/hooks.json`, `~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.cursor/hooks.json`, `~/.config/opencode/plugins/<shim>`, `~/.pi/agent/extensions/<shim>`).
- `src/hooks/manager.ts` exposes `HarnessHookManager` (`withOptions`, `inspectAll`, `installDetected`, `buildDescriptor`) as the fail-open orchestrator over the adapter registry.
- `src/session/parser.ts` extracts normalized session metadata (`sessionId`, `hookEvent`, `cwd`, `workspacePaths`, timestamps, turn and tool-call counts), bounded `HarnessSessionLogEntry[]` logs, and attached `HarnessUsageData` from hook payloads and JSONL transcripts.
- `src/usage/parser.ts` extracts per-model `ModelUsageData` and `HarnessUsageData` from inline hook JSON and harness-specific JSONL transcripts (Claude Code assistant frames deduplicated by message ID, Codex `turn_context`/`token_count` with cached-input subtraction, Agy `usageMetadata`, Cursor, OpenCode, and Pi).
- `src/index.ts`, `src/hooks/index.ts`, `src/session/index.ts`, and `src/usage/index.ts` contain pure re-exports only.

### Data and Control Flow

```mermaid
sequenceDiagram
  participant Consumer as "Caller (e.g. difflab-cli)"
  participant Mgr as "HarnessHookManager"
  participant Adapter as "Per-Harness Adapter"
  participant Disk as "Native Harness Config / Shim"
  participant Parser as "extractRawHarnessUsage"

  Consumer->>Mgr: installDetected() with HarnessHookTarget
  Mgr->>Adapter: detect(context)
  alt Not detected
    Adapter-->>Mgr: status: not_detected (zero disk writes)
  else Detected
    Adapter->>Disk: lstat + read & validate JSON/shim
    alt Malformed, symlinked, or custom non-managed file
      Adapter-->>Mgr: status: skipped_invalid (untouched)
    else Missing or outdated
      Adapter->>Disk: atomic temp wx + rename
      Adapter-->>Mgr: status: installed | updated
    else Current
      Adapter-->>Mgr: status: existing
    end
  end

  Disk-->>Consumer: Harness fires hook / shim with stdin JSON
  Consumer->>Parser: extractHarnessSession / extractRawHarnessUsage
  Parser-->>Consumer: HarnessSessionData / HarnessUsageData (or null fail-open)
  Consumer->>Consumer: Apply domain pricing catalog & persist
```

### Interfaces and Contracts

#### Package Exports (`libs/diffagent-agent-gateway/package.json`)

| Subpath | Contents |
| :-- | :-- |
| `diffagent-agent-gateway` | Full re-export of harness registry, CLI/stream/resume adapters, hooks manager/adapters, session/log capture, and usage parsers. |
| `diffagent-agent-gateway/adapters` | `defineCodingHarnessAdapter`, `getHarnessAdapter`, `resolveHarnessEntryConfig`, `resolveHarnessKind`, `DEFAULT_HARNESS_ENTRIES`, and the six per-harness CLI adapters. |
| `diffagent-agent-gateway/hooks` | `HarnessHookTarget`, `HarnessHookAdapter`, `HarnessHookManager`, per-harness adapters, and shim builders. |
| `diffagent-agent-gateway/session` | `extractHarnessSession`, `parseHarnessSessionPayload`, `HarnessSessionData`, `HarnessSessionLogEntry`. |
| `diffagent-agent-gateway/usage` | `extractRawHarnessUsage`, `parseRawHarnessUsagePayload`, `ModelUsageData`, `HarnessUsageData`. |

#### Core Types

```ts
export type HarnessId = 'agy' | 'claude-code' | 'codex' | 'cursor' | 'opencode' | 'pi'

export type HarnessHookTarget = {
  readonly id: string
  readonly binary: string
  readonly binaryEnvVar?: string
  readonly args: readonly string[]
  readonly shimFilename: string
  readonly shimMarkerPrefix: string
  readonly shimVersion?: string
}

export interface HarnessHookAdapter {
  readonly id: HarnessId
  readonly kind: 'shell_hook' | 'local_shim'
  configPath(context: HarnessHookContext): string
  detect(context: HarnessHookContext): Promise<boolean>
  inspect(context: HarnessHookContext): Promise<HarnessHookInspectResult>
  install(context: HarnessHookContext): Promise<HarnessHookInstallResult>
}

export type ModelUsageData = {
  harness: HarnessId | null
  rawModel: string
  tokensInput: number
  tokensOutput: number
  tokensCached: number
  costUsdMicros: number | null
  calls: number
}

export type HarnessSessionLogEntry = {
  timestamp: string | null
  role: 'user' | 'assistant' | 'tool' | 'system'
  model: string | null
  text: string | null
  toolName: string | null
}

export type HarnessSessionData = {
  harness: HarnessId
  sessionId: string | null
  hookEvent: string | null
  cwd: string | null
  workspacePaths: string[]
  transcriptPath: string | null
  startedAt: string | null
  endedAt: string | null
  humanTurns: number
  assistantTurns: number
  toolCalls: number
  entries: HarnessSessionLogEntry[]
  usage: HarnessUsageData | null
}
```

## Implementation

### Dependency Boundary and Future Extraction to `diffagent`

`libs/diffagent-agent-gateway` depends only on `utils` and Node.js built-ins. Consumers such as `apps/difflab-cli` supply their own `HarnessHookTarget` (`DIFFLAB_HOOK_TARGET`) and keep Difflab-specific model-name normalization, `model_pricing_catalog` lookups, and `local.sqlite` writes inside `apps/difflab-cli`. Because `apps/difflab-cli` declares `diffagent-agent-gateway` under `devDependencies` and bundles workspace code into `dist/index.js`, `libs/diffagent-agent-gateway` stays private (`"private": true`) and unpublished while remaining liftable straight into the `diffagent` repository.

### Planned Extension Seams (Delegation and AG-UI)

Future work can add `src/delegation/` (uniform per-harness CLI invocation and replayable session adapters so delegation flows can be tested end-to-end deterministically) and `src/agui/` (AG-UI protocol streaming chat adapters) beside `src/hooks/` and `src/usage/`, reusing the same `HarnessId` registry and host detection primitives in `src/harness.ts`.

## References

- Package entry point: [../../../libs/diffagent-agent-gateway/src/index.ts](../../../libs/diffagent-agent-gateway/src/index.ts)
- CLI consumer architecture: [../difflab-cli/index.md](../difflab-cli/index.md)
- Flow metrics architecture: [../metrics.md](../metrics.md)
- System architecture overview: [../index.md](../index.md)
