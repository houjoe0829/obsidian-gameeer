export interface LanguageProfile {
  nativeName: string;
  hostAliases: readonly string[];
  steamStoreLang: string;
}

const profiles = {
  en: {
    nativeName: "English",
    hostAliases: ["en"],
    steamStoreLang: "english",
  },
  zh: {
    nativeName: "简体中文",
    hostAliases: ["zh", "zh-CN", "zh-SG", "zh-Hans"],
    steamStoreLang: "schinese",
  },
  "zh-TW": {
    nativeName: "繁體中文",
    hostAliases: ["zh-TW", "zh-HK", "zh-MO", "zh-Hant"],
    steamStoreLang: "tchinese",
  },
  ja: {
    nativeName: "日本語",
    hostAliases: ["ja"],
    steamStoreLang: "japanese",
  },
} satisfies Record<string, LanguageProfile>;

export const LANGUAGE_PROFILES: Record<keyof typeof profiles, LanguageProfile> = profiles;
export type Locale = keyof typeof LANGUAGE_PROFILES;
export type LanguagePreference = "system" | Locale;
export const SUPPORTED_LOCALES = Object.keys(LANGUAGE_PROFILES) as Locale[];

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && Object.keys(LANGUAGE_PROFILES).includes(value);
}

/** Prefer a specific script/region over a generic language prefix. */
export function resolveHostLocale(raw: unknown): Locale {
  if (typeof raw !== "string") return "en";
  const code = raw.replace(/_/g, "-").toLowerCase();
  const aliases: Array<{ locale: Locale; alias: string }> = [];
  for (const locale of SUPPORTED_LOCALES) {
    for (const alias of LANGUAGE_PROFILES[locale].hostAliases) {
      aliases.push({ locale, alias: alias.toLowerCase() });
    }
  }
  aliases.sort((a, b) => b.alias.length - a.alias.length);
  return aliases.find(({ alias }) => code === alias || code.startsWith(`${alias}-`))?.locale ?? "en";
}
