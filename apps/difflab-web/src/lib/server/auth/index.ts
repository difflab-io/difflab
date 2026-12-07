// API -------------------------------------------------------------------------
export { DifflabWebAuthError } from '../../../errors.js'
export {
  signCliSessionToken,
  verifyCliSessionToken,
  type CliSessionTokenInput,
  type SignedCliSessionToken,
  type VerifiedCliSessionClaims,
} from './cli-jwt.js'
export { createBetterAuth, createOidcAuthProvider, type BetterAuthInstance } from './oidc.js'
export { createAuthProvider, type AuthenticatedSession, type AuthProvider } from './provider.js'
