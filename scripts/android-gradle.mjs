// Runs the Android project's Gradle wrapper with the JDK and SDK found on this computer:
// JAVA_HOME / ANDROID_HOME if set, else the portable ones in %USERPROFILE%\.local (see docs/android.md).
// Usage: node scripts/android-gradle.mjs assembleDebug
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
const local = join(home, '.local')
const env = { ...process.env }

if (!env.JAVA_HOME) {
  const jdkDir = join(local, 'jdk')
  const jdk = existsSync(jdkDir) ? readdirSync(jdkDir).find((d) => d.startsWith('jdk-')) : undefined
  if (jdk) env.JAVA_HOME = join(jdkDir, jdk)
}
if (!env.ANDROID_HOME) {
  const sdk = join(local, 'android-sdk')
  if (existsSync(sdk)) env.ANDROID_HOME = sdk
}
if (!env.JAVA_HOME || !env.ANDROID_HOME) {
  console.error('Need a JDK (JAVA_HOME) and the Android SDK (ANDROID_HOME); see docs/android.md.')
  process.exit(1)
}

const android = resolve(import.meta.dirname, '..', 'android')
writeFileSync(join(android, 'local.properties'), `sdk.dir=${env.ANDROID_HOME.split('\\').join('/')}\n`)
const win = process.platform === 'win32'
const r = spawnSync(win ? `"${join(android, 'gradlew.bat')}"` : './gradlew', process.argv.slice(2), { cwd: android, env, stdio: 'inherit', shell: win })
if (r.error) console.error(`Could not run Gradle: ${r.error.message}`)
process.exit(r.status ?? 1)
