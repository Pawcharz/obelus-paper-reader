import type { IdentityInfo } from '../shared/types'

/**
 * How an identity of the library is named on the phone. Account names come from
 * `people/<id>.json`, which a computer signed in to the account writes into the library.
 */
export function describeIdentity(
  id: string,
  phoneId: string,
  names: Record<string, IdentityInfo>
): { title: string; detail: string; account: boolean } {
  if (id === phoneId) return { title: 'This phone', detail: "Kept apart from your computers' notes", account: false }
  const known = names[id]
  if (known) return { title: known.name || 'Google account', detail: known.email ? `${known.email} · Google account` : 'Google account', account: true }
  if (id.startsWith('google-')) {
    return { title: 'Google account', detail: 'Its name shows here once a computer signed in to it opens the library', account: true }
  }
  if (id.startsWith('phone-')) return { title: 'Another phone', detail: id, account: false }
  return { title: 'A computer, signed out', detail: id.slice(0, 8), account: false }
}
