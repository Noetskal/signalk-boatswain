// Settings with a fixed choice, with the titles that Plugin Config shows for them.
const MODES = {
  normal: 'Show and play sound',
  silent: 'Show without sound',
  hidden: 'Turn off'
}
const PLAYERS = {
  auto: 'Automatic',
  container: 'Sound container',
  aplay: 'ALSA (aplay)',
  paplay: 'PulseAudio (paplay)',
  play: 'SoX (play)'
}
const PLOTTER_VIEWS = {
  panel: 'Side panel',
  window: 'Window on the map'
}
const MAX_QUIET_MINUTES = 7 * 24 * 60
const DEFAULTS = {
  quietMinutes: 10,
  volume: 100,
  player: 'auto',
  device: '',
  ignoreMethod: false,
  emergenciesBreakMute: false,
  hideTurnedOff: true,
  plotterView: 'panel',
  paths: []
}
const PREFIX = 'notifications.'

const shortPath = (path) => (path.startsWith(PREFIX) ? path.slice(PREFIX.length) : path)

/**
 * Returns what the settings of single paths say about `key` for a path, or
 * undefined: the exact entry wins, then the longest wildcard.
 */
function pathSetting(path, key, paths) {
  let value
  let bestRank = -1
  for (const entry of paths) {
    if (entry[key] === undefined) continue
    const wildcard = entry.path.endsWith('*')
    const matches = wildcard ? path.startsWith(entry.path.slice(0, -1)) : path === entry.path
    const rank = wildcard ? entry.path.length : Infinity
    if (matches && rank > bestRank) {
      value = entry[key]
      bestRank = rank
    }
  }
  return value
}

const quietTimeFor = (path, { quietMinutes, paths }) =>
  (pathSetting(path, 'quietMinutes', paths) ?? quietMinutes) * 60000
const modeFor = (path, { paths }) => pathSetting(path, 'mode', paths) ?? 'normal'

const isQuietTime = (value) => typeof value === 'number' && value > 0 && value <= MAX_QUIET_MINUTES

/** Fills in defaults and drops what is not valid, so the rest can rely on it. */
function normalize(settings = {}) {
  const { quietMinutes, volume, player, device, paths } = settings
  const { ignoreMethod, emergenciesBreakMute, hideTurnedOff, plotterView } = settings
  const byPath = new Map()
  for (const entry of Array.isArray(paths) ? paths : []) {
    const path = typeof entry?.path === 'string' ? shortPath(entry.path.trim()) : ''
    if (!path) continue
    byPath.set(path, {
      path,
      mode: Object.hasOwn(MODES, entry.mode) ? entry.mode : undefined,
      quietMinutes: isQuietTime(entry.quietMinutes) ? entry.quietMinutes : undefined
    })
  }
  return {
    quietMinutes: isQuietTime(quietMinutes) ? quietMinutes : DEFAULTS.quietMinutes,
    volume: volume >= 0 && volume <= 100 ? Number(volume) : DEFAULTS.volume,
    player: Object.hasOwn(PLAYERS, player) ? player : DEFAULTS.player,
    device: typeof device === 'string' ? device.trim() : DEFAULTS.device,
    ignoreMethod: ignoreMethod === true,
    emergenciesBreakMute: emergenciesBreakMute === true,
    hideTurnedOff: hideTurnedOff !== false,
    plotterView: Object.hasOwn(PLOTTER_VIEWS, plotterView) ? plotterView : DEFAULTS.plotterView,
    paths: [...byPath.values()]
  }
}

const titled = (choices) =>
  Object.entries(choices).map(([value, title]) => ({ const: value, title }))
const quietMinutesSchema = {
  type: 'number',
  exclusiveMinimum: 0,
  maximum: MAX_QUIET_MINUTES
}
const schema = {
  type: 'object',
  description: 'The Boatswain webapp offers the same settings, along with the history of notifications.',
  properties: {
    quietMinutes: {
      ...quietMinutesSchema,
      title: 'Quiet time after silencing or acknowledging (minutes)',
      description:
        'If the notification is still active afterwards, it sounds again. A higher state, such as warn turning into alarm, sounds at once.',
      default: DEFAULTS.quietMinutes
    },
    paths: {
      type: 'array',
      title: 'Path rules',
      items: {
        type: 'object',
        required: ['path'],
        properties: {
          path: {
            type: 'string',
            title: 'Path',
            description:
              'For example environment.depth.belowTransducer, or environment.depth.* for everything below it'
          },
          mode: {
            type: 'string',
            title: 'Notifications',
            description:
              'Turned off ones are hidden in every app, emergencies included. The history still lists them.',
            oneOf: titled(MODES),
            default: 'normal'
          },
          quietMinutes: { ...quietMinutesSchema, title: 'Quiet time (minutes), if different' }
        }
      }
    },
    ignoreMethod: {
      type: 'boolean',
      title: 'Also sound notifications that do not ask for sound',
      description:
        'Zones ask for sound only if their path has it set for the state. Some apps can mute only notifications that ask for sound.',
      default: DEFAULTS.ignoreMethod
    },
    emergenciesBreakMute: {
      type: 'boolean',
      title: 'New emergencies sound despite Mute all',
      description: 'Otherwise Mute all in the webapp also silences emergencies raised meanwhile.',
      default: DEFAULTS.emergenciesBreakMute
    },
    hideTurnedOff: {
      type: 'boolean',
      title: 'List turned off notifications only in the history',
      description: 'Otherwise the webapp also lists them, greyed out, among the active ones.',
      default: DEFAULTS.hideTurnedOff
    },
    plotterView: {
      type: 'string',
      title: 'Open in Freeboard-SK as',
      description: 'Takes effect once Freeboard-SK is reloaded.',
      oneOf: titled(PLOTTER_VIEWS),
      default: DEFAULTS.plotterView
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
        'Automatic uses a program on this machine if there is one, and otherwise a container run by the Container Manager plugin (signalk-container).',
      oneOf: titled(PLAYERS),
      default: DEFAULTS.player
    },
    device: {
      type: 'string',
      title: 'Audio device',
      description:
        'Empty for the default. The Boatswain webapp lists the connected devices. For aplay and container a name from "aplay -L", such as plughw:CARD=Headphones,DEV=0; for paplay the name of a sink.'
    }
  }
}

module.exports = { PREFIX, isQuietTime, shortPath, quietTimeFor, modeFor, normalize, schema }
