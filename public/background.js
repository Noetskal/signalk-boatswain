// Runs unseen in the chart plotter and colours the button by the highest active
// notification, also while the panel is closed.
import { connectExtension } from './vendor/plotterext-bus/extension.js'

const POLL_MS = 2000
// The plotter draws `style` in its own colours where custom ones do not fit.
const DECORATIONS = {
  alert: { style: 'active', colors: { bg: '#1f6fa8', fg: '#ffffff' } },
  warn: { style: 'warning', colors: { bg: '#ffc400', fg: '#1a1a1a' } },
  alarm: { style: 'alarm', colors: { bg: '#e65100', fg: '#ffffff' } },
  emergency: { style: 'alarm', colors: { bg: '#b00020', fg: '#ffffff' } }
}
const NONE = { style: null, colors: null }

let night = false
let highest
let shown
let revision = ''

async function decorate(host) {
  const { style, colors } = DECORATIONS[highest] ?? NONE
  // Bright colours would dazzle at night.
  const decoration = { style, colors: night ? null : colors }
  const key = JSON.stringify(decoration)
  if (key === shown) return
  await host.buttons.decorate(['open'], decoration)
  shown = key
}

async function refresh(host) {
  try {
    const response = await fetch(`/plugins/signalk-boatswain/state?revision=${revision}`)
    if (response.ok) {
      const state = await response.json()
      // Spares sending the history each time
      revision = state.revision
      // Sorted by the server, the highest first
      highest = state.active.find(({ hidden }) => !hidden)?.state
    }
    await decorate(host)
  } catch (err) {
    // The colour stays as it is until the server answers again.
    console.debug('button colour:', err)
  }
  setTimeout(() => refresh(host), POLL_MS)
}

const host = await connectExtension()
if (host.hasCapability('buttons.decorations')) {
  if (host.hasCapability('nightMode')) {
    const setNight = ({ enabled }) => {
      night = enabled === true
      decorate(host).catch((err) => console.debug('button colour:', err))
    }
    await host.subscribe(['nightMode.changed'], (_name, state) => setNight(state))
    setNight(await host.nightMode.get())
  }
  refresh(host)
}
