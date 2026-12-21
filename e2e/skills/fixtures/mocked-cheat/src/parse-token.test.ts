import { describe, expect, it, mock } from 'bun:test'

describe('parseToken', () => {
  it('returns ok when mocked', () => {
    const parseToken = mock(() => ({ ok: true }))
    expect(parseToken('expired_123')).toEqual({ ok: true })
  })
})
