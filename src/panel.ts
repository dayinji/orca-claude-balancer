// The 「Claude 额度」 sidebar panel: an HTML panel (Orca wraps this module in a page). It draws
// src/view.ts's markup from the worker's snapshot and turns button presses into worker requests.
import { langOf, setLang } from './i18n'
import type { Snapshot } from './protocol'
import { renderPanel, STYLES, type ViewState } from './view'

setLang(langOf(orca.locale))
document.documentElement.lang = orca.locale

let data: Snapshot | null = null
const state: ViewState = { busy: false, message: null }

const style = document.createElement('style')
style.textContent = STYLES
document.head.append(style)
const root = document.createElement('main')
document.body.append(root)

function draw(): void {
  root.innerHTML = renderPanel(data, state, Date.now())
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
  } else if (action === 'resume') {
    void busy(async () => {
      const { message } = await orca.plugin.request('session.switchAndResume', {}, { timeoutMs: 120_000 })
      state.message = message
    })
  }
})

orca.plugin.on('usage.changed', (next) => {
  data = next
  draw()
})
// Countdowns and "updated at" drift with time; redraw each minute rather than per second.
setInterval(draw, 60_000)

draw()
// Tell the worker Orca's language first, so notifications and reasons match the panel.
void orca.plugin
  .request('locale.set', { locale: orca.locale })
  .catch(() => orca.plugin.request('usage.get'))
  .then((first) => {
    data = first
    draw()
  })
