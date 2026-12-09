// The in-panel settings page, opened from the gear (or the mode line) in the panel header. Orca's
// theme colours like the panel. It reads and writes the plugin's own settings, so Orca's Settings
// page stays in sync; the switch mode and "Continue stuck sessions" live in the plugin's storage,
// and so do the recent decisions about stuck sessions (decisions.ts) folded under that switch.
import { DECISIONS_KEPT, decisionDetails, decisionText, decisionTone, type DecisionRecord } from './decisions'
import { tr } from './i18n'
import { movesStuckSessions } from './platform'
import { LANGUAGE_KEYS, normalizePrefs } from './prefs'
import { DEFAULT_MODE, DEFAULT_RULES, MODE_KEYS, MODES, modeName, stageName, type Mode } from './scoring'
import { BASE_CSS, ICON } from './theme'
import { dayLabel, pastWhen, timeOfDay } from './vm'

/** How many decisions show before "Show older". */
export const DECISIONS_SHOWN = 8

/** The refresh choices the page offers (the setting also accepts 2 and 15, shown when chosen). */
export const PAGE_REFRESH_CHOICES = [0, 1, 5, 10, 30]

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function segmented(name: string, items: { label: string; on: boolean; attrs: string }[]): string {
  return `<div class="pseg" role="radiogroup" aria-label="${esc(name)}">${items
    .map((i) => `<button class="${i.on ? 'on' : ''}" role="radio" aria-checked="${i.on}" ${i.attrs}>${esc(i.label)}</button>`)
    .join('')}</div>`
}

function toggleRow(attrs: string, label: string, hint: string, on: boolean): string {
  return `<div class="trow"><span><b>${esc(label)}</b><span class="d">${esc(hint)}</span></span><button class="tgb" ${attrs} role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="tg${on ? ' on' : ''}"></span></button></div>`
}

function settingToggle(key: string, label: string, hint: string, on: boolean): string {
  return toggleRow(`data-action="setting" data-key="${key}" data-value="${on ? 'false' : 'true'}"`, label, hint, on)
}

/** "Continue stuck sessions on the new default": kept in the plugin's storage, not a setting, so
 *  it has its own action. Wording as shipped in 1.3.13. Where it cannot run (Windows), the switch
 *  stays off and cannot be pressed, and says why. */
function continueRow(on: boolean, supported = true): string {
  const label = tr('Continue stuck sessions on the new default', '停在上限的会话换到新默认号接着跑')
  if (!supported) {
    const why = tr(
      'Not supported on Windows yet: it finds and ends Claude processes with macOS tools (ps, lsof, signals). Stays off here. The out-of-quota notice still comes: it finds the session’s account in Claude Code’s list of running sessions.',
      '暂不支持 Windows：它要用 macOS 的工具（ps、lsof、信号）查找并结束 Claude 进程。这里保持关闭。额度用完的提醒照常发：从 Claude Code 的运行中会话列表里找出会话用的是哪个号。'
    )
    return toggleRow('disabled', label, why, false)
  }
  const hint = tr(
    'Ends the process of a session stuck at the limit and sends it “Continue” for you. Background commands keep running and the session is told where their output goes; Monitors, waits and subagents are stopped, and it is told to start them again if needed. Relies on how Orca works inside, so an Orca update may break it; a worker’s coordinator gets a “worker exited” alert.',
    '会结束停在上限的会话进程，并替你发「继续」。后台命令不停，会告诉它输出在哪；Monitor、等待和子 agent 会停掉，并提醒它需要的话重新启动。靠的是 Orca 的内部行为，Orca 升级后可能失效；派 worker 的 bot 会收到一条「worker 退出」提醒。'
  )
  return toggleRow(`data-action="continue-stuck" data-on="${on ? 'false' : 'true'}"`, label, hint, on)
}

/** Folding state of the recent decisions: the list is open, which line is open (its key), and
 *  whether the older ones show too. */
export type DecisionsView = { open?: boolean; openKey?: string | null; all?: boolean }

/** The key a decision line is opened by: its time and session, stable while it is not repeated. */
export function decisionKey(d: DecisionRecord): string {
  return `${d.at}:${d.sessionId}`
}

/** "Recent decisions" under the stuck-sessions switch: folded away behind one line with the count;
 *  open, the newest first, grouped by day, one line each (time, session, what was decided in plain
 *  words, how many times). A line opens to its accounts, what they had left and the plugin's note. */
function decisionsBlock(list: readonly DecisionRecord[], view: DecisionsView, now: number): string {
  const open = view.open === true
  const newest = [...list].sort((a, b) => b.at - a.at)
  const shown = view.all ? newest : newest.slice(0, DECISIONS_SHOWN)
  const older = newest.length - shown.length
  let day = ''
  const lines = shown
    .map((d) => {
      const key = decisionKey(d)
      const on = view.openKey === key
      const label = dayLabel(d.at, now)
      const head = label !== day ? `<li class="dday">${esc(label)}</li>` : ''
      day = label
      // A word joiner keeps "×3" with the word before it.
      const times = d.times && d.times > 1 ? `&#8288;<em class="x">×${d.times}</em>` : ''
      const details = decisionDetails(d, (at) => pastWhen(at, now))
        .map((row) => `<li${row.note ? ' class="note"' : ''}><span class="k">${esc(row.label)}</span><span>${esc(row.value)}${row.numbers ? ` · <span class="n">${esc(row.numbers)}</span>` : ''}</span></li>`)
        .join('')
      return `${head}<li class="dc${on ? ' open' : ''}"><button class="dh" data-action="decision" data-key="${esc(key)}" aria-expanded="${on}"><span class="t">${esc(timeOfDay(d.at))}</span><span class="tx"><i class="dot ${decisionTone(d)}" aria-hidden="true"></i><b>${esc(d.title)}</b> <span>${esc(decisionText(d))}</span>${times}</span></button><div class="more"><div><ul class="dd">${details}</ul></div></div></li>`
    })
    .join('')
  const count = list.length ? ` <span class="cnt">${list.length}</span>` : ''
  const body = list.length
    ? `<p class="hint dhint">${tr(
        `What the plugin decided each time a session stopped on an error; the last ${DECISIONS_KEPT} are kept. Open one for its accounts and numbers.`,
        `会话报错停下时插件每次的判断，保留最近 ${DECISIONS_KEPT} 条；点开一条看账号和额度。`
      )}</p><ol class="dl">${lines}</ol>${older > 0 ? `<button class="lnk dmore" data-action="decisions-all">${tr(`Show ${older} older`, `显示更早的 ${older} 条`)}</button>` : ''}`
    : `<p class="hint dhint">${tr('Nothing yet. Each time a session stops on an error, what the plugin decided shows here.', '还没有记录。会话报错停下时，插件怎么判断的会记在这里。')}</p>`
  return `<button class="exp dexp${open ? ' on' : ''}" data-action="decisions" aria-expanded="${open}" aria-controls="dcBox">${ICON.chev} ${tr('Recent decisions', '最近的判断')}${count}</button>
    <div class="more${open ? ' open' : ''}" id="dcBox"><div>${body}</div></div>`
}

function numberRow(key: string, label: string, hint: string, value: number, min: number, max: number): string {
  return `<label class="nrow"><span>${esc(label)}<span class="d">${esc(hint)}</span></span><span class="num"><input type="number" inputmode="numeric" data-setting="${key}" min="${min}" max="${max}" step="1" value="${value}" aria-label="${esc(label)}"><i>%</i></span></label>`
}

function modeDescription(mode: Mode): string {
  return mode === 'fable-opus-paid'
    ? tr('When Fable runs out, Opus next; usage credits only after that', 'Fable 用完了先退到 Opus，Opus 也没了才花钱')
    : mode === 'fable-paid-opus'
      ? tr('Pays with usage credits to keep Fable; Opus last', '宁可花用量额度也要 Fable，最后才退到 Opus')
      : tr('Ignores Fable; switches by 5h / 7d only', '不看 Fable，只按 5h / 7d 换')
}

/** The switch mode: the plugin cannot read which model a session runs, so the person picks the
 *  order of stages to go through. One radio per mode with its order and what it means. */
function modePicker(chosen: Mode): string {
  const options = MODE_KEYS.map((mode) => {
    const on = mode === chosen
    const chain = MODES[mode].map((stage) => (stage === 'paid' ? `<span class="pay">${esc(stageName(stage))}</span>` : esc(stageName(stage)))).join('<span class="ar" aria-hidden="true">→</span>')
    return `<button class="rad${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-action="mode" data-mode="${mode}"><span class="o" aria-hidden="true"></span><span><b>${esc(modeName(mode))}</b><span class="chain">${chain}</span><span class="chain">${esc(modeDescription(mode))}</span></span><span class="def">${mode === DEFAULT_MODE ? tr('default', '默认') : ''}</span></button>`
  }).join('')
  return `<div role="radiogroup" aria-label="${tr('Switch mode', '换号模式')}">${options}</div>
    <p class="hint">${tr(
      'When no account is left at one stage, the next one is used; it goes back as soon as one returns. Usage credits are real money.',
      '前一级没有号可用时退到下一级，有号了自动换回。用量付费是真钱。'
    )}</p>`
}

const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** The settings page for the given setting values (missing ones read as their defaults). `mode`
 *  is the panel's own switch mode and `continueStuck` its "Continue stuck sessions" switch (both
 *  kept in the plugin's storage, not in Orca's settings), as the snapshot reports them;
 *  `thresholdsOpen` shows the leave thresholds and limits; `decisions` (from the plugin's storage)
 *  and `decisionsView` are the recent decisions about stuck sessions and how they are folded. */
export function renderSettings(
  values: Record<string, unknown>,
  mode: Mode = DEFAULT_MODE,
  continueStuck = false,
  opts: { thresholdsOpen?: boolean; decisions?: readonly DecisionRecord[]; decisionsView?: DecisionsView; now?: number; platform?: string } = {}
): string {
  const prefs = normalizePrefs(values)
  const minutes = n(values.refreshMinutes, 10)
  const choices = PAGE_REFRESH_CHOICES.includes(minutes) ? PAGE_REFRESH_CHOICES : [...PAGE_REFRESH_CHOICES, minutes].sort((a, b) => a - b)
  const langLabels: Record<string, string> = { auto: tr('Auto', '自动'), en: 'English', zh: '简体中文' }
  const open = opts.thresholdsOpen === true
  return `<div class="pn set">
  <header class="ph"><button class="back" data-action="back" aria-label="${tr('Back', '返回')}">${ICON.back}<h1>${tr('Settings', '设置')}</h1></button></header>
  <section id="sec-mode"><h2>${tr('Switch mode', '换号模式')}</h2>${modePicker(mode)}</section>
  <section><h2>${tr('Switching', '自动换号')}</h2>
    ${settingToggle('autoSwitch', tr('Auto-switch', '自动换号'), tr('Master switch; off = suggestions only, nothing switches on its own', '总开关；关掉后只给建议，不会自己换'), values.autoSwitch !== false)}
    ${settingToggle('autoFailover', tr('Leave at once when it runs out', '额度用完时马上换'), tr('At the leave threshold or when locked; does not wait for idle chats', '到切走线或被锁定时，不等聊天空闲'), values.autoFailover !== false)}
    ${settingToggle('autoSelect', tr('Switch when clearly better', '有明显更好的号时换'), tr('Waits until every chat on this computer has been idle for an hour, so open chats need not reread', '等本机聊天都空闲满 1 小时再换，免得正在聊的会话重读'), values.autoSelect !== false)}
  </section>
  <section><h2>${tr('Stuck sessions', '停在上限的会话')}</h2>${continueRow(continueStuck, !opts.platform || movesStuckSessions(opts.platform))}
    ${decisionsBlock(opts.decisions ?? [], opts.decisionsView ?? {}, opts.now ?? Date.now())}</section>
  <section><h2>${tr('When to switch', '什么时候换')}</h2>
    <button class="exp${open ? ' on' : ''}" data-action="thresholds" aria-expanded="${open}" aria-controls="thBox">${ICON.chev} ${tr('Leave thresholds and limits', '切走线和门槛')}</button>
    <div class="more${open ? ' open' : ''}" id="thBox"><div><div class="nums">
      ${numberRow('leaveFiveHour', tr('Leave threshold · 5h', '切走线 · 5h'), tr('Leave the current account here', '当前号用到这里就换'), n(values.leaveFiveHour, DEFAULT_RULES.leaveFiveHour), 1, 100)}
      ${numberRow('leaveSevenDay', tr('Leave threshold · 7d', '切走线 · 7d'), tr('100 = only when used up', '100 = 用满才换'), n(values.leaveSevenDay, DEFAULT_RULES.leaveSevenDay), 1, 100)}
      ${numberRow('fiveHourSkip', tr('Candidate limit · 5h', '候选上限 · 5h'), tr('Never switch to an account above this', '超过的号不会被选成新默认'), n(values.fiveHourSkip, DEFAULT_RULES.fiveHourSkip), 1, 100)}
      ${numberRow('sevenDaySkip', tr('Candidate limit · 7d', '候选上限 · 7d'), tr('Same, for the 7-day window', '7 天窗口同理'), n(values.sevenDaySkip, DEFAULT_RULES.sevenDaySkip), 1, 100)}
      ${numberRow('switchMarginPercent', tr('Switch gap', '换号门槛'), tr('How much better another account must score', '别的号评分要高出多少'), n(values.switchMarginPercent, DEFAULT_RULES.switchMarginPercent), 0, 1000)}
      <p class="hint">${tr('The same settings as Orca → Settings → Plugins → Claude Balancer (the switch mode is only here).', '与 Orca 设置 → 插件 → Claude Balancer 中的设置相同（「换号模式」只在这里）。')}</p>
    </div></div></div>
  </section>
  <section><h2>${tr('Refresh', '自动刷新')}</h2>${segmented(tr('Refresh interval', '刷新间隔'), choices.map((m) => ({ label: m === 0 ? tr('Off', '关') : tr(`${m} min`, `${m} 分`), on: m === minutes, attrs: `data-action="interval" data-minutes="${m}"` })))}
    <p class="hint">${tr('Too often may be rate-limited; near the leave threshold the current account is still checked every minute.', '太频繁可能被限流；当前号快到切走线时仍每分钟查一次。')}</p></section>
  <section><h2>${tr('Language', '语言')}</h2>${segmented(tr('Language', '语言'), LANGUAGE_KEYS.map((k) => ({ label: langLabels[k], on: k === prefs.language, attrs: `data-action="lang" data-lang="${k}"` })))}
    <p class="hint">${tr('Panel, status bar and notifications. Command palette titles stay bilingual.', '用于面板、状态栏和通知；命令面板标题保持中英双语。')}</p></section>
  <p class="again"><button class="lnk" data-action="welcome-show">${tr('Show the welcome again', '重新显示欢迎页')}</button></p>
</div>`
}

/** The numeric settings the page edits, with their bounds, for clamping what is typed. */
export const NUMBER_SETTINGS: Record<string, [number, number]> = {
  leaveFiveHour: [1, 100],
  leaveSevenDay: [1, 100],
  fiveHourSkip: [1, 100],
  sevenDaySkip: [1, 100],
  switchMarginPercent: [0, 1000]
}

export const SETTINGS_CSS = `${BASE_CSS}
.set { padding:10px 14px 24px; font-variant-numeric:tabular-nums; min-height:100vh; }
.set > * { max-width:680px; }
.set .ph { display:flex; align-items:center; height:30px; }
.set .back { border:0; background:transparent; display:inline-flex; align-items:center; gap:4px; cursor:pointer; padding:4px 8px 4px 2px; margin-left:-2px; border-radius:6px; }
@media (hover:hover) { .set .back:hover { background:var(--hover); } }
.set .back h1 { margin:0; font-size:13px; font-weight:650; }
.set section { padding:14px 0; border-bottom:1px solid var(--orca-border); }
.set section:last-of-type { border-bottom:0; }
.set h2 { margin:0 0 8px; font-size:11.5px; font-weight:600; color:var(--orca-muted-foreground); }
.rad { display:grid; grid-template-columns:16px minmax(0, 1fr) auto; gap:10px; align-items:start; text-align:left; border:0; background:transparent; padding:8px; margin:0 -8px; width:calc(100% + 16px); border-radius:7px; cursor:pointer; transition:background-color .15s ease; }
@media (hover:hover) { .rad:hover { background:var(--hover); } }
.rad .o { width:14px; height:14px; border-radius:50%; border:1.5px solid var(--hatch); margin-top:2px; position:relative; transition:border-color .15s ease; }
.rad.on .o { border-color:var(--bar); }
.rad .o::after { content:""; position:absolute; inset:2.5px; border-radius:50%; background:var(--bar); transform:scale(0); transition:transform .2s var(--ease-out); }
.rad.on .o::after { transform:scale(1); }
.rad b { font-weight:600; font-size:12.5px; }
.chain { display:block; font-size:11.5px; color:var(--orca-muted-foreground); margin-top:1px; }
.chain .ar { color:var(--faint); margin:0 4px; }
.chain .pay { color:var(--money); }
.rad .def { font-size:10.5px; color:var(--orca-muted-foreground); margin-top:2px; }
.hint { font-size:11.5px; color:var(--orca-muted-foreground); margin:6px 0 0; line-height:1.55; }
.trow { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:12px; align-items:start; padding:8px 0; }
.trow + .trow { border-top:1px solid var(--orca-border); }
.trow b { font-weight:500; font-size:12.5px; display:block; }
.trow .d { font-size:11.5px; color:var(--orca-muted-foreground); line-height:1.5; margin-top:1px; display:block; }
.tgb { border:0; background:transparent; padding:4px 0; cursor:pointer; margin-top:1px; }
.exp { border:0; background:transparent; padding:0; cursor:pointer; font-size:12.5px; display:inline-flex; gap:6px; align-items:center; }
.exp svg { transition:transform .2s var(--ease-out); }
.exp.on svg { transform:rotate(90deg); }
.nums { margin-top:4px; }
.nrow { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:10px; align-items:center; padding:6px 0; font-size:12px; }
.nrow .d { font-size:11px; color:var(--orca-muted-foreground); display:block; }
.num { display:inline-flex; align-items:center; gap:3px; border:1px solid var(--orca-border); border-radius:6px; padding:3px 6px; background:var(--orca-background); color:var(--orca-muted-foreground); }
.num:focus-within { border-color:var(--bar); }
.num input { width:44px; border:0; background:transparent; color:var(--orca-foreground); font:inherit; font-variant-numeric:tabular-nums; text-align:right; outline:none; }
.num i { font-style:normal; }
.pseg { display:flex; background:var(--orca-muted, var(--hover)); border-radius:7px; padding:2px; gap:2px; }
.pseg button { flex:1; min-width:0; border:0; background:transparent; padding:4px 0; border-radius:5px; font-size:12px; cursor:pointer; color:var(--orca-muted-foreground); white-space:nowrap; transition:background-color .15s ease, color .15s ease; }
.pseg button.on { background:var(--orca-background); color:var(--orca-foreground); box-shadow:0 1px 2px rgba(0,0,0,.08); }
.again { margin:4px 0 0; padding-top:12px; }
.dexp { margin-top:6px; }
.exp .cnt { color:var(--orca-muted-foreground); font-size:11.5px; font-variant-numeric:tabular-nums; }
.dhint { margin:6px 0 2px; }
.dl { list-style:none; margin:0; padding:0; }
.dday { font-size:11px; font-weight:600; color:var(--orca-muted-foreground); margin:10px 0 2px; }
.dh { display:grid; grid-template-columns:2.9em minmax(0, 1fr); gap:8px; align-items:baseline; width:calc(100% + 12px); margin:0 -6px; padding:4px 6px; border:0; background:transparent; text-align:left; border-radius:6px; cursor:pointer; font-size:12px; line-height:1.45; transition:background-color .15s ease; }
@media (hover:hover) { .dh:hover { background:var(--hover); } }
.dh .t { color:var(--orca-muted-foreground); font-size:11.5px; white-space:nowrap; }
.dh .tx { min-width:0; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; }
.dc.open .dh .tx { display:block; }
.dh .tx b { font-weight:500; }
.dh .tx > span { color:var(--orca-muted-foreground); }
.dh .x { font-style:normal; color:var(--faint); margin-left:5px; white-space:nowrap; }
.dot { display:inline-block; width:6px; height:6px; border-radius:50%; margin-right:6px; vertical-align:1px; background:var(--hatch); }
.dot.moved { background:var(--bar); }
.dot.warn { background:var(--low); }
.dot.wait { background:transparent; box-shadow:inset 0 0 0 1.5px var(--orca-muted-foreground); }
.dd { list-style:none; margin:0; padding:1px 0 8px calc(2.9em + 8px); font-size:11.5px; color:var(--orca-muted-foreground); line-height:1.5; display:grid; grid-template-columns:auto minmax(0, 1fr); gap:2px 10px; }
.dd li { display:contents; }
.dd .k { color:var(--faint); white-space:nowrap; }
.dd li > span:last-child { overflow-wrap:anywhere; }
.dd .n { white-space:nowrap; }
.dd .note > span:last-child { color:var(--faint); font-size:11px; }
.dmore { margin-top:6px; }
`
