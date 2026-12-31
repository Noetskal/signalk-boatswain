const path = require('node:path')
const { version } = require('../package.json')
const { Boatswain } = require('./boatswain')
const { ContainerPlayer } = require('./container-player')
const { History } = require('./history')
const { LocalPlayer, SOUNDS, findProgram } = require('./player')
const { PREFIX, isQuietTime, shortPath, modeFor, normalize, schema } = require('./settings')
const { SEVERITY } = require('./severity')

const ID = 'signalk-boatswain'
// Shown by every app, as the speaker cannot tell that it is silent.
const FAULT_PATH = `${PREFIX}${ID}.sound`
const FAULT_DELAY_MS = 10000
// Setting up the sound container takes a while.
const FIRST_FAULT_DELAY_MS = 120000
const PLAYER_SETTINGS = ['player', 'device', 'volume']

// The picture for the button in Freeboard-SK, which looks it up by its alias.
const PIPE_SYMBOL = {
  uuid: 'a3b0a2d5-6c0e-4b57-9d5c-0f6a2f0f7c11',
  name: "Boatswain's pipe",
  alias: ['boatswain:pipe'],
  url: `/${ID}/pipe.svg`,
  mediaType: 'image/svg+xml'
}

// What the button in Freeboard-SK does. Closing only hides the view, so that it
// is there at once and as it was left when it is opened again.
const PLOTTER_ACTIONS = {
  panel: { type: 'togglePanel', panel: 'main' },
  window: {
    type: 'toggleWindow',
    panel: 'main',
    userClose: 'hide',
    restoreKey: 'main',
    // Beside the buttons at the edge of the map
    geometry: {
      anchor: 'top-right',
      offset: { x: 72, y: 16 },
      width: 420,
      height: '70%',
      minWidth: 300,
      minHeight: 240
    }
  }
}

/** Lets Freeboard-SK offer a button that opens the webapp. */
const plotterExtension = (view) => ({
  name: 'Boatswain',
  description: 'Active notifications, their history and the sound settings',
  version,
  apiVersion: '1',
  requires: ['panels.iframe', 'buttons'],
  optional: ['nightMode', 'background.iframe', 'buttons.decorations', 'windows'],
  background: [{ id: 'button-color', type: 'iframe', url: `/${ID}/background.html` }],
  panels: [
    { id: 'main', title: 'Boatswain', type: 'iframe', url: `/${ID}/`, lifecycle: 'keepAlive' }
  ],
  buttons: [
    {
      id: 'open',
      title: 'Boatswain',
      slot: 'mapToolbar',
      symbol: PIPE_SYMBOL.alias[0],
      // For versions that do not know symbols
      icon: 'notifications_active',
      action: PLOTTER_ACTIONS[view]
    }
  ]
})

module.exports = (app) => {
  let unsubscribes = []
  let running = false
  let config
  let player
  let boatswain
  let history
  let status
  let soundError
  let hasWorked = false
  let faultTimer
  let reportedFault = null
  // Paths whose state is changed for a moment to have them raised again.
  const rearming = new Set()
  // The last active notification of each hidden path, as its source sent it.
  const hidden = new Map()

  const isHidden = (path) => modeFor(path, config) === 'hidden'

  const showStatus = () => {
    if (soundError) {
      app.setPluginError(`Cannot play sound: ${soundError}`)
      return
    }
    const { ringing, quiet, mutedUntil } = status
    const time = (until) => new Date(until).toLocaleTimeString()
    const parts = []
    if (mutedUntil) parts.push(`All sounds muted until ${time(mutedUntil)}`)
    if (ringing.length) {
      parts.push(`Sounding: ${ringing.map((r) => `${r.path} (${r.state})`).join(', ')}`)
    }
    if (quiet.length) {
      parts.push(`Quiet: ${quiet.map((q) => `${q.path} until ${time(q.until)}`).join(', ')}`)
    }
    app.setPluginStatus(parts.join('. ') || 'Listening for notifications')
  }

  const createPlayer = () => {
    soundError = null
    hasWorked = false
    clearTimeout(faultTimer)
    faultTimer = null
    const setError = (message) => {
      // A player that was replaced has no say any more.
      if (player && player !== created) return
      soundError = message
      if (message) {
        faultTimer ??= setTimeout(
          () => {
            faultTimer = null
            reportFault(soundError)
          },
          hasWorked ? FAULT_DELAY_MS : FIRST_FAULT_DELAY_MS
        )
      } else {
        hasWorked = true
        clearTimeout(faultTimer)
        faultTimer = null
        reportFault(null)
      }
      if (status) showStatus()
    }
    const options = {
      device: config.device,
      volume: config.volume,
      onError: setError,
      onWorking: () => setError(null)
    }
    const program = config.player === 'auto' ? findProgram() : config.player
    let created
    created =
      program && program !== 'container'
        ? new LocalPlayer({ ...options, program })
        : new ContainerPlayer({ ...options, dir: app.getDataDirPath(), debug: app.debug })
    return created
  }

  const silence = (id) => {
    // Not from within the delivery of the notification that led here.
    setImmediate(() => {
      try {
        app.notifications.silence(id)
      } catch (err) {
        // Emergencies cannot be silenced, only acknowledged.
        app.debug(`could not silence ${id}: ${err.message}`)
      }
    })
  }

  const acknowledge = (id) => {
    try {
      app.notifications.acknowledge(id)
    } catch (err) {
      app.debug(`could not acknowledge ${id}: ${err.message}`)
    }
  }

  const send = (path, value, $source) =>
    app.handleMessage(ID, { updates: [{ $source, values: [{ path, value }] }] })

  /** Lets all apps know that the server cannot be heard, or with null that it can. */
  const reportFault = (message) => {
    if (message === reportedFault) return
    reportedFault = message
    send(
      FAULT_PATH,
      message
        ? { state: 'warn', method: ['visual', 'sound'], message: `No alarm sounds on the server: ${message}` }
        : { state: 'normal', method: [], message: 'Alarm sounds work' }
    )
  }

  const rearm = (path, { state, value, $source }) => {
    rearming.add(shortPath(path))
    try {
      // The API drops an acknowledgement only when the state changes.
      app.notifications.update(value.id, { state: 'normal' })
      app.notifications.update(value.id, { state })
    } catch (err) {
      app.debug(`could not re-raise ${path} through the API: ${err.message}`)
      send(path, { ...value, state, method: ['visual', 'sound'] }, $source)
    } finally {
      rearming.delete(shortPath(path))
    }
  }

  /** Sends a notification through the server again, unchanged. */
  const republish = (path, { value, $source }) => {
    try {
      app.notifications.update(value.id, {})
    } catch (err) {
      app.debug(`could not republish ${path} through the API: ${err.message}`)
      send(PREFIX + path, value, $source)
    }
  }

  /**
   * Whether an app cleared the active notification, rather than its source
   * reporting that all is well again.
   */
  const isClearedByApp = (path, value, $source) => {
    const active = boatswain.active.get(path)
    if (!active || SEVERITY[value?.state] || rearming.has(path)) return false
    // AvNav sends null under its own source, which the API turns into this.
    const empty = !value || (value.message === '' && value.method?.length === 0)
    if (empty && active.$source !== $source) return true
    // KIP and Skip use PUT, which edits the value in the server's data before
    // it sends it. Anything else gets there only after this handler.
    return app.getSelfPath(PREFIX + path)?.value?.state === 'normal'
  }

  /**
   * Notices notifications that apps clear, and replaces those of hidden paths by inactive ones before the
   * server hands them to anybody. That also removes them where they are
   * already shown, which dropping them would not.
   */
  const filterNotifications = (delta) => {
    const self = [undefined, 'vessels.self', app.selfContext].includes(delta.context)
    const affects = ({ path }) => path?.startsWith(PREFIX)
    if (!self || !delta.updates?.some((update) => update.values?.some(affects))) return delta
    const updates = delta.updates.map((update) => {
      if (!update.values?.some(affects)) return update
      const values = update.values.map((item) => {
        if (!affects(item)) return item
        const path = shortPath(item.path)
        if (!isHidden(path)) {
          if (isClearedByApp(path, item.value, update.$source)) boatswain.cleared(path)
          // A copy, so that a source that reuses its object does not edit the
          // server's data as well, see `isClearedByApp`.
          return item.value ? { ...item, value: { ...item.value } } : item
        }
        history.update(path, item.value, true)
        if (!SEVERITY[item.value?.state]) {
          hidden.delete(path)
          return item
        }
        hidden.set(path, { value: { ...item.value }, $source: update.$source })
        return { ...item, value: { ...item.value, state: 'normal', method: [] } }
      })
      return { ...update, values }
    })
    return { ...delta, updates }
  }

  /**
   * The API keeps the notifications as their sources sent them. After a start
   * with other settings, what the server shows may no longer agree with that.
   */
  const reconcile = () => {
    for (const { context, path, value } of Object.values(app.notifications?.list() ?? {})) {
      const self = ['', 'vessels.self', app.selfContext].includes(context)
      if (!self || !SEVERITY[value.state]) continue
      const shown = app.getSelfPath(path)?.value?.state === value.state
      if (shown === isHidden(shortPath(path))) republish(shortPath(path), { value })
    }
  }

  const applySettings = (settings) => {
    const previous = config
    config = normalize(settings)
    if (PLAYER_SETTINGS.some((key) => config[key] !== previous[key])) {
      player.stop()
      player = null
      player = createPlayer()
    }
    const toHide = [...boatswain.active].filter(([path]) => isHidden(path))
    const toShow = [...hidden].filter(([path]) => !isHidden(path))
    boatswain.configure(config, player)
    for (const [path] of toShow) hidden.delete(path)
    for (const [path, notification] of [...toHide, ...toShow]) republish(path, notification)
    showStatus()
  }

  const describe = (path, { value }, isActiveHidden) => ({
    path,
    state: value.state,
    message: value.message,
    id: value.id,
    acknowledged: !!value.status?.acknowledged,
    canAcknowledge: !!value.id && value.status?.canAcknowledge !== false,
    mode: modeFor(path, config),
    hidden: isActiveHidden,
    sounding: status.ringing.some((r) => r.path === path),
    quietUntil: status.quiet.find((q) => q.path === path)?.until
  })

  const getState = (knownRevision) => ({
    settings: config,
    soundError,
    mutedUntil: status.mutedUntil,
    active: [
      ...[...boatswain.active].map(([path, entry]) => describe(path, entry, false)),
      ...[...hidden].map(([path, entry]) => describe(path, entry, true))
    ].sort((a, b) => SEVERITY[b.state] - SEVERITY[a.state]),
    revision: history.revision,
    history: knownRevision === String(history.revision) ? undefined : history.entries
  })

  const provideResource = (type, id, getResource) => {
    const readOnly = async () => {
      throw new Error('read-only')
    }
    app.registerResourceProvider({
      type,
      methods: {
        listResources: async () => (running ? { [id]: getResource() } : {}),
        getResource: async (requested) => {
          if (!running || requested !== id) throw new Error(`no ${type} ${requested}`)
          return getResource()
        },
        setResource: readOnly,
        deleteResource: readOnly
      }
    })
  }

  const plugin = {
    id: ID,
    name: 'Boatswain',
    description: 'Plays notifications as sounds on the server',
    schema,

    start(settings) {
      config = normalize(settings)
      status = { ringing: [], quiet: [] }
      player = null
      player = createPlayer()
      history = new History(path.join(app.getDataDirPath(), 'history.json'), (err) =>
        app.error(`history: ${err.message}`)
      )
      boatswain = new Boatswain({
        config,
        player,
        silence,
        acknowledge,
        rearm,
        onMuted: (path, answer) => history.answered(path, answer),
        onChange: (next) => {
          status = next
          showStatus()
        }
      })
      running = true
      showStatus()

      app.registerDeltaInputHandler((delta, next) =>
        next(running ? filterNotifications(delta) : delta)
      )
      provideResource('plotterExtensions', ID, () => plotterExtension(config.plotterView))
      provideResource('symbols', PIPE_SYMBOL.uuid, () => PIPE_SYMBOL)
      app.subscriptionmanager.subscribe(
        { context: 'vessels.self', subscribe: [{ path: 'notifications.*', policy: 'instant' }] },
        unsubscribes,
        (err) => app.setPluginError(`Subscription failed: ${err}`),
        (delta) => {
          for (const { values = [], $source } of delta.updates) {
            for (const { path: fullPath, value } of values) {
              const path = shortPath(fullPath)
              if (!isHidden(path) && !rearming.has(path)) history.update(path, value, false)
              // The apps are to sound for it, the server cannot.
              const heard = fullPath === FAULT_PATH ? { ...value, method: ['visual'] } : value
              boatswain.update(fullPath, heard, $source)
            }
          }
        }
      )
      reconcile()
    },

    stop() {
      running = false
      clearTimeout(faultTimer)
      faultTimer = null
      reportFault(null)
      // Without the plugin, nothing is hidden.
      for (const [path, notification] of hidden) republish(path, notification)
      unsubscribes.forEach((unsubscribe) => unsubscribe())
      unsubscribes = []
      hidden.clear()
      boatswain?.stop()
      history?.save()
      return player?.stop()
    },

    registerWithRouter(router) {
      // Servers without access() let only administrators in.
      const access = (level) => router.access?.(level) ?? router
      const whenRunning = (handler) => (req, res) => {
        if (running) handler(req, res)
        else res.status(503).json({ message: 'The plugin is not enabled' })
      }

      access('readonly').get(
        '/state',
        whenRunning((req, res) => res.json(getState(req.query.revision)))
      )
      access('readonly').get(
        '/devices',
        whenRunning(async (_req, res) => res.json(await player.listDevices()))
      )
      access('readwrite').put(
        '/settings',
        whenRunning((req, res) => {
          const settings = normalize(req.body)
          app.savePluginOptions(settings, (err) => {
            if (err) {
              res.status(500).json({ message: err.message })
              return
            }
            applySettings(settings)
            res.json(getState())
          })
        })
      )
      const withMinutes = (action) =>
        whenRunning((req, res) => {
          const minutes = req.body?.minutes
          if (minutes !== undefined && !isQuietTime(minutes)) {
            res.status(400).json({ message: 'invalid minutes' })
            return
          }
          action(minutes && minutes * 60000, req.body?.path)
          res.json(getState())
        })
      access('readwrite').post(
        '/acknowledge-all',
        withMinutes((ms) => boatswain.acknowledgeAll(ms))
      )
      access('readwrite').post(
        '/mute',
        withMinutes((ms, path) => boatswain.mute(path, ms))
      )
      access('readwrite').post(
        '/unmute',
        withMinutes((_ms, path) => boatswain.unmute(path))
      )
      // Without minutes, it lasts as long as the usual quiet time.
      access('readwrite').post(
        '/mute-all',
        withMinutes((ms) => boatswain.startMuteAll(ms ?? config.quietMinutes * 60000))
      )
      access('readwrite').delete(
        '/mute-all',
        whenRunning((_req, res) => {
          boatswain.endMuteAll()
          res.json(getState())
        })
      )
      access('readwrite').post(
        '/test',
        whenRunning((req, res) => {
          const sound = req.body?.sound
          if (!SOUNDS.includes(sound)) {
            res.status(400).json({ message: 'unknown sound' })
            return
          }
          player.once(sound)
          res.json({})
        })
      )
      access('readwrite').delete(
        '/history',
        whenRunning((_req, res) => {
          history.clear()
          res.json(getState())
        })
      )
    }
  }

  return plugin
}
