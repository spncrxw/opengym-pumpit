// Pump It: what main.jsx starts. The portal bridge, and the staff banner in a root of its own so
// no upstream layout has to change for it.

import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { startPumpitBridge } from './bridge.js'
import { OFF_MODULES, setPumpit } from './features.js'
import StaffBanner from './StaffBanner.jsx'
import { setUnavailableModules } from '../../../upstream/frontend/src/lib/modules.js'

export function startPumpit(doc = document) {
  setPumpit(true)
  setUnavailableModules(OFF_MODULES)
  const host = doc.createElement('div')
  host.id = 'pumpit-banner'
  doc.body.appendChild(host)
  createRoot(host).render(createElement(StaffBanner))

  return startPumpitBridge()
}
