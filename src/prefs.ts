// The panel's language: kept in the plugin's settings (`language`), so it persists per user, shows
// in Orca's Settings, and reaches the worker too (status bar text and notifications follow it).
// Before 1.3.14 the panel had seven looks, picked by a `panelStyle` setting; 1.3.17 took it out of
// the manifest. A value saved for it may still come back from Orca's settings and is ignored.
import { getLang, langOf, type Lang } from './i18n'

export const LANGUAGE_KEYS = ['auto', 'en', 'zh'] as const
export type LanguageSetting = (typeof LANGUAGE_KEYS)[number]

export type Prefs = { language: LanguageSetting }
/** Refresh interval choices in minutes; 0 = off (manual refresh only). */
export const REFRESH_CHOICES = [0, 1, 2, 5, 10, 15, 30] as const
export const DEFAULT_PREFS: Prefs = { language: 'auto' }

/** An unknown or missing language falls back to Auto. */
export function normalizePrefs(raw: { language?: unknown } | null | undefined): Prefs {
  const language = LANGUAGE_KEYS.includes(raw?.language as LanguageSetting) ? (raw?.language as LanguageSetting) : DEFAULT_PREFS.language
  return { language }
}

/** The language actually used: the setting, or with Auto, Orca's (or the system's) locale. */
export function effectiveLang(setting: LanguageSetting, locale: string | null | undefined): Lang {
  return setting === 'auto' ? langOf(locale) : setting
}

/** Prefs plus the refresh interval, as the snapshot carries them. */
export type MenuPrefs = Prefs & { refreshMinutes?: number }

export { getLang }
