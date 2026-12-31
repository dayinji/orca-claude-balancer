// The Claude Balancer sidebar panel: an HTML panel (Orca wraps this module in a page). It draws
// src/view.ts's markup from the worker's snapshot, turns button presses into worker requests, and
// moves what changed: the "in use" frame slides to the new tile on a switch, bars and numbers run
// from the old value to the new one on a refresh, a new headline slides in. Nothing moves when the
// system asks for reduced motion.
import { storedDecisions, type DecisionRecord } from './decisions'
import { setLang, tr } from './i18n'
import { effectiveLang, normalizePrefs } from './prefs'
import type { Snapshot } from './protocol'
import { DEFAULT_RULES, isMode, modeOf } from './scoring'
import { NUMBER_SETTINGS, renderSettings, SETTINGS_CSS, type DecisionsView } from './settings-view'
import { panelCss, panelPrefs, renderPanel, type ViewState } from './view'

/** Data younger than this is not re-read when the panel is opened again (avoids 429s). */
const OPEN_REFRESH_MAX_AGE_MS = 60_000
const EASE_OUT = 'cubic-bezier(.23,1,.32,1)'
const EASE_IO = 'cubic-bezier(.645,.045,.355,1)'

let data: Snapshot | null = null
const state: ViewState = { busy: false, message: null, open: null, rulesOpen: false }
/** The settings page (gear) is open; `values` are the plugin's settings it shows. */
let settingsOpen = false
let thresholdsOpen = false
let values: Record<string, unknown> = {}
/** The recent decisions about stuck sessions, as the worker keeps them in the plugin's storage, and
 *  how the settings page folds them. */
const DECISIONS_KEY = 'decisions'
let decisions: DecisionRecord[] = []
const decisionsView: DecisionsView = { open: false, openKey: null, all: false }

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

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

type Before = { rects: Map<string, DOMRect>; bars: Map<string, number>; nums: Map<string, number>; swaps: Map<string, { text: string; html: string }> }

/** Where things were and what they said, to move them from there after the redraw. */
function measure(): Before {
  const before: Before = { rects: new Map(), bars: new Map(), nums: new Map(), swaps: new Map() }
  root.querySelectorAll<HTMLElement>('[data-k]').forEach((el) => before.rects.set(el.dataset.k!, el.getBoundingClientRect()))
  root.querySelectorAll<HTMLElement>('[data-bar]').forEach((el) => before.bars.set(el.dataset.bar!, Number(el.dataset.v)))
  root.querySelectorAll<HTMLElement>('[data-num]').forEach((el) => before.nums.set(el.dataset.num!, Number(el.dataset.v)))
  root.querySelectorAll<HTMLElement>('[data-swap]').forEach((el) => before.swaps.set(el.dataset.swap!, { text: el.textContent ?? '', html: el.innerHTML }))
  return before
}

/** Moves what changed from its old place or value to the new one. */
function animate(before: Before): void {
  root.querySelectorAll<HTMLElement>('[data-k]').forEach((el) => {
    const was = before.rects.get(el.dataset.k!)
    if (!was) return
    const now = el.getBoundingClientRect()
    const dx = was.left - now.left
    const dy = was.top - now.top
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
    const sel = el.dataset.k === 'sel'
    if (!sel && Math.abs(dy) > 150) {
      // A tile that jumps far (accounts added or removed) would slide across the others: fade it in.
      el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 150, easing: EASE_OUT, fill: 'backwards' })
    } else {
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: sel ? 420 : 360, easing: EASE_IO })
    }
  })
  root.querySelectorAll<HTMLElement>('[data-bar]').forEach((el) => {
    const from = before.bars.get(el.dataset.bar!)
    const to = Number(el.dataset.v)
    if (from === undefined || from === to) return
    el.animate([{ transform: `scaleY(${from / 100})` }, { transform: `scaleY(${to / 100})` }], { duration: 420, easing: EASE_OUT })
  })
  root.querySelectorAll<HTMLElement>('[data-num]').forEach((el) => {
    const from = before.nums.get(el.dataset.num!)
    const to = Number(el.dataset.v)
    if (from === undefined || from === to) return
    const start = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 420)
      el.textContent = String(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))))
      if (k < 1 && el.isConnected) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  const box = root.getBoundingClientRect()
  root.querySelectorAll<HTMLElement>('[data-swap]').forEach((el) => {
    const was = before.swaps.get(el.dataset.swap!)
    if (!was || was.text === el.textContent) return
    // The old line slides up and out above the new one, which comes in from below.
    const ghost = el.cloneNode(false) as HTMLElement
    ghost.innerHTML = was.html
    ghost.removeAttribute('data-swap')
    ghost.setAttribute('aria-hidden', 'true')
    const r = el.getBoundingClientRect()
    Object.assign(ghost.style, { position: 'absolute', left: `${r.left - box.left}px`, top: `${r.top - box.top}px`, width: `${r.width}px`, margin: '0', pointerEvents: 'none' })
    root.append(ghost)
    ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px)' }], { duration: 160, easing: 'ease', fill: 'forwards' }).onfinish = () => ghost.remove()
    el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: 90, easing: EASE_OUT, fill: 'backwards' })
  })
}

/** The page last drawn: the panel or the settings page. Only redraws of the same page move. */
let drawn: 'panel' | 'settings' | null = null
/** The markup last drawn. Opening a tile or a fold changes the DOM and the state together, so the
 *  same markup means the same page and nothing needs drawing (a number being typed is kept). */
let lastHtml = ''

/** While an update runs, the worker that started it is stopped and the new version starts: ask for
 *  the snapshot every few seconds, in case the new worker's first post comes before this frame
 *  listens again. */
const UPDATE_WATCH_MS = 5_000
let updateWatch: ReturnType<typeof setInterval> | null = null
function watchUpdate(): void {
  const on = !settingsOpen && data?.update?.state === 'updating'
  if (on && !updateWatch) {
    updateWatch = setInterval(() => {
      void orca.plugin
        .request('usage.get')
        .then((next) => {
          data = next
          draw()
        })
        .catch(() => undefined)
    }, UPDATE_WATCH_MS)
  } else if (!on && updateWatch) {
    clearInterval(updateWatch)
    updateWatch = null
  }
}

/** Copies a command; where the frame may not write the clipboard, selects it for ⌘C instead. */
async function copy(button: HTMLButtonElement, text: string): Promise<void> {
  let done = false
  try {
    await navigator.clipboard.writeText(text)
    done = true
  } catch {
    const code = button.parentElement?.querySelector('code')
    const selection = window.getSelection()
    if (code && selection) {
      const range = document.createRange()
      range.selectNodeContents(code)
      selection.removeAllRanges()
      selection.addRange(range)
      try {
        done = document.execCommand('copy')
      } catch {
        done = false
      }
    }
  }
  button.textContent = done ? tr('Copied', '已复制') : tr('Press ⌘C', '按 ⌘C')
  setTimeout(() => {
    if (button.isConnected) button.textContent = tr('Copy', '复制')
  }, 2000)
}

function draw(): void {
  if (pressing) {
    drawPending = true
    return
  }
  drawPending = false
  watchUpdate()
  const language = settingsOpen ? normalizePrefs(values).language : panelPrefs(data).language
  setLang(effectiveLang(language, orca.locale))
  document.documentElement.lang = language === 'auto' ? orca.locale : language
  const page = settingsOpen ? 'settings' : 'panel'
  const css = settingsOpen ? SETTINGS_CSS : panelCss()
  if (style.textContent !== css) style.textContent = css
  // Keep the page where it was scrolled to while it redraws.
  const y = window.scrollY
  const html = settingsOpen
    ? renderSettings(values, modeOf(data?.rules ?? DEFAULT_RULES), data?.continueStuck === true, { thresholdsOpen, decisions, decisionsView, now: Date.now(), platform: data?.platform })
    : renderPanel(data, state, Date.now())
  if (html === lastHtml && drawn === page) return
  const before = drawn === page && !settingsOpen && !reduced() ? measure() : null
  root.innerHTML = html
  lastHtml = html
  window.scrollTo(0, y)
  drawn = page
  if (before) animate(before)
}

async function loadValues(): Promise<void> {
  values = (await orca.settings.get()) as Record<string, unknown>
  await loadDecisions()
}

async function loadDecisions(): Promise<void> {
  try {
    decisions = storedDecisions(await orca.storage.get(DECISIONS_KEY))
  } catch {
    // Unreadable: the list shows what it had.
  }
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
  // What went wrong before is no longer news once something else is asked for.
  state.message = null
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
async function setPref(input: { language?: string; refreshMinutes?: number }): Promise<void> {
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

/** Opens or closes a block in place (its height animates), then keeps it so on the next redraw. */
function toggleOpen(block: Element | null, open: boolean, control: HTMLElement): void {
  block?.classList.toggle('open', open)
  control.setAttribute('aria-expanded', String(open))
}

root.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]')
  if (!button || button.disabled) return
  const action = button.dataset.action
  if (action === 'refresh') {
    void busy(async () => {
      data = await orca.plugin.request('usage.refresh', undefined, { timeoutMs: 60_000 })
    })
  } else if (action === 'open' && button.dataset.id) {
    // A tile's details: one open at a time.
    const id = button.dataset.id
    const opening = state.open !== id
    root.querySelectorAll('.tile.open').forEach((tile) => {
      tile.classList.remove('open')
      tile.querySelector('.hit')?.setAttribute('aria-expanded', 'false')
    })
    state.open = opening ? id : null
    toggleOpen(button.closest('.tile'), opening, button)
  } else if (action === 'rules') {
    state.rulesOpen = !state.rulesOpen
    toggleOpen(root.querySelector('#rules'), state.rulesOpen, button)
  } else if (action === 'thresholds') {
    thresholdsOpen = !thresholdsOpen
    button.classList.toggle('on', thresholdsOpen)
    toggleOpen(root.querySelector('#thBox'), thresholdsOpen, button)
  } else if (action === 'decisions') {
    decisionsView.open = !decisionsView.open
    button.classList.toggle('on', decisionsView.open)
    toggleOpen(root.querySelector('#dcBox'), decisionsView.open, button)
  } else if (action === 'decision' && button.dataset.key) {
    // One decision open at a time.
    const key = button.dataset.key
    const opening = decisionsView.openKey !== key
    root.querySelectorAll('.dc.open').forEach((line) => {
      line.classList.remove('open')
      line.querySelector('.dh')?.setAttribute('aria-expanded', 'false')
    })
    decisionsView.openKey = opening ? key : null
    toggleOpen(button.closest('.dc'), opening, button)
  } else if (action === 'decisions-all') {
    decisionsView.all = true
    draw()
  } else if (action === 'select' && button.dataset.id) {
    const id = button.dataset.id
    state.open = null
    void busy(async () => {
      data = await orca.plugin.request('account.select', { id })
    })
  } else if (action === 'disable' && button.dataset.id) {
    // Disable or Enable on a tile: at once, no question asked. The tile stays open.
    const id = button.dataset.id
    const disabled = button.dataset.off === 'true'
    void busy(async () => {
      data = await orca.plugin.request('account.setDisabled', { id, disabled }, { timeoutMs: 60_000 })
    })
  } else if (action === 'disabled-reset') {
    void busy(async () => {
      data = await orca.plugin.request('disabled.reset')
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
  } else if (action === 'update-run') {
    // Answered at once; Orca stops this worker if it installs the new version, and the new one
    // posts its snapshot when it starts. The button stays disabled until the answer redraws the
    // line, so a second press sends nothing; if the line comes back the same, it is pressable again.
    button.disabled = true
    void orca.plugin
      .request('update.run', undefined, { timeoutMs: 60_000 })
      .then((next) => {
        data = next
        draw()
      })
      .catch(() => undefined)
      .finally(() => {
        if (button.isConnected) button.disabled = false
      })
  } else if (action === 'update-dismiss' && button.dataset.version) {
    const version = button.dataset.version
    void busy(async () => {
      data = await orca.plugin.request('update.dismiss', { version })
    })
  } else if (action === 'update-notes' && button.dataset.url) {
    void orca.shell?.openExternal(button.dataset.url).catch(() => undefined)
  } else if (action === 'copy' && button.dataset.copy !== undefined) {
    void copy(button, button.dataset.copy)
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
// The worker kept a new decision: the open settings page shows it.
orca.storage.onDidChange(({ key }) => {
  if (key === DECISIONS_KEY && settingsOpen) void loadDecisions().then(draw)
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
