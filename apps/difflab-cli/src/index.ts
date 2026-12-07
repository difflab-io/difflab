#!/usr/bin/env bun

import { configureAppLogger, resolveLogLevel, type DifflabLogLevel } from 'utils/logx'
import { createProgram } from './cli.js'

// Constants -------------------------------------------------------------------
const version = process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0'

// API -------------------------------------------------------------------------
try {
  configureAppLogger({ level: resolveCliLogLevel(process.argv) })
  await createProgram(console.log, version).parseAsync(process.argv)
} catch (error) {
  if (!(error instanceof Error)) throw error
  console.error(error.message)
  process.exitCode = 1
}

// Helpers ---------------------------------------------------------------------
function resolveCliLogLevel(argv: readonly string[]): DifflabLogLevel {
  if (argv.includes('-v') || argv.includes('--verbose')) return 'debug'
  const idx = argv.indexOf('--log')
  const flag = idx !== -1 ? argv[idx + 1] : undefined
  if (flag) return resolveLogLevel({ DIFFLAB_LOG: flag })
  return resolveLogLevel(process.env)
}
