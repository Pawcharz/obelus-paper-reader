import type { PhoneAccount } from './googleAccount'
import type { ThemeChoice } from './theme'

/**
 * The phone's own settings, kept in the WebView's storage (they are per device, like the
 * desktop's settings.json, and are not part of the library).
 */
export interface MobileSettings {
  /** The library folder: an absolute path in shared storage, such as /storage/emulated/0/Paper Library. */
  libraryRoot: string
  /**
   * Whose notes this phone writes: a folder name under people/. Either an identity found in the
   * library (your account's, to share notes with the computers) or this phone's own.
   */
  authorId: string
  /** This phone's own identity, made on first start, for writing apart from the computers. */
  phoneId: string
  /** Shows the notes of the other identities in the library too, read only. */
  showOthers: boolean
  /** Text size of the notes list and editor. */
  noteTextSize: 'S' | 'M' | 'L'
  /** Light or dark colours, or the same as the phone's own setting. */
  theme: ThemeChoice
  /**
   * Pen: a pen writes notes by hand in the margins and marks text, as Pen mode on the computer;
   * a finger scrolls and selects. Typing: notes are typed, and a pen acts as a finger.
   */
  inputMode: 'pen' | 'typing'
  /** The Google account signed in to on this phone; notes are then written as it. */
  account: PhoneAccount | null
}

const KEY = 'obelus.mobile.settings'

function newPhoneId(): string {
  const r = crypto.getRandomValues(new Uint8Array(6))
  return `phone-${[...r].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

export function loadSettings(): MobileSettings {
  let saved: Partial<MobileSettings> = {}
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<MobileSettings>
  } catch {
    /* first start, or storage unavailable */
  }
  const phoneId = saved.phoneId || newPhoneId()
  const s: MobileSettings = {
    libraryRoot: saved.libraryRoot ?? '',
    authorId: saved.authorId ?? '',
    phoneId,
    showOthers: saved.showOthers ?? true,
    noteTextSize: saved.noteTextSize ?? 'M',
    theme: saved.theme ?? 'system',
    inputMode: saved.inputMode ?? 'typing',
    account: saved.account ?? null
  }
  if (!saved.phoneId) saveSettings(s)
  return s
}

export function saveSettings(s: MobileSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* nothing more to do */
  }
}
