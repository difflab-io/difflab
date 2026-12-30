import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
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

let deployedCtx: E2ETestContext | null = null
let deployedBrowser: Browser | null = null

// Tests -----------------------------------------------------------------------
describe('given a local Difflab server with a workspace, two repositories, and dated plans', () => {
  let ctx: E2ETestContext
  let serverUrl: string
  let browser: Browser
  let context: BrowserContext
  let page: Page
  let issues: string[]

  beforeAll(async () => {
    ctx = await createE2EContext('web', 'ui-browser', 'local-full-ui-rendering')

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
    await writeFile(
      join(planDir, 'logs.jsonl'),
      [
        JSON.stringify({
          ts: '2026-12-06T12:00:00.000Z',
          msg: 'plan seeded',
          level: 'info',
          event: 'plan.seeded',
          phase: 'phase-1',
        }),
        JSON.stringify({
          ts: '2026-12-06T12:05:30.000Z',
          msg: 'retrying verification check',
          level: 'warn',
          phase: 'phase-1',
        }),
        JSON.stringify({
          ts: '2026-12-06T12:08:00.000Z',
          msg: 'verification passed',
          level: 'info',
          event: 'phase.completed',
          phase: 'phase-1',
        }),
      ].join('\n') + '\n',
      'utf8',
    )

    // Seed an older YYMMDD plan with a strictly newer mtime to verify YYMMDD-first sorting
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
    const olderLogFile = join(olderPlanDir, 'logs.txt')
    await writeFile(
      olderLogFile,
      '[261110 09:00:00]: Legacy phase 1 started\n2026-11-10T09:05:00Z [info] Legacy plan seeded\n',
      'utf8',
    )
    const newerMtime = new Date(Date.now() + 60_000)
    await utimes(olderPlanFile, newerMtime, newerMtime)
    await utimes(olderLogFile, newerMtime, newerMtime)
    await utimes(olderPlanDir, newerMtime, newerMtime)

    const server = await ctx.startApiServer({ mode: 'local' })
    serverUrl = server.serverUrl
    browser = await launchBrowser()
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    page = await context.newPage()
    issues = attachIssueCollector(page)
  })

  describe('when viewing the organization and workspace home pages', () => {
    it('then the organization home renders the sidebar and custom workspace icon', async () => {
      await page.goto(`${serverUrl}/local`, { waitUntil: 'networkidle' })
      const sidebarBox = await page
        .locator('[aria-label="Workspace sections"]')
        .first()
        .boundingBox()

      expect(sidebarBox?.width ?? 0).toBeGreaterThan(20)
      await expectVisible(page.locator('[data-workspace-icon="rocket"]').first())
      await page.screenshot({ path: join(ctx.rootDir, 'org-home.png') })
    })

    it('then clicking a repository on workspace home applies the repository filter', async () => {
      await page.goto(`${serverUrl}/local/UI1`, { waitUntil: 'networkidle' })
      await expectVisible(page.locator('[data-repo-forge="github"]').first())

      const repoLink = page.getByRole('link', { name: /difflab-io\/difflab/ }).first()
      await expectVisible(repoLink)
      await repoLink.click()

      await page.waitForURL(/repoFilter=github\.com--difflab-io--difflab/)
      await expectVisible(page.getByRole('link', { name: 'All repositories' }))
      await page.screenshot({ path: join(ctx.rootDir, 'workspace-repo.png') })
    })
  })

  describe('when viewing the Plans inbox with a repository filter', () => {
    beforeAll(async () => {
      await page.goto(`${serverUrl}/local/UI1/plans?repoFilter=github.com--difflab-io--difflab`, {
        waitUntil: 'networkidle',
      })
    })

    it('then the Plans nav item renders the ClipboardCheck icon and inbox toolbars appear', async () => {
      await expectVisible(page.getByTestId('inbox-list-toolbar'))
      await expectVisible(page.getByTestId('inbox-content-toolbar'))
      await expectVisible(
        page.getByRole('link', { name: 'Plans' }).locator('svg.lucide-clipboard-check'),
      )
    })

    it('then plans are sorted by YYMMDD date descending with the newest plan auto-selected', async () => {
      const inboxRows = page.locator('[data-slot="inbox"] aside a')

      expect(await inboxRows.nth(0).textContent()).toContain('Browser Render Plan')
      expect(await inboxRows.nth(0).textContent()).toContain('Dec 6, 2026')
      expect(await inboxRows.nth(0).textContent()).toContain('difflab-io/difflab')
      expect(await inboxRows.nth(0).textContent()).not.toContain('github.com--difflab-io--difflab')
      expect(await inboxRows.nth(0).getAttribute('aria-current')).toBe('page')
      expect(await inboxRows.nth(1).textContent()).toContain('Older Synced Plan')
      expect(await inboxRows.nth(1).textContent()).toContain('Nov 10, 2026')
    })

    it('then the detail header shows a clean repository label, forge icon, and revision pill', async () => {
      const detailHeader = page.locator('[data-slot="inbox"] section header').first()

      expect(await detailHeader.textContent()).toContain('Browser Render Plan')
      expect(await detailHeader.textContent()).toContain('Rev 1')
      expect(await detailHeader.textContent()).toContain('difflab-io/difflab')
      expect(await detailHeader.textContent()).not.toContain('github.com--difflab-io--difflab')
      await expectVisible(detailHeader.locator('[data-repo-forge="github"]'))
    })

    it('then code blocks and Mermaid diagrams render cleanly', async () => {
      await expectVisible(page.locator('[data-code-block]').first())
      await page.locator('[data-mermaid-state="done"] svg').first().waitFor({ timeout: 15_000 })
      await page.screenshot({ path: join(ctx.rootDir, 'plans.png') })
    })
  })

  describe('when clicking another plan in the inbox list', () => {
    it('then it highlights optimistically, shows a loading skeleton, and preserves repoFilter', async () => {
      const inboxRows = page.locator('[data-slot="inbox"] aside a')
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

      await page.waitForURL(/\/plans\/261110-older-plan/)
      expect(page.url()).toContain('repoFilter=github.com--difflab-io--difflab')
      await expectVisible(page.getByText('Older plan body.'))
      await page.unroute('**/__data.json*')

      // Switch back to Browser Render Plan for widget checks
      await inboxRows.nth(0).click()
      await page.waitForURL(/\/plans\/261206-browser-plan/)
      await expectVisible(page.locator('[data-code-block]').first())
    })
  })

  describe('when switching repositories in the header breadcrumb dropdown', () => {
    it('then selecting All repositories clears repoFilter', async () => {
      const repoSelectTrigger = page.getByRole('combobox', { name: 'Select repository' })
      await expectVisible(repoSelectTrigger)
      await repoSelectTrigger.click()
      await page.getByRole('option', { name: 'All repositories' }).click()

      await page.waitForURL(
        (url) => url.pathname === '/local/UI1/plans' && !url.searchParams.has('repoFilter'),
      )
    })

    it('then selecting a repository re-applies repoFilter', async () => {
      const repoSelectTrigger = page.getByRole('combobox', { name: 'Select repository' })
      await repoSelectTrigger.click()
      await page.getByRole('option', { name: 'difflab-io/difflab' }).click()

      await page.waitForURL(/repoFilter=github\.com--difflab-io--difflab/)
    })
  })

  describe('when using the inbox list toggle and right widget sidebar', () => {
    it('then the list toggle renders the hamburger Menu icon and toggles the list pane', async () => {
      const toggleBtn = page.getByTestId('toggle-inbox-list')
      await expectVisible(toggleBtn.locator('svg.lucide-menu'))

      await toggleBtn.click()
      expect(await toggleBtn.getAttribute('aria-pressed')).toBe('false')
      await toggleBtn.click()
      expect(await toggleBtn.getAttribute('aria-pressed')).toBe('true')
    })

    it('then the widget sidebar opens revision files and renders logs', async () => {
      await page.getByTestId('widget-trigger-explorer').click()
      await expectVisible(page.getByTestId('widget-sidebar'))
      await page.getByRole('button', { name: /revisions/ }).click()
      await page.getByRole('button', { name: '001.md' }).click()
      await expectVisible(page.getByText('Initial draft.'))

      await page.getByTestId('widget-trigger-logs').click()
      const logsWidget = page.getByTestId('logs-widget')
      await expectVisible(logsWidget)
      expect(await logsWidget.getAttribute('data-log-source-format')).toBe('jsonl')
      await expectVisible(logsWidget.locator('[data-log-format="jsonl"]').first())
      await expectVisible(logsWidget.locator('[data-log-phase="phase-1"]').first())
      await expectVisible(logsWidget.getByText('plan seeded'))
      await page.screenshot({ path: join(ctx.rootDir, 'plans-widgets.png') })

      // Switch to Older Synced Plan to verify legacy logs.txt plain-text fallback
      const inboxRows = page.locator('[data-slot="inbox"] aside a')
      await inboxRows.nth(1).click()
      await page.waitForURL(/\/plans\/261110-older-plan/)
      const legacyLogsWidget = page.getByTestId('logs-widget')
      await expectVisible(legacyLogsWidget)
      expect(await legacyLogsWidget.getAttribute('data-log-source-format')).toBe('plain')
      await expectVisible(legacyLogsWidget.locator('[data-log-format="plain"]').first())
      await expectVisible(legacyLogsWidget.getByText('Legacy phase 1 started'))
      await page.screenshot({ path: join(ctx.rootDir, 'plans-widgets-legacy.png') })

      await page.getByTestId('close-widget-sidebar').click()
      expect(await page.getByTestId('widget-sidebar').getAttribute('aria-hidden')).toBe('true')
    })
  })

  describe('when viewing the user profile page', () => {
    it('then the Sync Status card renders inside AppShell with zero browser errors', async () => {
      await page.goto(`${serverUrl}/user/profile`, { waitUntil: 'networkidle' })
      await expectVisible(page.getByTestId('sync-status-card'))
      const profileSidebarBox = await page
        .locator('[aria-label="Workspace sections"]')
        .first()
        .boundingBox()

      expect(profileSidebarBox?.width ?? 0).toBeGreaterThan(20)
      await page.screenshot({ path: join(ctx.rootDir, 'profile.png') })
      expect(issues).toEqual([])
    })
  })

  afterAll(async () => {
    await context?.close()
    await browser?.close()
    await ctx?.cleanup()
  })
})

describeDeployed('given a deployed difflab-web instance (DIFFLAB_E2E_BASE_URL)', () => {
  it('when an unauthenticated browser loads /, then the Alpha landing page renders all PageSections cleanly without console or hydration errors', async () => {
    const ctx = await createE2EContext('web', 'ui-browser', 'deployed-landing')
    deployedCtx = ctx
    const browser = await launchBrowser()
    deployedBrowser = browser
    const context = await createDeployedContext(browser)
    const page = await context.newPage()
    const issues = attachIssueCollector(page)

    await page.goto(`${DEPLOYED_BASE_URL}/`, { waitUntil: 'networkidle' })
    await page.screenshot({ path: join(ctx.rootDir, 'landing.png'), fullPage: true })
    const sectionCount = await page.locator('[data-slot="page-section"]').count()

    await expectVisible(page.getByTestId('landing-navbar'))
    await expectVisible(page.getByRole('heading', { name: 'The home for your AI DLC' }))
    expect(sectionCount).toBeGreaterThanOrEqual(6)
    await context.close()
    expect(issues).toEqual([])
  })

  describeDeployedAuth('given infra-agnostic OIDC credentials or session cookie', () => {
    it('when browsing authenticated Difflab UI, then the shell and /user/profile Sync Status render without console or hydration errors', async () => {
      const ctx = await createE2EContext('web', 'ui-browser', 'deployed-authenticated')
      deployedCtx = ctx
      const browser = await launchBrowser()
      deployedBrowser = browser
      const context = await createDeployedContext(browser)

      if (AUTH_COOKIE_HEADER) {
        await injectCookieHeader(context, DEPLOYED_BASE_URL, AUTH_COOKIE_HEADER)
      }

      const page = await context.newPage()
      const issues = attachIssueCollector(page)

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

      expect(sidebarBox?.width ?? 0).toBeGreaterThan(20)
      expect(issues).toEqual([])
    })
  })
})

// Cleanup ---------------------------------------------------------------------
afterEach(async () => {
  if (deployedBrowser) {
    const browser = deployedBrowser
    deployedBrowser = null
    await browser.close()
  }
  if (deployedCtx) {
    const current = deployedCtx
    deployedCtx = null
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
