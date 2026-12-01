// The panel's look and language: kept in the plugin's settings (`panelStyle`, `language`), so
// they persist per user, show in Orca's Settings, and reach the worker too (status bar text and
// notifications follow the language).
import { getLang, langOf, tr, type Lang } from './i18n'

export const STYLE_KEYS = ['classic', 'party', 'bit', 'cockpit', 'race', 'quiet', 'mono'] as const
export type StyleKey = (typeof STYLE_KEYS)[number]
export const LANGUAGE_KEYS = ['auto', 'en', 'zh'] as const
export type LanguageSetting = (typeof LANGUAGE_KEYS)[number]

export type Prefs = { style: StyleKey; language: LanguageSetting }
/** Refresh interval choices in minutes; 0 = off (manual refresh only). */
export const REFRESH_CHOICES = [0, 1, 2, 5, 10, 15, 30] as const
export const DEFAULT_PREFS: Prefs = { style: 'classic', language: 'auto' }

/** Unknown or missing values fall back to the defaults (Classic, Auto). */
export function normalizePrefs(raw: { panelStyle?: unknown; language?: unknown } | null | undefined): Prefs {
  const style = STYLE_KEYS.includes(raw?.panelStyle as StyleKey) ? (raw?.panelStyle as StyleKey) : DEFAULT_PREFS.style
  const language = LANGUAGE_KEYS.includes(raw?.language as LanguageSetting) ? (raw?.language as LanguageSetting) : DEFAULT_PREFS.language
  return { style, language }
}

/** The language actually used: the setting, or with Auto, Orca's (or the system's) locale. */
export function effectiveLang(setting: LanguageSetting, locale: string | null | undefined): Lang {
  return setting === 'auto' ? langOf(locale) : setting
}

/** Each style's name and the two colours of its little preview swatch. */
export function styleInfo(key: StyleKey): { name: string; swatch: [string, string] } {
  switch (key) {
    case 'classic':
      return { name: tr('Classic', '经典'), swatch: ['#16a34a', '#2f6feb'] }
    case 'party':
      return { name: tr('The Party · RPG', '冒险小队 · RPG'), swatch: ['#d23b3b', '#3b6fd2'] }
    case 'bit':
      return { name: tr('8-Bit', '8-Bit 像素'), swatch: ['#e9e4d8', '#d8282c'] }
    case 'cockpit':
      return { name: tr('Cockpit · sci-fi', '驾驶舱 · 科幻'), swatch: ['#05080f', '#22e3ff'] }
    case 'race':
      return { name: tr('Grand Prix · racing', '大奖赛 · 赛车'), swatch: ['#e10600', '#ffd400'] }
    case 'quiet':
      return { name: tr('Quiet · minimal', '安静 · 极简'), swatch: ['#ffffff', '#2f6feb'] }
    case 'mono':
      return { name: tr('Mono Line · minimal', '单线 · 极简'), swatch: ['#000000', '#ff4f00'] }
  }
}

/** Prefs plus the refresh interval, as the snapshot carries them. */
export type MenuPrefs = Prefs & { refreshMinutes?: number }

export { getLang }
