// Live miniatures of the panel for the settings page: the real renderer for a style, fed the
// current data, inside a declarative shadow root so each style's stylesheet stays isolated from
// the page and from the other miniatures.
import { normalizePrefs, STYLE_KEYS, type StyleKey } from './prefs'
import type { Snapshot } from './protocol'
import { DEFAULT_RULES, modeOf } from './scoring'
import { renderSettings } from './settings-view'
import { panelCss, renderPanel } from './view'

/** Rewrites a panel stylesheet for a shadow root: html.dark follows the page, :root/body map to the host. */
export function shadowCss(css: string): string {
  return css
    .replace(/html\.dark(?=[\s{])/g, ':host-context(html.dark)')
    .replace(/:root(?=[\s{])/g, ':host')
    .replace(/(^|\n)body\s*\{/g, '$1.pv {')
}

/** The snapshot a miniature draws: the chosen style, and only the first `rows` accounts. */
export function previewSnapshot(data: Snapshot, style: StyleKey, rows: number): Snapshot {
  const keep = new Set([data.currentId, ...data.rows.map((r) => r.id)].filter(Boolean).slice(0, rows) as string[])
  return {
    ...data,
    rows: data.rows.filter((r) => keep.has(r.id)),
    refreshing: false,
    welcome: null,
    prefs: { ...(data.prefs ?? { language: 'auto', refreshMinutes: 10 }), style }
  }
}

/** A shadow-rooted miniature of the panel in `style`, `width` px wide before zooming. */
export function miniature(data: Snapshot, style: StyleKey, opts: { rows: number; zoom: number; width?: number; cls: string }): string {
  const snap = previewSnapshot(data, style, opts.rows)
  const css = shadowCss(panelCss(snap))
  const html = renderPanel(snap, { busy: false, message: null }, Date.now())
  const width = opts.width ?? 380
  return `<div class="${opts.cls}" aria-hidden="true"><template shadowrootmode="open"><style>${css}
:host { display:block; }
.pv { margin:0; width:${width}px; zoom:${opts.zoom}; pointer-events:none; user-select:none; }
.pv .sk { min-height:0; }
.pv details, .pv .status, .pv .sk-notes, .pv .guide, .pv .banner { display:none !important; }
</style><div class="pv">${html}</div></template></div>`
}

/** Attaches declarative shadow roots that innerHTML left as plain templates (older engines). */
export function hydrateShadowRoots(root: ParentNode): void {
  root.querySelectorAll<HTMLTemplateElement>('template[shadowrootmode]').forEach((template) => {
    const host = template.parentElement
    if (!host || host.shadowRoot) return
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.append(template.content)
    template.remove()
  })
}

/** The settings page with a live preview of the chosen style and a real miniature per tile.
 *  Without data (first run) the tiles fall back to colour swatches and there is no preview. */
export function settingsPage(values: Record<string, unknown>, data: Snapshot | null): string {
  const mode = modeOf(data?.rules ?? DEFAULT_RULES)
  const continueStuck = data?.continueStuck === true
  if (!data || data.rows.length === 0) return renderSettings(values, undefined, mode, continueStuck)
  const chosen = normalizePrefs(values).style
  const thumbs: Partial<Record<StyleKey, string>> = {}
  for (const key of STYLE_KEYS) thumbs[key] = miniature(data, key, { rows: 2, zoom: 0.42, cls: 'pv-thumb' })
  return renderSettings(values, { preview: miniature(data, chosen, { rows: 2, zoom: 0.78, cls: 'pv-main' }), thumbs }, mode, continueStuck)
}
