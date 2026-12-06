// Types -----------------------------------------------------------------------
/** Props for the public Difflab landing page rendered at `/`. */
export type LandingPageProps = {
  readonly authProvider: 'local' | 'token' | 'oidc'
  readonly errorMessage?: string | null
  readonly onSignIn?: () => void
}
