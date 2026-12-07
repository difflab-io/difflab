import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const DEPLOYED_BASE_URL = process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? ''
const BYPASS_HEADER_NAME = process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() || ''
const BYPASS_HEADER_VALUE = process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() || ''
const AUTH_COOKIE_HEADER =
  process.env.DIFFLAB_E2E_COOKIE?.trim() || process.env.DIFFLAB_E2E_USER1_COOKIE?.trim() || ''
const OIDC_EMAIL =
  process.env.DIFFLAB_E2E_OIDC_EMAIL?.trim() || process.env.DIFFLAB_E2E_USER1_EMAIL?.trim() || ''
const OIDC_PASSWORD =
  process.env.DIFFLAB_E2E_OIDC_PASSWORD?.trim() ||
  process.env.DIFFLAB_E2E_USER1_PASSWORD?.trim() ||
  ''

const describeDeployed = DEPLOYED_BASE_URL ? describe : describe.skip
const describeDeployedAuth =
  DEPLOYED_BASE_URL && (AUTH_COOKIE_HEADER || (OIDC_EMAIL && OIDC_PASSWORD))
    ? describe
    : describe.skip

let activeCtx: E2ETestContext | null = null
let activeBrowser: Browser | null = null

// Tests -----------------------------------------------------------------------
describe('given difflab-web rendered in headless Chromium (zero external infra)', () => {
  it('when navigating workspace home, repo filter, plans with Mermaid/CodeBlock/widgets, and profile, then every view renders cleanly with zero hydration or console errors', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-browser', 'local-full-ui-rendering')
    activeCtx = ctx

    const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
    await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
    await db.workspaces.createWorkspace(
      'UI1',
      'Browser UI Workspace',
      ['https://github.com/difflab-io/difflab', 'https://github.com/difflab-io/other-repo'],
      { organizationId: 'local', userId: null },
    )
    await db.workspaces.updateWorkspace(
      'UI1',
      { icon: 'rocket', color: 'violet' },
      { organizationId: 'local', userId: null },
    )
    await db.close()

    const planDir = join(
      ctx.difflabHome,
      'workspaces',
      'UI1',
      'github.com--difflab-io--difflab',
      'plans',
      '261206-browser-plan',
    )
    await mkdir(join(planDir, 'revisions'), { recursive: true })
    await writeFile(
      join(planDir, 'PLAN.md'),
      [
        '# Browser Render Plan',
        '',
        '- **Status:** in progress',
        '',
        '```mermaid',
        'flowchart LR',
        '  A[Plan] --> B[Review]',
        '```',
        '',
        '```ts',
        'export const ready = true',
        '```',
        '',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      join(planDir, 'revisions', '001.md'),
      '# Revision 1\n\nInitial draft.\n',
      'utf8',
    )
    await writeFile(join(planDir, 'logs.txt'), '2026-12-06T12:00:00Z [info] plan seeded\n', 'utf8')

    // Seed an older YYMMDD plan with a strictly newer mtime to verify YYMMDD-first sorting & default selection
    const olderPlanDir = join(
      ctx.difflabHome,
      'workspaces',
      'UI1',
      'github.com--difflab-io--difflab',
      'plans',
      '261110-older-plan',
    )
    await mkdir(olderPlanDir, { recursive: true })
    const olderPlanFile = join(olderPlanDir, 'PLAN.md')
    await writeFile(
      olderPlanFile,
      '# Older Synced Plan\n\n- **Status:** draft\n\nOlder plan body.\n',
      'utf8',
    )
    const newerMtime = new Date(Date.now() + 60_000)
    await utimes(olderPlanFile, newerMtime, newerMtime)
    await utimes(olderPlanDir, newerMtime, newerMtime)

    const server = await ctx.startApiServer({ mode: 'local' })
    const browser = await launchBrowser()
    activeBrowser = browser
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const page = await context.newPage()
    const issues = attachIssueCollector(page)

    // Act 1: Org home -> Workspace home -> Repo-scoped view
    await page.goto(`${server.serverUrl}/local`, { waitUntil: 'networkidle' })
    const sidebarBox = await page.locator('[aria-label="Workspace sections"]').first().boundingBox()
    expect(sidebarBox?.width ?? 0).toBeGreaterThan(20)
    await expectVisible(page.locator('[data-workspace-icon="rocket"]'))
    await page.screenshot({ path: join(ctx.rootDir, 'org-home.png') })

    await page.goto(`${server.serverUrl}/local/UI1`, { waitUntil: 'networkidle' })
    await expectVisible(page.locator('[data-repo-forge="github"]').first())
    const repoLink = page.getByRole('link', { name: /difflab-io\/difflab/ }).first()
    await expectVisible(repoLink)
    await repoLink.click()
    await page.waitForURL(/repoFilter=github\.com--difflab-io--difflab/)
    await expectVisible(page.getByRole('link', { name: 'All repositories' }))
    await page.screenshot({ path: join(ctx.rootDir, 'workspace-repo.png') })

    // Act 2: Plans inbox (with repoFilter) — ClipboardCheck icon, YYMMDD sort & default selection,
    // clean repo formatting, Rev badge, optimistic highlight + loading skeleton, repoFilter preservation
    await page.goto(
      `${server.serverUrl}/local/UI1/plans?repoFilter=github.com--difflab-io--difflab`,
      {
        waitUntil: 'networkidle',
      },
    )
    await expectVisible(page.getByTestId('inbox-list-toolbar'))
    await expectVisible(page.getByTestId('inbox-content-toolbar'))
    await expectVisible(
      page.getByRole('link', { name: 'Plans' }).locator('svg.lucide-clipboard-check'),
    )

    const inboxRows = page.locator('[data-slot="inbox"] aside a')
    expect(await inboxRows.nth(0).textContent()).toContain('Browser Render Plan')
    expect(await inboxRows.nth(0).textContent()).toContain('Dec 6, 2026')
    expect(await inboxRows.nth(0).textContent()).toContain('difflab-io/difflab')
    expect(await inboxRows.nth(0).textContent()).not.toContain('github.com--difflab-io--difflab')
    expect(await inboxRows.nth(0).getAttribute('aria-current')).toBe('page')
    expect(await inboxRows.nth(1).textContent()).toContain('Older Synced Plan')
    expect(await inboxRows.nth(1).textContent()).toContain('Nov 10, 2026')

    const detailHeader = page.locator('[data-slot="inbox"] section header').first()
    expect(await detailHeader.textContent()).toContain('Browser Render Plan')
    expect(await detailHeader.textContent()).toContain('Rev 1')
    expect(await detailHeader.textContent()).toContain('difflab-io/difflab')
    expect(await detailHeader.textContent()).not.toContain('github.com--difflab-io--difflab')
    await expectVisible(detailHeader.locator('[data-repo-forge="github"]'))

    await expectVisible(page.locator('[data-code-block]').first())
    await page.locator('[data-mermaid-state="done"] svg').first().waitFor({ timeout: 15_000 })
    await page.screenshot({ path: join(ctx.rootDir, 'plans.png') })

    // Verify optimistic highlight + loading skeleton + ?repoFilter preservation when clicking another plan
    let releaseDataRequest: (() => void) | null = null
    const dataRequestBlocked = new Promise<void>((resolve) => {
      releaseDataRequest = resolve
    })
    let interceptedOnce = false
    await page.route('**/__data.json*', async (route) => {
      if (!interceptedOnce) {
        interceptedOnce = true
        await dataRequestBlocked
      }
      await route.continue()
    })

    await inboxRows.nth(1).click()
    expect(await inboxRows.nth(1).getAttribute('aria-current')).toBe('page')
    await expectVisible(page.getByTestId('artifact-loading-skeleton'))
    releaseDataRequest!()

    await page.waitForURL(/slug=261110-older-plan/)
    expect(page.url()).toContain('repoFilter=github.com--difflab-io--difflab')
    await expectVisible(page.getByText('Older plan body.'))
    await page.unroute('**/__data.json*')

    // Switch back to Browser Render Plan for widget checks
    await inboxRows.nth(0).click()
    await page.waitForURL(/slug=261206-browser-plan/)
    expect(page.url()).toContain('repoFilter=github.com--difflab-io--difflab')
    await expectVisible(page.locator('[data-code-block]').first())

    // Verify repository breadcrumb dropdown clears and re-applies ?repoFilter
    const repoSelectTrigger = page.getByRole('combobox', { name: 'Select repository' })
    await expectVisible(repoSelectTrigger)
    await repoSelectTrigger.click()
    await page.getByRole('option', { name: 'All repositories' }).click()
    await page.waitForURL(
      (url) => url.pathname === '/local/UI1/plans' && !url.searchParams.has('repoFilter'),
    )
    await repoSelectTrigger.click()
    await page.getByRole('option', { name: 'difflab-io/difflab' }).click()
    await page.waitForURL(/repoFilter=github\.com--difflab-io--difflab/)

    // Toggle inbox list pane closed and open (hamburger Menu icon)
    await expectVisible(page.getByTestId('toggle-inbox-list').locator('svg.lucide-menu'))
    await page.getByTestId('toggle-inbox-list').click()
    expect(await page.getByTestId('toggle-inbox-list').getAttribute('aria-pressed')).toBe('false')
    await page.getByTestId('toggle-inbox-list').click()
    expect(await page.getByTestId('toggle-inbox-list').getAttribute('aria-pressed')).toBe('true')

    // Open right widget sidebar -> expand revisions -> open 001.md tab -> switch to Logs widget
    await page.getByTestId('toggle-widget-sidebar').click()
    await expectVisible(page.getByTestId('widget-sidebar'))
    await page.getByRole('button', { name: /revisions/ }).click()
    await page.getByRole('button', { name: '001.md' }).click()
    await expectVisible(page.getByText('Initial draft.'))
    await page.getByRole('button', { name: 'Logs', exact: true }).click()
    await expectVisible(page.getByTestId('logs-widget'))
    await expectVisible(page.getByText('plan seeded'))
    await page.screenshot({ path: join(ctx.rootDir, 'plans-widgets.png') })

    // Act 3: Profile page renders inside AppShell with Sync Status
    await page.goto(`${server.serverUrl}/user/profile`, { waitUntil: 'networkidle' })
    await expectVisible(page.getByTestId('sync-status-card'))
    const profileSidebarBox = await page
      .locator('[aria-label="Workspace sections"]')
      .first()
      .boundingBox()
    expect(profileSidebarBox?.width ?? 0).toBeGreaterThan(20)
    await page.screenshot({ path: join(ctx.rootDir, 'profile.png') })

    await context.close()

    // Assert: zero console errors, hydration warnings, or uncaught page errors
    expect(issues).toEqual([])
  })
})

describeDeployed('given a deployed difflab-web instance (DIFFLAB_E2E_BASE_URL)', () => {
  it('when an unauthenticated browser loads /, then the Alpha landing page renders all PageSections cleanly without console or hydration errors', async () => {
    // Arrange
    const ctx = await createE2EContext('web', 'ui-browser', 'deployed-landing')
    activeCtx = ctx
    const browser = await launchBrowser()
    activeBrowser = browser
    const context = await createDeployedContext(browser)
    const page = await context.newPage()
    const issues = attachIssueCollector(page)

    // Act
    await page.goto(`${DEPLOYED_BASE_URL}/`, { waitUntil: 'networkidle' })
    await page.screenshot({ path: join(ctx.rootDir, 'landing.png'), fullPage: true })
    const sectionCount = await page.locator('[data-slot="page-section"]').count()

    // Assert
    await expectVisible(page.getByTestId('landing-navbar'))
    await expectVisible(page.getByRole('heading', { name: 'The home for your AI DLC' }))
    expect(sectionCount).toBeGreaterThanOrEqual(6)
    await context.close()
    expect(issues).toEqual([])
  })

  describeDeployedAuth('given infra-agnostic OIDC credentials or session cookie', () => {
    it('when browsing authenticated Difflab UI, then the shell and /user/profile Sync Status render without console or hydration errors', async () => {
      // Arrange
      const ctx = await createE2EContext('web', 'ui-browser', 'deployed-authenticated')
      activeCtx = ctx
      const browser = await launchBrowser()
      activeBrowser = browser
      const context = await createDeployedContext(browser)

      if (AUTH_COOKIE_HEADER) {
        await injectCookieHeader(context, DEPLOYED_BASE_URL, AUTH_COOKIE_HEADER)
      }

      const page = await context.newPage()
      const issues = attachIssueCollector(page)

      // Act: authenticate via OIDC password form if no pre-authenticated cookie was provided
      if (!AUTH_COOKIE_HEADER) {
        await page.goto(`${DEPLOYED_BASE_URL}/`, { waitUntil: 'networkidle' })
        await page.getByRole('button', { name: 'Sign in' }).first().click()
        await page.waitForSelector('input[type="email"], input[name="login"]', { timeout: 15_000 })
        await page.locator('input[type="email"], input[name="login"]').first().fill(OIDC_EMAIL)
        await page.locator('input[type="password"]').first().fill(OIDC_PASSWORD)
        await page.locator('button[type="submit"], input[type="submit"]').first().click()
        await page.waitForURL((url) => url.origin === new URL(DEPLOYED_BASE_URL).origin, {
          timeout: 20_000,
        })
        await page.waitForLoadState('networkidle')
      } else {
        await page.goto(`${DEPLOYED_BASE_URL}/`, { waitUntil: 'networkidle' })
      }

      await page.screenshot({ path: join(ctx.rootDir, 'deployed-authenticated.png') })

      await page.goto(`${DEPLOYED_BASE_URL}/user/profile`, { waitUntil: 'networkidle' })
      await expectVisible(page.getByTestId('sync-status-card'))
      const sidebarBox = await page
        .locator('[aria-label="Workspace sections"]')
        .first()
        .boundingBox()
      await page.screenshot({ path: join(ctx.rootDir, 'deployed-profile.png') })
      await context.close()

      // Assert
      expect(sidebarBox?.width ?? 0).toBeGreaterThan(20)
      expect(issues).toEqual([])
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (activeBrowser) {
    const browser = activeBrowser
    activeBrowser = null
    await browser.close()
  }
  if (activeCtx) {
    const current = activeCtx
    activeCtx = null
    await current.cleanup()
  }
})

// Helpers ---------------------------------------------------------------------
async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true })
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome' })
  }
}

async function createDeployedContext(browser: Browser): Promise<BrowserContext> {
  const extraHTTPHeaders: Record<string, string> = {}
  if (BYPASS_HEADER_NAME && BYPASS_HEADER_VALUE) {
    extraHTTPHeaders[BYPASS_HEADER_NAME] = BYPASS_HEADER_VALUE
  }
  return await browser.newContext({
    viewport: { width: 1280, height: 800 },
    extraHTTPHeaders,
  })
}

async function injectCookieHeader(
  context: BrowserContext,
  baseUrl: string,
  cookieHeader: string,
): Promise<void> {
  const origin = new URL(baseUrl)
  const cookies = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf('=')
      if (idx <= 0) return null
      return {
        name: pair.slice(0, idx).trim(),
        value: pair.slice(idx + 1).trim(),
        url: origin.origin,
      }
    })
    .filter((entry): entry is { name: string; value: string; url: string } => entry !== null)
  if (cookies.length > 0) {
    await context.addCookies(cookies)
  }
}

function attachIssueCollector(page: Page): string[] {
  const issues: string[] = []
  page.on('pageerror', (error) => {
    issues.push(`pageerror: ${error.message}`)
  })
  page.on('console', (msg) => {
    const text = msg.text()
    if (msg.type() === 'error' || text.includes('Failed to hydrate')) {
      issues.push(`console.${msg.type()}: ${text}`)
    }
  })
  return issues
}

async function expectVisible(locator: ReturnType<Page['locator']>): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout: 10_000 })
  expect(await locator.isVisible()).toBe(true)
}
