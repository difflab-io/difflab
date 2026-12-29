// API -------------------------------------------------------------------------
export {
  bootstrapWorkstation,
  renderRunnerSystemdUnit,
  type BootstrapWorkstationOptions,
  type BootstrapWorkstationResult,
} from './bootstrap.js'
export { ensureLocalDockerWorkstation } from './docker.js'
export { DifflabSandboxError, SandboxHarnessError, SandboxMuxError } from './errors.js'
export {
  HarnessOrchestrator,
  type HarnessOrchestratorRunOptions,
  type HarnessOrchestratorRunResult,
  type HarnessRunExit,
  type HarnessRunMeta,
} from './harness/orchestrator.js'
export {
  createMuxAdapter,
  defaultMuxCommandRunner,
  defineMuxAdapter,
  herdrMuxAdapter,
  normalizeMuxSession,
  shellQuote,
  tmuxMuxAdapter,
  type MuxAdapter,
  type MuxAdapterDefinition,
  type MuxAdapterFactory,
  type MuxAdapterFactoryContext,
  type MuxAdapterOptions,
  type MuxCommandRunner,
  type MuxLaunchWindowInput,
  type MuxLaunchWindowResult,
  type MuxWindowInfo,
} from './mux/adapter.js'
export {
  buildFlowCommand,
  buildFlowPrompt,
  dispatchFlowToSandbox,
  formatFlowExecutionLine,
  isProcessAlive,
  LOCAL_HERDR_SANDBOX_SESSION,
  readPromptFromStdin,
  SandboxService,
  type DispatchFlowQueueOptions,
  type DispatchFlowQueueResult,
  type DispatchFlowToSandboxOptions,
  type DispatchFlowToSandboxResult,
  type FlowAgentKind,
  type SandboxConfigUpdateInput,
  type SandboxServiceOptions,
  type SandboxStatusSnapshot,
} from './service.js'
export {
  buildMuxAttachCommand,
  buildSandboxInstanceName,
  DIFFLAB_FLOWS_SESSION,
  MANDATORY_WORKSTATION_TOOLS,
  mergeWorkstationMiseToml,
  normalizeMuxWindow,
  sanitizeMuxSessionName,
} from './workstation.js'
