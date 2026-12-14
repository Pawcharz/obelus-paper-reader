/**
 * Light or dark colours for the phone: chosen in Settings, or the same as the phone's own setting.
 * styles.css keeps the dark palette under :root[data-theme='dark'].
 */
export type ThemeChoice = 'light' | 'dark' | 'system'

const dark = window.matchMedia('(prefers-color-scheme: dark)')
let current: ThemeChoice = 'system'

function apply(): void {
  const isDark = current === 'dark' || (current === 'system' && dark.matches)
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
}

dark.addEventListener('change', apply)

export function applyTheme(choice: ThemeChoice): void {
  current = choice
  apply()
}
