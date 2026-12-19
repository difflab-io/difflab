import type { HarnessHookInspectResult, HarnessHookInstallResult } from 'diffagent-agent-gateway'
import { TemplateService } from 'difflab-templates/service'
import { HarnessHookService } from '../services/harness-hooks.js'
import { runSetupReport } from '../setup/index.js'

// Types -----------------------------------------------------------------------
/** Options for `runDifflabDoctor`. */
export type DoctorCommandOptions = {
  home?: string
  env?: NodeJS.ProcessEnv
  fix?: boolean
  json?: boolean
  templateService?: TemplateService
  write: (message: string) => void
}

/** Structured diagnostic and repair report produced by `difflab doctor [--fix]`. */
export type DoctorCommandResult = {
  fix: boolean
  templatesRepaired: boolean
  repairs: HarnessHookInstallResult[]
  harnessHooks: HarnessHookInspectResult[]
}

// API -------------------------------------------------------------------------
/** Diagnose Difflab machine setup and native harness usage hooks, applying idempotent fail-open repairs on `--fix`. */
export async function runDifflabDoctor(
  options: DoctorCommandOptions,
): Promise<DoctorCommandResult> {
  const env = options.env ?? process.env
  const fix = Boolean(options.fix)
  const templateService = options.templateService ?? new TemplateService({ home: options.home })
  const hookService = HarnessHookService.withOptions({ home: options.home, env })

  let templatesRepaired = false
  let repairs: HarnessHookInstallResult[] = []

  if (fix) {
    try {
      const beforeTemplates = await templateService.inspectTemplates()
      if (beforeTemplates.missing.length > 0) {
        await templateService.listTemplates()
        templatesRepaired = true
      }
    } catch {
      // Fail-open: template repair failure must not prevent harness hook repairs or diagnostics.
    }
    repairs = await hookService.installDetected()
  }

  const harnessHooks = await hookService.inspectAll()
  const result: DoctorCommandResult = {
    fix,
    templatesRepaired,
    repairs,
    harnessHooks,
  }

  if (options.json) {
    options.write(JSON.stringify(result, null, 2))
    return result
  }

  if (fix) {
    options.write('Doctor Repairs:')
    if (templatesRepaired) {
      options.write('  [fixed] unpacked missing templates')
    }
    const detectedRepairs = repairs.filter((item) => item.detected)
    if (detectedRepairs.length === 0) {
      options.write('  [none] no supported coding harnesses detected')
    } else {
      for (const item of detectedRepairs) {
        if (item.status === 'installed') {
          options.write(`  [installed] ${item.harness} usage hook (${item.file})`)
        } else if (item.status === 'updated') {
          options.write(`  [updated] ${item.harness} usage hook (${item.file})`)
        } else if (item.status === 'existing') {
          options.write(`  [existing] ${item.harness} usage hook (${item.file})`)
        } else if (item.status === 'skipped_invalid') {
          options.write(
            `  [skipped] ${item.harness} usage hook (${item.detail ?? item.file}; left untouched)`,
          )
        }
      }
    }
    options.write('')
  }

  await runSetupReport(options.write, {
    home: options.home,
    env,
    templateService,
  })

  return result
}
