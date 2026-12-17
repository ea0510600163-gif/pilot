import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import EdgeGlow from './components/computer/EdgeGlow'
import HudOverlay from './components/computer/HudOverlay'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.hash === '#edge' ? <EdgeGlow /> : <HudOverlay />}
  </StrictMode>
)
