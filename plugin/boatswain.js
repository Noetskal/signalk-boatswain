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
 *
 * Muting all silences everything that asks for sound until it ends, also what
 * is raised meanwhile. A setting lets emergencies raised meanwhile be heard.
 */
class Boatswain {
  /**
   * @param player   loop(state), once(state), stopLoop()
   * @param silence  (id) => void, silences the notification for all clients
   * @param acknowledge (id) => void, acknowledges it for all clients
   * @param rearm    (path, notification) => void, makes it ask for sound again
   * @param onMuted  (path, 'silenced' | 'acknowledged') => void
   * @param onChange (status) => void
   */
  constructor({ config, player, silence, acknowledge, rearm, onMuted, onChange }) {
    this.config = config
    this.player = player
    this.silence = silence
    this.acknowledge = acknowledge
    this.rearm = rearm
    this.onMuted = onMuted
    this.onChange = onChange
    this.active = new Map()
    this.quiet = new Map()
    // { until, timer, emergencies, silencing }: paths of the emergencies that
    // were active before, and of notifications on their way to being silenced
    this.muteAll = null
    // Quiet times that were chosen along with an acknowledgement
    this.chosenQuietTimes = new Map()
    // Paths that came back in their quiet time and are being silenced for all apps
    this.resilencing = new Set()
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
      this.chosenQuietTimes.delete(path)
      this.resilencing.delete(path)
      this.muteAll?.emergencies.delete(path)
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
      const resilenced = this.resilencing.delete(path) && !acknowledged && this.quiet.has(path)
      if (!resilenced && (prev?.mode !== 'muted' || (acknowledged && !prev.acknowledged))) {
        if (!acknowledged && this.muteAll?.silencing.has(path)) {
          this.quietUntilUnmuted(path, severity)
        } else {
          this.startQuietTime(path, severity, this.chosenQuietTimes.get(path))
          this.chosenQuietTimes.delete(path)
        }
        this.muteAll?.silencing.delete(path)
        this.onMuted(path, acknowledged ? 'acknowledged' : 'silenced')
      }
      // Skip only edits the notification, which its source undoes with the
      // next update. The API keeps it silent for every client.
      if (!flagged && value.id) this.silence(value.id)
    } else if (entry.mode === 'audible') {
      if (severity > this.quiet.get(path)?.severity) this.endQuietTime(path)
      const audible = !this.quiet.has(path) && !this.isSilent(path)
      if (this.quiet.has(path) && !prev) this.silenceAnew(path, entry)
      if (audible && this.isMutedByAll(path, severity)) this.silenceForAll(path, entry)
      else if (audible && value.state === 'alert' && !prev) this.player.once('alert')
    }
    this.evaluate()
  }

  modeOf(prev, state, sound, flagged) {
    if (sound) return 'audible'
    if (flagged) return prev?.mode === 'quiet' ? 'quiet' : 'muted'
    if (prev?.state === state && (prev.mode === 'muted' || prev.sound)) return 'muted'
    return this.config.ignoreMethod ? 'audible' : 'quiet'
  }

  /**
   * An app set the notification to normal, though its source has not. Starts
   * the quiet time, so that it does not sound again with the next update.
   */
  cleared(path) {
    const entry = this.active.get(path)
    if (!entry || entry.mode === 'quiet' || this.quiet.has(path)) return
    this.startQuietTime(path, entry.severity)
    this.onMuted(path, 'cleared')
  }

  /** Mutes a sounding notification for `ms`, or the quiet time of its path. */
  mute(path, ms = quietTimeFor(path, this.config)) {
    const entry = this.active.get(path)
    if (entry?.mode !== 'audible') return
    const { value, severity } = entry
    this.startQuietTime(path, severity, ms)
    if (value.id && severity < SEVERITY.emergency) {
      this.chosenQuietTimes.set(path, ms)
      this.silence(value.id)
    } else {
      // The API refuses to silence emergencies, so other clients go on.
      this.onMuted(path, 'silenced')
    }
    this.evaluate()
  }

  unmute(path) {
    if (this.quiet.has(path)) this.quietTimeOver(path)
  }

  /** @param ms quiet time for these notifications instead of that of their paths */
  acknowledgeAll(ms) {
    for (const [path, { value, severity, mode, acknowledged }] of [...this.active]) {
      if (acknowledged) {
        if (ms) this.startQuietTime(path, severity, ms)
      } else if (value.id && value.status?.canAcknowledge !== false) {
        if (ms && mode !== 'quiet') this.chosenQuietTimes.set(path, ms)
        this.acknowledge(value.id)
      }
    }
    this.evaluate()
  }

  startMuteAll(ms) {
    clearTimeout(this.muteAll?.timer)
    const isEmergency = ([, { severity }]) => severity === SEVERITY.emergency
    this.muteAll = {
      until: Date.now() + ms,
      timer: setTimeout(() => this.endMuteAll(), ms),
      emergencies: new Set([...this.active].filter(isEmergency).map(([path]) => path)),
      silencing: new Set()
    }
    for (const [path, entry] of [...this.active]) {
      const { mode, severity } = entry
      if (mode === 'audible' && !this.quiet.has(path) && !this.isSilent(path)) {
        if (this.isMutedByAll(path, severity)) this.silenceForAll(path, entry)
      }
    }
    this.evaluate()
  }

  endMuteAll() {
    clearTimeout(this.muteAll?.timer)
    this.muteAll = null
    const over = [...this.quiet].filter(([, { untilUnmuted }]) => untilUnmuted)
    for (const [path] of over) this.endQuietTime(path)
    for (const [path] of over) this.raiseAgain(path)
    this.evaluate()
  }

  isMutedByAll(path, severity) {
    if (!this.muteAll) return false
    if (severity < SEVERITY.emergency || !this.config.emergenciesBreakMute) return true
    return this.muteAll.emergencies.has(path)
  }

  /** Other clients would still sound it. The API refuses this for emergencies. */
  silenceForAll(path, { value, severity }) {
    if (!value.id || severity === SEVERITY.emergency) return
    this.muteAll.silencing.add(path)
    this.silence(value.id)
  }

  /** Raised anew in the quiet time: apps would sound it, the server does not. */
  silenceAnew(path, { value, severity }) {
    if (!value.id || severity === SEVERITY.emergency) return
    this.resilencing.add(path)
    this.silence(value.id)
  }

  quietUntilUnmuted(path, severity) {
    this.endQuietTime(path)
    this.quiet.set(path, { severity, untilUnmuted: true })
  }

  startQuietTime(path, severity, ms = quietTimeFor(path, this.config)) {
    this.endQuietTime(path)
    const timer = setTimeout(() => this.quietTimeOver(path), ms)
    this.quiet.set(path, { severity, timer, until: Date.now() + ms })
  }

  endQuietTime(path) {
    clearTimeout(this.quiet.get(path)?.timer)
    this.quiet.delete(path)
  }

  quietTimeOver(path) {
    const { severity } = this.quiet.get(path)
    if (this.isMutedByAll(path, severity)) {
      this.quietUntilUnmuted(path, severity)
      this.evaluate()
      return
    }
    this.endQuietTime(path)
    this.raiseAgain(path)
    this.evaluate()
  }

  raiseAgain(path) {
    const entry = this.active.get(path)
    // Still muted on the server, where it could not be acknowledged again.
    if (entry?.mode === 'muted' && entry.severity > SEVERITY.alert && !this.isSilent(path)) {
      this.rearm(PREFIX + path, entry)
    }
  }

  evaluate() {
    const ringing = [...this.active]
      .filter(
        ([path, { mode, severity }]) =>
          mode === 'audible' &&
          severity > SEVERITY.alert &&
          !this.quiet.has(path) &&
          !this.isMutedByAll(path, severity) &&
          !this.isSilent(path)
      )
      .sort(([, a], [, b]) => b.severity - a.severity)
    if (ringing.length) this.player.loop(ringing[0][1].state)
    else this.player.stopLoop()

    this.onChange({
      ringing: ringing.map(([path, { state }]) => ({ path, state })),
      quiet: [...this.quiet].map(([path, { until, untilUnmuted }]) => ({
        path,
        until: untilUnmuted ? this.muteAll.until : until
      })),
      mutedUntil: this.muteAll?.until
    })
  }

  stop() {
    clearTimeout(this.muteAll?.timer)
    this.muteAll = null
    for (const path of [...this.quiet.keys()]) this.endQuietTime(path)
    this.chosenQuietTimes.clear()
    this.resilencing.clear()
    this.active.clear()
  }
}

module.exports = { Boatswain }
