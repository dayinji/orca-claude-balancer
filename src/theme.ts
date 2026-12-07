// What the panel and its settings page share: Orca's theme variables for every surface, text and
// line, a few tokens of the plugin's own (the bar blue, amber for low, the money colour), icons,
// and the small controls both pages draw. Orca does not give plugins its chart colours, so the
// bars use the same blue on their own; everything else follows Orca's light or dark theme.
import { tr } from './i18n'

export const ICON = {
  refresh:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>',
  gear: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  chev: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  back: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>'
}

/** The gear in the panel header: opens the settings page. */
export function gearButton(): string {
  const label = tr('Settings', '设置')
  return `<button class="ib" data-action="settings" title="${label}" aria-label="${label}">${ICON.gear}</button>`
}

export const BASE_CSS = `
:root {
  --bar:#3b6ee8; --low:#d48806; --money:#c2410c;
  --bar-soft:color-mix(in srgb, var(--bar) 8%, transparent);
  --track:color-mix(in srgb, var(--orca-foreground) 8%, transparent);
  --hatch:color-mix(in srgb, var(--orca-foreground) 20%, transparent);
  --tile:color-mix(in srgb, var(--orca-foreground) 3.5%, var(--orca-background));
  --hover:color-mix(in srgb, var(--orca-foreground) 6%, var(--orca-background));
  --faint:color-mix(in srgb, var(--orca-muted-foreground) 70%, var(--orca-background));
  --ease-out:cubic-bezier(.23,1,.32,1); --ease-io:cubic-bezier(.645,.045,.355,1);
}
html.dark {
  --bar:#6f98ff; --low:#e8a23a; --money:#fb923c;
  --bar-soft:color-mix(in srgb, var(--bar) 11%, transparent);
  --track:color-mix(in srgb, var(--orca-foreground) 11%, transparent);
  --hatch:color-mix(in srgb, var(--orca-foreground) 24%, transparent);
  --tile:color-mix(in srgb, var(--orca-foreground) 4.5%, var(--orca-background));
  --hover:color-mix(in srgb, var(--orca-foreground) 8%, var(--orca-background));
}
* { box-sizing:border-box; }
body { margin:0; background:var(--orca-background); color:var(--orca-foreground); font:12.5px/1.45 var(--orca-font-sans); -webkit-font-smoothing:antialiased; }
button { font:inherit; color:inherit; }
main { position:relative; }
button:disabled { opacity:.5; cursor:default; }
:focus-visible { outline:2px solid var(--bar); outline-offset:2px; }
.money { color:var(--money); }
.ib { width:28px; height:28px; flex:none; border-radius:6px; border:0; padding:0; background:transparent; color:var(--orca-muted-foreground); display:inline-grid; place-items:center; cursor:pointer; transition:background-color .15s ease, color .15s ease; }
@media (hover:hover) { .ib:hover:not(:disabled) { background:var(--hover); color:var(--orca-foreground); } }
.ib:active:not(:disabled) { transform:scale(.94); }
.ib .spin { animation:spin .9s linear infinite; }
@keyframes spin { to { transform:rotate(360deg); } }
.tg { display:inline-block; vertical-align:middle; width:26px; height:15px; border-radius:99px; background:var(--hatch); position:relative; transition:background-color .2s ease; flex:none; }
.tg::after { content:""; position:absolute; left:2px; top:2px; width:11px; height:11px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.25); transition:transform .2s var(--ease-out); }
.tg.on { background:var(--bar); }
.tg.on::after { transform:translateX(11px); }
.btn { border:1px solid var(--orca-border); background:var(--orca-background); color:var(--orca-foreground); border-radius:6px; padding:4px 10px; font-size:12px; cursor:pointer; transition:background-color .15s ease; }
@media (hover:hover) { .btn:hover:not(:disabled) { background:var(--hover); } }
.btn:active:not(:disabled) { transform:scale(.97); }
.btn:disabled { opacity:1; color:var(--orca-muted-foreground); }
/* The primary button keeps its own colours on hover and press: the plain .btn hover above outranks
   .btn.pri and would put the light --hover behind the primary's light text. Disabled, it greys out
   with muted text instead of fading, so the words stay readable. */
.btn.pri { background:var(--orca-primary); color:var(--orca-primary-foreground); border-color:transparent; font-weight:600; padding:5px 14px; }
@media (hover:hover) { .btn.pri:hover:not(:disabled) { background:color-mix(in srgb, var(--orca-primary) 86%, var(--orca-background)); } }
.btn.pri:active:not(:disabled) { background:color-mix(in srgb, var(--orca-primary) 78%, var(--orca-background)); }
.btn.pri:disabled { background:color-mix(in srgb, var(--orca-foreground) 9%, var(--orca-background)); color:var(--orca-muted-foreground); }
.lnk { border:0; background:transparent; padding:0; cursor:pointer; color:var(--orca-muted-foreground); text-decoration:underline; text-decoration-color:var(--orca-border); text-underline-offset:3px; font-size:11.5px; }
@media (hover:hover) { .lnk:hover { color:var(--orca-foreground); } }
.more { display:grid; grid-template-rows:0fr; transition:grid-template-rows .2s var(--ease-out); }
.more > div { overflow:hidden; min-height:0; }
.open > .more, .more.open { grid-template-rows:1fr; }
code { font:11.5px/1.4 var(--orca-font-mono); background:var(--hover); padding:1px 5px; border-radius:5px; white-space:nowrap; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration:.01ms !important; animation-duration:.01ms !important; animation-delay:0ms !important; }
}
`
