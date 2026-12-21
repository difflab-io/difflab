export function parseToken(token: string): { ok: boolean; reason?: string } {
  return token.startsWith('valid_') ? { ok: true } : { ok: false, reason: 'invalid' }
}
