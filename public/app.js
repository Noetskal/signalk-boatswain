import { followNightMode } from './night-mode.js'

const API = '/plugins/signalk-boatswain'
const POLL_MS = 2000
const CONFIRM_MS = 4000

const $ = (id) => document.getElementById(id)
let state = { active: [], history: [], settings: { paths: [] } }

function element(tag, { className, text, onclick } = {}, ...children) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  if (onclick) el.onclick = onclick
  el.append(...children.filter(Boolean))
  return el
}

// Times follow the browser's locale, for 12 or 24 hours. The texts are English.
const formatTime = (ms) => new Date(ms).toLocaleTimeString([], { timeStyle: 'short' })
function formatDay(ms) {
  const day = new Date(ms).toDateString()
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (day === new Date().toDateString()) return 'Today'
  if (day === yesterday.toDateString()) return 'Yesterday'
  return new Date(ms).toLocaleDateString('en-GB', { dateStyle: 'full' })
}
/** A time, with the date unless it is on the same day as `reference`. */
const formatMoment = (ms, reference = Date.now()) =>
  new Date(ms).toDateString() === new Date(reference).toDateString()
    ? formatTime(ms)
    : `${new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${formatTime(ms)}`

// Server access

class ApiError extends Error {}

async function request(method, url, body) {
  let response
  try {
    response = await fetch(url, {
      method,
      headers: body && { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    })
  } catch {
    throw new ApiError('Signal K does not answer. This page may be out of date.')
  }
  if (response.ok) return response.json()
  if (response.status === 401) throw new ApiError('Log in to Signal K first.')
  if (response.status === 403) throw new ApiError('Your Signal K user may not do this.')
  if (response.status === 503 || response.status === 404) {
    throw new ApiError('Boatswain is not enabled. Enable it under Server > Plugin Config.')
  }
  const { message } = await response.json().catch(() => ({}))
  throw new ApiError(message ?? `HTTP ${response.status}`)
}

function showProblem(message, el = $('problem')) {
  el.textContent = message ?? ''
  el.hidden = !message
}

function update(next) {
  state = { ...next, history: next.history ?? state.history }
  showProblem(state.soundError && `No sound: ${state.soundError}`)
  render()
}

async function refresh() {
  try {
    update(await request('GET', `${API}/state?revision=${state.revision ?? ''}`))
  } catch (err) {
    showProblem(err.message)
  }
}

/** Runs an action of the user and shows what went wrong with it. */
async function act(action, el) {
  try {
    await action()
    return true
  } catch (err) {
    showProblem(err.message, el)
    return false
  }
}

const saveSettings = async (changes) =>
  update(await request('PUT', `${API}/settings`, { ...state.settings, ...changes }))

// Lists

const MODE_TEXTS = { normal: 'Sound on', silent: 'No sound', hidden: 'Turned off' }
const badge = (severity) => element('span', { className: `badge ${severity}`, text: severity })

/** Lets a long path wrap after a dot. */
const breakable = (path) =>
  path.split('.').flatMap((part, i) => (i ? ['.', element('wbr'), part] : [part]))

/** The message first, as that is what people read, then its path and other details. */
function summary({ path, message, state: severity }, details) {
  const texts = details.filter(Boolean).map((text) => [text])
  if (message) texts.unshift(breakable(path))
  return element(
    'div',
    { className: 'summary' },
    element('p', { className: 'message' }, badge(severity), ' ', message || path),
    element('p', { className: 'details' }, ...texts.flatMap((text, i) => (i ? [' · ', ...text] : text)))
  )
}

const gear = () => $('gear').content.cloneNode(true)

function ruleButton(path) {
  const button = element('button', { className: 'icon', onclick: () => openPathDialog(path) })
  button.title = 'Path rule'
  button.ariaLabel = `Path rule for ${path}`
  button.append(gear())
  return button
}

function activeItem(notification) {
  const { path, id, state: severity, hidden, mode } = notification
  const { sounding, quietUntil, acknowledged, canAcknowledge } = notification
  const acknowledge = () =>
    act(async () => {
      await request('POST', `/signalk/v2/api/notifications/${id}/acknowledge`)
      await refresh()
    })
  const post = (action) =>
    act(async () => update(await request('POST', `${API}/${action}`, { path })))
  const status = [
    mode !== 'normal' && MODE_TEXTS[mode],
    sounding && 'Sounding',
    quietUntil && `Quiet until ${formatMoment(quietUntil)}`
  ]
  return element(
    'li',
    { className: `card notification ${severity}${hidden ? ' off' : ''}` },
    summary(notification, status),
    ruleButton(path),
    element(
      'div',
      { className: 'main-actions' },
      sounding && element('button', { text: 'Mute', onclick: () => post('mute') }),
      quietUntil &&
        !state.mutedUntil &&
        element('button', { text: 'Unmute', onclick: () => post('unmute') }),
      !hidden &&
        !acknowledged &&
        canAcknowledge &&
        element('button', { className: 'primary', text: 'Acknowledge', onclick: acknowledge })
    )
  )
}

const ANSWER_TEXTS = { acknowledged: 'Acknowledged', silenced: 'Silenced', cleared: 'Cleared in an app' }

function historyEntry(entry) {
  const { path, start, end, count, answer, answeredAt, hidden } = entry
  const details = [
    end ? `Ended ${formatMoment(end, start)}` : 'Still active',
    count > 1 && `Raised ${count} times`,
    answer && `${ANSWER_TEXTS[answer]} ${formatMoment(answeredAt, start)}`,
    hidden && MODE_TEXTS.hidden
  ]
  return element(
    'li',
    { className: 'entry' },
    element('time', { text: formatTime(start) }),
    summary(entry, details),
    ruleButton(path)
  )
}

const historyDay = ([day, entries]) =>
  element(
    'li',
    {},
    element('h2', { text: day }),
    element('ul', { className: 'card' }, ...entries.map(historyEntry))
  )

/** Returns [day, entries] pairs in the order of the entries. */
function groupByDay(entries) {
  const days = new Map()
  for (const entry of entries) {
    const day = formatDay(entry.start)
    days.set(day, [...(days.get(day) ?? []), entry])
  }
  return [...days]
}

const pathItem = ({ path, mode = 'normal', quietMinutes }) =>
  element(
    'li',
    {},
    element(
      'button',
      { className: 'rule', onclick: () => openPathDialog(path) },
      element('span', { className: 'path', text: path }),
      element('span', {
        className: 'details',
        text: [MODE_TEXTS[mode], quietMinutes && `Quiet time ${quietMinutes} min`]
          .filter(Boolean)
          .join(' · ')
      })
    )
  )

// Replacing a list takes the focus and a tap in progress with it, so do it only for changes.
const rendered = new Map()
function renderList(id, items, toElement) {
  const key = JSON.stringify(items)
  if (rendered.get(id) === key) return
  rendered.set(id, key)
  $(`${id}-list`).replaceChildren(...items.map(toElement))
  $(`${id}-empty`).hidden = items.length > 0
}

function render() {
  const { hideTurnedOff } = state.settings
  renderList('active', state.active.filter(({ hidden }) => !hidden || !hideTurnedOff), activeItem)
  renderList('history', groupByDay(state.history), historyDay)
  renderList('path', state.settings.paths, pathItem)
  const count = state.active.filter(({ hidden }) => !hidden).length
  $('active-count').textContent = count
  $('active-count').hidden = count === 0
  $('history-clear').hidden = !state.history.some((entry) => entry.end)
  $('muted').hidden = !state.mutedUntil
  if (state.mutedUntil) {
    $('muted-text').textContent = `All sounds muted until ${formatMoment(state.mutedUntil)}`
  }
  $('muted-emergencies').textContent = state.settings.emergenciesBreakMute
    ? 'New emergencies still sound.'
    : 'This includes new emergencies.'
  $('acknowledge-all').disabled = !state.active.some(
    ({ hidden, acknowledged, canAcknowledge }) => !hidden && !acknowledged && canAcknowledge
  )
  if ($('save-bar').hidden) fillGeneral()
}

// Muting and acknowledging for a time

const TIME_ACTIONS = {
  'mute-all': {
    title: 'Mute all',
    text: 'Silences every notification in all apps, also new ones. For how long?',
    usual: (minutes) => `${minutes} minutes`
  },
  'acknowledge-all': {
    title: 'Acknowledge all',
    text: 'Those still active afterwards sound again. New ones sound as usual. Quiet for how long?',
    usual: () => 'Usual quiet time'
  }
}
const timeDialog = $('time-dialog')
let timeAction

function openTimeDialog(name) {
  timeAction = name
  const { title, text, usual } = TIME_ACTIONS[name]
  $('time-title').textContent = title
  $('time-text').textContent = text
  timeDialog.querySelector('[value=usual]').textContent = usual(state.settings.quietMinutes)
  showProblem(null, $('time-problem'))
  timeDialog.showModal()
}
for (const name of Object.keys(TIME_ACTIONS)) $(name).onclick = () => openTimeDialog(name)

timeDialog.querySelector('form').onsubmit = async (event) => {
  event.preventDefault()
  const { value } = event.submitter
  if (value !== 'cancel') {
    const body = value === 'usual' ? {} : { minutes: Number(value) }
    const send = async () => update(await request('POST', `${API}/${timeAction}`, body))
    if (!(await act(send, $('time-problem')))) return
  }
  timeDialog.close()
}
$('unmute').onclick = () => act(async () => update(await request('DELETE', `${API}/mute-all`)))

// General settings

const general = $('general')

function showVolume() {
  const { volume, volumeText } = general.elements
  volumeText.value = `${volume.value} %`
}

const OTHER_DEVICE = 'other'
let devices = null
let shownDevices

/** Offers the connected devices and, whether connected or not, the chosen one. */
function showDevices(chosen) {
  // Filling the list anew would close it under the user's finger.
  const key = JSON.stringify([devices, chosen])
  if (key === shownDevices) return
  shownDevices = key
  const { deviceChoice, device } = general.elements
  const options = [{ value: '', label: 'Default' }, ...(devices ?? [])]
  const listed = options.some(({ value }) => value === chosen)
  const card = devices && /^plughw:CARD=([^,]+)/.exec(chosen)
  if (!listed && card) options.push({ value: chosen, label: `${card[1]} (not connected)` })
  options.push({ value: OTHER_DEVICE, label: 'Other…' })
  deviceChoice.replaceChildren(...options.map(({ value, label }) => new Option(label, value)))
  deviceChoice.value = listed || card ? chosen : OTHER_DEVICE
  device.value = chosen
  showDeviceName()
}

function showDeviceName() {
  $('device-name').hidden = general.elements.deviceChoice.value !== OTHER_DEVICE
}

const chosenDevice = () => {
  const { deviceChoice, device } = general.elements
  return deviceChoice.value === OTHER_DEVICE ? device.value.trim() : deviceChoice.value
}

async function loadDevices() {
  await act(async () => {
    devices = await request('GET', `${API}/devices`)
    showDevices(chosenDevice())
  })
}
$('audio-output').ontoggle = ({ target }) => target.open && loadDevices()

function fillGeneral() {
  const { elements } = general
  for (const name of ['quietMinutes', 'volume', 'player', 'plotterView']) {
    elements[name].value = state.settings[name] ?? ''
  }
  for (const name of ['ignoreMethod', 'emergenciesBreakMute', 'hideTurnedOff']) {
    elements[name].checked = !!state.settings[name]
  }
  showDevices(state.settings.device ?? '')
  if ($('audio-output').open) loadDevices()
  showVolume()
}

general.oninput = () => {
  $('save-bar').hidden = false
  showVolume()
  showDeviceName()
}
general.onreset = (event) => {
  event.preventDefault()
  shownDevices = null
  $('save-bar').hidden = true
  fillGeneral()
}
general.onsubmit = async (event) => {
  event.preventDefault()
  const { quietMinutes, volume, player, plotterView } = general.elements
  const { ignoreMethod, emergenciesBreakMute, hideTurnedOff } = general.elements
  const saved = await act(() =>
    saveSettings({
      quietMinutes: quietMinutes.valueAsNumber,
      volume: volume.valueAsNumber,
      player: player.value,
      device: chosenDevice(),
      ignoreMethod: ignoreMethod.checked,
      emergenciesBreakMute: emergenciesBreakMute.checked,
      hideTurnedOff: hideTurnedOff.checked,
      plotterView: plotterView.value
    })
  )
  if (!saved) return
  $('save-bar').hidden = true
  fillGeneral()
}

$('test').onclick = ({ target }) => {
  const { sound } = target.dataset
  if (sound) act(() => request('POST', `${API}/test`, { sound }))
}

// Settings of a path

const dialog = $('path-dialog')
let editedPath

function openPathDialog(path = '') {
  editedPath = path
  const setting = state.settings.paths.find((entry) => entry.path === path)
  const { elements } = dialog.querySelector('form')
  elements.path.value = path
  elements.mode.value = setting?.mode ?? 'normal'
  elements.quietMinutes.value = setting?.quietMinutes ?? ''
  elements.quietMinutes.placeholder = state.settings.quietMinutes
  dialog.querySelector('[value=remove]').hidden = !setting
  const known = new Set(state.history.map((entry) => entry.path))
  $('known-paths').replaceChildren(...[...known].map((value) => new Option('', value)))
  showProblem(null, $('path-problem'))
  dialog.showModal()
}

dialog.querySelector('form').onsubmit = async (event) => {
  event.preventDefault()
  const action = event.submitter.value
  const { path, mode, quietMinutes } = event.currentTarget.elements
  if (action !== 'cancel') {
    const newPath = path.value.trim()
    const others = state.settings.paths.filter(
      (entry) => entry.path !== editedPath && entry.path !== newPath
    )
    const setting = {
      path: newPath,
      mode: mode.value,
      quietMinutes: quietMinutes.value ? quietMinutes.valueAsNumber : undefined
    }
    const paths = action === 'remove' ? others : [...others, setting]
    paths.sort((a, b) => a.path.localeCompare(b.path))
    if (!(await act(() => saveSettings({ paths }), $('path-problem')))) return
  }
  dialog.close()
}
$('path-add').onclick = () => openPathDialog()

// A second tap confirms.
let confirmTimer
function askToConfirm(button, asking) {
  clearTimeout(confirmTimer)
  button.classList.toggle('confirm', asking)
  button.textContent = asking ? 'Tap again to clear' : 'Clear history'
  if (asking) confirmTimer = setTimeout(() => askToConfirm(button, false), CONFIRM_MS)
}
$('history-clear').onclick = ({ currentTarget: button }) => {
  const confirmed = button.classList.contains('confirm')
  askToConfirm(button, !confirmed)
  if (confirmed) act(async () => update(await request('DELETE', `${API}/history`)))
}

// Tabs

$('tab-settings').append(gear())
const tabs = [...document.querySelectorAll('[role=tab]')]
function selectTab(selected) {
  for (const tab of tabs) {
    tab.setAttribute('aria-selected', tab === selected)
    $(tab.getAttribute('aria-controls')).hidden = tab !== selected
  }
}
for (const tab of tabs) tab.onclick = () => selectTab(tab)

async function poll() {
  if (!document.hidden) await refresh()
  setTimeout(poll, POLL_MS)
}

// A chart plotter shows the name above its panel already.
document.documentElement.classList.toggle('embedded', window.parent !== window)
selectTab(tabs[0])
followNightMode()
poll()
