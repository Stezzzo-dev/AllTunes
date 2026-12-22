import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { registerServiceWorker } from './pwa/register.js'
import { initInstallPrompt } from './pwa/install.js'
import './styles.css'

// Capture the browser's install prompt before React renders so Settings can
// offer an "Install app" button on Android and desktop browsers.
initInstallPrompt()

createRoot(document.getElementById('root')).render(
  <React.StrictMode><App /></React.StrictMode>
)

// The service worker makes the installed app shell load fast and show a clear
// offline message. It is skipped in development so Vite hot reload stays clean.
if (import.meta.env.PROD) registerServiceWorker()
