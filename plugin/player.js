const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const RATE = 44100
const RETRY_MS = 5000
const WAV_HEADER_BYTES = 44

// Every program reads raw 16-bit mono samples from stdin. Feeding a loop into
// one running process avoids the gaps of restarting it for each repetition.
const PROGRAMS = {
  aplay: (device) => [
    '-q', '-t', 'raw', '-f', 'S16_LE', '-r', `${RATE}`, '-c', '1',
    ...(device ? ['-D', device] : [])
  ],
  paplay: (device) => [
    '--raw', '--format=s16le', `--rate=${RATE}`, '--channels=1',
    ...(device ? [`--device=${device}`] : [])
  ],
  play: () => [
    '-q', '-t', 'raw', '-r', `${RATE}`, '-e', 'signed', '-b', '16', '-c', '1', '-'
  ]
}
const NO_PROGRAM = `no audio player found, install one of: ${Object.keys(PROGRAMS).join(', ')}`

function findProgram() {
  const dirs = (process.env.PATH || '').split(path.delimiter)
  return Object.keys(PROGRAMS).find((name) =>
    dirs.some((dir) => {
      try {
        fs.accessSync(path.join(dir, name), fs.constants.X_OK)
        return true
      } catch {
        return false
      }
    })
  )
}

function loadSound(name, volume) {
  const file = path.join(__dirname, '..', 'sounds', `${name}.wav`)
  const pcm = fs.readFileSync(file).subarray(WAV_HEADER_BYTES)
  const scaled = Buffer.alloc(pcm.length)
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    scaled.writeInt16LE(Math.round((pcm.readInt16LE(i) * volume) / 100), i)
  }
  return scaled
}

/** Plays one sound at a time, either once or as a gapless loop. */
class Player {
  constructor({ program, device, volume = 100, onError, onRecovered }) {
    this.program = program
    this.device = device
    this.onError = onError
    this.onRecovered = onRecovered
    this.failed = false
    this.sounds = {}
    for (const name of ['alert', 'warn', 'alarm', 'emergency']) {
      this.sounds[name] = loadSound(name, volume)
    }
    this.wanted = null
    this.child = null
    this.retryTimer = null
  }

  /** Reports a missing player at once instead of at the first alarm. */
  check() {
    if (!this.program && !findProgram()) this.onError(NO_PROGRAM)
  }

  loop(name) {
    if (this.wanted?.loop && this.wanted.name === name) return
    this.play({ name, loop: true })
  }

  /** A single sound never interrupts a loop. */
  once(name) {
    if (this.wanted?.loop) return
    this.play({ name, loop: false })
  }

  /** Ends a loop; a single sound may finish. */
  stopLoop() {
    if (this.wanted?.loop) this.play(null)
  }

  stop() {
    this.play(null)
  }

  play(wanted) {
    this.wanted = wanted
    clearTimeout(this.retryTimer)
    // The next sound starts once the old process has released the device.
    if (this.child) this.child.kill('SIGKILL')
    else this.start()
  }

  start() {
    const job = this.wanted
    if (!job) return
    const program = this.program || findProgram()
    if (!program) {
      this.fail(job, NO_PROGRAM)
      return
    }

    const child = spawn(program, PROGRAMS[program](this.device), {
      stdio: ['pipe', 'ignore', 'pipe']
    })
    this.child = child
    let stderr = ''
    let ended = false
    const finish = (reason) => {
      if (ended) return
      ended = true
      this.child = null
      if (this.wanted !== job) this.start()
      else if (reason) this.fail(job, `${program}: ${stderr.trim().split('\n').pop() || reason}`)
      else {
        this.wanted = null
        this.recover()
      }
    }
    child.on('error', (err) => finish(err.message))
    child.on('close', (code) => finish(job.loop || code !== 0 ? `exited with code ${code}` : null))
    child.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-500)
    })
    // A killed player breaks the pipe; 'close' already covers that.
    child.stdin.on('error', () => {})

    const sound = this.sounds[job.name]
    if (!job.loop) {
      child.stdin.end(sound)
      return
    }
    const feed = () => {
      while (this.wanted === job && child.stdin.writable) {
        if (!child.stdin.write(sound)) return
      }
    }
    let drained = false
    child.stdin.on('drain', () => {
      // The player consumes samples, so it is working.
      if (!drained) this.recover()
      drained = true
      feed()
    })
    feed()
  }

  fail(job, message) {
    this.failed = true
    this.onError(message)
    if (job.loop) this.retryTimer = setTimeout(() => this.start(), RETRY_MS)
    else this.wanted = null
  }

  recover() {
    if (!this.failed) return
    this.failed = false
    this.onRecovered()
  }
}

module.exports = { Player, PROGRAMS }
