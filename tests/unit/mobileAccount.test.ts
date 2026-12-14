import { describe, expect, it } from 'vitest'
import { accountFromIdToken, phoneAccountAuthorId } from '../../src/mobile/googleAccount'

/** An unsigned token with these claims: the phone reads them, Android has checked the rest. */
function token(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`
}

describe('Google sign-in on the phone', () => {
  const now = Date.UTC(2026, 11, 8)
  const base = { iss: 'https://accounts.google.com', sub: '112100308350235675998', exp: now / 1000 + 3600 }

  it('reads the account and gives the same people/ folder as the desktop', () => {
    const a = accountFromIdToken(token({ ...base, email: 'a@example.com', name: 'Ada Ł' }), { email: '', name: '' }, now)
    expect(a).toEqual({ subject: '112100308350235675998', email: 'a@example.com', name: 'Ada Ł' })
    expect(phoneAccountAuthorId(a)).toBe('google-112100308350235675998')
  })

  it('takes name and email from Android when the token has none', () => {
    const a = accountFromIdToken(token(base), { email: 'b@example.com', name: 'B' }, now)
    expect(a.email).toBe('b@example.com')
    expect(a.name).toBe('B')
  })

  it('refuses tokens that are not Google sign-ins', () => {
    expect(() => accountFromIdToken(token({ ...base, iss: 'https://evil.example' }), { email: '', name: '' }, now)).toThrow(/not from Google/)
    expect(() => accountFromIdToken(token({ ...base, sub: '' }), { email: '', name: '' }, now)).toThrow(/no account/)
    expect(() => accountFromIdToken(token({ ...base, exp: now / 1000 - 3600 }), { email: '', name: '' }, now)).toThrow(/expired/)
    expect(() => accountFromIdToken('garbage', { email: '', name: '' }, now)).toThrow()
  })
})
