import { language, t, translatePage } from './i18n.js'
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

const isToday = (ms) => new Date(ms).toDateString() === new Date().toDateString()
const formatTime = (ms) =>
  new Date(ms).toLocaleString(
    language,
    isToday(ms) ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' }
  )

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
    throw new ApiError(t.unreachable)
  }
  if (response.ok) return response.json()
  if (response.status === 401) throw new ApiError(t.login)
  if (response.status === 403) throw new ApiError(t.forbidden)
  if (response.status === 503 || response.status === 404) throw new ApiError(t.disabled)
  const { message } = await response.json().catch(() => ({}))
  throw new ApiError(message ?? `HTTP ${response.status}`)
}

function showProblem(message, el = $('problem')) {
  el.textContent = message ?? ''
  el.hidden = !message
}

function update(next) {
  state = { ...next, history: next.history ?? state.history }
  showProblem(state.soundError && t.soundError(state.soundError))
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

function notificationItem({ path, state: severity, message }, details, ...buttons) {
  return element(
    'li',
    { className: `notification ${severity}` },
    element(
      'div',
      { className: 'head' },
      element('span', { className: 'badge', text: severity }),
      element('span', { className: 'path', text: path })
    ),
    message && element('p', { className: 'message', text: message }),
    element('p', { className: 'details', text: details.filter(Boolean).join(' · ') }),
    element('div', { className: 'actions' }, ...buttons)
  )
}

const configureButton = (path) =>
  element('button', { text: t.configure, onclick: () => openPathDialog(path) })

function activeItem(notification) {
  const { path, id, hidden, mode, sounding, quietUntil, acknowledged, canAcknowledge } = notification
  const acknowledge = () =>
    act(async () => {
      await request('POST', `/signalk/v2/api/notifications/${id}/acknowledge`)
      await refresh()
    })
  return notificationItem(
    notification,
    [
      hidden && t.hidden,
      !hidden && mode === 'silent' && t.silent,
      sounding && t.sounding,
      quietUntil && t.quietUntil(formatTime(quietUntil))
    ],
    !hidden &&
      !acknowledged &&
      canAcknowledge &&
      element('button', { className: 'primary', text: t.acknowledge, onclick: acknowledge }),
    configureButton(path)
  )
}

function historyItem(entry) {
  const { path, start, end, count, answer, answeredAt, hidden } = entry
  const period = end ? `${formatTime(start)} – ${formatTime(end)}` : t.since(formatTime(start))
  return notificationItem(
    entry,
    [
      period,
      count > 1 && t.times(count),
      answer && t[answer](formatTime(answeredAt)),
      hidden && t.hidden
    ],
    configureButton(path)
  )
}

const MODE_TEXTS = { normal: t.modeNormal, silent: t.modeSilent, hidden: t.modeHidden }

const pathItem = ({ path, mode, quietMinutes }) =>
  element(
    'li',
    { className: 'path-setting' },
    element(
      'button',
      { onclick: () => openPathDialog(path) },
      element('span', { className: 'path', text: path }),
      element('span', {
        className: 'details',
        text: [MODE_TEXTS[mode], quietMinutes && t.quietFor(quietMinutes)].filter(Boolean).join(' · ')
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
  renderList('active', state.active, activeItem)
  renderList('history', state.history, historyItem)
  renderList('path', state.settings.paths, pathItem)
  $('history-clear').hidden = !state.history.some((entry) => entry.end)
  if (!$('general').dataset.edited) fillGeneral()
}

// General settings

function fillGeneral() {
  const { elements } = $('general')
  for (const name of ['quietMinutes', 'volume', 'player', 'device']) {
    elements[name].value = state.settings[name] ?? ''
  }
  elements.ignoreMethod.checked = !!state.settings.ignoreMethod
}

$('general').oninput = ({ currentTarget }) => {
  currentTarget.dataset.edited = 'true'
}
$('general').onsubmit = async (event) => {
  event.preventDefault()
  const form = event.currentTarget
  const { quietMinutes, volume, player, device, ignoreMethod } = form.elements
  const saved = await act(() =>
    saveSettings({
      quietMinutes: quietMinutes.valueAsNumber,
      volume: volume.valueAsNumber,
      player: player.value,
      device: device.value,
      ignoreMethod: ignoreMethod.checked
    })
  )
  if (!saved) return
  delete form.dataset.edited
  fillGeneral()
  const button = form.querySelector('button')
  button.textContent = t.saved
  setTimeout(() => (button.textContent = t.save), 2000)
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
  button.textContent = asking ? t.historyClearConfirm : t.historyClear
  if (asking) confirmTimer = setTimeout(() => askToConfirm(button, false), CONFIRM_MS)
}
$('history-clear').onclick = ({ currentTarget: button }) => {
  const confirmed = button.classList.contains('confirm')
  askToConfirm(button, !confirmed)
  if (confirmed) act(async () => update(await request('DELETE', `${API}/history`)))
}

// Tabs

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

translatePage()
selectTab(tabs[0])
followNightMode()
poll()
