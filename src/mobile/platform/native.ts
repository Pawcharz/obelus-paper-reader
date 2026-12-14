import { Capacitor, registerPlugin } from '@capacitor/core'

/**
 * The Android app's own file plugin (android/app/src/main/java/.../LibraryFilesPlugin.java).
 * Plain java.io on absolute paths, which works once "All files access" is granted, with a real
 * atomic rename for writes so FolderSync never picks up half a file.
 */
export interface LibraryFilesPlugin {
  readText(o: { path: string }): Promise<{ text: string }>
  readBase64(o: { path: string }): Promise<{ data: string }>
  writeText(o: { path: string; text: string }): Promise<void>
  writeBase64(o: { path: string; data: string }): Promise<void>
  list(o: { path: string }): Promise<{ items: { name: string; dir: boolean }[] }>
  mkdir(o: { path: string }): Promise<void>
  remove(o: { path: string }): Promise<void>
  rename(o: { from: string; to: string }): Promise<void>
  copy(o: { from: string; to: string }): Promise<void>
  stat(o: { path: string }): Promise<{ exists: boolean; dir: boolean; mtime: number; size: number }>
  /** Whether the app may read and write anywhere in shared storage ("All files access"). */
  hasAllFilesAccess(): Promise<{ granted: boolean }>
  /** Opens the system page where the person allows it; resolves when they come back. */
  requestAllFilesAccess(): Promise<{ granted: boolean }>
  /** The folder of shared storage, such as /storage/emulated/0. */
  storageRoot(): Promise<{ path: string }>
}

export const LibraryFiles = registerPlugin<LibraryFilesPlugin>('LibraryFiles')

export const isNative = (): boolean => Capacitor.isNativePlatform()

export const fileUrl = (path: string): string => Capacitor.convertFileSrc(`file://${path}`)

/** Sign in with Google (android/.../GoogleSignInPlugin.java): Google's ID token for the account chosen. */
export interface GoogleSignInPlugin {
  /** Whether this build has the Web client id sign-in needs. */
  configured(): Promise<{ configured: boolean }>
  /** Rejects with code CANCELLED, NO_ACCOUNT, NOT_CONFIGURED or FAILED. */
  signIn(): Promise<{ idToken: string; email: string; name: string }>
  signOut(): Promise<void>
}

export const GoogleSignIn = registerPlugin<GoogleSignInPlugin>('GoogleSignIn')

/** A file copied into the app's cache from a picker or a share, ready to go into the library. */
export interface IncomingFile {
  path: string
  name: string
  mime?: string | null
}

export type Shared = ({ kind: 'file' } & IncomingFile) | { kind: 'text'; text: string; subject?: string | null }

/** Files and links from outside, and the web (android/.../IncomingPlugin.java). */
export interface IncomingPlugin {
  pickFile(): Promise<IncomingFile | { cancelled: true }>
  /** What was shared to the app (Share → Obelus, or Open with), once; {} when nothing was. */
  takeShared(): Promise<Shared | Record<string, never>>
  addListener(event: 'shared', fn: () => void): Promise<{ remove: () => Promise<void> }>
  getText(o: { url: string }): Promise<{ status: number; text: string }>
  /** The PDF's path in the cache, or null when the download failed or was not a PDF. */
  downloadPdf(o: { url: string }): Promise<{ path: string | null }>
  cacheDir(): Promise<{ path: string }>
}

export const Incoming = registerPlugin<IncomingPlugin>('Incoming')

/** Reading handwriting on the phone, with ML Kit (android/.../HandwritingPlugin.java). */
export interface HandwritingPlugin {
  status(o: { language: string }): Promise<{ downloaded: boolean }>
  download(o: { language: string }): Promise<void>
  /** Strokes of [x, y, ms since 1970] points, in page units; best reading first. */
  recognize(o: { language: string; strokes: number[][][]; width?: number; height?: number; preContext?: string }): Promise<{ candidates: { text: string; score?: number }[] }>
}

export const Handwriting = registerPlugin<HandwritingPlugin>('Handwriting')
