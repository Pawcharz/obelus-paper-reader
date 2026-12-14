import type { CapacitorConfig } from '@capacitor/cli'

/** The Android app: the web part from src/mobile, built to out/mobile (vite.mobile.config.ts). */
const config: CapacitorConfig = {
  appId: 'io.github.pawcharz.obelus',
  appName: 'Obelus',
  webDir: 'out/mobile',
  // Plugin calls carry whole notes files; logging each one slows the app down.
  loggingBehavior: 'none',
  plugins: {
    // The page draws under the status and navigation bars and pads itself (styles.css --safe-top),
    // so the dark top bar reaches up behind the status bar.
    SystemBars: { insetsHandling: 'css', initialViewportFitValueHint: 'cover' }
  },
  android: {
    // Papers' links open in the browser, not inside the app.
    allowMixedContent: false
  }
}

export default config
