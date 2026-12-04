// The Claude Balancer sidebar panel: an HTML panel (Orca wraps this module in a page). It draws
// src/view.ts's markup in the chosen style from the worker's snapshot and turns button presses
// into worker requests. Data and actions are shared; only the rendering differs per style.
import { setLang } from './i18n'
import { effectiveLang, normalizePrefs } from './prefs'
import type { Snapshot } from './protocol'
import { isMode } from './scoring'
import { hydrateShadowRoots, settingsPage } from './preview'
import { NUMBER_SETTINGS, SETTINGS_CSS } from './settings-view'
import { panelCss, panelPrefs, renderPanel, type ViewState } from './view'

/** Data younger than this is not re-read when the panel is opened again (avoids 429s). */
const OPEN_REFRESH_MAX_AGE_MS = 60_000

let data: Snapshot | null = null
const state: ViewState = { busy: false, message: null }
/** The settings page (gear) is open; `values` are the plugin's settings it shows. */
let settingsOpen = false
let values: Record<string, unknown> = {}

const style = document.createElement('style')
document.head.append(style)
const root = document.createElement('main')
document.body.append(root)

/** A press in progress: redrawing now would swap the pressed node for a new one and the click
 *  would never fire (a refresh posts a new snapshot several times a minute). Draw on release. */
let pressing = false
let drawPending = false
let pressId = 0
document.addEventListener('pointerdown', () => {
  pressing = true
  const id = ++pressId
  // A release outside the panel never reaches it: never hold redraws for long.
  setTimeout(() => {
    if (id === pressId) release()
  }, 2000)
}, true)
function release(): void {
  if (!pressing) return
  pressing = false
  // After the click has been dispatched to the pressed node.
  if (drawPending) setTimeout(() => {
    if (!pressing && drawPending) draw()
  }, 0)
}
document.addEventListener('pointerup', release, true)
document.addEventListener('pointercancel', release, true)

function draw(): void {
  if (pressing) {
    drawPending = true
    return
  }
  drawPending = false
  const language = settingsOpen ? normalizePrefs(values).language : panelPrefs(data).language
  setLang(effectiveLang(language, orca.locale))
  document.documentElement.lang = language === 'auto' ? orca.locale : language
  const css = settingsOpen ? SETTINGS_CSS : panelCss(data)
  if (style.textContent !== css) style.textContent = css
  // Keep the settings page where it was scrolled to while it redraws.
  const y = window.scrollY
  const html = settingsOpen ? settingsPage(values, data) : renderPanel(data, state, Date.now())
  // Declarative shadow roots (the style miniatures) need setHTMLUnsafe; older engines get them attached by hand.
  const target = root as HTMLElement & { setHTMLUnsafe?: (html: string) => void }
  if (settingsOpen && target.setHTMLUnsafe) target.setHTMLUnsafe(html)
  else {
    root.innerHTML = html
    if (settingsOpen) hydrateShadowRoots(root)
  }
  if (settingsOpen) window.scrollTo(0, y)
}

async function loadValues(): Promise<void> {
  values = (await orca.settings.get()) as Record<string, unknown>
}

async function setSetting(key: string, value: unknown): Promise<void> {
  values = { ...values, [key]: value }
  draw()
  try {
    await orca.settings.set(key, value as never)
  } catch (error) {
    state.message = error instanceof Error ? error.message : String(error)
    await loadValues()
    draw()
  }
}

async function busy(task: () => Promise<void>): Promise<void> {
  state.busy = true
  draw()
  try {
    await task()
  } catch (error) {
    state.message = error instanceof Error ? error.message : String(error)
  } finally {
    state.busy = false
    draw()
  }
}

/** Menu choices change only how things look, so they do not lock the panel while saved. */
async function setPref(input: { style?: string; language?: string; refreshMinutes?: number }): Promise<void> {
  if (input.style !== undefined) values = { ...values, panelStyle: input.style }
  if (input.language !== undefined) values = { ...values, language: input.language }
  if (input.refreshMinutes !== undefined) values = { ...values, refreshMinutes: input.refreshMinutes }
  draw()
  try {
    data = await orca.plugin.request('prefs.set', input)
  } catch (error) {
    state.message = error instanceof Error ? error.message : String(error)
  }
  draw()
}

root.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]')
  if (!button || button.disabled) return
  const action = button.dataset.action
  if (action === 'refresh') {
    void busy(async () => {
      data = await orca.plugin.request('usage.refresh', undefined, { timeoutMs: 60_000 })
    })
  } else if (action === 'select' && button.dataset.id) {
    const id = button.dataset.id
    void busy(async () => {
      data = await orca.plugin.request('account.select', { id })
    })
  } else if (action === 'autoswitch') {
    const on = button.dataset.on === 'true'
    void busy(async () => {
      data = await orca.plugin.request('autoSwitch.set', { on })
    })
  } else if (action === 'welcome-dismiss') {
    void busy(async () => {
      data = await orca.plugin.request('welcome.dismiss', undefined, { timeoutMs: 60_000 })
    })
  } else if (action === 'welcome-show') {
    settingsOpen = false
    window.scrollTo(0, 0)
    void busy(async () => {
      data = await orca.plugin.request('welcome.show')
    })
  } else if (action === 'style' && button.dataset.style) {
    void setPref({ style: button.dataset.style })
  } else if (action === 'lang' && button.dataset.lang) {
    void setPref({ language: button.dataset.lang })
  } else if (action === 'interval' && button.dataset.minutes) {
    void setPref({ refreshMinutes: Number(button.dataset.minutes) })
  } else if (action === 'settings') {
    void loadValues().then(() => {
      settingsOpen = true
      window.scrollTo(0, 0)
      draw()
    })
  } else if (action === 'back') {
    closeSettings()
  } else if (action === 'setting' && button.dataset.key) {
    void setSetting(button.dataset.key, button.dataset.value === 'true')
  } else if (action === 'continue-stuck') {
    // Kept in the worker's storage (not a setting), like the switch mode.
    const on = button.dataset.on === 'true'
    if (data) data = { ...data, continueStuck: on }
    void busy(async () => {
      data = await orca.plugin.request('continueStuck.set', { on })
    })
  } else if (action === 'mode' && isMode(button.dataset.mode)) {
    // Kept in the worker's storage (not a setting); the worker reads everyone again and re-ranks.
    const mode = button.dataset.mode
    if (data?.rules) data = { ...data, rules: { ...data.rules, mode } }
    void busy(async () => {
      data = await orca.plugin.request('mode.set', { mode }, { timeoutMs: 60_000 })
    })
  }
})

function closeSettings(): void {
  settingsOpen = false
  window.scrollTo(0, 0)
  draw()
}

// Esc leaves the settings page too.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && settingsOpen) closeSettings()
})

// Number fields on the settings page: clamp to the setting's bounds, then save.
root.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement
  const key = input.dataset?.setting
  if (!key || !(key in NUMBER_SETTINGS)) return
  const [min, max] = NUMBER_SETTINGS[key]
  const value = Math.min(max, Math.max(min, Math.round(Number(input.value) || 0)))
  void setSetting(key, value)
})

// Orca's own Settings page (or the worker) changed something: keep the open page in step.
orca.settings.onDidChange(() => {
  if (settingsOpen) void loadValues().then(draw)
})

orca.plugin.on('usage.changed', (next) => {
  data = next
  draw()
})
// Countdowns and "updated at" drift with time; redraw each minute rather than per second.
setInterval(draw, 60_000)

/** Opening (or showing again) refreshes, unless the data is under a minute old. While the
 *  worker reads, the last numbers stay on screen with the refresh icon spinning. */
function refreshIfStale(): void {
  void orca.plugin
    .request('usage.refreshIfStale', { maxAgeMs: OPEN_REFRESH_MAX_AGE_MS }, { timeoutMs: 60_000 })
    .then((next) => {
      data = next
      draw()
    })
    .catch(() => undefined)
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshIfStale()
})

draw()
// Tell the worker Orca's language first, so notifications and reasons match; then refresh if stale.
void orca.plugin
  .request('locale.set', { locale: orca.locale })
  .catch(() => orca.plugin.request('usage.get'))
  .then((first) => {
    data = first
    draw()
    refreshIfStale()
  })
