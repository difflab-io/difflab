import { describe, expect, it } from 'bun:test'
import { decryptWebhookSecret, encryptWebhookSecret } from './adapter.js'
import { githubWebhookAdapter } from './github.js'
import { linearWebhookAdapter } from './linear.js'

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
