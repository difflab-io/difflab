// Bun bundles these text imports; TypeScript uses the text module declarations.

import specDrivenPlan from '../../templates/spec-driven-plan.md' with { type: 'text' }

import softwareArchitectureDesign from '../../templates/software-architecture-design.md' with { type: 'text' }

import moduleArchitecture from '../../templates/module-architecture.md' with { type: 'text' }

import apiReference from '../../templates/api-reference.md' with { type: 'text' }

import architectureDecisionRecord from '../../templates/architecture-decision-record.md' with { type: 'text' }

import productRequirementsDocument from '../../templates/product-requirements-document.md' with { type: 'text' }

import agents from '../../templates/agents.md' with { type: 'text' }

import codeReview from '../../templates/code-review.md' with { type: 'text' }

import codeReviewRubric from '../../templates/code-review-rubric.yaml' with { type: 'text' }

import planningIntent from '../../templates/planning-intent.md' with { type: 'text' }

import uiComponentArchitecture from '../../templates/ui-component-architecture.md' with { type: 'text' }

import pullRequestDescription from '../../templates/pull-request-description.md' with { type: 'text' }

import flowDefinition from '../../templates/flow-definition.md' with { type: 'text' }

import flowInstance from '../../templates/flow-instance.md' with { type: 'text' }

import explorationSummary from '../../templates/exploration-summary.md' with { type: 'text' }

import explorationResearch from '../../templates/exploration-research.md' with { type: 'text' }

import explorationProposal from '../../templates/exploration-proposal.md' with { type: 'text' }

import pocReadme from '../../templates/poc-readme.md' with { type: 'text' }

import hookDefinition from '../../templates/hook-definition.md' with { type: 'text' }

import taskTemplate from '../../templates/task.md' with { type: 'text' }

import blameReport from '../../templates/blame-report.md' with { type: 'text' }

import rootCause from '../../templates/root-cause.md' with { type: 'text' }

import importedFlow from '../../templates/imported-flow.md' with { type: 'text' }

import importedArtifact from '../../templates/imported-artifact.md' with { type: 'text' }

import planFeature from '../../templates/examples/plan-feature.md' with { type: 'text' }

import planMigration from '../../templates/examples/plan-migration.md' with { type: 'text' }

import designService from '../../templates/examples/design-service.md' with { type: 'text' }

import exampleModuleArchitecture from '../../templates/examples/module-architecture.md' with { type: 'text' }

import exampleApiReference from '../../templates/examples/api-reference.md' with { type: 'text' }

import adrStorage from '../../templates/examples/adr-storage.md' with { type: 'text' }

import prdOnboarding from '../../templates/examples/prd-onboarding.md' with { type: 'text' }

import reviewChange from '../../templates/examples/review-change.md' with { type: 'text' }

import intentRequest from '../../templates/examples/intent-request.md' with { type: 'text' }

import componentDialog from '../../templates/examples/component-dialog.md' with { type: 'text' }

import componentNavigation from '../../templates/examples/component-navigation.md' with { type: 'text' }

import pullRequestFeature from '../../templates/examples/pull-request-feature.md' with { type: 'text' }

// Constants -------------------------------------------------------------------

const contents: Record<string, string> = {
  'spec-driven-plan.md': specDrivenPlan,
  'software-architecture-design.md': softwareArchitectureDesign,
  'module-architecture.md': moduleArchitecture,
  'api-reference.md': apiReference,
  'architecture-decision-record.md': architectureDecisionRecord,
  'product-requirements-document.md': productRequirementsDocument,
  'agents.md': agents,
  'code-review.md': codeReview,
  'code-review-rubric.yaml': codeReviewRubric,
  'planning-intent.md': planningIntent,
  'ui-component-architecture.md': uiComponentArchitecture,
  'pull-request-description.md': pullRequestDescription,
  'flow-definition.md': flowDefinition,
  'flow-instance.md': flowInstance,
  'exploration-summary.md': explorationSummary,
  'exploration-research.md': explorationResearch,
  'exploration-proposal.md': explorationProposal,
  'poc-readme.md': pocReadme,
  'hook-definition.md': hookDefinition,
  'task.md': taskTemplate,
  'blame-report.md': blameReport,
  'root-cause.md': rootCause,
  'imported-flow.md': importedFlow,
  'imported-artifact.md': importedArtifact,
  'examples/plan-feature.md': planFeature,
  'examples/plan-migration.md': planMigration,
  'examples/design-service.md': designService,
  'examples/module-architecture.md': exampleModuleArchitecture,
  'examples/api-reference.md': exampleApiReference,
  'examples/adr-storage.md': adrStorage,
  'examples/prd-onboarding.md': prdOnboarding,
  'examples/review-change.md': reviewChange,
  'examples/intent-request.md': intentRequest,
  'examples/component-dialog.md': componentDialog,
  'examples/component-navigation.md': componentNavigation,
  'examples/pull-request-feature.md': pullRequestFeature,
}

// Types -----------------------------------------------------------------------

export type TemplateInfo = {
  name: string
  description: string
  asset?: string
}

export type TemplateSource = {
  catalog: readonly TemplateInfo[]
  assets: readonly string[]
  read(asset: string): Promise<string>
}

// API -------------------------------------------------------------------------

export const catalog: TemplateInfo[] = [
  { name: 'spec-driven-plan', description: 'Spec-driven implementation plan' },
  { name: 'software-architecture-design', description: 'Software architecture design' },
  {
    name: 'module-architecture',
    description: 'Module architecture with usage, clients, dependencies, and code contracts',
  },
  {
    name: 'api-reference',
    description: 'API reference with typed signatures, examples, and errors',
  },
  { name: 'architecture-decision-record', description: 'Architecture decision record' },
  { name: 'product-requirements-document', description: 'Product requirements document' },
  { name: 'agents', description: 'Concise repository rules for AGENTS.md' },
  { name: 'code-review', description: 'Thorough code review' },
  {
    name: 'code-review-rubric',
    description: 'YAML code review criteria and per-file results',
    asset: 'code-review-rubric.yaml',
  },
  { name: 'planning-intent', description: 'Planning intent for a user to fill in' },
  { name: 'ui-component-architecture', description: 'UI component design and implementation' },
  { name: 'pull-request-description', description: 'Draft pull request description' },
  { name: 'flow-definition', description: 'Reusable global Agent Skill flow definition' },
  { name: 'flow-instance', description: 'Frozen repository-local flow run' },
  { name: 'exploration-summary', description: 'Source-grounded technical exploration summary' },
  { name: 'exploration-research', description: 'Technical exploration research notes' },
  { name: 'exploration-proposal', description: 'Optional technical exploration approach' },
  { name: 'poc-readme', description: 'Disposable proof-of-concept branch README' },
  { name: 'hook-definition', description: 'Reusable global Agent Skill hook definition' },
  { name: 'task', description: 'Terse task or bug ticket with objective, context, and references' },
  { name: 'blame-report', description: 'Root-cause regression blame trace for BLAME.md' },
  {
    name: 'root-cause',
    description:
      'Bug reproduction, root-cause isolation, and minimal fix boundary for ROOTCAUSE.md',
  },
  {
    name: 'imported-flow',
    description: 'Normalized FLOW.md run imported from an external workflow system',
  },
  {
    name: 'imported-artifact',
    description: 'Imported PLAN.md, REVIEW.md, BLAME.md, or ROOTCAUSE.md with provenance metadata',
  },
]

export const embeddedSource: TemplateSource = {
  catalog,
  assets: Object.keys(contents),
  async read(asset) {
    const content = contents[asset]
    if (content === undefined) throw new Error(`Missing embedded template asset: ${asset}`)
    return content
  },
}
