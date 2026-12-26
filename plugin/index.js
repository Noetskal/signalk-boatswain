const { Boatswain } = require('./boatswain')
const { ContainerPlayer } = require('./container-player')
const { LocalPlayer, PROGRAMS, findProgram } = require('./player')

const DEFAULTS = { quietMinutes: 10, volume: 100, player: 'auto', ignoreMethod: false, paths: [] }
const MAX_QUIET_MINUTES = 7 * 24 * 60

module.exports = (app) => {
  let unsubscribes = []
  let player
  let boatswain

  const showStatus = ({ ringing, quiet }) => {
    if (player.failed) return
    const parts = []
    if (ringing.length) {
      parts.push(`Sounding: ${ringing.map((r) => `${r.path} (${r.state})`).join(', ')}`)
    }
    if (quiet.length) {
      const time = (until) => new Date(until).toLocaleTimeString()
      parts.push(`Quiet: ${quiet.map((q) => `${q.path} until ${time(q.until)}`).join(', ')}`)
    }
    app.setPluginStatus(parts.join('. ') || 'Listening for notifications')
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

  const rearm = (path, { state, value, $source }) => {
    try {
      // The API drops an acknowledgement only when the state changes.
      app.notifications.update(value.id, { state: 'normal' })
      app.notifications.update(value.id, { state })
    } catch (err) {
      app.debug(`could not re-raise ${path} through the API: ${err.message}`)
      app.handleMessage(plugin.id, {
        updates: [{ $source, values: [{ path, value: { ...value, state, method: ['visual', 'sound'] } }] }]
      })
    }
  }

  const plugin = {
    id: 'signalk-boatswain',
    name: 'Boatswain',
    description: 'Plays notifications as sounds on the server',

    schema: {
      type: 'object',
      properties: {
        quietMinutes: {
          type: 'number',
          title: 'Quiet time after silencing or acknowledging (minutes)',
          description:
            'If the notification is still active afterwards, it sounds again. A higher state, such as warn turning into alarm, sounds at once.',
          default: DEFAULTS.quietMinutes,
          exclusiveMinimum: 0,
          maximum: MAX_QUIET_MINUTES
        },
        paths: {
          type: 'array',
          title: 'Quiet time for single paths',
          items: {
            type: 'object',
            required: ['path', 'quietMinutes'],
            properties: {
              path: {
                type: 'string',
                title: 'Path',
                description:
                  'For example environment.depth.belowTransducer, or environment.depth.* for everything below it'
              },
              quietMinutes: {
                type: 'number',
                title: 'Quiet time (minutes)',
                default: DEFAULTS.quietMinutes,
                exclusiveMinimum: 0,
                maximum: MAX_QUIET_MINUTES
              }
            }
          }
        },
        ignoreMethod: {
          type: 'boolean',
          title: 'Also sound notifications that do not ask for sound',
          description:
            'Zones ask for sound only if their path has it set for the state. Skip can mute only notifications that ask for sound; use Freeboard-SK for the others.',
          default: DEFAULTS.ignoreMethod
        },
        volume: {
          type: 'number',
          title: 'Volume (%)',
          default: DEFAULTS.volume,
          minimum: 0,
          maximum: 100
        },
        player: {
          type: 'string',
          title: 'Audio player',
          description:
            'auto uses a program on this machine if there is one, and otherwise a container run by the Container Manager plugin (signalk-container).',
          enum: ['auto', ...Object.keys(PROGRAMS), 'container'],
          default: DEFAULTS.player
        },
        device: {
          type: 'string',
          title: 'Audio device',
          description:
            'Empty for the default. For aplay and container a name from "aplay -L", such as plughw:0; for paplay the name of a sink.'
        }
      }
    },

    start(settings) {
      const config = { ...DEFAULTS, ...settings }
      let status = { ringing: [], quiet: [] }
      const options = {
        device: config.device?.trim(),
        volume: config.volume,
        onError: (message) => app.setPluginError(`Cannot play sound: ${message}`),
        onRecovered: () => showStatus(status)
      }
      const program = config.player === 'auto' ? findProgram() : config.player
      player =
        program && program !== 'container'
          ? new LocalPlayer({ ...options, program })
          : new ContainerPlayer({ ...options, dir: app.getDataDirPath(), debug: app.debug })
      boatswain = new Boatswain({
        config,
        player,
        silence,
        rearm,
        onChange: (next) => {
          status = next
          showStatus(status)
        }
      })
      showStatus(status)

      app.subscriptionmanager.subscribe(
        { context: 'vessels.self', subscribe: [{ path: 'notifications.*', policy: 'instant' }] },
        unsubscribes,
        (err) => app.setPluginError(`Subscription failed: ${err}`),
        (delta) => {
          for (const { values = [], $source } of delta.updates) {
            for (const { path, value } of values) boatswain.update(path, value, $source)
          }
        }
      )
    },

    stop() {
      unsubscribes.forEach((unsubscribe) => unsubscribe())
      unsubscribes = []
      boatswain?.stop()
      return player?.stop()
    }
  }

  return plugin
}
