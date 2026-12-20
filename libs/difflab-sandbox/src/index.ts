// API -------------------------------------------------------------------------
export {
  bootstrapWorkstation,
  renderRunnerSystemdUnit,
  type BootstrapWorkstationOptions,
  type BootstrapWorkstationResult,
} from './bootstrap.js'
export {
  cleanFinishedRunnerWindows,
  isProcessAlive,
  readRunnerPidState,
  readRunnerRuntimeState,
  resolveJobBranchName,
  SandboxRunnerDaemon,
  stopDetachedRunner,
  writeRunnerPidState,
  type DaemonDispatchJob,
  type RunnerPidState,
  type RunnerRegistrationInfo,
  type RunnerRuntimeState,
  type SandboxRunnerDaemonOptions,
  type SandboxRunnerDaemonResult,
} from './daemon.js'
export { ensureLocalDockerWorkstation } from './docker.js'
export {
  DifflabSandboxError,
  SandboxDaemonError,
  SandboxHarnessError,
  SandboxMuxError,
  SandboxProviderUnavailableError,
} from './errors.js'
export {
  agyHarnessAdapter,
  buildFlowPrompt,
  claudeHarnessAdapter,
  codexHarnessAdapter,
  cursorHarnessAdapter,
  DEFAULT_HARNESS_ENTRIES,
  defineCodingHarnessAdapter,
  getHarnessAdapter,
  HARNESS_AUTO_ORDER,
  openCodeHarnessAdapter,
  piHarnessAdapter,
  resolveHarnessEntryConfig,
  resolveHarnessKind,
  type CodingHarnessAdapter,
  type CodingHarnessAdapterDefinition,
  type CodingHarnessEntryConfig,
  type CodingHarnessesConfig,
  type CodingHarnessKind,
  type HarnessCommandSpec,
  type HarnessExecInput,
  type HarnessPostRunMode,
  type HarnessStreamEvent,
  type ResolvedHarnessKind,
} from './harness/adapter.js'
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
  defineSandboxProvider,
  providerAcquireInputSchema,
  providerAcquireResultSchema,
  providerReleaseInputSchema,
  SANDBOX_PROVIDER_SIGNATURE_HEADER,
  signSandboxProviderPayload,
  verifySandboxProviderSignature,
  type ProviderAcquireInput,
  type ProviderAcquireResult,
  type SandboxProvider,
  type SandboxProviderDefinition,
  type SandboxProviderFactory,
} from './provider/contract.js'
export {
  createSandboxProviderHandler,
  type CreateSandboxProviderHandlerOptions,
} from './provider/http-server.js'
export { scriptSandboxProvider, type ScriptSandboxProviderOptions } from './provider/script.js'
export { sshPoolSandboxProvider, type SshPoolSandboxProviderOptions } from './provider/ssh-pool.js'
export { webhookSandboxProvider, type WebhookSandboxProviderOptions } from './provider/webhook.js'
export {
  buildFlowCommand,
  dispatchFlowToSandbox,
  formatFlowExecutionLine,
  LOCAL_HERDR_SANDBOX_SESSION,
  readPromptFromStdin,
  SandboxService,
  type DispatchFlowQueueOptions,
  type DispatchFlowQueueResult,
  type DispatchFlowToSandboxOptions,
  type DispatchFlowToSandboxResult,
  type FlowAgentKind,
  type SandboxConfigUpdateInput,
  type SandboxServiceAcquireOptions,
  type SandboxServiceAttachOptions,
  type SandboxServiceOptions,
  type SandboxStatusSnapshot,
} from './service.js'
export {
  acquireRemoteSandbox,
  attachToRemoteSandbox,
  buildZeroTofuSshArgs,
  withTempSshDir,
  type AcquireRemoteSandboxOptions,
  type RemoteSandboxHandle,
} from './ssh.js'
export {
  buildMuxAttachCommand,
  buildSandboxInstanceName,
  DIFFLAB_FLOWS_SESSION,
  MANDATORY_WORKSTATION_TOOLS,
  mergeWorkstationMiseToml,
  normalizeMuxWindow,
  sanitizeMuxSessionName,
} from './workstation.js'
