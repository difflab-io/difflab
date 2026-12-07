import type { ParamMatcher } from '@sveltejs/kit'
import { isReservedHandle } from 'difflab-db/handles'

// Constants -------------------------------------------------------------------
const HANDLE_REGEX = /^[a-z0-9][a-z0-9-]{1,47}$/i

// API -------------------------------------------------------------------------
/** Reject reserved platform, taxonomy, VCS, and wiki handles before matching `[owner=owner]` routes. */
export const match: ParamMatcher = (param) => {
  const normalized = param.trim().toLowerCase()
  return HANDLE_REGEX.test(normalized) && (normalized === 'local' || !isReservedHandle(normalized))
}
