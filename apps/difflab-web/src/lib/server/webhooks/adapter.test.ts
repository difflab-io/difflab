import { describe, expect, it } from 'bun:test'
import { signStandardWebhookHeaders } from './standard.js'
import {
  BOT_ORIGIN_MARKER,
  buildRedactedPayloadSummary,
  decryptWebhookSecret,
  detectBotOriginMarker,
  encryptWebhookSecret,
} from './adapter.js'
import { githubWebhookAdapter } from './github.js'
import { linearWebhookAdapter } from './linear.js'
import { standardWebhookAdapter } from './standard.js'

// Tests -----------------------------------------------------------------------
describe('given OSS-backed webhook secret encryption and provider adapters', () => {
  describe('when encrypting and decrypting webhook signing secrets via jose', () => {
    it('then round-trips compact JWE secrets and rejects wrong keys', async () => {
      const ciphertext = await encryptWebhookSecret('whsec_test_123', 'master-key-a')
      expect(ciphertext.split('.')).toHaveLength(5)
      expect(await decryptWebhookSecret(ciphertext, 'master-key-a')).toBe('whsec_test_123')
      await expect(decryptWebhookSecret(ciphertext, 'wrong-key')).rejects.toThrow()
    })
  })

  describe('when verifying GitHub signatures via @octokit/webhooks-methods', () => {
    it('then accepts valid sha256 signatures and rejects invalid ones', async () => {
      const body = Buffer.from(JSON.stringify({ zen: 'hello' }), 'utf8')
      const sig = await githubWebhookAdapter.signPayload(body, 'gh-secret')
      const validHeaders = new Headers({ 'x-hub-signature-256': sig })
      const badHeaders = new Headers({ 'x-hub-signature-256': 'sha256=deadbeef' })

      expect(await githubWebhookAdapter.verifySignature(body, validHeaders, 'gh-secret')).toBe(true)
      expect(await githubWebhookAdapter.verifySignature(body, badHeaders, 'gh-secret')).toBe(false)
    })

    it('then detects bot actors and origin markers and redacts secrets in payload summaries', () => {
      const body = Buffer.from(
        JSON.stringify({
          action: 'created',
          sender: { id: 1, login: 'difflab[bot]', type: 'Bot' },
          repository: {
            full_name: 'difflab-io/difflab',
            clone_url: 'https://user:ghp_secret123456@github.com/difflab-io/difflab.git',
          },
          issue: { number: 42 },
          comment: {
            body: `Automated note ${BOT_ORIGIN_MARKER} token=ghp_abcdef1234567890`,
          },
        }),
        'utf8',
      )
      const event = githubWebhookAdapter.parseEvent(
        body,
        new Headers({ 'x-github-event': 'issue_comment', 'x-github-delivery': 'del-1' }),
      )
      expect(event.isBotActor).toBe(true)
      expect(event.hasOriginMarker).toBe(true)
      expect(
        detectBotOriginMarker(['clean text'], new Headers({ 'x-difflab-bot-origin': '1' })),
      ).toBe(true)

      const summary = buildRedactedPayloadSummary(event)
      expect(summary.repoUrl).not.toContain('ghp_secret123456')
      expect(summary.prompt).not.toContain('ghp_abcdef1234567890')
    })
  })

  describe('when verifying Standard Webhooks via standardwebhooks', () => {
    it('then verifies signed headers and rejects tampered payloads', async () => {
      const body = Buffer.from(
        JSON.stringify({
          type: 'pr.opened',
          externalRef: 'acme/repo#7',
          prompt: 'Review PR #7',
          actor: { id: 'u1', handle: 'alice', type: 'user' },
        }),
        'utf8',
      )
      const signed = signStandardWebhookHeaders(body, 'std-webhook-secret')
      const headers = new Headers(signed)
      expect(
        await standardWebhookAdapter.verifySignature(body, headers, 'std-webhook-secret'),
      ).toBe(true)
      expect(
        await standardWebhookAdapter.verifySignature(
          Buffer.from('{"tampered":true}'),
          headers,
          'std-webhook-secret',
        ),
      ).toBe(false)

      const parsed = standardWebhookAdapter.parseEvent(body, headers)
      expect(parsed.provider).toBe('standard')
      expect(parsed.eventType).toBe('standard.pr.opened')
      expect(parsed.externalRef).toBe('acme/repo#7')
      expect(parsed.isBotActor).toBe(false)
    })
  })

  describe('when verifying Linear signatures and timestamps via @linear/sdk/webhooks', () => {
    it('then accepts fresh valid deliveries and rejects expired timestamps', async () => {
      const freshBody = Buffer.from(
        JSON.stringify({ type: 'Issue', action: 'create', webhookTimestamp: Date.now() }),
        'utf8',
      )
      const freshSig = await linearWebhookAdapter.signPayload(freshBody, 'lin-secret')
      expect(
        await linearWebhookAdapter.verifySignature(
          freshBody,
          new Headers({ 'linear-signature': freshSig }),
          'lin-secret',
        ),
      ).toBe(true)

      const staleBody = Buffer.from(
        JSON.stringify({
          type: 'Issue',
          action: 'create',
          webhookTimestamp: Date.now() - 120_000,
        }),
        'utf8',
      )
      const staleSig = await linearWebhookAdapter.signPayload(staleBody, 'lin-secret')
      expect(
        await linearWebhookAdapter.verifySignature(
          staleBody,
          new Headers({ 'linear-signature': staleSig }),
          'lin-secret',
        ),
      ).toBe(false)
    })
  })
})
