const { test, beforeEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const { Boatswain, quietTimeFor } = require('../plugin/boatswain')

const MINUTE = 60000
const DEPTH = 'notifications.environment.depth.belowKeel'

let playing, chimes, silenced, rearmed, boatswain

const create = (config = {}) => {
  playing = null
  chimes = []
  silenced = []
  rearmed = []
  boatswain = new Boatswain({
    config: { quietMinutes: 10, paths: [], ...config },
    player: {
      loop: (name) => (playing = name),
      once: (name) => chimes.push(name),
      stopLoop: () => (playing = null)
    },
    silence: (id) => silenced.push(id),
    rearm: (path) => rearmed.push(path),
    onChange: () => {}
  })
}

const notify = (state, extra = {}, path = DEPTH) =>
  boatswain.update(path, { state, method: ['visual', 'sound'], id: 'id1', ...extra }, 'src')
const acknowledge = (state) => notify(state, { method: [], status: { acknowledged: true } })

beforeEach(() => {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  create()
})

test('alert chimes once and does not loop', () => {
  notify('alert')
  notify('alert', { message: 'still there' })
  assert.deepEqual(chimes, ['alert'])
  assert.equal(playing, null)
})

for (const state of ['warn', 'alarm', 'emergency']) {
  test(`${state} loops until the notification clears`, () => {
    notify(state)
    assert.equal(playing, state)
    notify('normal')
    assert.equal(playing, null)
  })
}

test('a notification removed with null stops the sound', () => {
  notify('alarm')
  boatswain.update(DEPTH, null)
  assert.equal(playing, null)
})

test('the highest state wins, the next one follows', () => {
  notify('warn')
  notify('emergency', {}, 'notifications.mob')
  assert.equal(playing, 'emergency')
  notify('normal', {}, 'notifications.mob')
  assert.equal(playing, 'warn')
})

test('acknowledging is quiet for the quiet time, then raises the notification again', () => {
  notify('alarm')
  acknowledge('alarm')
  assert.equal(playing, null)
  acknowledge('alarm')
  mock.timers.tick(10 * MINUTE - 1)
  assert.deepEqual(rearmed, [])
  mock.timers.tick(1)
  assert.deepEqual(rearmed, [DEPTH])
  notify('alarm')
  assert.equal(playing, 'alarm')
})

test('muting in Skip is passed on to the API and survives updates of the source', () => {
  notify('warn')
  notify('warn', { method: ['visual'] })
  assert.deepEqual(silenced, ['id1'])
  notify('warn')
  assert.equal(playing, null)
  mock.timers.tick(10 * MINUTE)
  assert.equal(playing, 'warn')
})

test('a value hovering around its limit stays quiet', () => {
  notify('warn')
  acknowledge('warn')
  notify('normal')
  notify('warn')
  assert.equal(playing, null)
  mock.timers.tick(10 * MINUTE)
  assert.equal(playing, 'warn')
})

test('a cleared notification does not come back after the quiet time', () => {
  notify('warn')
  acknowledge('warn')
  notify('normal')
  mock.timers.tick(10 * MINUTE)
  assert.equal(playing, null)
  assert.deepEqual(rearmed, [])
})

test('a higher state breaks the quiet time, a lower one does not', () => {
  notify('alarm')
  acknowledge('alarm')
  notify('warn')
  assert.equal(playing, null)
  notify('emergency')
  assert.equal(playing, 'emergency')
})

test('quiet time of one path does not affect another', () => {
  notify('warn')
  acknowledge('warn')
  notify('warn', {}, 'notifications.other')
  assert.equal(playing, 'warn')
})

test('acknowledging a silenced notification restarts the quiet time', () => {
  notify('warn')
  notify('warn', { method: ['visual'], status: { silenced: true } })
  mock.timers.tick(9 * MINUTE)
  acknowledge('warn')
  mock.timers.tick(9 * MINUTE)
  assert.deepEqual(rearmed, [])
  mock.timers.tick(MINUTE)
  assert.deepEqual(rearmed, [DEPTH])
})

test('visual-only notifications make no sound, before or after acknowledging', () => {
  notify('warn', { method: ['visual'] })
  acknowledge('warn')
  mock.timers.tick(10 * MINUTE)
  assert.equal(playing, null)
  assert.deepEqual(rearmed, [])
})

test('ignoreMethod sounds visual-only notifications until acknowledged', () => {
  create({ ignoreMethod: true })
  notify('warn', { method: ['visual'] })
  notify('warn', { method: ['visual'] })
  assert.equal(playing, 'warn')
  acknowledge('warn')
  assert.equal(playing, null)
})

test('an acknowledged alert is not repeated', () => {
  notify('alert')
  acknowledge('alert')
  notify('normal')
  notify('alert')
  mock.timers.tick(10 * MINUTE)
  assert.deepEqual(chimes, ['alert'])
  assert.deepEqual(rearmed, [])
})

test('quiet time: exact path, then longest wildcard, then default', () => {
  const config = {
    quietMinutes: 10,
    paths: [
      { path: 'environment.*', quietMinutes: 1 },
      { path: 'notifications.environment.depth.*', quietMinutes: 2 },
      { path: 'environment.depth.belowKeel', quietMinutes: 3 }
    ]
  }
  assert.equal(quietTimeFor('environment.depth.belowKeel', config), 3 * MINUTE)
  assert.equal(quietTimeFor('environment.depth.belowSurface', config), 2 * MINUTE)
  assert.equal(quietTimeFor('environment.wind', config), 1 * MINUTE)
  assert.equal(quietTimeFor('mob', config), 10 * MINUTE)
})
