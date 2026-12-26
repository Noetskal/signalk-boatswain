const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { Player, SOUNDS, SILENCE, RATE, explain, loadSound, parseDevices } = require('./player')

const NAME = 'signalk-boatswain'
const IMAGE = 'docker.io/library/ubuntu'
const TAG = '26.04'
const MOUNT = '/boatswain'
const BEAT_MS = 2000
// Rarely while nothing sounds, as the files may be on an SD card.
const IDLE_COMMAND_MS = 30000
// The container falls silent by itself when Signal K stops renewing a command.
const COMMAND_LIFETIME_S = 10
const MISSED_BEATS = 3
const MANAGER_POLL_MS = 2000
const MANAGER_GRACE_MS = 30000
const SETUP_RETRY_MS = 30000

// Plugins restart faster than containers, so their calls must not overlap.
let queue = Promise.resolve()
const enqueue = (task) => (queue = queue.then(task, task))

/**
 * Plays in a container of its own, for a Signal K that runs in a container
 * without sound. Both sides share a directory:
 *
 *   command  "<number> loop|once|stop <sound> <expiry, epoch seconds> <device>"
 *   status   "<number> <expiry> checking|ready|playing|failed|installing <message>"
 *   devices  the output of `aplay -l`
 *
 * While nothing sounds, the container checks by itself whether the device works.
 * The status repeats the number and expiry of the last command seen, which
 * tells that the container is alive.
 */
class ContainerPlayer extends Player {
  constructor({ dir, device, volume = 100, debug, ...callbacks }) {
    super(callbacks)
    this.dir = dir
    this.device = device || 'default'
    this.debug = debug
    this.stopping = new AbortController()
    this.setupError = null
    this.number = Date.now()
    this.expiry = 0
    this.missed = 0
    this.beatTimer = null

    fs.mkdirSync(dir, { recursive: true })
    for (const name of SOUNDS) {
      fs.writeFileSync(path.join(dir, `${name}.raw`), loadSound(name, volume))
    }
    fs.writeFileSync(path.join(dir, 'silence.raw'), SILENCE)
    fs.copyFileSync(path.join(__dirname, 'container.sh'), path.join(dir, 'container.sh'))
    for (const name of ['status', 'devices']) fs.rmSync(path.join(dir, name), { force: true })
    this.send()
    enqueue(() => this.setUp()).catch((err) => {
      if (!this.stopping.signal.aborted) throw err
    })
  }

  /** Keeps trying, as after a power-up the network may come up last. */
  async setUp() {
    const { signal } = this.stopping
    for (;;) {
      try {
        await this.ensureContainer(await this.findManager(signal))
        this.setupError = null
        return
      } catch (err) {
        signal.throwIfAborted()
        this.failSetup(`sound container: ${err.message}`)
        await sleep(SETUP_RETRY_MS, null, { signal })
      }
    }
  }

  failSetup(message) {
    this.setupError = message
    this.fail(message)
  }

  async ensureContainer(containers) {
    const mount = await containers.resolveHostPath(this.dir)
    if (!mount) throw new Error(`${this.dir} is not on a volume of the Signal K container`)
    const dir = path.posix.join(MOUNT, mount.subPath)
    await containers.ensureRunning(
      NAME,
      {
        image: IMAGE,
        tag: TAG,
        command: ['bash', `${dir}/container.sh`, dir, `${RATE}`],
        volumes: { [MOUNT]: mount.source },
        devices: ['/dev/snd'],
        groupAdd: ['audio'],
        // The image's root installs the player.
        user: false,
        restart: 'unless-stopped'
      },
      {
        pluginId: NAME,
        onContainerLog: (line) => this.debug(`[container] ${line}`)
      }
    )
  }

  /** Plugins start in any order, so the manager may appear later. */
  async findManager(signal) {
    const start = Date.now()
    for (;;) {
      const containers = globalThis.__signalk_containerManager
      if (containers) {
        await containers.whenReady()
        if (containers.getRuntime()) return containers
      }
      if (Date.now() - start > MANAGER_GRACE_MS) {
        this.failSetup(
          containers
            ? 'the Container Manager plugin found neither Podman nor Docker'
            : 'install alsa-utils or, if Signal K runs in a container, the Container Manager plugin (signalk-container)'
        )
      }
      await sleep(MANAGER_POLL_MS, null, { signal })
    }
  }

  play(wanted) {
    this.wanted = wanted
    this.number++
    this.missed = 0
    this.send()
  }

  send() {
    clearTimeout(this.beatTimer)
    const { wanted } = this
    const action = wanted ? (wanted.loop ? 'loop' : 'once') : 'stop'
    this.sentAt = Date.now()
    this.expiry = Math.floor(Date.now() / 1000) + COMMAND_LIFETIME_S
    const line = [this.number, action, wanted?.name ?? '-', this.expiry, this.device].join(' ')
    const file = path.join(this.dir, 'command')
    fs.writeFileSync(`${file}.new`, `${line}\n`)
    fs.renameSync(`${file}.new`, file)
    this.scheduleBeat()
  }

  scheduleBeat() {
    if (this.stopping.signal.aborted) return
    this.beatTimer = setTimeout(() => this.beat(), BEAT_MS)
  }

  /** Renews the command and checks that the container follows it. */
  beat() {
    const status = this.readStatus()
    if (status.number === this.number && status.expiry === this.expiry) {
      this.missed = 0
      if (status.state === 'failed') this.fail(explain(status.message))
      else if (status.state !== 'checking') this.works()
      if (!this.wanted?.loop && status.state !== 'playing') this.wanted = null
    } else if (++this.missed >= MISSED_BEATS) {
      this.fail(
        this.setupError ??
          (status.state === 'installing'
            ? `sound container is being set up. ${status.message}`
            : 'sound container does not respond')
      )
    }
    if (this.wanted || Date.now() - this.sentAt > IDLE_COMMAND_MS) this.send()
    else this.scheduleBeat()
  }

  async listDevices() {
    try {
      return parseDevices(fs.readFileSync(path.join(this.dir, 'devices'), 'utf8'))
    } catch {
      return null
    }
  }

  readStatus() {
    try {
      const line = fs.readFileSync(path.join(this.dir, 'status'), 'utf8').trim()
      const [number, expiry, state, ...message] = line.split(' ')
      return { number: Number(number), expiry: Number(expiry), state, message: message.join(' ') }
    } catch {
      return {}
    }
  }

  async stop() {
    this.stopping.abort()
    this.play(null)
    await enqueue(async () => {
      await globalThis.__signalk_containerManager?.stop(NAME)
    }).catch((err) => this.debug(`could not stop the container: ${err.message}`))
  }
}

module.exports = { ContainerPlayer }
