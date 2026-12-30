import type { ApiMode, AuthProviderKind } from 'difflab-config'
import type { AuthenticatedSession } from '$lib/server/auth/index.js'
import type { WebRuntime } from '$lib/server/runtime.js'

declare global {
  var __difflabWebRuntime: WebRuntime | null | undefined
  var __difflabWebShuttingDown: boolean | undefined

  namespace App {
    interface Locals {
      mode: ApiMode
      authProvider: AuthProviderKind
      session: AuthenticatedSession | null
    }
  }
}

export {}
