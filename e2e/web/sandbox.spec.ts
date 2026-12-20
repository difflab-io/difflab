import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { DifflabDb } from 'difflab-db'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { createE2EContext, type E2ETestContext } from '../common/test-harness.js'

// Setup -----------------------------------------------------------------------
const CLOUD_TARGETS = [
  {
    name: 'self-hosted',
    baseUrl: process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? '',
    token: process.env.E2E_SELF_HOSTED_TOKEN?.trim() ?? '',
    org: process.env.E2E_SELF_HOSTED_ORG?.trim() ?? '',
    cookie: process.env.E2E_SELF_HOSTED_COOKIE?.trim() ?? '',
    bypassHeader: '',
    bypassValue: '',
  },
  {
    name: 'saas',
    baseUrl: process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? '',
    token: process.env.DIFFLAB_E2E_TOKEN?.trim() ?? '',
    org: process.env.DIFFLAB_E2E_ORG?.trim() ?? '',
    cookie:
      process.env.DIFFLAB_E2E_COOKIE?.trim() || process.env.DIFFLAB_E2E_USER1_COOKIE?.trim() || '',
    bypassHeader: process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() ?? '',
    bypassValue: process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() ?? '',
  },
] as const

// Tests -----------------------------------------------------------------------
describe('When a user opens and edits sandbox settings', () => {
  describe('Given a local Difflab server', () => {
    let ctx: E2ETestContext
    let serverUrl = ''
    let browser: Browser
    let context: BrowserContext
    let page: Page

    beforeAll(async () => {
      ctx = await createE2EContext('web', 'sandbox', 'local-browser-ui')
      const db = await DifflabDb.open({ mode: 'local', stateDir: ctx.difflabHome })
      await db.localProfile.ensureLocalProfile({ name: 'Sid', email: 'sid@example.com' })
      await db.close()

      const server = await ctx.startApiServer({ mode: 'local' })
      serverUrl = server.serverUrl

      browser = await chromium.launch()
      context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      page = await context.newPage()
      await page.goto(`${serverUrl}/sid/sandboxes?tab=config`, { waitUntil: 'networkidle' })
      await page.screenshot({ path: join(ctx.rootDir, 'sandboxes-initial.png') })
    }, 30_000)

    afterAll(async () => {
      await context?.close()
      await browser?.close()
      await ctx?.cleanup()
    })

    it('shows the file-styled mise.toml editor with a locked [tools] header and no secret fields', async () => {
      const editor = page.getByTestId('sandbox-mise-toml')
      await expect(editor.isVisible()).resolves.toBe(true)
      const bodyText = await page.locator('body').innerText()
      expect(bodyText).toContain('mise.toml')
      expect(bodyText).toContain('[tools]')
      expect(bodyText).not.toContain('fnox.toml')
      expect(bodyText).not.toContain('OPENROUTER_API_KEY')
    })

    it('places Webhooks above Sandboxes in the sidebar footer above the user profile', async () => {
      const footerLinks = await page
        .locator('[data-sidebar="footer"] a')
        .evaluateAll((els) => els.map((el) => el.getAttribute('href')))
      expect(footerLinks[0]).toMatch(/\/webhooks$/)
      expect(footerLinks[1]).toMatch(/\/sandboxes$/)
      expect(footerLinks[2]).toBe('/user/profile')
    })

    it('blocks saving and shows an inline error for malformed tool syntax', async () => {
      const editor = page.getByTestId('sandbox-mise-toml')
      await editor.fill("'j;")
      await page.screenshot({ path: join(ctx.rootDir, 'sandboxes-invalid-syntax.png') })

      const errorText = await page.getByTestId('sandbox-validation-error').innerText()
      expect(errorText).toContain('expected tool = "version" syntax')
      await expect(page.getByTestId('sandbox-save-config').isDisabled()).resolves.toBe(true)
    })

    it('blocks saving and shows an inline error for non-[tools] sections like [env]', async () => {
      const editor = page.getByTestId('sandbox-mise-toml')
      await editor.fill('[env]\nFOO = "bar"')

      const errorText = await page.getByTestId('sandbox-validation-error').innerText()
      expect(errorText).toContain('only the [tools] section is allowed')
      await expect(page.getByTestId('sandbox-save-config').isDisabled()).resolves.toBe(true)
    })

    it('clears the validation error when valid tool entries are entered', async () => {
      const editor = page.getByTestId('sandbox-mise-toml')
      await editor.fill('node = "22"\nbun = "latest"')
      await page.screenshot({ path: join(ctx.rootDir, 'sandboxes-valid-tools.png') })

      await expect(page.getByTestId('sandbox-validation-error').count()).resolves.toBe(0)
    })
  })

  for (const target of CLOUD_TARGETS) {
    const describeTarget = target.baseUrl && target.org ? describe : describe.skip

    describeTarget(`Given a ${target.name} deployment`, () => {
      const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
        ...(target.bypassHeader && target.bypassValue
          ? { [target.bypassHeader]: target.bypassValue }
          : {}),
        ...extra,
      })

      it('rejects unauthenticated sandbox acquisition with 401', async () => {
        const res = await fetch(`${target.baseUrl}/api/sandboxes/acquire`, {
          method: 'POST',
          headers: headers({
            'content-type': 'application/json',
            authorization: 'Bearer invalid-token',
          }),
          body: JSON.stringify({
            orgSlug: target.org,
            workspaceKey: 'DIFFLAB',
            clientPublicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAInvalid',
          }),
        })
        expect(res.status).toBe(401)
      }, 30_000)

      it('rejects a malformed SSH public key with 400', async () => {
        if (!target.token) return
        const res = await fetch(`${target.baseUrl}/api/sandboxes/acquire`, {
          method: 'POST',
          headers: headers({
            'content-type': 'application/json',
            authorization: `Bearer ${target.token}`,
          }),
          body: JSON.stringify({
            orgSlug: target.org,
            workspaceKey: 'DIFFLAB',
            clientPublicKey: 'not-a-valid-key',
          }),
        })
        expect(res.status).toBe(400)
      }, 30_000)

      it('rejects invalid workstation tool config with 400', async () => {
        if (!target.token) return
        const res = await fetch(
          `${target.baseUrl}/api/sandboxes/workstations/${encodeURIComponent(target.org)}`,
          {
            method: 'PUT',
            headers: headers({
              'content-type': 'application/json',
              authorization: `Bearer ${target.token}`,
            }),
            body: JSON.stringify({
              miseToml: '[env]\nFOO = "bar"\n',
            }),
          },
        )
        expect([400, 403]).toContain(res.status)
      }, 30_000)

      const describeLiveSandbox =
        target.token && process.env.DIFFLAB_E2E_GCE_LIVE === '1' ? describe : describe.skip

      describeLiveSandbox(
        'When the user acquires a live sandbox and opens their sandbox settings',
        () => {
          let sandboxId = ''
          let instanceName = ''
          let liveStatus = ''
          let pageHtml = ''

          beforeAll(async () => {
            const authHeaders = headers({
              'content-type': 'application/json',
              authorization: `Bearer ${target.token}`,
              ...(target.cookie ? { cookie: target.cookie } : {}),
            })
            const acqRes = await fetch(`${target.baseUrl}/api/sandboxes/acquire`, {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                orgSlug: target.org,
                workspaceKey: process.env.DIFFLAB_E2E_WORKSPACE?.trim() || 'DIFFLAB',
                clientPublicKey:
                  process.env.DIFFLAB_E2E_SSH_PUBKEY?.trim() ||
                  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl e2e',
                muxBackend: 'herdr',
              }),
            })
            expect(acqRes.status).toBe(200)
            const acquired = (await acqRes.json()) as { sandboxId: string; instanceName: string }
            sandboxId = acquired.sandboxId
            instanceName = acquired.instanceName

            const statusRes = await fetch(
              `${target.baseUrl}/api/sandboxes/${encodeURIComponent(sandboxId)}/status`,
              { headers: authHeaders },
            )
            expect(statusRes.status).toBe(200)
            const statusBody = (await statusRes.json()) as { status: string }
            liveStatus = statusBody.status

            const pageRes = await fetch(
              `${target.baseUrl}/${encodeURIComponent(target.org)}/sandboxes`,
              {
                headers: headers({
                  authorization: `Bearer ${target.token}`,
                  ...(target.cookie ? { cookie: target.cookie } : {}),
                }),
              },
            )
            expect(pageRes.status).toBe(200)
            pageHtml = await pageRes.text()
          }, 120_000)

          it('reports the sandbox as live and ready', () => {
            expect(sandboxId).toBeTruthy()
            expect(['ready', 'bootstrapping']).toContain(liveStatus)
          })

          it('reflects the live sandbox status and instance name on the user Sandboxes page', () => {
            expect(pageHtml).toContain(`Sandbox: ${liveStatus}`)
            expect(pageHtml).toContain(instanceName)
          })
        },
      )
    })
  }
})
