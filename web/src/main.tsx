import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initializeAuth } from './auth'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
void initializeAuth().catch(() => {
  console.error('Microsoft sign-in could not initialize. Use the recovery screen to retry.')
})
