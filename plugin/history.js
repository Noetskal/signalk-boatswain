const fs = require('node:fs')
const { SEVERITY } = require('./severity')

const MAX_ENTRIES = 500
// A value hovering around its limit makes one entry, not hundreds.
const MERGE_MS = 5 * 60000
// Boats run from SD cards, so changes are collected.
const SAVE_DELAY_MS = 60000

/**
 * One entry per episode, from the notification being raised to it clearing:
 * { path, state (highest), message, start, end, count, answer, answeredAt, hidden }
 * `end` is missing while the notification is active.
 */
class History {
  constructor(file, onError) {
    this.file = file
    this.onError = onError
    this.saveTimer = null
    this.revision = Date.now()
    this.entries = []
    // Was active when the plugin stopped, and is reported anew if it still is.
    this.interrupted = new Set()
    try {
      const { savedAt, entries } = JSON.parse(fs.readFileSync(file, 'utf8'))
      this.entries = entries
      for (const entry of entries) {
        if (entry.end) continue
        entry.end = savedAt
        this.interrupted.add(entry)
      }
    } catch (err) {
      if (err.code !== 'ENOENT') onError(err)
    }
  }

  /** Newest first. */
  find(path) {
    return this.entries.find((entry) => entry.path === path)
  }

  update(path, value, hidden) {
    const severity = SEVERITY[value?.state]
    let entry = this.find(path)
    if (!severity) {
      if (!entry || entry.end) return
      entry.end = Date.now()
      this.changed()
      return
    }

    const message = value.message ?? ''
    if (entry?.end && Date.now() - entry.end < MERGE_MS) {
      delete entry.end
      if (!this.interrupted.delete(entry)) entry.count++
    } else if (!entry || entry.end) {
      entry = { path, state: value.state, message, start: Date.now(), count: 1 }
      this.entries.unshift(entry)
      this.entries.length = Math.min(this.entries.length, MAX_ENTRIES)
    } else if (
      severity <= SEVERITY[entry.state] &&
      message === entry.message &&
      hidden === entry.hidden
    ) {
      return
    }
    if (severity >= SEVERITY[entry.state]) entry.state = value.state
    entry.message = message
    entry.hidden = hidden
    this.changed()
  }

  /** @param answer 'silenced' or 'acknowledged' */
  answered(path, answer) {
    const entry = this.find(path)
    if (!entry || entry.end) return
    entry.answer = answer
    entry.answeredAt = Date.now()
    this.changed()
  }

  clear() {
    this.entries = this.entries.filter((entry) => !entry.end)
    this.changed()
  }

  changed() {
    this.revision++
    this.saveTimer ??= setTimeout(() => this.save(), SAVE_DELAY_MS)
  }

  save() {
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    try {
      const data = JSON.stringify({ savedAt: Date.now(), entries: this.entries })
      fs.writeFileSync(`${this.file}.new`, data)
      fs.renameSync(`${this.file}.new`, this.file)
    } catch (err) {
      this.onError(err)
    }
  }
}

module.exports = { History, MERGE_MS }
