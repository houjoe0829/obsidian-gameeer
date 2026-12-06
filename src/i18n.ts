import { getLanguage, moment } from "obsidian";
import { LANGUAGE_PROFILES, isLocale, resolveHostLocale } from "./languages";
import type { LanguagePreference, Locale } from "./languages";
import en, { TranslationDictionary, TranslationKey } from "./locales/en";
import zh from "./locales/zh";
import zhTW from "./locales/zh-TW";
import ja from "./locales/ja";

export type { Locale, LanguagePreference } from "./languages";
export { LANGUAGE_PROFILES, SUPPORTED_LOCALES } from "./languages";

let language: LanguagePreference = "system";

/** Unknown values from synced or older settings keep following Obsidian. */
export function normalizeLanguage(value: unknown): LanguagePreference {
  return isLocale(value) ? value : "system";
}

/** Updates only Gameeer's translations, never Obsidian or moment globals. */
export function setLanguage(value: unknown): void {
  language = normalizeLanguage(value);
}

const dictionaries: Record<Locale, TranslationDictionary> = {
  en,
  zh,
  "zh-TW": zhTW,
  ja,
};

function detectLocale(): Locale {
  let raw: unknown;
  try {
    raw = getLanguage();
  } catch {
    raw = moment.locale();
  }
  return resolveHostLocale(raw);
}

export function currentLocale(): Locale {
  return language === "system" ? detectLocale() : language;
}

export function currentSteamStoreLang(): string {
  return LANGUAGE_PROFILES[currentLocale()].steamStoreLang;
}

export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  let str = dictionaries[currentLocale()][key] ?? dictionaries.en[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{\\{${name}\\}\\}`, "g"), String(value));
    }
  }
  return str;
}
