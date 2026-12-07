import { App, normalizePath } from "obsidian";
import {
  ActivityLogData,
  DesktopCredentials,
  GamePlatform,
  GameRecord,
  GameeerSettings,
  LibraryData,
  NintendoTokenCache,
  PlatformEntry,
  PsnTokenCache,
  XboxTokenCache,
} from "./types";
import {
  getLocalDateKey,
  normalizeGameTitle,
  recomputeAggregates,
  roundHours,
} from "./user-ops-model";

export {
  getLocalDateKey,
  normalizeGameTitle,
  recomputeAggregates,
  roundHours,
};

const CREDENTIALS_STORAGE_KEY = "gameeer-desktop-credentials-v1";

export function createEmptyLibrary(): LibraryData {
  return {
    version: 1,
    updatedAt: "",
    games: [],
  };
}

export function createEmptyActivityLog(): ActivityLogData {
  return {
    version: 1,
    updatedAt: "",
    days: {},
  };
}

export function extractPsnNpsso(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";
  // Support pasting the entire JSON response from Sony's ssocookie endpoint: {"npsso":"..."}
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { npsso?: unknown };
      if (typeof parsed.npsso === "string") {
        return parsed.npsso.trim();
      }
    } catch {
      const match = trimmed.match(/"npsso"\s*:\s*"([^"]+)"/i);
      if (match?.[1]) return match[1].trim();
    }
  }
  return trimmed.replace(/^["']|["']$/g, "").trim();
}

function sanitizePsnTokens(raw: unknown): PsnTokenCache | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Partial<PsnTokenCache>;
  if (
    typeof obj.accessToken !== "string" ||
    !obj.accessToken ||
    typeof obj.refreshToken !== "string" ||
    !obj.refreshToken
  ) {
    return undefined;
  }
  return {
    accessToken: obj.accessToken,
    refreshToken: obj.refreshToken,
    expiresAt: typeof obj.expiresAt === "number" ? obj.expiresAt : 0,
    refreshExpiresAt: typeof obj.refreshExpiresAt === "number" ? obj.refreshExpiresAt : 0,
  };
}

function sanitizeNintendoTokens(raw: unknown): NintendoTokenCache | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Partial<NintendoTokenCache>;
  if (typeof obj.sessionToken !== "string" || !obj.sessionToken.trim()) {
    return undefined;
  }
  return {
    sessionToken: obj.sessionToken.trim(),
    naId: typeof obj.naId === "string" ? obj.naId.trim() : "",
    nickname: typeof obj.nickname === "string" ? obj.nickname.trim() : undefined,
  };
}

function sanitizeXboxTokens(raw: unknown): XboxTokenCache | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Partial<XboxTokenCache>;
  if (
    typeof obj.refreshToken !== "string" ||
    !obj.refreshToken.trim() ||
    typeof obj.xuid !== "string" ||
    !obj.xuid.trim()
  ) {
    return undefined;
  }
  return {
    refreshToken: obj.refreshToken.trim(),
    accessToken: typeof obj.accessToken === "string" ? obj.accessToken.trim() : "",
    accessExpiresAt: typeof obj.accessExpiresAt === "number" ? obj.accessExpiresAt : 0,
    xstsToken: typeof obj.xstsToken === "string" ? obj.xstsToken.trim() : "",
    uhs: typeof obj.uhs === "string" ? obj.uhs.trim() : "",
    xuid: obj.xuid.trim(),
    gamertag: typeof obj.gamertag === "string" && obj.gamertag.trim() ? obj.gamertag.trim() : undefined,
    xstsExpiresAt: typeof obj.xstsExpiresAt === "number" ? obj.xstsExpiresAt : 0,
  };
}

export function loadDesktopCredentials(): DesktopCredentials {
  try {
    const raw = window.localStorage.getItem(CREDENTIALS_STORAGE_KEY);
    if (!raw) return { steamId: "", steamApiKey: "", psnNpsso: "" };
    const parsed = JSON.parse(raw) as Partial<DesktopCredentials>;
    return {
      steamId: typeof parsed.steamId === "string" ? parsed.steamId.trim() : "",
      steamApiKey: typeof parsed.steamApiKey === "string" ? parsed.steamApiKey.trim() : "",
      psnNpsso: typeof parsed.psnNpsso === "string" ? extractPsnNpsso(parsed.psnNpsso) : "",
      psnTokens: sanitizePsnTokens(parsed.psnTokens),
      psnNeedsReauth: Boolean(parsed.psnNeedsReauth),
      nintendoTokens: sanitizeNintendoTokens(parsed.nintendoTokens),
      xboxTokens: sanitizeXboxTokens(parsed.xboxTokens),
      xboxNeedsReauth: Boolean(parsed.xboxNeedsReauth),
    };
  } catch {
    return { steamId: "", steamApiKey: "", psnNpsso: "" };
  }
}

export function saveDesktopCredentials(creds: DesktopCredentials): void {
  const cleaned: DesktopCredentials = {
    steamId: creds.steamId.trim(),
    steamApiKey: creds.steamApiKey.trim(),
    psnNpsso: extractPsnNpsso(creds.psnNpsso),
    psnTokens: sanitizePsnTokens(creds.psnTokens),
    psnNeedsReauth: Boolean(creds.psnNeedsReauth),
    nintendoTokens: sanitizeNintendoTokens(creds.nintendoTokens),
    xboxTokens: sanitizeXboxTokens(creds.xboxTokens),
    xboxNeedsReauth: Boolean(creds.xboxNeedsReauth),
  };
  window.localStorage.setItem(CREDENTIALS_STORAGE_KEY, JSON.stringify(cleaned));
}

export interface ManualGameInput {
  title: string;
  platform: GamePlatform;
  externalId?: string;
  coverUrl?: string;
  releaseYear?: number;
  genres?: string[];
  description?: string;
  playtimeHours: number;
  status: GameRecord["status"];
}

export interface IncomingPlatformGame {
  entry: PlatformEntry;
  displayTitle?: string;
  coverUrl?: string;
  fallbackCoverUrl?: string;
  releaseYear?: number;
  genres?: string[];
  summary?: GameRecord["summary"];
}

export interface MergeSyncResult {
  games: GameRecord[];
  addedCount: number;
  updatedCount: number;
  deltaByGame: Array<{
    gameId: string;
    platform: GamePlatform;
    deltaHours: number;
  }>;
}

/**
 * Merges freshly synced platform records into the existing library.
 * - Matches first by (platform, externalId), then by normalizedTitle to merge cross-platform copies into one card.
 * - Never overwrites user-owned fields (status, rating, shortReview, notePath, userUpdatedAt).
 */
export function mergePlatformGames(
  existingGames: GameRecord[],
  incoming: IncomingPlatformGame[],
  nowIso: string
): MergeSyncResult {
  const games = existingGames.map((g) => ({
    ...g,
    platforms: g.platforms.map((p) => ({ ...p })),
  }));

  let addedCount = 0;
  let updatedCount = 0;
  const deltaByGame: MergeSyncResult["deltaByGame"] = [];

  for (const item of incoming) {
    const { entry } = item;
    const normalized = normalizeGameTitle(item.displayTitle || entry.title);

    // 1. Exact match by (platform, externalId)
    let target = games.find((g) =>
      g.platforms.some(
        (p) => p.platform === entry.platform && p.externalId === entry.externalId
      )
    );

    // 2. Cross-platform match by normalized title (merges into one card)
    if (!target && normalized) {
      target = games.find((g) => g.normalizedTitle === normalized);
    }

    if (!target) {
      const newGame: GameRecord = recomputeAggregates({
        id: `${entry.platform}-${entry.externalId}`,
        normalizedTitle: normalized || `${entry.platform}-${entry.externalId}`,
        title: item.displayTitle || entry.title,
        coverUrl: item.coverUrl || entry.coverUrl || "",
        fallbackCoverUrl: item.fallbackCoverUrl || entry.fallbackCoverUrl,
        releaseYear: item.releaseYear,
        genres: item.genres ? [...item.genres] : [],
        summary: item.summary,
        platforms: [entry],
        playtimeHours: entry.playtimeHours,
        playtime2WeeksHours: entry.playtime2WeeksHours,
        firstPlayedAt: entry.firstPlayedAt,
        lastPlayedAt: entry.lastPlayedAt,
        playCount: entry.playCount,
        trophySummary: entry.trophySummary,
        syncedAt: nowIso,
        status: "untagged",
        rating: 0,
        shortReview: "",
        notePath: "",
      });
      games.push(newGame);
      addedCount += 1;
      continue;
    }

    const platformIdx = target.platforms.findIndex(
      (p) => p.platform === entry.platform && p.externalId === entry.externalId
    );
    const prevHours = platformIdx >= 0 ? target.platforms[platformIdx].playtimeHours : 0;

    if (platformIdx >= 0) {
      const prevEntry = target.platforms[platformIdx];
      target.platforms[platformIdx] = {
        ...prevEntry,
        ...entry,
        trophySummary: entry.trophySummary ?? prevEntry.trophySummary,
      };
      const delta = roundHours(entry.playtimeHours - prevHours);
      if (delta > 0) {
        deltaByGame.push({
          gameId: target.id,
          platform: entry.platform,
          deltaHours: delta,
        });
      }
    } else {
      target.platforms.push(entry);
    }

    // Update objective metadata without touching user-owned fields
    if (item.displayTitle) {
      target.title = item.displayTitle;
    }
    const prevCoverUrl = target.coverUrl;
    if (item.coverUrl) {
      target.coverUrl = item.coverUrl;
    } else if (!target.coverUrl && entry.coverUrl) {
      target.coverUrl = entry.coverUrl;
    }
    if (target.coverUrl !== prevCoverUrl) {
      target.localCoverPath = undefined;
    }
    if (item.fallbackCoverUrl) {
      target.fallbackCoverUrl = item.fallbackCoverUrl;
    }
    if (item.releaseYear && !target.releaseYear) {
      target.releaseYear = item.releaseYear;
    }
    if (item.genres && item.genres.length > 0) {
      target.genres = [...item.genres];
    }
    if (item.summary) {
      target.summary = { ...target.summary, ...item.summary };
    }

    const updated = recomputeAggregates(target);
    const idx = games.indexOf(target);
    games[idx] = updated;
    updatedCount += 1;
  }

  return { games, addedCount, updatedCount, deltaByGame };
}

export function appendActivityDeltas(
  log: ActivityLogData,
  deltas: MergeSyncResult["deltaByGame"],
  now = new Date()
): ActivityLogData {
  if (deltas.length === 0) return log;

  const dateKey = getLocalDateKey(now);
  const nextDays = { ...log.days };
  const existing = nextDays[dateKey]
    ? {
        date: dateKey,
        totalDeltaHours: nextDays[dateKey].totalDeltaHours,
        byPlatform: { ...nextDays[dateKey].byPlatform },
        games: { ...nextDays[dateKey].games },
      }
    : {
        date: dateKey,
        totalDeltaHours: 0,
        byPlatform: {},
        games: {},
      };

  for (const item of deltas) {
    if (item.deltaHours <= 0) continue;
    existing.totalDeltaHours = roundHours(existing.totalDeltaHours + item.deltaHours);
    existing.byPlatform[item.platform] = roundHours(
      (existing.byPlatform[item.platform] ?? 0) + item.deltaHours
    );
    existing.games[item.gameId] = roundHours(
      (existing.games[item.gameId] ?? 0) + item.deltaHours
    );
  }

  nextDays[dateKey] = existing;
  return {
    version: 1,
    updatedAt: now.toISOString(),
    days: nextDays,
  };
}

export class GameeerStorage {
  constructor(private app: App, private getSettings: () => GameeerSettings) {}

  get libraryPath(): string {
    return normalizePath(`${this.getSettings().dataFolder}/library.json`);
  }

  get activityLogPath(): string {
    return normalizePath(`${this.getSettings().dataFolder}/activity-log.json`);
  }

  private async ensureFolder(folderPath: string): Promise<void> {
    const normalized = normalizePath(folderPath);
    const parts = normalized.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const exists = await this.app.vault.adapter.exists(current);
      if (!exists) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
  }

  async loadLibrary(): Promise<LibraryData> {
    try {
      const exists = await this.app.vault.adapter.exists(this.libraryPath);
      if (!exists) return createEmptyLibrary();
      const raw = await this.app.vault.adapter.read(this.libraryPath);
      const parsed = JSON.parse(raw) as Partial<LibraryData>;
      if (!Array.isArray(parsed.games)) return createEmptyLibrary();
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
        lastSyncAt: typeof parsed.lastSyncAt === "string" ? parsed.lastSyncAt : undefined,
        lastSyncError:
          typeof parsed.lastSyncError === "string" ? parsed.lastSyncError : undefined,
        games: parsed.games,
      };
    } catch {
      return createEmptyLibrary();
    }
  }

  /**
   * Saves the desktop-owned objective platform library baseline to library.json.
   * Per-device user edits are stored separately under user-ops/ shards.
   */
  async saveBaseLibrary(next: LibraryData): Promise<LibraryData> {
    await this.ensureFolder(this.getSettings().dataFolder);
    const payload: LibraryData = {
      ...next,
      version: 1,
    };
    await this.app.vault.adapter.write(
      this.libraryPath,
      JSON.stringify(payload, null, 2)
    );
    return payload;
  }

  async loadActivityLog(): Promise<ActivityLogData> {
    try {
      const exists = await this.app.vault.adapter.exists(this.activityLogPath);
      if (!exists) return createEmptyActivityLog();
      const raw = await this.app.vault.adapter.read(this.activityLogPath);
      const parsed = JSON.parse(raw) as Partial<ActivityLogData>;
      if (!parsed.days || typeof parsed.days !== "object") {
        return createEmptyActivityLog();
      }
      return {
        version: 1,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
        days: parsed.days,
      };
    } catch {
      return createEmptyActivityLog();
    }
  }

  async saveActivityLog(log: ActivityLogData): Promise<void> {
    await this.ensureFolder(this.getSettings().dataFolder);
    await this.app.vault.adapter.write(
      this.activityLogPath,
      JSON.stringify(log, null, 2)
    );
  }
}
