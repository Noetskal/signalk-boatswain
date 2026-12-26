const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const RATE = 44100
const RETRY_MS = 5000
const WAV_HEADER_BYTES = 44
const SOUNDS = ['alert', 'warn', 'alarm', 'emergency']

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
function findProgram(names = Object.keys(PROGRAMS)) {
  const dirs = (process.env.PATH || '').split(path.delimiter)
  return names.find((name) =>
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

/** Holds the one sound that is to be heard; subclasses make it audible in play(). */
class Player {
  constructor({ onError, onRecovered }) {
    this.onError = onError
    this.onRecovered = onRecovered
    this.failed = false
    /** @type {{ name: string, loop: boolean } | null} */
    this.wanted = null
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

  fail(message) {
    if (this.failed && message === this.message) return
    this.failed = true
    this.message = message
    this.onError(message)
  }

  recover() {
    if (!this.failed) return
    this.failed = false
    this.onRecovered()
  }
}

/** Plays through a program on this machine, looping without gaps. */
class LocalPlayer extends Player {
  constructor({ program, device, volume = 100, ...callbacks }) {
    super(callbacks)
    this.program = program
    this.device = device
    this.sounds = Object.fromEntries(SOUNDS.map((name) => [name, loadSound(name, volume)]))
    this.child = null
    this.retryTimer = null
    if (!findProgram([program])) this.fail(`${program} is not installed`)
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
    const { program } = this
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
      else if (reason) this.failJob(job, `${program}: ${stderr.trim().split('\n').pop() || reason}`)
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

  failJob(job, message) {
    this.fail(message)
    if (job.loop) this.retryTimer = setTimeout(() => this.start(), RETRY_MS)
    else this.wanted = null
  }
}

module.exports = { Player, LocalPlayer, PROGRAMS, SOUNDS, RATE, findProgram, loadSound }
