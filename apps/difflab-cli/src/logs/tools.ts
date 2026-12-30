import { z } from 'zod'
import { absolutePath } from 'utils/zodx'
import { defineTool } from '../tools.js'
import { appendProgressLog } from './store.js'

// Constants -------------------------------------------------------------------
const progressLogLevelSchema = z.enum(['info', 'warn', 'error'])

const progressLogRecordSchema = z.object({
  ts: z.string(),
  msg: z.string(),
  level: progressLogLevelSchema.optional(),
  event: z.string().optional(),
  phase: z.string().optional(),
})

const logOutput = z.object({
  result: z.object({
    path: z.string(),
    entry: z.string(),
    record: progressLogRecordSchema,
  }),
})

// API -------------------------------------------------------------------------
export const logTools = [
  defineTool(
    'log_append',
    {
      description:
        'Append one structured UTC ISO-8601 JSONL progress record (ts, msg, optional level/event/phase) to an existing physical artifact directory. Resolves the progress log file internally; creates it if absent and never overwrites prior entries.',
      inputSchema: z.strictObject({
        path: absolutePath.describe(
          'Absolute physical path to an existing artifact directory (legacy trailing /logs.txt or /logs.jsonl paths are normalized automatically)',
        ),
        message: z.string().min(1).describe('Single-line progress message'),
        level: progressLogLevelSchema
          .optional()
          .describe('Optional severity level: info, warn, or error'),
        event: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe('Optional machine-readable event identifier (for example step.started)'),
        phase: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe('Optional phase or step label (for example phase-1)'),
      }),
      outputSchema: logOutput,
      annotations: { openWorldHint: false },
    },
    async ({ path, message, level, event, phase }) =>
      appendProgressLog(path, message, { level, event, phase }),
    { toStructuredContent: (result) => ({ result }) },
  ),
]
