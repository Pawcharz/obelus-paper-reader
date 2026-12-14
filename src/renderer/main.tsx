import { createRoot } from 'react-dom/client'
import { App } from './App'
import { installUsageCapture } from './usageLog'
import { installPerfMonitor } from './perf'

installUsageCapture()
installPerfMonitor()
import './styles.css'

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
