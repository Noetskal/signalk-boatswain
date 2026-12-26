const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { LocalPlayer } = require('../plugin/player')

const originalPath = process.env.PATH
let dir, player, errors, recovered

// Stands in for aplay: notes each run and how many bytes it was given.
const install = (script) => {
  const file = path.join(dir, 'aplay')
  fs.writeFileSync(file, `#!${process.execPath}\n${script}`, { mode: 0o755 })
}
const RECORDER = `
const fs = require('node:fs')
const file = __dirname + '/run-' + process.pid
let bytes = 0
fs.writeFileSync(file, '0')
process.stdin.on('data', (d) => fs.writeFileSync(file, String((bytes += d.length))))
`
const runs = () =>
  fs.readdirSync(dir).filter((f) => f.startsWith('run-'))
    .map((f) => Number(fs.readFileSync(path.join(dir, f), 'utf8')))
const until = async (condition) => {
  const end = Date.now() + 5000
  while (!condition()) {
    assert.ok(Date.now() < end, 'timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boatswain-'))
  process.env.PATH = dir
  errors = []
  recovered = 0
  install(RECORDER)
  player = new LocalPlayer({
    program: 'aplay',
    onError: (e) => errors.push(e),
    onRecovered: () => recovered++
  })
})
afterEach(async () => {
  player.stop()
  await until(() => !player.child)
  process.env.PATH = originalPath
  fs.rmSync(dir, { recursive: true })
})

test('a single sound is played completely, once', async () => {
  player.once('alert')
  await until(() => !player.wanted)
  assert.deepEqual(runs(), [player.sounds.alert.length])
  assert.deepEqual(errors, [])
})

test('a loop repeats within one process and ends on stopLoop', async () => {
  player.loop('emergency')
  player.loop('emergency')
  await until(() => runs()[0] > 5 * player.sounds.emergency.length)
  player.stopLoop()
  await until(() => !player.child)
  assert.equal(runs().length, 1)
  assert.deepEqual(errors, [])
})

test('another loop replaces the running one, a single sound does not', async () => {
  player.loop('warn')
  player.once('alert')
  await until(() => runs()[0] > 0)
  player.loop('alarm')
  await until(() => runs().length === 2)
  assert.equal(player.wanted.name, 'alarm')
})

test('a failing player is reported and retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const wait = async (condition) => {
    while (!condition()) await new Promise((resolve) => setImmediate(resolve))
  }
  install('console.error("details\\ndevice busy"); process.exit(1)')
  player.loop('warn')
  await wait(() => errors.length)
  assert.match(errors[0], /^aplay: device busy$/)
  install(RECORDER)
  t.mock.timers.tick(5000)
  await wait(() => recovered)
  t.mock.timers.reset()
})

test('a missing program is reported right away', () => {
  fs.rmSync(path.join(dir, 'aplay'))
  new LocalPlayer({ program: 'aplay', onError: (e) => errors.push(e) })
  assert.deepEqual(errors, ['aplay is not installed'])
})
