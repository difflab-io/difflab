<script lang="ts">
  import {
    Badge,
    Button,
    LightSwitch,
    Notice,
    Page,
    PageFooter,
    PageSection,
    themeService,
  } from '@cloudvoyant/helical-svelte'
  import type { LandingPageProps } from './types.js'

  let { authProvider, errorMessage = null, onSignIn }: LandingPageProps = $props()
</script>

{#snippet difflabLogo(sizeClass = 'size-6')}
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="var(--primary-foreground)"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="{sizeClass} shrink-0"
    aria-hidden="true"
  >
    <rect
      x="2.75"
      y="2.75"
      width="18.5"
      height="18.5"
      rx="3.25"
      transform="rotate(45 12 12)"
      fill="var(--primary)"
      stroke="none"
    />
    <line x1="7.4" y1="9.25" x2="10.2" y2="9.25" />
    <line x1="12.6" y1="9.25" x2="13.7" y2="9.25" />
    <line x1="16.1" y1="9.25" x2="18.8" y2="9.25" />
    <path d="M7.5 15.5c2.2 0 3.9-1.5 3.9-5.05" />
    <path d="M14.9 10.45v3.4a1.65 1.65 0 0 0 1.65 1.65h.35" />
    <circle cx="6.2" cy="9.25" r="1.15" fill="var(--primary)" />
    <circle cx="6.2" cy="15.5" r="1.15" fill="var(--primary)" />
    <circle cx="11.4" cy="9.25" r="1.15" fill="var(--primary)" />
    <circle cx="14.9" cy="9.25" r="1.15" fill="var(--primary)" />
    <circle cx="18.1" cy="15.5" r="1.15" fill="var(--primary)" />
  </svg>
{/snippet}

<Page variant="landing" class="min-h-screen bg-background text-foreground">
  <header
    class="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md"
    data-testid="landing-navbar"
  >
    <div class="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
      <a href="/" class="inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight">
        {@render difflabLogo('size-6')}
        <span>Difflab</span>
        <Badge variant="outline" class="font-mono text-[10px] uppercase tracking-wider">
          Alpha
        </Badge>
      </a>

      <nav class="hidden items-center gap-6 text-xs text-muted-foreground md:flex">
        <a href="#workflows" class="transition-colors hover:text-foreground">Workflows</a>
        <a href="#plans" class="transition-colors hover:text-foreground">Plans</a>
        <a href="#reviews" class="transition-colors hover:text-foreground">Code Reviews</a>
        <a href="#diffwiki" class="transition-colors hover:text-foreground">Diffwiki</a>
        <a href="#trackers" class="transition-colors hover:text-foreground">Trackers</a>
      </nav>

      <div class="flex items-center gap-2.5">
        <LightSwitch
          mode={themeService.themeMode}
          onModeChange={(next) => themeService.setThemeMode(next)}
        />
        {#if authProvider === 'oidc' && onSignIn}
          <Button type="button" variant="solid" size="sm" onclick={onSignIn}>Sign in</Button>
        {/if}
      </div>
    </div>
  </header>

  <!-- Hero -->
  <PageSection class="relative items-center justify-center overflow-hidden px-6 py-24 md:py-32">
    <div aria-hidden="true" class="pointer-events-none absolute inset-0">
      <div
        class="absolute inset-0 bg-[radial-gradient(ellipse_at_center,color-mix(in_oklab,var(--primary)_10%,transparent),transparent_64%)]"
      ></div>
    </div>

    <div class="relative mx-auto flex max-w-4xl flex-col items-center text-center">
      <div class="mb-6 inline-flex items-center gap-2">
        <Badge variant="outline" class="font-mono text-[11px] uppercase tracking-wider">
          Alpha · Work in progress
        </Badge>
      </div>

      <h1 class="text-4xl font-semibold tracking-tight text-foreground sm:text-6xl lg:text-7xl">
        The home for your AI DLC
      </h1>

      <p class="mt-6 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
        Plan, review, automate, and compound engineering knowledge across coding agents and humans —
        locally over SQLite or synced across your organization.
      </p>

      {#if errorMessage}
        <div class="mt-6 w-full max-w-md text-left">
          <Notice variant="error" class="text-xs">{errorMessage}</Notice>
        </div>
      {/if}

      <div class="mt-10 flex flex-wrap items-center justify-center gap-3">
        {#if authProvider === 'oidc' && onSignIn}
          <Button type="button" variant="solid" size="md" onclick={onSignIn}>Sign in</Button>
        {/if}
        <a
          href="#workflows"
          class="inline-flex h-9 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          Explore features
        </a>
      </div>
    </div>
  </PageSection>

  <!-- 1. Autonomous Observable Workflows -->
  <PageSection id="workflows" class="border-t border-border/60 px-6 py-20 md:py-24">
    <div class="mx-auto grid w-full max-w-6xl items-center gap-10 md:grid-cols-2">
      <div class="flex flex-col items-start gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <Badge variant="outline" class="font-mono text-[10px] uppercase">Alpha</Badge>
          <Badge variant="outline" class="font-mono text-[10px] uppercase text-muted-foreground">
            Analytics coming soon
          </Badge>
        </div>
        <h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
          Autonomous, observable workflows
        </h2>
        <p class="text-sm leading-relaxed text-muted-foreground sm:text-base">
          Code reviews are just the beginning. Automate planning, implementation, merges, bugfixes,
          and repeatable engineering flows as durable, auditable runs. Track effectiveness over time
          and continuously refine your organization's workflows.
        </p>
      </div>

      <div
        class="rounded-lg border border-border bg-card p-5 font-mono text-xs text-card-foreground"
      >
        <div
          class="mb-3 flex items-center justify-between border-b border-border/60 pb-2 text-[11px] text-muted-foreground"
        >
          <span>FLOW.md · 261206-autospec</span>
          <span>running</span>
        </div>
        <ol class="flex flex-col gap-2">
          <li class="flex items-center justify-between">
            <span>[x] 1. Spec &amp; plan drafted</span>
            <span class="text-muted-foreground">14s</span>
          </li>
          <li class="flex items-center justify-between">
            <span>[x] 2. Implementation + tests</span>
            <span class="text-muted-foreground">2m 11s</span>
          </li>
          <li class="flex items-center justify-between text-primary">
            <span>[~] 3. Automated code review</span>
            <span>in progress</span>
          </li>
          <li class="flex items-center justify-between text-muted-foreground">
            <span>[ ] 4. Merge &amp; release check</span>
            <span>queued</span>
          </li>
        </ol>
      </div>
    </div>
  </PageSection>

  <!-- 2. Plan Reviews -->
  <PageSection id="plans" class="border-t border-border/60 bg-muted/20 px-6 py-20 md:py-24">
    <div class="mx-auto grid w-full max-w-6xl items-center gap-10 md:grid-cols-2">
      <div
        class="order-2 rounded-lg border border-border bg-card p-5 font-mono text-xs text-card-foreground md:order-1"
      >
        <div
          class="mb-3 flex items-center justify-between border-b border-border/60 pb-2 text-[11px] text-muted-foreground"
        >
          <span>PLAN.md · revision 4</span>
          <span>in progress</span>
        </div>
        <div class="flex flex-col gap-2 text-muted-foreground">
          <div class="text-foreground font-sans text-sm font-medium">
            Store sync &amp; read-only workspace UI
          </div>
          <p class="font-sans text-xs leading-relaxed">
            Inspect architecture diagrams, phased milestones, revision diffs, and run logs before
            agents touch production branches.
          </p>
          <div class="mt-2 flex items-center gap-2 text-[11px]">
            <span class="rounded border border-border px-2 py-0.5">PLAN.md</span>
            <span class="rounded border border-border px-2 py-0.5">revisions/</span>
            <span class="rounded border border-border px-2 py-0.5">logs.txt</span>
          </div>
        </div>
      </div>

      <div class="order-1 flex flex-col items-start gap-4 md:order-2">
        <Badge variant="outline" class="font-mono text-[10px] uppercase">Alpha</Badge>
        <h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">Plan reviews</h2>
        <p class="text-sm leading-relaxed text-muted-foreground sm:text-base">
          Catch architectural drift early. Review structured plans, Mermaid diagrams, and revision
          histories side-by-side with execution logs — locally in your terminal or synced to your
          team workspace.
        </p>
      </div>
    </div>
  </PageSection>

  <!-- 3. Code Reviews (Remote & Local) -->
  <PageSection id="reviews" class="border-t border-border/60 px-6 py-20 md:py-24">
    <div class="mx-auto grid w-full max-w-6xl items-center gap-10 md:grid-cols-2">
      <div class="flex flex-col items-start gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <Badge variant="outline" class="font-mono text-[10px] uppercase">Alpha</Badge>
          <Badge variant="outline" class="font-mono text-[10px] uppercase text-muted-foreground">
            Native forge coming soon
          </Badge>
        </div>
        <h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
          Code reviews — remote and local
        </h2>
        <p class="text-sm leading-relaxed text-muted-foreground sm:text-base">
          Review pull requests on GitHub, GitLab, or any Git forge — or locally before pushing,
          inspired by LGTM — with explicit agent identity segregation so every human and agent
          review stays clearly attributable. Native Difflab Git forge coming soon.
        </p>
      </div>

      <div
        class="rounded-lg border border-border bg-card p-5 font-mono text-xs text-card-foreground"
      >
        <div
          class="mb-3 flex items-center justify-between border-b border-border/60 pb-2 text-[11px] text-muted-foreground"
        >
          <span>REVIEW.md · difflab-io/difflab</span>
          <span>github.com</span>
        </div>
        <div class="flex flex-col gap-2.5">
          <div class="flex items-center justify-between rounded border border-border/60 px-3 py-2">
            <span>alice</span>
            <Badge variant="outline" class="text-[10px]">human · approved</Badge>
          </div>
          <div class="flex items-center justify-between rounded border border-border/60 px-3 py-2">
            <span>diffagent/reviewer</span>
            <Badge variant="outline" class="text-[10px]">agent · 2 findings</Badge>
          </div>
          <div class="flex items-center gap-2 pt-1 text-[11px] text-muted-foreground">
            <span>GitHub</span>
            <span>·</span>
            <span>GitLab</span>
            <span>·</span>
            <span>Local worktrees</span>
            <span>·</span>
            <span>Native forge (soon)</span>
          </div>
        </div>
      </div>
    </div>
  </PageSection>

  <!-- 4. Build Knowledgebases with Diffwiki -->
  <PageSection id="diffwiki" class="border-t border-border/60 bg-muted/20 px-6 py-20 md:py-24">
    <div class="mx-auto grid w-full max-w-6xl items-center gap-10 md:grid-cols-2">
      <div
        class="order-2 rounded-lg border border-border bg-card p-5 font-mono text-xs text-card-foreground md:order-1"
      >
        <div
          class="mb-3 flex items-center justify-between border-b border-border/60 pb-2 text-[11px] text-muted-foreground"
        >
          <span>diffwiki · recall</span>
          <span>coming soon</span>
        </div>
        <div class="flex flex-col gap-2 text-muted-foreground">
          <div class="rounded border border-border/60 px-3 py-2 text-foreground">
            architecture/sync-presigned-urls.md
          </div>
          <div class="rounded border border-border/60 px-3 py-2">
            runbooks/sqlite-wal-busy-timeout.md
          </div>
          <div class="rounded border border-border/60 px-3 py-2">
            decisions/adr-0003-uuid-object-keys.md
          </div>
        </div>
      </div>

      <div class="order-1 flex flex-col items-start gap-4 md:order-2">
        <Badge variant="outline" class="font-mono text-[10px] uppercase text-muted-foreground">
          Coming soon
        </Badge>
        <h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
          Build knowledgebases with Diffwiki
        </h2>
        <p class="text-sm leading-relaxed text-muted-foreground sm:text-base">
          Capture durable engineering knowledge directly from plans, reviews, and coding sessions.
          Lint, deduplicate, and recall grounded wiki entries across every repo so your agents start
          with institutional context instead of rediscovering it.
        </p>
      </div>
    </div>
  </PageSection>

  <!-- 5. Triggered by Work Trackers -->
  <PageSection id="trackers" class="border-t border-border/60 px-6 py-20 md:py-24">
    <div class="mx-auto grid w-full max-w-6xl items-center gap-10 md:grid-cols-2">
      <div class="flex flex-col items-start gap-4">
        <Badge variant="outline" class="font-mono text-[10px] uppercase text-muted-foreground">
          Coming soon
        </Badge>
        <h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
          Triggered by work trackers
        </h2>
        <p class="text-sm leading-relaxed text-muted-foreground sm:text-base">
          Connect Linear or Jira — or use Difflab's native work tracker — to kick off autonomous
          specs, plans, reviews, and bugfix workflows the moment an issue moves into scope.
        </p>
      </div>

      <div
        class="rounded-lg border border-border bg-card p-5 font-mono text-xs text-card-foreground"
      >
        <div
          class="mb-3 flex items-center justify-between border-b border-border/60 pb-2 text-[11px] text-muted-foreground"
        >
          <span>Issue triggers</span>
          <span>coming soon</span>
        </div>
        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between rounded border border-border/60 px-3 py-2">
            <span>Linear · DIFF-339</span>
            <span class="text-primary">→ FLOW:auto-spec</span>
          </div>
          <div class="flex items-center justify-between rounded border border-border/60 px-3 py-2">
            <span>Jira · ENG-1042</span>
            <span class="text-muted-foreground">→ FLOW:auto-plan</span>
          </div>
          <div class="flex items-center justify-between rounded border border-border/60 px-3 py-2">
            <span>Difflab Tracker</span>
            <span class="text-muted-foreground">native · coming soon</span>
          </div>
        </div>
      </div>
    </div>
  </PageSection>

  <PageFooter class="border-t border-border/60 px-6 py-10">
    <div
      class="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 text-xs text-muted-foreground sm:flex-row"
    >
      <div class="inline-flex items-center gap-2">
        {@render difflabLogo('size-5')}
        <span class="font-medium text-foreground">Difflab</span>
        <span>·</span>
        <span>Alpha — work in progress</span>
      </div>
      {#if authProvider === 'oidc' && onSignIn}
        <Button type="button" variant="outline" size="sm" onclick={onSignIn}>Sign in</Button>
      {/if}
    </div>
  </PageFooter>
</Page>
