const { test, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { History, MERGE_MS } = require('../plugin/history')

let dir, file, history
const open = () => new History(file, (err) => assert.fail(err))
const summary = () => history.entries.map(({ path, state, count, end }) => [path, state, count, !!end])

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boatswain-'))
  file = path.join(dir, 'history.json')
  history = open()
})
afterEach(() => {
  mock.timers.reset()
  fs.rmSync(dir, { recursive: true })
})

test('keeps the highest state of an episode', () => {
  history.update('a', { state: 'warn' }, false)
  history.update('a', { state: 'alarm', message: 'deep' }, false)
  history.update('a', { state: 'warn' }, false)
  history.update('a', { state: 'normal' }, false)
  assert.deepEqual(summary(), [['a', 'alarm', 1, true]])
})

test('merges a notification that soon comes back', () => {
  for (let i = 0; i < 3; i++) {
    history.update('a', { state: 'warn' }, false)
    history.update('a', null, false)
    mock.timers.tick(MERGE_MS - 1)
  }
  assert.deepEqual(summary(), [['a', 'warn', 3, true]])
  mock.timers.tick(1)
  history.update('a', { state: 'warn' }, false)
  assert.equal(history.entries.length, 2)
})

test('an unchanged notification is no change', () => {
  history.update('a', { state: 'warn', message: 'x' }, false)
  const { revision } = history
  history.update('a', { state: 'warn', message: 'x' }, false)
  history.update('b', { state: 'normal' }, false)
  assert.equal(history.revision, revision)
})

test('survives a restart, during which a notification may end or go on', () => {
  history.update('a', { state: 'warn' }, false)
  history.answered('a', 'acknowledged')
  history.save()
  history = open()
  assert.deepEqual(summary(), [['a', 'warn', 1, true]])
  assert.equal(history.entries[0].answer, 'acknowledged')
  history.update('a', { state: 'warn' }, false)
  assert.deepEqual(summary(), [['a', 'warn', 1, false]])
})

test('clearing keeps what is active', () => {
  history.update('a', { state: 'warn' }, false)
  history.update('a', { state: 'normal' }, false)
  history.update('b', { state: 'warn' }, false)
  history.clear()
  assert.deepEqual(summary(), [['b', 'warn', 1, false]])
})
