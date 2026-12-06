import { requestUrl } from "obsidian";
import { currentSteamStoreLang, t } from "./i18n";
import { IncomingPlatformGame, roundHours } from "./storage";
import { DesktopCredentials, GameRecord, GameSummary, TrophySummary } from "./types";

interface SteamOwnedGameRaw {
  appid: number;
  name?: string;
  playtime_forever?: number;
  playtime_2weeks?: number;
  rtime_last_played?: number;
}

interface SteamOwnedGamesResponse {
  response?: {
    game_count?: number;
    games?: SteamOwnedGameRaw[];
  };
}

interface SteamStoreAppDetailsRaw {
  success?: boolean;
  data?: {
    name?: string;
    short_description?: string;
    developers?: string[];
    publishers?: string[];
    genres?: Array<{ id?: string; description?: string }>;
    release_date?: { date?: string };
    metacritic?: { score?: number };
    header_image?: string;
  };
}

interface SteamAchievementsResponse {
  playerstats?: {
    success?: boolean;
    achievements?: Array<{
      apiname: string;
      achieved: number;
      unlocktime?: number;
    }>;
  };
}

interface SteamStoreBrowseAssetsRaw {
  asset_url_format?: string;
  library_capsule_2x?: string;
  library_capsule?: string;
  header?: string;
  header_2x?: string;
  main_capsule?: string;
}

interface SteamStoreBrowseResponse {
  response?: {
    store_items?: Array<{
      appid?: number;
      assets?: SteamStoreBrowseAssetsRaw;
    }>;
  };
}

export interface SteamSyncProgress {
  stage: "resolving" | "library" | "details" | "done";
  message: string;
}

export interface SteamSyncOutput {
  incoming: IncomingPlatformGame[];
  totalFetched: number;
  detailsEnriched: number;
}

const MAX_ENRICH_PER_SYNC = 25;
const STORE_BROWSE_BATCH_SIZE = 50;
const STEAM_ASSETS_CDN_BASE = "https://shared.akamai.steamstatic.com/store_item_assets/";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function parseReleaseYear(dateStr?: string): number | undefined {
  if (!dateStr) return undefined;
  const match = dateStr.match(/\b(19|20)\d{2}\b/);
  return match ? Number(match[0]) : undefined;
}

function stripHtml(text?: string): string | undefined {
  if (!text) return undefined;
  const cleaned = text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  return cleaned || undefined;
}

function buildSteamCoverUrl(appid: number): string {
  return `${STEAM_ASSETS_CDN_BASE}steam/apps/${appid}/library_600x900_2x.jpg`;
}

function buildSteamHeaderUrl(appid: number): string {
  return `${STEAM_ASSETS_CDN_BASE}steam/apps/${appid}/header.jpg`;
}

function buildSteamAssetUrl(
  format: string | undefined,
  filename: string | undefined
): string | undefined {
  if (!filename) return undefined;
  if (/^https?:\/\//i.test(filename)) return filename;
  if (!format) return undefined;
  const relativePath = format.replace("${FILENAME}", filename).replace(/^\/+/, "");
  return `${STEAM_ASSETS_CDN_BASE}${relativePath}`;
}

async function fetchSteamStoreAssets(
  appids: number[]
): Promise<Map<number, { coverUrl?: string; fallbackCoverUrl?: string }>> {
  const result = new Map<number, { coverUrl?: string; fallbackCoverUrl?: string }>();
  if (appids.length === 0) return result;

  const lang = currentSteamStoreLang();
  for (let i = 0; i < appids.length; i += STORE_BROWSE_BATCH_SIZE) {
    const batch = appids.slice(i, i + STORE_BROWSE_BATCH_SIZE);
    const input = {
      ids: batch.map((appid) => ({ appid })),
      context: { language: lang, country_code: "US" },
      data_request: { include_assets: true },
    };
    const url =
      `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/` +
      `?input_json=${encodeURIComponent(JSON.stringify(input))}`;

    try {
      const res = await requestUrl({ url, method: "GET", throw: false });
      if (res.status !== 200) continue;
      const json = res.json as SteamStoreBrowseResponse;
      const items = json?.response?.store_items;
      if (!Array.isArray(items)) continue;

      for (const item of items) {
        if (typeof item.appid !== "number" || !item.assets) continue;
        const a = item.assets;
        const coverUrl =
          buildSteamAssetUrl(a.asset_url_format, a.library_capsule_2x) ||
          buildSteamAssetUrl(a.asset_url_format, a.library_capsule);
        const fallbackCoverUrl =
          buildSteamAssetUrl(a.asset_url_format, a.header) ||
          buildSteamAssetUrl(a.asset_url_format, a.header_2x) ||
          buildSteamAssetUrl(a.asset_url_format, a.main_capsule);
        if (coverUrl || fallbackCoverUrl) {
          result.set(item.appid, { coverUrl, fallbackCoverUrl });
        }
      }
    } catch {
      // Ignore batch errors and keep fallback URLs.
    }
  }

  return result;
}

export async function resolveSteamId64(
  rawInput: string,
  apiKey: string
): Promise<string> {
  const input = rawInput.trim();
  if (!input) {
    throw new Error(t("steam.missingId"));
  }

  // Pure 17-digit SteamID64
  if (/^\d{17}$/.test(input)) {
    return input;
  }

  // Profile URL with 17-digit ID
  const profileMatch = input.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
  if (profileMatch) {
    return profileMatch[1];
  }

  // Vanity URL or plain custom name
  const vanityMatch = input.match(/steamcommunity\.com\/id\/([^/?#]+)/i);
  const vanityName = vanityMatch ? vanityMatch[1] : input;

  const url =
    `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/` +
    `?key=${encodeURIComponent(apiKey)}&vanityurl=${encodeURIComponent(vanityName)}`;

  const res = await requestUrl({ url, method: "GET", throw: false });
  if (res.status === 401 || res.status === 403) {
    throw new Error(t("steam.invalidKey"));
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(t("steam.resolveFailed", { status: res.status }));
  }

  const data = res.json as { response?: { success?: number; steamid?: string } };
  if (data?.response?.success === 1 && data.response.steamid) {
    return data.response.steamid;
  }

  throw new Error(t("steam.unrecognizedId"));
}

async function fetchSteamStoreDetails(
  appid: number
): Promise<{
  title?: string;
  releaseYear?: number;
  genres?: string[];
  summary?: GameSummary;
  headerUrl?: string;
} | null> {
  try {
    const url = `https://store.steampowered.com/api/appdetails?appids=${appid}&l=${currentSteamStoreLang()}`;
    const res = await requestUrl({ url, method: "GET", throw: false });
    if (res.status !== 200) return null;
    const json = res.json as Record<string, SteamStoreAppDetailsRaw>;
    const payload = json?.[String(appid)];
    if (!payload?.success || !payload.data) return null;

    const d = payload.data;
    const genres = (d.genres ?? [])
      .map((g) => g.description?.trim())
      .filter((v): v is string => Boolean(v));

    const summary: GameSummary = {
      description: stripHtml(d.short_description),
      developers: d.developers?.filter(Boolean),
      publishers: d.publishers?.filter(Boolean),
      metacriticScore: d.metacritic?.score,
    };

    return {
      title: d.name?.trim() || undefined,
      releaseYear: parseReleaseYear(d.release_date?.date),
      genres: genres.length > 0 ? genres : undefined,
      summary,
      headerUrl: d.header_image || undefined,
    };
  } catch {
    return null;
  }
}

async function fetchSteamAchievementSummary(
  appid: number,
  steamId64: string,
  apiKey: string,
  nowIso: string
): Promise<TrophySummary | undefined> {
  try {
    const url =
      `https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v1/` +
      `?appid=${appid}&key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId64)}`;
    const res = await requestUrl({ url, method: "GET", throw: false });
    if (res.status !== 200) return undefined;
    const json = res.json as SteamAchievementsResponse;
    const list = json?.playerstats?.achievements;
    if (!json?.playerstats?.success || !Array.isArray(list) || list.length === 0) {
      return undefined;
    }

    const total = list.length;
    const unlocked = list.filter((a) => a.achieved === 1).length;
    return {
      unlocked,
      total,
      percentage: Math.round((unlocked / total) * 100),
      updatedAt: nowIso,
    };
  } catch {
    return undefined;
  }
}

export async function syncSteamLibrary(
  credentials: DesktopCredentials,
  existingGames: GameRecord[],
  options: {
    fetchDetails: boolean;
    onProgress?: (progress: SteamSyncProgress) => void;
  }
): Promise<SteamSyncOutput> {
  const apiKey = credentials.steamApiKey.trim();
  if (!apiKey) {
    throw new Error(t("steam.missingKey"));
  }

  options.onProgress?.({ stage: "resolving", message: t("steam.progressResolving") });
  const steamId64 = await resolveSteamId64(credentials.steamId, apiKey);

  options.onProgress?.({ stage: "library", message: t("steam.progressLibrary") });
  const ownedUrl =
    `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/` +
    `?key=${encodeURIComponent(apiKey)}` +
    `&steamid=${encodeURIComponent(steamId64)}` +
    `&include_appinfo=true&include_played_free_games=true&format=json`;

  const res = await requestUrl({ url: ownedUrl, method: "GET", throw: false });
  if (res.status === 401 || res.status === 403) {
    throw new Error(t("steam.keyRejected"));
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(t("steam.libraryFailed", { status: res.status }));
  }

  const parsed = res.json as SteamOwnedGamesResponse;
  const rawGames = parsed?.response?.games;
  if (!Array.isArray(rawGames) || rawGames.length === 0) {
    throw new Error(
      t("steam.libraryPrivate")
    );
  }

  const nowIso = new Date().toISOString();
  const existingByAppId = new Map<string, GameRecord>();
  for (const game of existingGames) {
    for (const p of game.platforms) {
      if (p.platform === "steam") {
        existingByAppId.set(p.externalId, game);
      }
    }
  }

  const incoming: IncomingPlatformGame[] = rawGames.map((raw) => {
    const appid = raw.appid;
    const externalId = String(appid);
    const existing = existingByAppId.get(externalId);
    const playtimeHours = roundHours((raw.playtime_forever ?? 0) / 60);
    const playtime2WeeksHours = roundHours((raw.playtime_2weeks ?? 0) / 60);
    const lastPlayedAt =
      raw.rtime_last_played && raw.rtime_last_played > 0
        ? new Date(raw.rtime_last_played * 1000).toISOString()
        : undefined;

    const title = raw.name?.trim() || `Steam App ${appid}`;
    const coverUrl = existing?.coverUrl || buildSteamCoverUrl(appid);
    const fallbackCoverUrl = existing?.fallbackCoverUrl || buildSteamHeaderUrl(appid);

    return {
      entry: {
        platform: "steam",
        externalId,
        title,
        coverUrl,
        fallbackCoverUrl,
        playtimeHours,
        playtime2WeeksHours,
        lastPlayedAt,
        syncedAt: nowIso,
      },
      coverUrl,
      fallbackCoverUrl,
    };
  });

  // Resolve hashed Steam CDN asset URLs for newly added games or existing games missing a local cover.
  const appidsNeedingAssets: number[] = [];
  for (const item of incoming) {
    const existing = existingByAppId.get(item.entry.externalId);
    if (!existing || !existing.localCoverPath) {
      const appid = Number(item.entry.externalId);
      if (Number.isFinite(appid)) {
        appidsNeedingAssets.push(appid);
      }
    }
  }
  if (appidsNeedingAssets.length > 0) {
    const resolvedAssets = await fetchSteamStoreAssets(appidsNeedingAssets);
    for (const item of incoming) {
      const appid = Number(item.entry.externalId);
      const assets = resolvedAssets.get(appid);
      if (!assets) continue;
      if (assets.coverUrl) {
        item.coverUrl = assets.coverUrl;
        item.entry.coverUrl = assets.coverUrl;
      }
      if (assets.fallbackCoverUrl) {
        item.fallbackCoverUrl = assets.fallbackCoverUrl;
        item.entry.fallbackCoverUrl = assets.fallbackCoverUrl;
      }
    }
  }

  // Incrementally enrich store details (Chinese title, genres, release year, summary) & achievements
  // for played games that haven't been enriched yet, or whose playtime changed since last sync.
  let detailsEnriched = 0;
  if (options.fetchDetails) {
    const candidates = incoming
      .filter((item) => item.entry.playtimeHours > 0)
      .sort((a, b) => {
        const tA = a.entry.lastPlayedAt || "";
        const tB = b.entry.lastPlayedAt || "";
        if (tA !== tB) return tB.localeCompare(tA);
        return b.entry.playtimeHours - a.entry.playtimeHours;
      });

    const toEnrich: Array<{
      item: IncomingPlatformGame;
      needStore: boolean;
      needTrophy: boolean;
    }> = [];

    for (const item of candidates) {
      if (toEnrich.length >= MAX_ENRICH_PER_SYNC) break;
      const existing = existingByAppId.get(item.entry.externalId);
      const prevPlatform = existing?.platforms.find(
        (p) => p.platform === "steam" && p.externalId === item.entry.externalId
      );

      const needStore = !existing || (!existing.releaseYear && existing.genres.length === 0);
      const playtimeChanged =
        !prevPlatform || prevPlatform.playtimeHours !== item.entry.playtimeHours;
      const needTrophy = !prevPlatform?.trophySummary || playtimeChanged;

      if (needStore || needTrophy) {
        toEnrich.push({ item, needStore, needTrophy });
      }
    }

    for (let i = 0; i < toEnrich.length; i += 1) {
      const { item, needStore, needTrophy } = toEnrich[i];
      const appid = Number(item.entry.externalId);
      options.onProgress?.({
        stage: "details",
        message: t("steam.progressDetails", { current: i + 1, total: toEnrich.length }),
      });

      if (needStore) {
        const details = await fetchSteamStoreDetails(appid);
        if (details) {
          if (details.title) item.displayTitle = details.title;
          if (details.releaseYear) item.releaseYear = details.releaseYear;
          if (details.genres) item.genres = details.genres;
          if (details.summary) item.summary = details.summary;
          if (details.headerUrl) {
            item.fallbackCoverUrl = details.headerUrl;
            item.entry.fallbackCoverUrl = details.headerUrl;
          }
        }
      }

      if (needTrophy) {
        const trophy = await fetchSteamAchievementSummary(
          appid,
          steamId64,
          apiKey,
          nowIso
        );
        if (trophy) {
          item.entry.trophySummary = trophy;
        }
      }

      detailsEnriched += 1;
      if (i < toEnrich.length - 1) {
        await sleep(220);
      }
    }
  }

  options.onProgress?.({ stage: "done", message: t("steam.progressDone") });
  return {
    incoming,
    totalFetched: incoming.length,
    detailsEnriched,
  };
}
