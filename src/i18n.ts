// English and Chinese UI text. Every user-facing string is written as `tr(english, chinese)` where
// it is used. The panel takes Orca's locale (`orca.locale`) and tells the worker; until it does,
// the worker uses the system locale. Anything that is not Chinese gets English.

export type Lang = 'en' | 'zh'

export function langOf(locale: string | null | undefined): Lang {
  return (locale ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

function systemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return 'en'
  }
}

let lang: Lang = langOf(systemLocale())

export function setLang(next: Lang): void {
  lang = next
}

export function getLang(): Lang {
  return lang
}

export function tr(en: string, zh: string): string {
  return lang === 'zh' ? zh : en
}
