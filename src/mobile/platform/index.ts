import type { LibraryFs } from '../../shared/storage/fs'
import { androidFs } from './androidFs'
import { devFs } from './devFs'
import { isNative, LibraryFiles } from './native'

export { isNative } from './native'

/** The file access of the platform the app runs on. */
export function platformFs(): LibraryFs {
  return isNative() ? androidFs : devFs
}

/** Where browsing for the library starts. */
export async function storageRoot(): Promise<string> {
  if (!isNative()) return '/lib'
  try {
    return (await LibraryFiles.storageRoot()).path
  } catch {
    return '/storage/emulated/0'
  }
}

/** Whether the app can reach the library's folder at all; always so in the browser. */
export async function hasFileAccess(): Promise<boolean> {
  if (!isNative()) return true
  try {
    return (await LibraryFiles.hasAllFilesAccess()).granted
  } catch {
    return false
  }
}

export async function askFileAccess(): Promise<boolean> {
  if (!isNative()) return true
  return (await LibraryFiles.requestAllFilesAccess()).granted
}
