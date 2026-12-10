import { describe, expect, it } from 'bun:test'
import { runGitHubAppPrFlowE2E } from '../common/github-app-pr.js'

// Setup -----------------------------------------------------------------------
const CLOUD_TARGETS = [
  {
    name: 'self-hosted',
    baseUrl: process.env.E2E_SELF_HOSTED_URL?.trim().replace(/\/+$/, '') ?? '',
    org: process.env.E2E_SELF_HOSTED_ORG?.trim() ?? '',
    bypassHeader: '',
    bypassValue: '',
  },
  {
    name: 'saas',
    baseUrl: process.env.DIFFLAB_E2E_BASE_URL?.trim().replace(/\/+$/, '') ?? '',
    org: process.env.DIFFLAB_E2E_ORG?.trim() ?? '',
    bypassHeader: process.env.DIFFLAB_E2E_BYPASS_HEADER?.trim() ?? '',
    bypassValue: process.env.DIFFLAB_E2E_BYPASS_VALUE?.trim() ?? '',
  },
] as const

const REAL_PR_ENABLED = Boolean(
  process.env.DIFFLAB_E2E_REAL_PR === '1' &&
  process.env.GITHUB_APP_ID &&
  process.env.GITHUB_APP_PRIVATE_KEY,
)
const REAL_PR_REPO = process.env.DIFFLAB_E2E_PR_REPO?.trim() || 'difflab-io/difflab-e2e'
const describeRealPr = REAL_PR_ENABLED ? describe : describe.skip

// Tests -----------------------------------------------------------------------
describe('When a user inspects synced remote flows', () => {
  for (const target of CLOUD_TARGETS) {
    const describeTarget = target.baseUrl && target.org ? describe : describe.skip

    describeTarget(`Given a ${target.name} deployment`, () => {
      it('serves the organization Flows page cleanly', async () => {
        const headers: Record<string, string> =
          target.bypassHeader && target.bypassValue
            ? { [target.bypassHeader]: target.bypassValue }
            : {}
        const res = await fetch(`${target.baseUrl}/${encodeURIComponent(target.org)}/flows`, {
          headers,
        })
        expect(res.status).toBeLessThan(500)
      }, 30_000)
    })
  }
})

describeRealPr('When an autonomous autospec flow completes against the E2E repository', () => {
  it('pushes a verified branch, opens a ready pull request, and posts automated review findings', async () => {
    const result = await runGitHubAppPrFlowE2E({
      repo: REAL_PR_REPO,
      appId: process.env.GITHUB_APP_ID!,
      privateKeyPem: process.env.GITHUB_APP_PRIVATE_KEY!,
    })
    expect(result.prNumber).toBeGreaterThan(0)
    expect(result.prUrl).toContain(`github.com/${REAL_PR_REPO}/pull/`)
    expect(result.botAuthor).toContain('[bot]')
    expect(result.reviewId).toBeGreaterThan(0)
  }, 120_000)
})
