#!/usr/bin/env bun

import { configureAppLogger, parseLogFormat, parseLogLevel, type LogLevel } from 'utils/logx'
import { createProgram } from './cli.js'

// Constants -------------------------------------------------------------------
const version = process.env.PREMISE_PACKAGE_VERSION ?? '0.1.0'

// API -------------------------------------------------------------------------
try {
  configureAppLogger({
    category: ['difflab'],
    level: resolveCliLogLevel(process.argv, process.env),
    format: parseLogFormat(process.env.DIFFLAB_LOG_FORMAT, 'text'),
  })
  await createProgram(console.log, version).parseAsync(process.argv)
} catch (error) {
  if (!(error instanceof Error)) throw error
  console.error(error.message)
  process.exitCode = 1
}

// Helpers ---------------------------------------------------------------------
function resolveCliLogLevel(argv: readonly string[], env: NodeJS.ProcessEnv): LogLevel {
  if (argv.includes('-v') || argv.includes('--verbose')) return 'debug'
  const idx = argv.indexOf('--log')
  const flag = idx !== -1 ? argv[idx + 1] : undefined
  return parseLogLevel(flag ?? env.DIFFLAB_LOG, 'warning')
}
