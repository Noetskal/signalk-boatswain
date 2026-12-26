const { PREFIX, shortPath, quietTimeFor, modeFor } = require('./settings')
const { SEVERITY } = require('./severity')

/**
 * Decides what is to be heard.
 *
 * Each active notification is in one of three modes:
 *   audible - it asks for sound
 *   muted   - it did, until somebody silenced or acknowledged it
 *   quiet   - its source never asked for sound
 *
 * Muting starts the quiet time of the path. The quiet time belongs to the path
 * and not to the notification, so it also covers a value that hovers around
 * its limit and keeps raising the same notification anew.
 */
class Boatswain {
  /**
   * @param player   loop(state), once(state), stopLoop()
   * @param silence  (id) => void, silences the notification for all clients
   * @param rearm    (path, notification) => void, makes it ask for sound again
   * @param onMuted  (path, 'silenced' | 'acknowledged') => void
   * @param onChange (status) => void
   */
  constructor({ config, player, silence, rearm, onMuted, onChange }) {
    this.config = config
    this.player = player
    this.silence = silence
    this.rearm = rearm
    this.onMuted = onMuted
    this.onChange = onChange
    this.active = new Map()
    this.quiet = new Map()
  }

  /** Applies new settings; a running quiet time keeps its length. */
  configure(config, player) {
    this.config = config
    this.player = player
    for (const entry of this.active.values()) {
      if (entry.mode !== 'muted' && !entry.sound) {
        entry.mode = config.ignoreMethod && !entry.flagged ? 'audible' : 'quiet'
      }
    }
    this.evaluate()
  }

  isSilent(path) {
    return modeFor(path, this.config) !== 'normal'
  }

  update(fullPath, value, $source) {
    const path = shortPath(fullPath)
    const severity = SEVERITY[value?.state]
    if (!severity) {
      this.active.delete(path)
      this.evaluate()
      return
    }

    const prev = this.active.get(path)
    const sound = !Array.isArray(value.method) || value.method.includes('sound')
    const acknowledged = !!value.status?.acknowledged
    const flagged = acknowledged || !!value.status?.silenced
    const entry = {
      state: value.state,
      severity,
      sound,
      acknowledged,
      flagged,
      mode: this.modeOf(prev, value.state, sound, flagged),
      value,
      $source
    }
    this.active.set(path, entry)

    if (entry.mode === 'muted') {
      if (prev?.mode !== 'muted' || (acknowledged && !prev.acknowledged)) {
        this.startQuietTime(path, severity)
        this.onMuted(path, acknowledged ? 'acknowledged' : 'silenced')
      }
      // Skip only edits the notification, which its source undoes with the
      // next update. The API keeps it silent for every client.
      if (!flagged && value.id) this.silence(value.id)
    } else if (entry.mode === 'audible') {
      if (severity > this.quiet.get(path)?.severity) this.endQuietTime(path)
      if (value.state === 'alert' && !prev && !this.quiet.has(path) && !this.isSilent(path)) {
        this.player.once('alert')
      }
    }
    this.evaluate()
  }

  modeOf(prev, state, sound, flagged) {
    if (sound) return 'audible'
    if (flagged) return prev?.mode === 'quiet' ? 'quiet' : 'muted'
    if (prev?.state === state && (prev.mode === 'muted' || prev.sound)) return 'muted'
    return this.config.ignoreMethod ? 'audible' : 'quiet'
  }

  startQuietTime(path, severity) {
    this.endQuietTime(path)
    const ms = quietTimeFor(path, this.config)
    const timer = setTimeout(() => this.quietTimeOver(path), ms)
    this.quiet.set(path, { severity, timer, until: Date.now() + ms })
  }

  endQuietTime(path) {
    clearTimeout(this.quiet.get(path)?.timer)
    this.quiet.delete(path)
  }

  quietTimeOver(path) {
    this.endQuietTime(path)
    const entry = this.active.get(path)
    // Still muted on the server, where it could not be acknowledged again.
    if (entry?.mode === 'muted' && entry.severity > SEVERITY.alert && !this.isSilent(path)) {
      this.rearm(PREFIX + path, entry)
    }
    this.evaluate()
  }

  evaluate() {
    const ringing = [...this.active]
      .filter(
        ([path, { mode, severity }]) =>
          mode === 'audible' &&
          severity > SEVERITY.alert &&
          !this.quiet.has(path) &&
          !this.isSilent(path)
      )
      .sort(([, a], [, b]) => b.severity - a.severity)
    if (ringing.length) this.player.loop(ringing[0][1].state)
    else this.player.stopLoop()

    this.onChange({
      ringing: ringing.map(([path, { state }]) => ({ path, state })),
      quiet: [...this.quiet].map(([path, { until }]) => ({ path, until }))
    })
  }

  stop() {
    for (const path of [...this.quiet.keys()]) this.endQuietTime(path)
    this.active.clear()
  }
}

module.exports = { Boatswain }
