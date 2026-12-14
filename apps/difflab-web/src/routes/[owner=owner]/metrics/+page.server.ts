import { redirectMetricsIndexToSubroute } from '$lib/server/metrics/loader.js'
import type { PageServerLoad } from './$types.js'

// API -------------------------------------------------------------------------
export const load: PageServerLoad = ({ url }) => {
  redirectMetricsIndexToSubroute(url)
}
