// Six panel styles drawn from one view model (src/vm.ts), ported from the design draft options-game.html (in git history at v1.3.5).
// Every style shows every function with the same data-action buttons src/panel.ts listens for:
// autoswitch, refresh, select (data-id), style and lang (the palette menu). Orca's light
// theme maps to each style's day look and its dark theme (html.dark) to the night look.
import { tr } from './i18n'
import type { MenuPrefs, StyleKey } from './prefs'
import { gearButton } from './settings-view'
import type { AccountVM, Level, ViewModel } from './vm'

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const pctOr = (v: number | null) => (v === null ? '—' : `${Math.round(v)}%`)
const num = (v: number | null) => (v === null ? '—' : `${Math.round(v)}`)
const busy = (vm: ViewModel) => (vm.busy ? ' disabled' : '')
const toggleAttrs = (vm: ViewModel) =>
  `data-action="autoswitch" data-on="${vm.autoSwitch ? 'false' : 'true'}" role="switch" aria-checked="${vm.autoSwitch}"${busy(vm)}`
const selectBtn = (id: string, text: string, cls: string, vm: ViewModel) =>
  `<button class="${cls}" data-action="select" data-id="${esc(id)}"${busy(vm)}>${esc(text)}</button>`
const REFRESH_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>'
const refreshBtn = (vm: ViewModel, cls: string) =>
  `<button class="${cls}" data-action="refresh" title="${esc(vm.labels.refresh)}" aria-label="${esc(vm.labels.refresh)}"${busy(vm)}><span class="${vm.busy ? 'spin' : ''}">${REFRESH_SVG}</span></button>`
const message = (vm: ViewModel, cls: string) => (vm.message ? `<div class="${cls}"><b>${esc(vm.labels.failed)}</b> ${esc(vm.message)}</div>` : '')
const rulesList = (vm: ViewModel) => vm.rules.map((r) => `<li>${esc(r)}</li>`).join('')
const statusLine = (vm: ViewModel) =>
  [
    vm.lastFailover ? `${vm.labels.lastSwitch} ${vm.lastFailover.at}: ${vm.lastFailover.from} → ${vm.lastFailover.to} (${vm.lastFailover.reason})` : '',
    vm.lastDecision ?? '',
    vm.updated,
    vm.polling ? vm.labels.pollingNote : ''
  ]
    .filter(Boolean)
    .map(esc)
    .join(' · ')
/** The class of the mode line at the top: calm on the mode's first stage, amber once it has moved
 *  down a stage, red while paying with usage credits or with no account to switch to. */
const modeCls = (vm: ViewModel) => (vm.notice.tone === 'good' ? '' : vm.notice.tone === 'full' ? ' warn danger' : ' warn')
/** The Fable value column's tooltip, with the account's usage credits when they are on. */
const fableTitle = (a: AccountVM) => `Fable: ${a.fable.text}${a.credits ? ` · ${tr('usage credits', '用量额度')} ${a.credits}` : ''}`
const initials = (name: string) =>
  name
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((w) => [...w][0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

/** A stable colour per account name, for portraits and team stripes. */
function hue(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return `hsl(${h} 62% 50%)`
}

// ===================================================================== A · The Party (RPG)
function party(vm: ViewModel, prefs: MenuPrefs, notes = ''): string {
  const L = vm.labels
  const flag = (a: AccountVM) =>
    a.current
      ? `<span class="flag active">♛ ${tr('Active hero', '出战英雄')}</span>`
      : a.recommended
        ? `<span class="flag next">▶ ${tr('Next up', '下一位')}</span>`
        : a.locked
          ? `<span class="flag st">${tr('Stunned', '眩晕')} · ${esc(a.locked)}</span>`
          : a.error
            ? `<span class="flag st">${esc(L.noData)}</span>`
            : a.noFable
              ? `<span class="flag ex">${esc(L.noFable)}</span>`
              : a.over
                ? `<span class="flag ${a.keepsGoing ? 'tired' : 'ex'}">${a.keepsGoing ? tr('Tired', '疲惫') : tr('Exhausted', '力竭')} · ${esc(a.over)}</span>`
                : ''
  const lv = (a: AccountVM) => (a.left7 === null ? '—' : Math.max(1, Math.round(a.left7 / 10)))
  const hero = (a: AccountVM) => `<div class="hero${a.current ? ' active' : ''}${a.recommended ? ' next' : ''}${(a.over && !a.keepsGoing) || a.locked || a.error ? ' down' : ''}">
    <div class="portrait" style="background:linear-gradient(160deg, ${hue(a.name)}, color-mix(in srgb, ${hue(a.name)} 55%, #000))">${esc(initials(a.name))}<span class="lv">LV ${lv(a)}</span></div>
    <div>
      <div class="nm"><b>${esc(a.name)}</b>${flag(a)}${a.paying ? `<span class="flag tired">💰 ${esc(L.paying)}</span>` : ''}${a.stale ? `<span class="flag old">${esc(L.old)}</span>` : ''}</div>
      <div class="stat" title="5h"><span>HP</span><span class="bar hp"><i style="width:${a.left5 ?? 0}%"></i></span><span class="v">${pctOr(a.f5)}${a.back5 ? ` · ${a.back5}` : ''}</span></div>
      <div class="stat" title="7d"><span>MP</span><span class="bar mp"><i style="width:${a.left7 ?? 0}%"></i></span><span class="v">${pctOr(a.f7)} · ${esc(a.reset7Short)}</span></div>
      <div class="stat" title="${esc(fableTitle(a))}"><span>Fable</span><span class="bar fb ${a.fable.tone}"><i style="width:${a.fable.left ?? 0}%"></i></span><span class="v">${a.fable.used === null ? esc(a.fable.text) : `${pctOr(a.fable.used)} · ${esc(a.fable.resetShort)}`}</span></div>
      <div class="stat" title="${esc(L.week)}"><span>XP</span><span class="bar xp"><i style="width:${a.cycle ?? 0}%"></i></span><span class="v">${esc(a.in7)}</span></div>
    </div>
    <div class="foot"><span title="${esc(a.detail)}">${esc(a.advice)}</span>${a.canSelect ? selectBtn(a.id, tr('Make leader ›', '设为队长 ›'), 'lnk', vm) : ''}</div>
  </div>`
  const hp = vm.accounts.filter((a) => a.left5 !== null)
  const totalHp = hp.length ? Math.round(hp.reduce((s, a) => s + (a.left5 ?? 0), 0) / hp.length) : 0
  return `<div class="sk sk-party">
    <div class="title"><h1>⚔ ${tr('The Party', '冒险小队')}</h1><div class="cmds">
      <button class="btn" ${toggleAttrs(vm)}><span class="dot${vm.autoSwitch ? '' : ' off'}"></span>${esc(L.autoSwitch)}: ${vm.autoSwitch ? L.on : L.off}</button>${refreshBtn(vm, 'btn')}${gearButton()}</div></div>
    ${message(vm, 'banner msg')}
    ${notes}
    <section class="banner">
      <div class="phd"><b>${tr('Party MP · week', '队伍 MP · 本周')}</b><strong>${vm.headroom}<small> ${tr('heroes', '人份')} · ${vm.avgLeft}% ${tr('avg', '平均')}</small></strong></div>
      <span class="bar mp"><i style="width:${vm.avgLeft}%"></i></span>
      <div class="phd"><b>${tr('Party HP · 5h', '队伍 HP · 5h')}</b><strong style="font-size:18px">${totalHp}%<small> · ${vm.usable}/${vm.total} ${tr('can fight', '可出战')}</small></strong></div>
      ${vm.allFull ? '' : `<div class="quest mode${modeCls(vm)}">${esc(vm.notice.text)}</div>`}
      ${vm.current ? `<div class="quest">♛ <span>${tr('Leading', '队长')}: <b>${esc(vm.current.name)}</b> · HP ${pctOr(vm.current.f5 === null ? null : 100 - vm.current.f5)} · MP ${pctOr(vm.current.left7)}${vm.current.fable ? ` · ${esc(vm.current.fable)}` : ''}</span></div>` : ''}
      ${vm.suggestion ? `<div class="quest">▶ <span>${tr('Next up', '下一位')}: <b>${esc(vm.suggestion.name)}</b> · ${esc(vm.suggestion.reason)}</span>${selectBtn(vm.suggestion.id, tr('Make leader', '设为队长'), 'lnk go', vm)}</div>` : vm.allFull ? `<div class="quest">☠ <span>${esc(L.allFull)}</span></div>` : ''}
      ${vm.autoSwitch ? '' : `<div class="quest warn">${esc(L.offHint)}</div>`}
    </section>
    <div class="grid">${vm.accounts.map(hero).join('')}</div>
    <details class="how"><summary>📜 ${tr('Rules of the realm', '王国规则')} · ${esc(L.how)}</summary><ul>${rulesList(vm)}</ul></details>
    <p class="status">${statusLine(vm)}</p>
  </div>`
}

// ===================================================================== B · 8-Bit
const GLYPHS: Record<string, string> = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110', C: '01111 10000 10000 10000 10000 10000 01111',
  D: '11110 10001 10001 10001 10001 10001 11110', E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01111 10000 10000 10011 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001', I: '11111 00100 00100 00100 00100 00100 11111',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111', M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 11001 10101 10011 10001 10001 10001', O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001', S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100', U: '10001 10001 10001 10001 10001 10001 01110', W: '10001 10001 10001 10101 10101 10101 01010',
  Y: '10001 10001 01010 00100 00100 00100 00100', 1: '00100 01100 00100 00100 00100 00100 01110', ' ': '00000 00000 00000 00000 00000 00000 00000'
}
/** Bitmap headings drawn as SVG rects: a real pixel look with no font file. */
export function pixelText(text: string, px = 2): string {
  const chars = [...text.toUpperCase()]
  let rects = ''
  chars.forEach((ch, i) => {
    ;(GLYPHS[ch] ?? GLYPHS[' ']).split(' ').forEach((row, y) =>
      [...row].forEach((bit, x) => {
        if (bit === '1') rects += `<rect x="${(i * 6 + x) * px}" y="${y * px}" width="${px}" height="${px}"/>`
      })
    )
  })
  const w = chars.length * 6 * px - px
  return `<svg class="px" width="${w}" height="${7 * px}" viewBox="0 0 ${w} ${7 * px}" fill="currentColor" role="img" aria-label="${esc(text)}">${rects}</svg>`
}
const SPRITES: Record<string, string> = {
  heart: '01100110 11111111 11111111 11111111 01111110 00111100 00011000 00000000',
  crown: '10011001 10111101 11111111 11111111 01111110 01111110 00000000 00000000',
  lock: '00111100 01000010 01000010 11111111 11100111 11100111 11111111 00000000',
  star: '00011000 00011000 11111111 01111110 00111100 01100110 11000011 00000000',
  bolt: '00001100 00011000 00110000 01111110 00001100 00011000 00110000 00000000'
}
function sprite(name: string, color: string, px = 2): string {
  let r = ''
  SPRITES[name].split(' ').forEach((row, y) =>
    [...row].forEach((b, x) => {
      if (b === '1') r += `<rect x="${x * px}" y="${y * px}" width="${px}" height="${px}"/>`
    })
  )
  return `<svg class="px" width="${8 * px}" height="${8 * px}" viewBox="0 0 ${8 * px} ${8 * px}" fill="${color}" aria-hidden="true">${r}</svg>`
}
function bit(vm: ViewModel, prefs: MenuPrefs, notes = ''): string {
  const L = vm.labels
  const cells = (v: number | null, n: number, cls: string) => {
    const on = Math.round(((v ?? 0) / 100) * n)
    return `<span class="cells ${cls}">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}</span>`
  }
  const hearts = (a: AccountVM) => {
    const full = Math.round((a.left5 ?? 0) / 20)
    return `<span class="hearts">${Array.from({ length: 5 }, (_, i) => sprite('heart', i < full ? 'var(--heart)' : 'var(--dimheart)')).join('')}</span>`
  }
  const card = (a: AccountVM) => `<div class="pbox card${a.current ? ' cur' : ''}${(a.over && !a.keepsGoing) || a.locked || a.error ? ' off' : ''}">
    <div class="ctop">${a.current ? sprite('crown', 'var(--gold)') : a.recommended ? sprite('star', 'var(--hi)') : a.locked ? sprite('lock', 'var(--dim)') : a.over ? sprite('bolt', 'var(--heart)') : sprite('heart', 'var(--heart)')}<b>${esc(a.name)}</b>
      ${a.current ? '<span class="tag cur">P1</span>' : a.recommended ? `<span class="tag rec">${tr('NEXT', '下一个')}</span>` : a.locked ? `<span class="tag lock">${tr('LOCKED', '锁定')}</span>` : a.error ? `<span class="tag lock">${esc(L.noData)}</span>` : a.noFable ? `<span class="tag over">${tr('NO FABLE', '无 FABLE')}</span>` : a.over ? `<span class="tag over">${a.keepsGoing ? tr('LOW', '快满') : 'K.O.'}</span>` : ''}${a.paying ? `<span class="tag rec">$ ${esc(L.paying)}</span>` : ''}${a.stale ? `<span class="tag lock">${esc(L.old)}</span>` : ''}</div>
    <div class="rowp"><span>5H</span>${hearts(a)}<span class="v">${pctOr(a.f5)}${a.back5 ? ' @' + a.back5 : ''}</span></div>
    <div class="rowp"><span>7D</span>${cells(a.left7, 10, a.tone7 === 'full' ? 'r' : a.tone7 === 'warn' ? 'w' : '')}<span class="v">${pctOr(a.f7)} ${esc(a.reset7Short)}</span></div>
    <div class="rowp" title="${esc(fableTitle(a))}"><span>FABLE</span>${cells(a.fable.left, 10, a.fable.tone === 'full' ? 'r' : a.fable.tone === 'warn' ? 'w' : '')}<span class="v">${a.fable.used === null ? esc(a.fable.text) : `${pctOr(a.fable.used)} ${esc(a.fable.resetShort)}`}</span></div>
    <div class="rowp"><span>WK</span>${cells(a.cycle, 10, 't')}<span class="v">${esc(a.in7)}</span></div>
    <div class="cfoot"><span title="${esc(a.detail)}">${esc(a.advice)}</span>${a.canSelect ? selectBtn(a.id, tr('SELECT ▶', '选择 ▶'), 'lnk', vm) : ''}</div>
  </div>`
  return `<div class="sk sk-bit">
    <div class="bhud">${pixelText('CLAUDE QUOTA', 2)}<div class="bbtns"><button class="pbtn alt${vm.autoSwitch ? ' on' : ''}" ${toggleAttrs(vm)}>${tr('AUTO', '自动')} ${vm.autoSwitch ? 'ON' : 'OFF'}</button>${refreshBtn(vm, 'pbtn alt')}${gearButton()}</div></div>
    ${message(vm, 'pbox msg')}
    ${notes}
    <div class="pbox score">
      <div class="line">${pixelText('1UP', 2)} <b>${vm.headroom}</b> ${tr('lives this week', '条命（本周）')} · ${vm.avgLeft}% · ${vm.usable}/${vm.total} ${tr('ready', '可用')}</div>
      ${vm.allFull ? '' : `<div class="line mode${modeCls(vm)}">${esc(vm.notice.text)}</div>`}
      ${vm.current ? `<div class="line">${sprite('crown', 'var(--gold)')} ${tr('PLAYER', '玩家')} <b>${esc(vm.current.name)}</b> · 5H ${pctOr(vm.current.f5)} · 7D ${pctOr(vm.current.f7)}${vm.current.fable ? ` · ${esc(vm.current.fable)}` : ''}</div>` : ''}
      ${vm.suggestion ? `<div class="line">${sprite('star', 'var(--ink)')} ${tr('NEXT', '下一个')} <b>${esc(vm.suggestion.name)}</b> · ${esc(vm.suggestion.reason)} ${selectBtn(vm.suggestion.id, tr('SELECT', '选择'), 'sel', vm)}</div>` : vm.allFull ? `<div class="line">${esc(L.allFull)}</div>` : ''}
      ${vm.autoSwitch ? `<div class="line blink">${pixelText('AUTO SWITCH READY', 1.5)}</div>` : `<div class="line warn">${esc(L.offHint)}</div>`}
    </div>
    <div class="grid">${vm.accounts.map(card).join('')}</div>
    <details class="pbox how"><summary>? ${tr('HOW TO PLAY', '玩法')} · ${esc(L.how)}</summary><ul>${rulesList(vm)}</ul></details>
    <p class="status">${statusLine(vm)}</p>
  </div>`
}

// ===================================================================== C · Cockpit (sci-fi HUD)
function cockpit(vm: ViewModel, prefs: MenuPrefs, notes = ''): string {
  const L = vm.labels
  const color = (t: Level) => (t === 'full' ? 'var(--bad)' : t === 'warn' ? 'var(--warn)' : t === 'none' ? 'var(--sub)' : 'var(--ok)')
  const segs = (v: number | null, c: string) => {
    const on = Math.round(((v ?? 0) / 100) * 20)
    return `<span class="segs" style="--c:${c}">${Array.from({ length: 20 }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}</span>`
  }
  const reactor = () => {
    const n = 36, r = 42, c = 52
    let s = `<svg class="reactor" width="104" height="104" viewBox="0 0 104 104" role="img" aria-label="${esc(L.headroom)} ${vm.avgLeft}%">`
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2
      s += `<line x1="${(c + Math.cos(a) * (r - 8)).toFixed(1)}" y1="${(c + Math.sin(a) * (r - 8)).toFixed(1)}" x2="${(c + Math.cos(a) * r).toFixed(1)}" y2="${(c + Math.sin(a) * r).toFixed(1)}" stroke="${i / n < vm.avgLeft / 100 ? 'var(--cy)' : 'color-mix(in srgb, var(--sub) 30%, transparent)'}" stroke-width="3" stroke-linecap="round"/>`
    }
    return s + `<circle cx="${c}" cy="${c}" r="24" fill="none" stroke="var(--line)"/><text x="${c}" y="${c + 4}" text-anchor="middle" font-size="16" font-weight="700" fill="var(--ink)">${vm.headroom}</text><text x="${c}" y="${c + 16}" text-anchor="middle" font-size="7" fill="var(--sub)" letter-spacing="1">${tr('RESERVE', '储备')}</text></svg>`
  }
  const radar = () => {
    const c = 110, R = 92
    let s = `<svg viewBox="0 0 220 220" role="img" aria-label="${tr('7-day reset radar', '7 天重置雷达')}">`
    ;[1, 0.66, 0.33].forEach((k) => (s += `<circle cx="${c}" cy="${c}" r="${R * k}" fill="none" stroke="var(--line)"/>`))
    for (let d = 0; d < 7; d++) {
      const a = (d / 7) * Math.PI * 2 - Math.PI / 2
      s += `<line x1="${c}" y1="${c}" x2="${c + Math.cos(a) * R}" y2="${c + Math.sin(a) * R}" stroke="var(--line)"/><text x="${c + Math.cos(a) * (R + 9)}" y="${c + Math.sin(a) * (R + 9) + 3}" text-anchor="middle" font-size="8" fill="var(--sub)">${d === 0 ? tr('NOW', '现在') : '+' + d + 'D'}</text>`
    }
    vm.accounts.forEach((a, i) => {
      const hours = a.cycle === null ? 168 : 168 - (a.cycle / 100) * 168
      const ang = (Math.min(hours, 167) / 168) * Math.PI * 2 - Math.PI / 2
      const rr = R * (0.35 + 0.6 * ((i % 3) / 2))
      const x = c + Math.cos(ang) * rr, y = c + Math.sin(ang) * rr
      const col = a.locked || a.error ? 'var(--sub)' : a.over ? 'var(--bad)' : a.current ? 'var(--cy)' : a.recommended ? 'var(--ok)' : 'var(--ink)'
      s += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(3 + (a.left7 ?? 0) / 25).toFixed(1)}" fill="${col}" opacity=".9"><title>${esc(a.name)}: ${pctOr(a.left7)} · ${esc(a.reset7)}</title></circle><text x="${(x + 7).toFixed(1)}" y="${(y + 3).toFixed(1)}" font-size="7.5" fill="${col}">${esc(a.name.toUpperCase())}</text>`
    })
    return s + '</svg>'
  }
  const unit = (a: AccountVM) => `<div class="unit${a.current ? ' cur' : ''}${a.recommended ? ' rec' : ''}${(a.over && !a.keepsGoing) || a.locked || a.error ? ' off' : ''}">
    <div class="uh"><b>${esc(a.name)}</b>${a.current ? `<span class="st cur">◉ ${tr('Engaged', '在用')}</span>` : a.recommended ? `<span class="st rec">▲ ${tr('Standby · best', '待命 · 最佳')}</span>` : a.locked ? `<span class="st lock">⛔ ${tr('Offline', '离线')} · ${esc(a.locked)}</span>` : a.error ? `<span class="st lock">${esc(L.noData)}</span>` : a.noFable ? `<span class="st over">⛔ ${esc(L.noFable)}</span>` : a.over ? `<span class="st over">⚠ ${tr('Overheat', '过热')} · ${esc(a.over)}</span>` : ''}${a.paying ? `<span class="st over">$ ${esc(L.paying)}</span>` : ''}${a.stale ? `<span class="st lock">${esc(L.old)}</span>` : ''}</div>
    <div class="seg"><span>5H</span>${segs(a.f5, color(a.tone5))}<span class="v">${pctOr(a.f5)}${a.back5 ? ' · ' + a.back5 : ''}</span></div>
    <div class="seg"><span>7D</span>${segs(a.f7, color(a.tone7))}<span class="v">${pctOr(a.f7)} · ${esc(a.reset7Short)}</span></div>
    <div class="seg" title="${esc(fableTitle(a))}"><span>FABLE</span>${segs(a.fable.used, color(a.fable.tone))}<span class="v">${a.fable.used === null ? esc(a.fable.text) : `${pctOr(a.fable.used)} · ${esc(a.fable.resetShort)}`}</span></div>
    <div class="seg"><span>CYC</span>${segs(a.cycle, 'var(--mg)')}<span class="v">T-${esc(a.in7)}</span></div>
    <div class="uf"><span title="${esc(a.detail)}">${esc(a.advice)}</span>${a.canSelect ? selectBtn(a.id, tr('Engage ›', '启用 ›'), 'lnk', vm) : ''}</div>
  </div>`
  return `<div class="sk sk-cockpit">
    <div class="bar"><h1>${tr('Quota // Cockpit', '额度 // 驾驶舱')}</h1><button class="sw${vm.autoSwitch ? ' on' : ''}" ${toggleAttrs(vm)}>${esc(L.autoSwitch)} <b>${vm.autoSwitch ? 'ON' : 'OFF'}</b></button>${refreshBtn(vm, 'sw')}${gearButton()}</div>
    ${message(vm, 'frame2 msgbox')}
    ${notes}
    <div class="frame2"><div class="top3">${reactor()}<div class="msg">
      <span class="lab">${esc(L.headroom)} · ${vm.avgLeft}% · ${vm.usable}/${vm.total} ${tr('units ready', '台可用')}</span>
      ${vm.allFull ? '' : `<span class="lab mode${modeCls(vm)}">${esc(vm.notice.text)}</span>`}
      ${vm.current ? `<div><span>◉ ${tr('ENGAGED', '在用')}</span><b>${esc(vm.current.name)}</b><span>5H ${pctOr(vm.current.f5)} · 7D ${pctOr(vm.current.f7)}${vm.current.fable ? ` · ${esc(vm.current.fable)}` : ''}</span></div>` : ''}
      ${vm.suggestion ? `<div><span>▲ ${tr('RECOMMEND', '推荐')}</span><b class="ok">${esc(vm.suggestion.name)}</b><span>${esc(vm.suggestion.reason)}</span>${selectBtn(vm.suggestion.id, tr('Engage', '启用'), 'eng', vm)}</div>` : vm.allFull ? `<div><span>${esc(L.allFull)}</span></div>` : ''}
      ${vm.autoSwitch ? '' : `<span class="lab warn">${esc(L.offHint)}</span>`}
    </div></div></div>
    <div class="split"><div class="grid">${vm.accounts.map(unit).join('')}</div>
    <div class="frame2 radar"><span class="lab">${tr('7-day reset radar · clockwise from now', '7 天重置雷达 · 从现在顺时针')}</span>${radar()}</div></div>
    <details class="how"><summary>▸ ${tr('Flight rules', '飞行规则')} · ${esc(L.how)}</summary><ul>${rulesList(vm)}</ul></details>
    <p class="status">${statusLine(vm)}</p>
  </div>`
}

// ===================================================================== D · Grand Prix (racing)
function race(vm: ViewModel, prefs: MenuPrefs, notes = ''): string {
  const L = vm.labels
  const fuel = (v: number | null, label: string) => {
    const val = v ?? 0, ang = ((-120 + (val / 100) * 240) * Math.PI) / 180, c = 37, R = 30
    const arc = (from: number, to: number, color: string) => {
      const p = (t: number) => [c + Math.sin((t * Math.PI) / 180) * R, c - Math.cos((t * Math.PI) / 180) * R]
      const [x1, y1] = p(from), [x2, y2] = p(to)
      return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" stroke="${color}" stroke-width="6" fill="none"/>`
    }
    return `<svg class="gauge" width="74" height="62" viewBox="0 0 74 62" role="img" aria-label="${esc(label)} ${pctOr(v)}">
      ${arc(-120, -48, 'var(--red)')}${arc(-48, 24, 'var(--yel)')}${arc(24, 120, 'var(--grn)')}
      <line x1="${c}" y1="${c}" x2="${(c + Math.sin(ang) * (R - 6)).toFixed(1)}" y2="${(c - Math.cos(ang) * (R - 6)).toFixed(1)}" stroke="var(--needle)" stroke-width="2.5" stroke-linecap="round"/>
      <circle cx="${c}" cy="${c}" r="4" fill="var(--needle)"/>
      <text x="${c}" y="58" text-anchor="middle" font-size="12" font-weight="800" fill="var(--needle)">${pctOr(v)}</text></svg>`
  }
  const barColor = (t: Level) => (t === 'full' ? 'var(--red)' : t === 'warn' ? 'var(--yel)' : t === 'none' ? 'var(--sub)' : 'var(--grn)')
  const order = [...vm.accounts].sort((x, y) => {
    const rank = (a: AccountVM) => (a.locked || a.error ? 2 : a.over && !a.keepsGoing ? 1 : 0)
    return rank(x) - rank(y) || y.score - x.score
  })
  let place = 0
  const car = (a: AccountVM) => {
    const pos = a.locked ? 'DNF' : a.error ? '—' : a.over && !a.keepsGoing ? 'PIT' : `P${++place}`
    return `<div class="car${a.current ? ' cur' : ''}${(a.over && !a.keepsGoing) || a.locked || a.error ? ' off' : ''}" style="--team:${hue(a.name)}">
    <div class="pos">${pos}<small>${a.locked ? tr('black flag', '黑旗') : a.over && !a.keepsGoing ? tr('cooling', '冷却中') : `${tr('score', '评分')} ${a.score.toFixed(2)}`}</small></div>
    ${fuel(a.left7, tr('Fuel', '燃油'))}
    <div class="info">
      <div class="nm"><b>${esc(a.name)}</b>${a.current ? `<span class="chip cur">${tr('On track', '赛道上')}</span>` : a.recommended ? `<span class="chip rec">${tr('Next in', '下一位')}</span>` : a.locked ? `<span class="chip lock">${tr('Black flag', '黑旗')} · ${esc(a.locked)}</span>` : a.error ? `<span class="chip lock">${esc(L.noData)}</span>` : a.noFable ? `<span class="chip over">${esc(L.noFable)}</span>` : a.over ? `<span class="chip over">${tr('Overheated', '过热')} · ${esc(a.over)}</span>` : ''}${a.paying ? `<span class="chip over">$ ${esc(L.paying)}</span>` : ''}${a.stale ? `<span class="chip lock">${esc(L.old)}</span>` : ''}</div>
      <div class="mini"><span>${tr('Turbo 5h', '涡轮 5h')}</span><span class="t"><i style="width:${Math.max(3, a.f5 ?? 0)}%;background:${barColor(a.tone5)}"></i></span><span class="v">${pctOr(a.f5)}${a.back5 ? ' · ' + a.back5 : ''}</span></div>
      <div class="mini"><span>${tr('Fuel 7d', '燃油 7d')}</span><span class="t"><i style="width:${Math.max(3, a.f7 ?? 0)}%;background:${barColor(a.tone7)}"></i></span><span class="v">${pctOr(a.f7)} · ${esc(a.reset7Short)}</span></div>
      <div class="mini" title="${esc(fableTitle(a))}"><span>${tr('Nitro', '氮气')} Fable</span><span class="t"><i style="width:${Math.max(3, a.fable.used ?? 0)}%;background:${barColor(a.fable.tone)}"></i></span><span class="v">${a.fable.used === null ? esc(a.fable.text) : `${pctOr(a.fable.used)} · ${esc(a.fable.resetShort)}`}</span></div>
      <div class="mini"><span>${tr('Lap', '圈')}</span><span class="t"><i style="width:${a.cycle ?? 0}%;background:var(--sub)"></i></span><span class="v">${esc(a.in7)}</span></div>
      <div class="lap"><span title="${esc(a.detail)}">${esc(a.advice)}</span>${a.canSelect ? selectBtn(a.id, tr('Send out ›', '派上场 ›'), 'lnk', vm) : ''}</div>
    </div>
  </div>`
  }
  return `<div class="sk sk-race">
    <div class="flagbar"></div>
    <div class="top"><h1>${tr('Grand <span>Prix</span>', '大奖<span>赛</span>')}</h1><button class="b" ${toggleAttrs(vm)}><span class="lt${vm.autoSwitch ? '' : ' off'}"></span>${esc(L.autoSwitch)} ${vm.autoSwitch ? L.on : L.off}</button>${refreshBtn(vm, 'b')}${gearButton()}</div>
    ${message(vm, 'dash msgbox')}
    ${notes}
    <div class="dash">${fuel(vm.avgLeft, L.headroom)}<div class="msg">
      <div><small>${tr('FUEL IN THE GARAGE', '车库燃油')}</small><b>${vm.headroom}</b><small>${tr('tanks', '箱')} · ${vm.usable}/${vm.total} ${tr('cars ready', '辆可用')}</small></div>
      ${vm.allFull ? '' : `<div><small class="mode${modeCls(vm)}">${esc(vm.notice.text)}</small></div>`}
      ${vm.current ? `<div><small>${tr('ON TRACK', '赛道上')}</small><b>${esc(vm.current.name)}</b><small>5h ${pctOr(vm.current.f5)} · ${tr('fuel', '燃油')} ${pctOr(vm.current.left7)}${vm.current.fable ? ` · ${esc(vm.current.fable)}` : ''}</small></div>` : ''}
      ${vm.suggestion ? `<div><small>${tr('NEXT IN', '下一位')}</small><b>${esc(vm.suggestion.name)}</b><small>${esc(vm.suggestion.reason)}</small>${selectBtn(vm.suggestion.id, tr('Send out', '派上场'), 'go', vm)}</div>` : vm.allFull ? `<div><small>${esc(L.allFull)}</small></div>` : ''}
      ${vm.autoSwitch ? '' : `<div><small class="warn">${esc(L.offHint)}</small></div>`}
    </div></div>
    <div class="board">${order.map(car).join('')}</div>
    <details class="how"><summary>🏁 ${tr('Race rules', '比赛规则')} · ${esc(L.how)}</summary><ul>${rulesList(vm)}</ul></details>
    <p class="status">${statusLine(vm)}</p>
  </div>`
}

// ===================================================================== E · Quiet (minimal)
function quiet(vm: ViewModel, prefs: MenuPrefs, notes = ''): string {
  const L = vm.labels
  const note = (a: AccountVM) =>
    [
      a.current ? tr('default', '默认') : a.recommended ? tr('suggested', '建议') : a.locked ? tr('locked', '已锁定') : a.error ? L.noData : a.noFable ? L.noFable : a.over ? a.over : '',
      a.paying ? L.paying : ''
    ]
      .filter(Boolean)
      .join(' · ')
  const row = (a: AccountVM) => `<div class="acct${a.current ? ' cur' : ''}${a.locked || a.error ? ' lock' : ''}">
    <div class="nm">${esc(a.name)}${a.over ? ' <span class="red" title="' + esc(L.overLimit) + '"></span>' : ''}<span class="note">${esc(note(a))}${a.stale ? ' · ' + esc(L.old) : ''}</span></div>
    <div class="line" title="${esc(tr(`7d used ${pctOr(a.f7)}; the tick shows how far the week has run`, `7d 已用 ${pctOr(a.f7)}；刻度表示本周已过去多少`))}"><i style="width:${a.f7 ?? 0}%"></i>${a.cycle === null ? '' : `<u style="left:${a.cycle}%"></u>`}</div>
    <div class="nums" title="${esc(fableTitle(a))}">5h <b>${pctOr(a.f5)}</b> · 7d <b>${pctOr(a.f7)}</b> · Fable <b>${a.fable.used === null ? esc(a.fable.text) : pctOr(a.fable.used)}</b> · ${esc(a.reset7)}</div>
    <div class="meta"><span>${a.back5 ? `5h ${L.back} ${a.back5} · ` : ''}${a.cycle === null ? '' : tr(`week ${a.cycle}% gone`, `本周已过 ${a.cycle}%`)}</span>${a.canSelect ? selectBtn(a.id, L.setDefault, 'lnk', vm) : ''}</div>
  </div>`
  const sentence = vm.current
    ? tr(
        `You’re on <b class="cur">${esc(vm.current.name)}</b> with ${pctOr(vm.current.left7)} of the week left${vm.current.fable ? ` (${esc(vm.current.fable)})` : ''}.`,
        `现在用的是 <b class="cur">${esc(vm.current.name)}</b>，本周还剩 ${pctOr(vm.current.left7)}${vm.current.fable ? `（${esc(vm.current.fable)}）` : ''}。`
      )
    : ''
  const next = vm.suggestion
    ? tr(
        ` <b>${esc(vm.suggestion.name)}</b> resets in ${esc(vm.suggestion.in7)} with ${vm.suggestion.left7}% left — `,
        ` <b>${esc(vm.suggestion.name)}</b> ${esc(vm.suggestion.in7)}后重置、还剩 ${vm.suggestion.left7}%，`
      ) + selectBtn(vm.suggestion.id, tr('use it next', '下一个用它'), 'inl', vm) + '.'
    : vm.allFull
      ? ' ' + esc(L.allFull) + '.'
      : ''
  return `<div class="sk sk-quiet">
    <div class="head"><h1>${esc(L.title)}</h1><div class="ctl"><button class="${vm.autoSwitch ? 'on' : ''}" ${toggleAttrs(vm)}>${esc(L.autoSwitch)} ${vm.autoSwitch ? L.on : L.off}</button><button data-action="refresh"${busy(vm)}>${esc(L.refresh)}</button>${gearButton()}</div></div>
    ${message(vm, 'msg')}
    ${notes}
    ${vm.allFull ? '' : `<p class="modeline mode${modeCls(vm)}">${esc(vm.notice.text)}</p>`}
    <p class="sentence">${sentence}${next} ${tr(`${vm.headroom} accounts’ worth of quota remain this week.`, `本周一共还剩 ${vm.headroom} 个账号的额度。`)}${vm.waiting ? `<span class="waithint">${esc(vm.waiting)}</span>` : ''}${vm.autoSwitch ? '' : `<span class="offhint">${esc(L.offHint)}</span>`}</p>
    <div class="list">${vm.accounts.map(row).join('')}</div>
    <details class="how"><summary>${esc(L.how)}</summary><p>${vm.rules.map(esc).join(' ')}</p></details>
    <p class="status">${statusLine(vm)}</p>
  </div>`
}

// ===================================================================== F · Mono Line (minimal)
function mono(vm: ViewModel, prefs: MenuPrefs, notes = ''): string {
  const L = vm.labels
  const W = 240, H = 34, bw = W / Math.max(1, vm.accounts.length)
  const spark = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${tr('7d left per account', '各账号 7d 剩余')}">${vm.accounts
    .map((a, i) => {
      const v = a.left7 ?? 0, h = Math.max(1.5, (v / 100) * (H - 2))
      return `<rect x="${(i * bw + 2).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(1, bw - 4).toFixed(1)}" height="${h.toFixed(1)}" fill="${a.current ? 'var(--acc)' : 'var(--ink)'}" opacity="${(a.over && !a.keepsGoing) || a.locked || a.error ? 0.25 : 1}"><title>${esc(a.name)}: ${pctOr(a.left7)}</title></rect>`
    })
    .join('')}<line x1="0" x2="${W}" y1="${H - 0.5}" y2="${H - 0.5}" stroke="var(--hair)"/></svg>`
  const st = (a: AccountVM) =>
    [
      a.current ? tr('current default', '当前默认') : a.recommended ? tr('→ next', '→ 下一个') : a.locked ? tr('locked', '已锁定') : a.error ? L.noData : a.noFable ? L.noFable : a.over ? tr('over', '超限') + ' · ' + a.over : '',
      a.paying ? L.paying : ''
    ]
      .filter(Boolean)
      .join(' · ')
  const rows = vm.accounts
    .map(
      (a) => `<tr class="${a.current ? 'cur' : ''}${(a.over && !a.keepsGoing) || a.locked || a.error ? ' dim' : ''}">
    <td><span class="nm">${esc(a.name)}</span><span class="st">${esc(st(a))}${a.stale ? ' · ' + esc(L.old) : ''}</span><span class="st narrow n">${tr('cycle', '周期')} ${a.cycle ?? '—'}% · ${esc(a.reset7)}</span></td>
    <td class="n">${num(a.f5)}</td><td class="n">${num(a.f7)}</td><td class="n" title="${esc(fableTitle(a))}">${a.fable.used === null ? (a.fable.state === 'unknown' ? '—' : '×') : num(a.fable.used)}</td>
    <td class="n hidew">${a.cycle ?? '—'}%</td><td class="n hidew">${a.back5 || '—'}</td><td class="n hidew">${esc(a.reset7)}</td>
    <td>${a.canSelect ? selectBtn(a.id, tr('set', '设为默认'), 'act', vm) : ''}</td></tr>`
    )
    .join('')
  return `<div class="sk sk-mono">
    <div class="head"><h1>${esc(L.title)}</h1><div class="ctl"><button class="${vm.autoSwitch ? 'on' : ''}" ${toggleAttrs(vm)}>${esc(L.autoSwitch.toLowerCase())} <b>${vm.autoSwitch ? L.on : L.off}</b></button><button data-action="refresh"${busy(vm)}>${esc(L.refresh.toLowerCase())}</button>${gearButton()}</div></div>
    ${message(vm, 'msg')}
    ${notes}
    <div class="spark"><div class="lab">${tr('7d left', '7d 剩余')}<b class="n">${vm.headroom}</b>${esc(L.accountsWord)}</div>${spark}</div>
    <div class="sum">${vm.allFull ? '' : `<div class="modeline mode${modeCls(vm)}">${esc(vm.notice.text)}</div>`}${vm.current ? `<div><span class="k">${esc(L.using)}</span><span>${esc(vm.current.name)}</span><span class="n">5h ${num(vm.current.f5)} · 7d ${num(vm.current.f7)}${vm.current.fable ? ` · ${esc(vm.current.fable)}` : ''}</span></div>` : ''}
      ${vm.suggestion ? `<div><span class="k">${esc(L.next)}</span><span>${esc(vm.suggestion.name)}</span><span class="n">${vm.suggestion.left7}% · ${esc(vm.suggestion.in7)}</span>${selectBtn(vm.suggestion.id, L.setDefault.toLowerCase(), 'acc', vm)}</div>` : vm.allFull ? `<div>${esc(L.allFull)}</div>` : ''}
      ${vm.waiting ? `<div class="waithint">${esc(vm.waiting)}</div>` : ''}
      ${vm.autoSwitch ? '' : `<div class="offhint">${esc(L.offHint)}</div>`}</div>
    <table><thead><tr><th>${tr('Account', '账号')}</th><th>5h %</th><th>7d %</th><th>Fable %</th><th class="hidew">${tr('Cycle', '周期')}</th><th class="hidew">${tr('5h back', '5h 恢复')}</th><th class="hidew">${tr('7d resets', '7d 重置')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <details class="how"><summary>${esc(L.how)}</summary><ol>${rulesList(vm)}</ol></details>
    <p class="status n">${statusLine(vm)}</p>
  </div>`
}

export const SKINS: Record<Exclude<StyleKey, 'classic'>, (vm: ViewModel, prefs: MenuPrefs, notes?: string) => string> = { party, bit, cockpit, race, quiet, mono }

/** Styles for the six skins. Each is scoped to .sk-<name>; html.dark switches to its night look. */
export const SKIN_CSS = `
.sk { min-height:100vh; container-type:inline-size; }
.sk button { font:inherit; color:inherit; cursor:pointer; }
.sk button:disabled { opacity:.55; cursor:default; }
.sk .spin { display:inline-block; animation:spin 1s linear infinite; }
.sk .status { margin:12px 0 0; font-size:11px; opacity:.7; }
.sk details.how ul, .sk details.how ol { line-height:1.55; }

/* ---------- A · The Party ---------- */
.sk-party { --bg:#efe3c8; --panel:#fbf4e2; --edge:#8a6a3b; --ink:#2b1d0e; --sub:#6d5634; --hp:#d23b3b; --hp2:#f08a5d; --mp:#3b6fd2; --mp2:#7fb2ff; --xp:#d9a520; --gold:#c9961c; --glow:#1f9d55; --track:#e3d3ae;
  background:radial-gradient(circle at 20% 0%, #fff7e0 0%, transparent 50%), var(--bg); color:var(--ink); font:12.5px/1.45 "Avenir Next", "PingFang SC", system-ui, sans-serif; padding:14px; }
html.dark .sk-party { --bg:#14111f; --panel:#1f1a30; --edge:#6c5a9e; --ink:#efe7ff; --sub:#a99bd0; --track:#2c2545; --gold:#f2c14e; --glow:#33d17a;
  background:radial-gradient(circle at 80% 0%, #2b1f4a 0%, transparent 55%), var(--bg); }
.sk-party .title { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
.sk-party h1 { margin:0; font:700 21px/1 Herculanum, Trattatello, "Iowan Old Style", "Songti SC", serif; letter-spacing:.04em; color:var(--edge); }
html.dark .sk-party h1 { color:var(--gold); }
.sk-party .cmds { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
.sk-party .btn { font-weight:700; font-size:11.5px; border:2px solid var(--edge); background:var(--panel); padding:6px 9px; border-radius:8px; box-shadow:0 3px 0 var(--edge); display:inline-flex; gap:6px; align-items:center; white-space:nowrap; }
.sk-party .btn.main { background:linear-gradient(180deg, #ffd56a, #e8a92a); color:#3b2500; border-color:#9a6a12; box-shadow:0 3px 0 #9a6a12; }
.sk-party .btn .dot { width:10px; height:10px; border-radius:50%; background:var(--glow); box-shadow:0 0 6px var(--glow); }
.sk-party .btn .dot.off { background:var(--track); box-shadow:none; }
.sk-party .banner { margin-top:12px; border:2px solid var(--edge); border-radius:12px; background:var(--panel); padding:12px; display:grid; gap:10px; position:relative; }
.sk-party .banner.msg { display:block; }
.sk-party .phd { display:flex; align-items:baseline; justify-content:space-between; gap:8px; }
.sk-party .phd b { font:700 12px/1.1 Herculanum, "Iowan Old Style", serif; letter-spacing:.06em; text-transform:uppercase; color:var(--sub); }
.sk-party .phd strong { font:800 26px/1 "Avenir Next", sans-serif; font-variant-numeric:tabular-nums; white-space:nowrap; }
.sk-party .phd strong small { font-size:12px; color:var(--sub); font-weight:600; }
.sk-party .quest { display:flex; gap:8px; align-items:center; font-weight:600; }
.sk-party .quest.warn { color:var(--hp); font-weight:600; font-size:12px; }
.sk-party .quest.mode:not(.warn) { font-size:12px; font-weight:500; color:var(--sub); }
.sk-party .quest.danger { font-weight:800; }
.sk-party .lnk { border:0; background:transparent; padding:0; color:var(--edge); font-weight:800; white-space:nowrap; }
html.dark .sk-party .lnk { color:var(--gold); }
.sk-party .lnk.go { margin-left:auto; color:var(--glow); }
.sk-party .bar { height:12px; border-radius:6px; background:var(--track); border:1.5px solid color-mix(in srgb, var(--edge) 70%, transparent); overflow:hidden; position:relative; display:block; }
.sk-party .bar i { position:absolute; inset:0 auto 0 0; }
.sk-party .bar.hp i { background:linear-gradient(180deg, var(--hp2), var(--hp)); }
.sk-party .bar.mp i { background:linear-gradient(180deg, var(--mp2), var(--mp)); }
.sk-party .bar.xp { height:7px; } .sk-party .bar.xp i { background:var(--xp); }
.sk-party .bar.fb i { background:linear-gradient(180deg, #c9a2ff, #8b4fd8); } .sk-party .bar.fb.full i { background:var(--hp); }
.sk-party .grid { margin-top:12px; display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap:10px; }
.sk-party .hero { border:2px solid var(--edge); background:var(--panel); border-radius:12px; padding:10px; display:grid; grid-template-columns:54px 1fr; gap:10px; }
.sk-party .hero.active { border-color:var(--gold); box-shadow:0 0 0 2px var(--gold), 0 6px 18px -8px var(--gold); }
.sk-party .hero.next { box-shadow:0 0 0 2px var(--glow), 0 0 18px -2px var(--glow); }
.sk-party .hero.down { filter:grayscale(.65); opacity:.82; }
.sk-party .portrait { width:54px; height:54px; border-radius:10px; border:2px solid var(--edge); display:grid; place-items:center; font:800 19px/1 "Iowan Old Style", serif; color:#fff; position:relative; }
.sk-party .lv { position:absolute; bottom:-8px; left:50%; transform:translateX(-50%); background:var(--ink); color:var(--panel); font:800 9.5px/1 "Avenir Next"; padding:3px 5px; border-radius:5px; white-space:nowrap; }
.sk-party .nm { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.sk-party .nm b { font-size:14px; }
.sk-party .flag { font:800 9.5px/1 "Avenir Next", "PingFang SC"; padding:3px 6px; border-radius:5px; letter-spacing:.04em; text-transform:uppercase; }
.sk-party .flag.active { background:var(--gold); color:#3b2500; }
.sk-party .flag.next { background:var(--glow); color:#06351a; }
.sk-party .flag.ex { background:var(--hp); color:#fff; }
.sk-party .flag.tired { background:#e8a92a; color:#3b2500; }
.sk-party .flag.st, .sk-party .flag.old { background:#6b7280; color:#fff; }
.sk-party .stat { display:grid; grid-template-columns:34px 1fr 102px; gap:6px; align-items:center; margin-top:5px; font-size:11.5px; }
.sk-party .stat span:first-child { font-weight:800; color:var(--sub); letter-spacing:.04em; }
.sk-party .stat .v { text-align:right; font-variant-numeric:tabular-nums; font-weight:600; white-space:nowrap; }
.sk-party .foot { grid-column:1 / -1; display:flex; justify-content:space-between; gap:8px; font-size:11.5px; color:var(--sub); border-top:1px dashed color-mix(in srgb, var(--edge) 50%, transparent); padding-top:6px; }
.sk-party details.how { margin-top:12px; border:2px solid var(--edge); border-radius:12px; background:var(--panel); padding:10px 12px; font-size:12px; }
.sk-party summary { cursor:pointer; font:700 13px/1.2 Herculanum, "Iowan Old Style", "Songti SC", serif; letter-spacing:.04em; }
.sk-party details.how ul { margin:6px 0 0; padding-left:18px; color:var(--sub); }

/* ---------- B · 8-Bit ---------- */
.sk-bit { --bg:#e9e4d8; --panel:#f7f4ec; --ink:#26262b; --mid:#b9b2a3; --hi:#ffffff; --heart:#d8282c; --dimheart:#d6cfc1; --gem:#2f5fd0; --gold:#f8b800; --dim:#8c8a93;
  background:var(--bg); color:var(--ink); font:12px/1.5 Menlo, "SF Mono", "PingFang SC", monospace; padding:12px; }
html.dark .sk-bit { --bg:#0b0d1e; --panel:#151a3a; --ink:#e8f0ff; --mid:#3a4a9a; --hi:#4dd6ff; --heart:#ff4060; --dimheart:#2a3060; --gem:#5ca8ff; --gold:#ffd000; --dim:#6c76a8; }
.sk-bit .px { display:block; } .sk-bit .px rect { shape-rendering:crispEdges; }
.sk-bit .bhud { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
.sk-bit .bbtns { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
.sk-bit .pbox { border:3px solid var(--ink); background:var(--panel); box-shadow:inset -3px -3px 0 var(--mid), inset 3px 3px 0 var(--hi), 4px 4px 0 var(--ink); padding:8px 10px; }
.sk-bit .pbox.msg { margin-top:10px; }
.sk-bit .pbtn { font:700 11px/1 Silom, Menlo, "PingFang SC", monospace; border:3px solid var(--ink); background:var(--gold); color:#2a1500; padding:6px 8px; box-shadow:inset -3px -3px 0 rgba(0,0,0,.25), 3px 3px 0 var(--ink); text-transform:uppercase; letter-spacing:.04em; white-space:nowrap; }
.sk-bit .pbtn.alt { background:var(--panel); color:var(--ink); }
.sk-bit .pbtn.on::before { content:"■ "; color:#00a800; }
.sk-bit .blink { animation:blink 1s steps(1) infinite; }
@keyframes blink { 50% { opacity:0; } }
.sk-bit .score { margin-top:10px; display:grid; gap:6px; }
.sk-bit .score .line { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.sk-bit .score .line b { font-family:Silom, Menlo, monospace; }
.sk-bit .score .line.warn { color:var(--heart); font-weight:700; }
.sk-bit .score .line.mode:not(.warn) { color:var(--dim); }
.sk-bit .score .line.danger { text-decoration:underline; text-underline-offset:3px; }
.sk-bit .sel { margin-left:auto; font:700 11px/1 Silom, monospace; background:var(--hi); color:var(--ink); border:2px solid var(--ink); padding:3px 6px; }
.sk-bit .grid { margin-top:12px; display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 290px), 1fr)); gap:12px; }
.sk-bit .card.cur { outline:3px dashed var(--gold); outline-offset:3px; }
.sk-bit .card.off { opacity:.72; }
.sk-bit .ctop { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.sk-bit .ctop b { font:700 13px/1 Silom, Menlo, "PingFang SC", monospace; }
.sk-bit .tag { font:700 10px/1 Silom, monospace; padding:3px 5px; border:2px solid var(--ink); }
.sk-bit .tag.cur { background:var(--gold); color:#2a1500; }
.sk-bit .tag.rec { background:var(--hi); color:var(--ink); }
.sk-bit .tag.over { background:var(--heart); color:#fff; }
.sk-bit .tag.lock { background:var(--dim); color:#fff; }
.sk-bit .rowp { display:grid; grid-template-columns:38px 1fr 112px; gap:6px; align-items:center; margin-top:6px; }
.sk-bit .rowp > span:first-child { font:700 11px/1 Silom, monospace; }
.sk-bit .rowp .v { text-align:right; white-space:nowrap; font-weight:700; }
.sk-bit .cells { display:flex; gap:2px; }
.sk-bit .cells i { flex:1; height:10px; border:2px solid var(--ink); background:transparent; }
.sk-bit .cells i.on { background:var(--gem); }
.sk-bit .cells.t i.on { background:var(--dim); } .sk-bit .cells.w i.on { background:var(--gold); } .sk-bit .cells.r i.on { background:var(--heart); }
.sk-bit .hearts { display:flex; gap:2px; }
.sk-bit .cfoot { margin-top:6px; display:flex; justify-content:space-between; gap:6px; font-size:11px; }
.sk-bit .lnk { border:0; background:transparent; padding:0; font:700 10.5px/1 Silom, monospace; text-decoration:underline; white-space:nowrap; }
.sk-bit details.how { margin-top:12px; }
.sk-bit summary { cursor:pointer; font:700 12px/1.3 Silom, "PingFang SC", monospace; }
.sk-bit details.how ul { margin:8px 0 0; padding-left:16px; }

/* ---------- C · Cockpit ---------- */
.sk-cockpit { --bg:#e9eef2; --ink:#0b2230; --sub:#4f6b7a; --cy:#0a8fb5; --mg:#b5179e; --ok:#0f9d58; --warn:#c27c00; --bad:#d11a3a; --line:rgba(10,143,181,.35); --fill:rgba(10,143,181,.06);
  background:linear-gradient(180deg, #f4f8fb, #e3eaef); color:var(--ink); font:12px/1.45 "SF Mono", Menlo, "PingFang SC", monospace; padding:12px; position:relative; }
html.dark .sk-cockpit { --bg:#05080f; --ink:#d8f6ff; --sub:#6fa3b8; --cy:#22e3ff; --mg:#ff2bd6; --ok:#39ff88; --warn:#ffc53d; --bad:#ff3d5a; --line:rgba(34,227,255,.28); --fill:rgba(34,227,255,.06);
  background:radial-gradient(120% 70% at 50% -10%, #0b2a3a 0%, transparent 60%), var(--bg); }
.sk-cockpit::after { content:""; position:absolute; inset:0; pointer-events:none; background:repeating-linear-gradient(0deg, rgba(0,0,0,.025) 0 1px, transparent 1px 3px); }
html.dark .sk-cockpit::after { background:repeating-linear-gradient(0deg, rgba(255,255,255,.035) 0 1px, transparent 1px 3px); }
.sk-cockpit .bar { display:flex; align-items:center; gap:6px; flex-wrap:wrap; position:relative; z-index:2; }
.sk-cockpit h1 { margin:0 auto 0 0; font:700 14px/1 "Avenir Next Condensed", "SF Mono", "PingFang SC", sans-serif; letter-spacing:.22em; text-transform:uppercase; color:var(--cy); text-shadow:0 0 10px color-mix(in srgb, var(--cy) 60%, transparent); }
.sk-cockpit .sw { border:1px solid var(--line); padding:5px 9px; font-size:10.5px; letter-spacing:.12em; text-transform:uppercase; background:var(--fill); white-space:nowrap; clip-path:polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px); }
.sk-cockpit .sw.on b { color:var(--ok); }
.sk-cockpit .sw.go { color:var(--bg); background:var(--cy); font-weight:700; border-color:var(--cy); }
.sk-cockpit .frame2 { margin-top:10px; border:1px solid var(--line); background:var(--fill); padding:10px; clip-path:polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px); }
.sk-cockpit .lab { font-size:9.5px; letter-spacing:.2em; text-transform:uppercase; color:var(--sub); }
.sk-cockpit .lab.warn { color:var(--warn); letter-spacing:.05em; text-transform:none; font-size:11px; }
.sk-cockpit .lab.mode { letter-spacing:.05em; text-transform:none; font-size:11px; }
.sk-cockpit .lab.danger { color:var(--bad); font-weight:700; }
.sk-cockpit .top3 { display:grid; grid-template-columns:auto 1fr; gap:12px; align-items:center; }
.sk-cockpit .msg { display:grid; gap:4px; }
.sk-cockpit .msg div { display:flex; gap:6px; align-items:baseline; flex-wrap:wrap; }
.sk-cockpit .msg b { color:var(--cy); } .sk-cockpit .msg b.ok { color:var(--ok); }
.sk-cockpit .eng { color:var(--ok); background:transparent; border:1px solid var(--ok); padding:1px 6px; font-size:10.5px; margin-left:auto; }
.sk-cockpit .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 290px), 1fr)); gap:8px; margin-top:10px; }
.sk-cockpit .unit { border:1px solid var(--line); background:var(--fill); padding:9px 10px; clip-path:polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); }
.sk-cockpit .unit.cur { border-color:var(--cy); box-shadow:inset 0 0 18px -6px var(--cy); }
.sk-cockpit .unit.rec { border-color:var(--ok); }
.sk-cockpit .unit.off { opacity:.7; }
.sk-cockpit .uh { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.sk-cockpit .uh b { font:700 13px/1 "Avenir Next Condensed", "PingFang SC", sans-serif; letter-spacing:.08em; text-transform:uppercase; }
.sk-cockpit .st { font-size:9.5px; letter-spacing:.14em; text-transform:uppercase; padding:1px 5px; border:1px solid currentColor; }
.sk-cockpit .st.cur { color:var(--cy); } .sk-cockpit .st.rec { color:var(--ok); } .sk-cockpit .st.over { color:var(--bad); } .sk-cockpit .st.lock { color:var(--sub); }
.sk-cockpit .seg { display:grid; grid-template-columns:44px 1fr 112px; gap:6px; align-items:center; margin-top:6px; font-size:11px; }
.sk-cockpit .seg > span:first-child { color:var(--sub); letter-spacing:.1em; }
.sk-cockpit .segs { display:grid; grid-template-columns:repeat(20, 1fr); gap:2px; height:10px; }
.sk-cockpit .segs i { background:color-mix(in srgb, var(--sub) 22%, transparent); transform:skewX(-20deg); }
.sk-cockpit .segs i.on { background:var(--c); box-shadow:0 0 6px var(--c); }
.sk-cockpit .seg .v { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
.sk-cockpit .uf { margin-top:6px; display:flex; justify-content:space-between; gap:6px; color:var(--sub); font-size:10.5px; }
.sk-cockpit .lnk { border:0; background:transparent; padding:0; color:var(--cy); letter-spacing:.08em; text-transform:uppercase; white-space:nowrap; }
.sk-cockpit .radar svg { width:100%; max-width:330px; display:block; margin:0 auto; }
.sk-cockpit details.how { margin-top:10px; color:var(--sub); font-size:11px; }
.sk-cockpit summary { cursor:pointer; color:var(--cy); letter-spacing:.14em; text-transform:uppercase; font-size:10.5px; }
.sk-cockpit details.how ul { margin:6px 0 0; padding-left:16px; }
@container (min-width:700px) { .sk-cockpit .split { display:grid; grid-template-columns:1.6fr 1fr; gap:10px; align-items:start; } .sk-cockpit .split .radar { margin-top:10px; } }

/* ---------- D · Grand Prix ---------- */
.sk-race { --bg:#f3f1ec; --panel:#fff; --ink:#111; --sub:#666; --red:#e10600; --yel:#ffd400; --grn:#00a651; --blue:#0062ff; --asph:#2b2b2e; --line:#e0ddd6; --needle:var(--ink);
  background:var(--bg); color:var(--ink); font:12.5px/1.4 "Avenir Next", "PingFang SC", system-ui, sans-serif; padding:12px; }
html.dark .sk-race { --bg:#0c0c12; --panel:#17171f; --ink:#f4f4f6; --sub:#a0a0ad; --line:#2a2a36; --asph:#000;
  background:radial-gradient(90% 50% at 50% 0%, #1c1440 0%, transparent 60%), var(--bg); }
.sk-race .flagbar { height:10px; margin:-12px -12px 10px; background:conic-gradient(var(--ink) 25%, var(--bg) 0 50%, var(--ink) 0 75%, var(--bg) 0) 0 0 / 10px 10px; opacity:.85; }
.sk-race .top { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.sk-race h1 { margin:0 auto 0 0; font:900 italic 21px/1 "Avenir Next Condensed", Futura, Impact, "PingFang SC", sans-serif; text-transform:uppercase; }
.sk-race h1 span { color:var(--red); }
.sk-race .b { font:800 italic 11.5px/1 "Avenir Next Condensed", Futura, "PingFang SC", sans-serif; text-transform:uppercase; letter-spacing:.04em; border:0; padding:8px 10px; transform:skewX(-10deg); background:var(--panel); box-shadow:0 0 0 1.5px var(--line) inset; display:inline-flex; gap:6px; align-items:center; white-space:nowrap; }
.sk-race .b.pit { background:var(--red); color:#fff; box-shadow:none; }
.sk-race .b .lt { width:9px; height:9px; border-radius:50%; background:var(--grn); box-shadow:0 0 6px var(--grn); }
.sk-race .b .lt.off { background:var(--sub); box-shadow:none; }
.sk-race .dash { margin-top:10px; display:grid; grid-template-columns:auto 1fr; gap:12px; align-items:center; background:var(--asph); color:#fff; border-radius:12px; padding:10px 12px; --needle:#fff; }
.sk-race .dash.msgbox { display:block; }
.sk-race .dash .msg { display:grid; gap:5px; font-size:12px; }
.sk-race .dash .msg div { display:flex; gap:6px; align-items:baseline; flex-wrap:wrap; }
.sk-race .dash small { color:#bdbdbd; } .sk-race .dash small.warn { color:var(--yel); }
.sk-race .dash small.danger { color:var(--red); font-weight:700; }
.sk-race .go { margin-left:auto; background:var(--yel); color:#111; border:0; font:800 italic 11px/1 "Avenir Next Condensed", "PingFang SC", sans-serif; text-transform:uppercase; padding:4px 7px; white-space:nowrap; }
.sk-race .board { margin-top:10px; display:grid; gap:6px; }
.sk-race .car { display:grid; grid-template-columns:44px 74px 1fr; gap:10px; align-items:center; background:var(--panel); border-radius:10px; padding:8px 10px 8px 0; box-shadow:0 0 0 1px var(--line) inset; position:relative; overflow:hidden; }
.sk-race .car::before { content:""; position:absolute; left:0; top:0; bottom:0; width:5px; background:var(--team); }
.sk-race .car.cur { box-shadow:0 0 0 2px var(--blue) inset; }
.sk-race .car.off { opacity:.75; }
.sk-race .pos { font:900 italic 21px/1 "Avenir Next Condensed", Futura, Impact, sans-serif; text-align:right; padding-left:8px; }
.sk-race .pos small { display:block; font:700 9px/1.3 "Avenir Next", "PingFang SC"; color:var(--sub); letter-spacing:.04em; font-style:normal; }
.sk-race .nm { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.sk-race .nm b { font:800 italic 14px/1 "Avenir Next Condensed", "PingFang SC", sans-serif; text-transform:uppercase; }
.sk-race .chip { font:800 9.5px/1 "Avenir Next", "PingFang SC", sans-serif; text-transform:uppercase; padding:3px 5px; }
.sk-race .chip.cur { background:var(--blue); color:#fff; } .sk-race .chip.rec { background:var(--grn); color:#fff; } .sk-race .chip.over { background:var(--red); color:#fff; } .sk-race .chip.lock { background:var(--ink); color:var(--bg); }
.sk-race .mini { display:grid; grid-template-columns:72px 1fr 96px; gap:6px; align-items:center; margin-top:5px; font-size:11px; }
.sk-race .mini > span:first-child { color:var(--sub); font-weight:700; white-space:nowrap; }
.sk-race .mini .t { height:7px; background:var(--line); border-radius:2px; overflow:hidden; display:block; }
.sk-race .mini .t i { display:block; height:100%; }
.sk-race .mini .v { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; font-weight:600; }
.sk-race .lap { margin-top:4px; display:flex; justify-content:space-between; gap:6px; font-size:11px; color:var(--sub); }
.sk-race .lnk { border:0; background:transparent; padding:0; color:var(--red); font:800 italic 11px/1 "Avenir Next Condensed", "PingFang SC", sans-serif; text-transform:uppercase; white-space:nowrap; }
.sk-race details.how { margin-top:10px; font-size:11.5px; color:var(--sub); }
.sk-race summary { cursor:pointer; color:var(--ink); font:800 italic 13px/1.2 "Avenir Next Condensed", "PingFang SC", sans-serif; text-transform:uppercase; }
.sk-race details.how ul { margin:6px 0 0; padding-left:16px; }
@container (min-width:700px) { .sk-race .board { grid-template-columns:1fr 1fr; } }

/* ---------- E · Quiet ---------- */
.sk-quiet { --bg:#ffffff; --ink:#1a1a1a; --sub:#8a8a8a; --hair:#ececec; --accent:#2f6feb; --red:#e5484d;
  background:var(--bg); color:var(--ink); font:13px/1.5 -apple-system, "SF Pro Text", "Helvetica Neue", "PingFang SC", sans-serif; padding:20px 18px; }
html.dark .sk-quiet { --bg:#111111; --ink:#ececec; --sub:#7d7d7d; --hair:#262626; --accent:#5b8cff; }
.sk-quiet .head { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
.sk-quiet h1 { margin:0; font-size:13px; font-weight:600; }
.sk-quiet .ctl { display:flex; gap:12px; font-size:12px; color:var(--sub); align-items:center; flex-wrap:wrap; }
.sk-quiet .ctl > button { border:0; background:transparent; padding:0; color:var(--sub); }
.sk-quiet .ctl > button:hover { color:var(--ink); }
.sk-quiet .ctl > button.on { color:var(--ink); }
.sk-quiet .ctl > button.on::before { content:"● "; color:var(--accent); font-size:9px; vertical-align:1px; }
.sk-quiet .msg { margin-top:14px; font-size:12px; color:var(--sub); }
.sk-quiet .sentence { margin:24px 0 28px; font-size:17px; line-height:1.55; max-width:640px; }
.sk-quiet .sentence b { font-weight:600; } .sk-quiet .sentence .cur { color:var(--accent); }
.sk-quiet .inl { border:0; background:transparent; padding:0; font:inherit; color:var(--ink); text-decoration:underline; text-decoration-color:var(--sub); text-underline-offset:3px; }
.sk-quiet .offhint { display:block; margin-top:8px; font-size:12px; color:var(--red); }
.sk-quiet .waithint { display:block; margin-top:8px; font-size:12px; color:var(--sub); }
.sk-quiet .modeline { margin:18px 0 -14px; font-size:12px; color:var(--sub); }
.sk-quiet .modeline.warn { color:var(--red); }
.sk-quiet .modeline.danger { font-weight:600; }
.sk-quiet .list { display:grid; gap:18px; }
.sk-quiet .acct { display:grid; grid-template-columns:1fr auto; grid-template-areas:"nm nums" "line line" "meta meta"; gap:6px 12px; align-items:baseline; }
.sk-quiet .acct .nm { grid-area:nm; font-weight:500; display:flex; gap:7px; align-items:baseline; flex-wrap:wrap; }
.sk-quiet .acct .nums { grid-area:nums; } .sk-quiet .acct .line { grid-area:line; } .sk-quiet .acct .meta { grid-area:meta; }
.sk-quiet .acct.cur .nm { color:var(--accent); font-weight:600; }
.sk-quiet .acct.lock .nm { color:var(--sub); }
.sk-quiet .red { width:6px; height:6px; border-radius:50%; background:var(--red); display:inline-block; transform:translateY(-1px); }
.sk-quiet .note { font-size:11.5px; color:var(--sub); font-weight:400; }
.sk-quiet .nums { font-size:12px; color:var(--sub); font-variant-numeric:tabular-nums; text-align:right; white-space:nowrap; }
.sk-quiet .nums b { color:var(--ink); font-weight:500; }
.sk-quiet .line { height:2px; background:var(--hair); position:relative; }
.sk-quiet .line i { position:absolute; inset:0 auto 0 0; background:var(--ink); opacity:.55; }
.sk-quiet .acct.cur .line i { background:var(--accent); opacity:1; }
.sk-quiet .line u { position:absolute; top:-3px; width:1px; height:8px; background:var(--sub); }
.sk-quiet .meta { display:flex; justify-content:space-between; font-size:11.5px; color:var(--sub); gap:8px; }
.sk-quiet .lnk { border:0; background:transparent; padding:0; color:var(--sub); font-size:11.5px; }
.sk-quiet .lnk:hover { color:var(--ink); text-decoration:underline; }
.sk-quiet details.how { margin-top:32px; font-size:12px; color:var(--sub); }
.sk-quiet summary { cursor:pointer; color:var(--ink); list-style:none; }
.sk-quiet summary::before { content:"+ "; color:var(--sub); }
.sk-quiet details[open] summary::before { content:"− "; }
.sk-quiet details.how p { margin:8px 0 0; max-width:620px; line-height:1.6; }
@container (min-width:700px) {
  .sk-quiet { padding:32px 40px; }
  .sk-quiet .acct { grid-template-columns:200px 1fr 230px 120px; grid-template-areas:"nm line nums meta"; gap:0 24px; align-items:center; }
  .sk-quiet .acct .meta { display:block; text-align:right; }
  .sk-quiet .acct .meta span { display:none; }
  .sk-quiet .list { gap:22px; }
}

/* ---------- F · Mono Line ---------- */
.sk-mono { --bg:#fff; --ink:#000; --sub:#767676; --hair:#e6e6e6; --acc:#ff4f00;
  background:var(--bg); color:var(--ink); font:12px/1.45 "Helvetica Neue", -apple-system, "PingFang SC", sans-serif; padding:16px; }
html.dark .sk-mono { --bg:#000; --ink:#fff; --sub:#8c8c8c; --hair:#232323; --acc:#ff6a1f; }
.sk-mono .n { font-family:"SF Mono", Menlo, monospace; font-variant-numeric:tabular-nums; font-size:11px; }
.sk-mono .head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding-bottom:10px; border-bottom:1px solid var(--ink); }
.sk-mono h1 { margin:0; font-size:12px; font-weight:700; letter-spacing:.02em; text-transform:uppercase; }
.sk-mono .ctl { display:flex; gap:12px; font-size:11.5px; align-items:center; flex-wrap:wrap; }
.sk-mono .ctl > button { border:0; background:transparent; padding:0; }
.sk-mono .ctl > button:hover { text-decoration:underline; }
.sk-mono .ctl > button.on b { color:var(--acc); font-weight:600; }
.sk-mono .msg { padding:8px 0; border-bottom:1px solid var(--hair); }
.sk-mono .spark { display:flex; gap:12px; align-items:flex-end; padding:12px 0; border-bottom:1px solid var(--hair); }
.sk-mono .spark .lab { font-size:10px; color:var(--sub); text-transform:uppercase; letter-spacing:.06em; line-height:1.3; }
.sk-mono .spark .lab b { display:block; color:var(--ink); font-size:20px; font-weight:500; text-transform:none; }
.sk-mono .spark svg { flex:1; height:34px; display:block; }
.sk-mono .sum { padding:10px 0; border-bottom:1px solid var(--hair); display:grid; gap:4px; }
.sk-mono .sum div { display:flex; gap:8px; align-items:baseline; flex-wrap:wrap; }
.sk-mono .sum .k { width:62px; color:var(--sub); font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; flex:none; }
.sk-mono .sum .offhint { color:var(--acc); }
.sk-mono .sum .waithint { color:var(--sub); }
.sk-mono .sum .modeline { color:var(--sub); font-size:11.5px; }
.sk-mono .sum .modeline.warn { color:var(--acc); }
.sk-mono .sum .modeline.danger { font-weight:700; }
.sk-mono .acc { margin-left:auto; border:0; background:transparent; padding:0; color:var(--acc); font-size:11.5px; white-space:nowrap; }
.sk-mono table { width:100%; border-collapse:collapse; margin-top:4px; }
.sk-mono th { font-size:10px; font-weight:500; color:var(--sub); text-align:right; text-transform:uppercase; letter-spacing:.05em; padding:8px 0 6px; border-bottom:1px solid var(--hair); }
.sk-mono th:first-child { text-align:left; }
.sk-mono td { padding:7px 0; border-bottom:1px solid var(--hair); text-align:right; white-space:nowrap; vertical-align:baseline; }
.sk-mono td:first-child { text-align:left; white-space:normal; }
.sk-mono td + td, .sk-mono th + th { padding-left:10px; }
.sk-mono tr.cur td:first-child { box-shadow:inset 2px 0 0 var(--acc); padding-left:8px; }
.sk-mono tr.cur .nm { color:var(--acc); font-weight:600; }
.sk-mono tr.dim td { color:var(--sub); }
.sk-mono .st { display:block; font-size:10px; color:var(--sub); }
.sk-mono .act { border:0; background:transparent; padding:0; font-size:11px; border-bottom:1px solid var(--ink); }
.sk-mono .hidew { display:none; }
.sk-mono details.how { margin-top:12px; font-size:11.5px; color:var(--sub); }
.sk-mono summary { cursor:pointer; color:var(--ink); font-size:11px; text-transform:uppercase; letter-spacing:.06em; }
.sk-mono details.how ol { margin:8px 0 0; padding-left:18px; }
@container (min-width:700px) { .sk-mono { padding:22px 28px; } .sk-mono .hidew { display:table-cell; } .sk-mono .narrow { display:none; } }
`
