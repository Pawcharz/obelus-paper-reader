import './polyfills'
import './pdfSetup'
import { createRoot } from 'react-dom/client'
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core'
import { App } from './App'
import './styles.css'
import { applyTheme } from './theme'
import { loadSettings } from './settings'

// Light icons on both system bars, over the dark strips behind them (styles.css body::before/after).
if (Capacitor.isNativePlatform()) void SystemBars.setStyle({ style: SystemBarsStyle.Dark }).catch(() => {})

applyTheme(loadSettings().theme)

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
