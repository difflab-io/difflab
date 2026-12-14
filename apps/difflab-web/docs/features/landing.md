# Landing

## Overview

`LandingPage` renders Difflab's public entry page at `/` for unauthenticated visitors in hosted or self-hosted cloud deployments, introducing Difflab's workflow/review/metrics capabilities and routing users into authentication.

## Design

### Layout

```text
+-----------------------------------------------------------------------+
| Header: DifflabLogo + Brand                              [Sign in]    |
+-----------------------------------------------------------------------+
| Hero Section: Value proposition + primary CTA + auth error notice     |
|-----------------------------------------------------------------------|
| Feature Sections: Plans · Reviews · Flows · Metrics                   |
|-----------------------------------------------------------------------|
| PageFooter                                                            |
+-----------------------------------------------------------------------+
```

### Behavior

- **Default:** Displays the hero and product feature overview tailored to the configured `authProvider` (`local | token | oidc`).
- **Interaction:** Clicking the sign-in CTA triggers `onSignIn` (when provided) or navigates to the configured authentication route.
- **Loading, empty, and error:** Displays `errorMessage` prominently when an OIDC or session callback redirects back with an error.
- **Accessibility:** Built on Helical UI `Page`, `PageSection`, and `PageFooter` semantic landmarks with high-contrast text and focus rings.

## Implementation

### Public API

Exported from `src/lib/components/landing/index.ts`:

```ts
export type LandingPageProps = {
  readonly authProvider: 'local' | 'token' | 'oidc'
  readonly errorMessage?: string | null
  readonly onSignIn?: () => void
}
```

- **`LandingPage`** — Public landing view accepting `LandingPageProps`.

### State and Data Flow

Pure presentation component driven solely by route props from `src/routes/+page.server.ts`.

### Styling and Responsiveness

Uses Helical UI `Page variant="landing"`, responsive section grids, and `DifflabLogo` from `src/lib/components/icons/index.ts`.

### Maintainer Notes

- In local mode (`DIFFLAB_MODE=local`), `/` redirects straight into `/local` instead of showing the cloud sign-in flow.
