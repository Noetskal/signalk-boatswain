const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ContainerPlayer } = require('../plugin/container-player')

// Runs the real container script, without a container and with a stand-in for aplay.
const LISTING = `**** List of PLAYBACK Hardware Devices ****
card 0: vc4hdmi0 [vc4-hdmi-0], device 0: MAI PCM i2s-hifi-0 [MAI PCM i2s-hifi-0]
  Subdevices: 1/1
  Subdevice #0: subdevice #0
card 2: Wireless [HyperX Cloud Alpha Wireless], device 0: USB Audio [USB Audio]`
const RECORDER = `#!/bin/bash
[ "$1" = -l ] && echo "$LISTING" && exit
[[ $(readlink /proc/$$/fd/0) = */silence.raw ]] && exec cat >/dev/null
echo $$ >>"$RUNS"
exec cat >/dev/null
`
let root, dir, runs, container, config, errors, worked, player

const until = async (condition) => {
  const end = Date.now() + 9000
  while (!condition()) {
    assert.ok(Date.now() < end, 'timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
const install = (script) => fs.writeFileSync(path.join(root, 'aplay'), script, { mode: 0o755 })
const pids = () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n') : [])
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const acknowledged = () => player.readStatus().number === player.number

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'boatswain-'))
  dir = path.join(root, 'config', 'data')
  runs = path.join(root, 'runs')
  install(RECORDER)
  errors = []
  worked = 0
  globalThis.__signalk_containerManager = {
    whenReady: async () => {},
    getRuntime: () => ({ runtime: 'podman' }),
    resolveHostPath: async () => ({ source: path.join(root, 'config'), subPath: 'data' }),
    ensureRunning: async (name, requested) => {
      config = requested
      const args = config.command.slice(1).map((a) => a.replace('/boatswain', path.join(root, 'config')))
      container = spawn('bash', args, {
        env: { PATH: `${root}:${process.env.PATH}`, RUNS: runs, LISTING },
        stdio: 'ignore'
      })
    },
    stop: async () => container.kill()
  }
  player = new ContainerPlayer({
    dir,
    debug: () => {},
    onError: (e) => errors.push(e),
    onWorking: () => worked++
  })
  await until(() => acknowledged() && worked)
})
afterEach(async () => {
  await player.stop()
  if (container.exitCode === null && !container.signalCode) await new Promise((resolve) => container.once('exit', resolve))
  delete globalThis.__signalk_containerManager
  fs.rmSync(root, { recursive: true })
})

test('requests the sound device', () => {
  assert.deepEqual(config.devices, ['/dev/snd'])
  assert.deepEqual(config.groupAdd, ['audio'])
})

test('a loop runs in one process until it is stopped', async () => {
  player.loop('emergency')
  await until(() => pids().length === 1)
  await new Promise((resolve) => setTimeout(resolve, 2500))
  assert.equal(pids().length, 1)
  assert.ok(alive(pids()[0]))
  player.stopLoop()
  await until(() => !alive(pids()[0]))
  assert.deepEqual(errors, [])
})

test('a single sound plays once', async () => {
  player.once('alert')
  await until(() => !player.wanted)
  assert.equal(pids().length, 1)
  assert.deepEqual(errors, [])
})

test('a loop falls silent when Signal K stops renewing it', async () => {
  player.loop('warn')
  await until(() => pids().length === 1)
  clearTimeout(player.beatTimer)
  const command = path.join(dir, 'command')
  fs.writeFileSync(command, fs.readFileSync(command, 'utf8').replace(` ${player.expiry} `, ' 1 '))
  await until(() => !alive(pids()[0]))
})

test('an error of aplay is reported and retried', async () => {
  install('#!/bin/bash\necho details >&2; echo device busy >&2; exit 1')
  player.loop('alarm')
  await until(() => errors.length)
  assert.deepEqual(errors, ['device busy'])
  worked = 0
  install(RECORDER)
  await until(() => worked)
})

test('an unplugged speaker is noticed without an alarm, and so is its return', async () => {
  install('#!/bin/bash\necho "aplay: main:850: audio open error: No such file or directory" >&2; exit 1')
  worked = 0
  player.device = 'plughw:CARD=Gone,DEV=0'
  player.send()
  await until(() => errors.length)
  assert.deepEqual(errors, ['the audio device is not connected'])
  assert.equal(worked, 0)
  install(RECORDER)
  await until(() => worked)
  assert.equal(pids().length, 0)
})

test('lists the devices by names that survive replugging', async () => {
  assert.deepEqual(await player.listDevices(), [
    { value: 'plughw:CARD=vc4hdmi0,DEV=0', label: 'vc4-hdmi-0' },
    { value: 'plughw:CARD=Wireless,DEV=0', label: 'HyperX Cloud Alpha Wireless' }
  ])
})

test('a dead container is reported', async () => {
  container.kill('SIGKILL')
  player.loop('alarm')
  await until(() => errors.length)
  assert.deepEqual(errors, ['sound container does not respond'])
})
