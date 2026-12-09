import { resolveUiWorkspace } from '$lib/server/workspace/index.js'
import type { LayoutServerLoad } from './$types.js'

export const load: LayoutServerLoad = async ({ params, locals }) => {
  const resolved = await resolveUiWorkspace({
    owner: params.owner,
    workspaceKey: params.workspace,
    session: locals.session,
  })
  return {
    mode: resolved.mode,
    owner: resolved.owner,
    organizationId: resolved.organizationId,
    workspace: resolved.workspace,
    accounts: resolved.accounts,
    workspaces: resolved.workspaces,
    userLabel: resolved.userLabel,
    userId: resolved.userId,
  }
}
