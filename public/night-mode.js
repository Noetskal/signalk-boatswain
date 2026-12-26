/** Follows the night mode of the chart plotter that shows this page in a panel. */
export async function followNightMode() {
  if (window.parent === window) return
  const { connectExtension } = await import('./vendor/plotterext-bus/extension.js')
  const show = ({ enabled }) => document.documentElement.classList.toggle('night', enabled === true)
  try {
    const host = await connectExtension()
    if (!host.hasCapability('nightMode')) return
    await host.subscribe(['nightMode.changed'], (_name, state) => show(state))
    show(await host.nightMode.get())
  } catch (err) {
    // Another page than a chart plotter may embed this one.
    console.debug('no night mode:', err)
  }
}
