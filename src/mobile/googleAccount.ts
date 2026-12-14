import { accountAuthorId } from '../shared/account'
import { GoogleSignIn, isNative } from './platform/native'

/** The Google account the phone is signed in to: the same fields the desktop keeps. */
export interface PhoneAccount {
  /** Google's stable id for the person (the ID token's "sub"), as on the desktop. */
  subject: string
  email: string
  name: string
}

/** The people/ folder of an account: the same as every computer signed in to it uses. */
export const phoneAccountAuthorId = (a: PhoneAccount): string => accountAuthorId({ provider: 'google', subject: a.subject })

/** The claims of an ID token, read without checking its signature (it came from Android itself). */
export function claimsOf(idToken: string): Record<string, unknown> {
  const part = idToken.split('.')[1]
  if (!part) throw new Error('Google sent no usable sign-in token')
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
}

/** The account in a Google ID token, checked as far as the phone can: issuer, expiry, an account id. */
export function accountFromIdToken(idToken: string, fallback: { email: string; name: string }, now = Date.now()): PhoneAccount {
  const c = claimsOf(idToken)
  const iss = String(c.iss ?? '')
  if (iss !== 'https://accounts.google.com' && iss !== 'accounts.google.com') throw new Error('The sign-in token is not from Google')
  if (typeof c.exp === 'number' && c.exp * 1000 < now - 5 * 60_000) throw new Error('The sign-in token has expired')
  const subject = typeof c.sub === 'string' ? c.sub : ''
  if (!subject) throw new Error('The sign-in token names no account')
  return {
    subject,
    email: typeof c.email === 'string' ? c.email : fallback.email,
    name: typeof c.name === 'string' ? c.name : fallback.name
  }
}

/** Whether sign-in can be offered: in the app, built with a client id. */
export async function signInAvailable(): Promise<boolean> {
  if (!isNative()) return false
  try {
    return (await GoogleSignIn.configured()).configured
  } catch {
    return false
  }
}

/** Asks Android to sign in. Resolves to null when the person cancels. */
export async function signInWithGoogle(): Promise<PhoneAccount | null> {
  try {
    const r = await GoogleSignIn.signIn()
    return accountFromIdToken(r.idToken, { email: r.email, name: r.name })
  } catch (e) {
    if ((e as { code?: string }).code === 'CANCELLED') return null
    throw e
  }
}

export async function signOutOfGoogle(): Promise<void> {
  if (isNative()) await GoogleSignIn.signOut().catch(() => undefined)
}
