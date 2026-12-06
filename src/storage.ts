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
  TrophySummary,
  XboxTokenCache,
} from "./types";

const CREDENTIALS_STORAGE_KEY = "gameeer-desktop-credentials-v1";

export function normalizeGameTitle(title: string): string {
  const cleaned = title
    .replace(/[™®©]/g, "")
    // Strip trailing console / edition platform suffixes like "PS4 & PS5", "(PS5)", "Xbox One", "(Windows)"
    .replace(
      /(?:\s*[-–—:|/]?\s*(?:\(?\s*(?:for\s+)?(?:ps4\s*[&/]\s*ps5|ps5\s*[&/]\s*ps4|ps4|ps5|xbox\s*series\s*x\s*[|/]\s*s|xbox\s*one|xbox|windows|pc)\s*\)?))+$/i,
      ""
    );
  return cleaned
    .toLowerCase()
    .replace(/[\s\-_:：·•'"’‘“”!?！？()（）[\]【】,，.。/\\]+/g, "")
    .trim();
}

export function roundHours(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  return Math.round(hours * 10) / 10;
}

export function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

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

export function recomputeAggregates(game: GameRecord): GameRecord {
  let totalHours = 0;
  let total2Weeks = 0;
  let firstPlayedAt: string | undefined;
  let lastPlayedAt: string | undefined;
  let totalPlayCount = 0;
  let hasPlayCount = false;

  let unlockedTotal = 0;
  let trophyTotal = 0;
  let platinum = 0;
  let gold = 0;
  let silver = 0;
  let bronze = 0;
  let hasTrophy = false;
  let hasMedals = false;
  let latestSync = game.syncedAt || "";

  for (const entry of game.platforms) {
    totalHours += Math.max(0, entry.playtimeHours || 0);
    total2Weeks += Math.max(0, entry.playtime2WeeksHours || 0);

    if (entry.firstPlayedAt && (!firstPlayedAt || entry.firstPlayedAt < firstPlayedAt)) {
      firstPlayedAt = entry.firstPlayedAt;
    }
    if (entry.lastPlayedAt && (!lastPlayedAt || entry.lastPlayedAt > lastPlayedAt)) {
      lastPlayedAt = entry.lastPlayedAt;
    }
    if (typeof entry.playCount === "number" && entry.playCount > 0) {
      totalPlayCount += entry.playCount;
      hasPlayCount = true;
    }
    if (entry.syncedAt && entry.syncedAt > latestSync) {
      latestSync = entry.syncedAt;
    }
    if (entry.trophySummary && entry.trophySummary.total > 0) {
      hasTrophy = true;
      unlockedTotal += entry.trophySummary.unlocked;
      trophyTotal += entry.trophySummary.total;
      if (
        entry.trophySummary.platinum !== undefined ||
        entry.trophySummary.gold !== undefined ||
        entry.trophySummary.silver !== undefined ||
        entry.trophySummary.bronze !== undefined
      ) {
        hasMedals = true;
        platinum += entry.trophySummary.platinum ?? 0;
        gold += entry.trophySummary.gold ?? 0;
        silver += entry.trophySummary.silver ?? 0;
        bronze += entry.trophySummary.bronze ?? 0;
      }
    }
  }

  let trophySummary: TrophySummary | undefined;
  if (hasTrophy && trophyTotal > 0) {
    trophySummary = {
      unlocked: unlockedTotal,
      total: trophyTotal,
      percentage: Math.round((unlockedTotal / trophyTotal) * 100),
      ...(hasMedals ? { platinum, gold, silver, bronze } : {}),
    };
  }

  return {
    ...game,
    playtimeHours: roundHours(totalHours),
    playtime2WeeksHours: roundHours(total2Weeks),
    firstPlayedAt,
    lastPlayedAt,
    playCount: hasPlayCount ? totalPlayCount : undefined,
    trophySummary,
    syncedAt: latestSync,
  };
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
   * Saves library.json with cross-device protection:
   * reads disk first and keeps newer userUpdatedAt edits if another device updated a game.
   */
  async saveLibrary(next: LibraryData): Promise<LibraryData> {
    await this.ensureFolder(this.getSettings().dataFolder);
    const onDisk = await this.loadLibrary();
    const diskById = new Map(onDisk.games.map((g) => [g.id, g]));

    const safeGames = next.games.map((localGame) => {
      const diskGame = diskById.get(localGame.id);
      if (
        diskGame?.userUpdatedAt &&
        (!localGame.userUpdatedAt || diskGame.userUpdatedAt > localGame.userUpdatedAt)
      ) {
        return {
          ...localGame,
          status: diskGame.status,
          rating: diskGame.rating,
          shortReview: diskGame.shortReview,
          notePath: diskGame.notePath,
          userUpdatedAt: diskGame.userUpdatedAt,
        };
      }
      return localGame;
    });

    const payload: LibraryData = {
      ...next,
      version: 1,
      games: safeGames,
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

export function mergeTwoGames(
  existingGames: GameRecord[],
  primaryId: string,
  secondaryId: string,
  nowIso: string
): { games: GameRecord[]; merged: GameRecord } | null {
  if (primaryId === secondaryId) return null;
  const primary = existingGames.find((g) => g.id === primaryId);
  const secondary = existingGames.find((g) => g.id === secondaryId);
  if (!primary || !secondary) return null;

  const combinedPlatforms: PlatformEntry[] = primary.platforms.map((p) => ({ ...p }));
  for (const entry of secondary.platforms) {
    const exists = combinedPlatforms.some(
      (p) => p.platform === entry.platform && p.externalId === entry.externalId
    );
    if (!exists) {
      combinedPlatforms.push({ ...entry });
    }
  }

  const mergedReviews =
    primary.shortReview && secondary.shortReview && primary.shortReview !== secondary.shortReview
      ? `${primary.shortReview}\n${secondary.shortReview}`
      : primary.shortReview || secondary.shortReview || "";

  const merged = recomputeAggregates({
    ...primary,
    coverUrl: primary.coverUrl || secondary.coverUrl,
    fallbackCoverUrl: primary.fallbackCoverUrl || secondary.fallbackCoverUrl,
    localCoverPath: primary.localCoverPath || secondary.localCoverPath,
    releaseYear: primary.releaseYear ?? secondary.releaseYear,
    genres: primary.genres.length > 0 ? [...primary.genres] : [...secondary.genres],
    summary: primary.summary ?? secondary.summary,
    platforms: combinedPlatforms,
    status: primary.status !== "untagged" ? primary.status : secondary.status,
    rating: primary.rating > 0 ? primary.rating : secondary.rating,
    shortReview: mergedReviews,
    notePath: primary.notePath || secondary.notePath || "",
    userUpdatedAt: nowIso,
  });

  const games = existingGames
    .filter((g) => g.id !== secondaryId)
    .map((g) => (g.id === primaryId ? merged : g));

  return { games, merged };
}

export function splitPlatformEntry(
  existingGames: GameRecord[],
  gameId: string,
  platform: GamePlatform,
  externalId: string,
  nowIso: string
): { games: GameRecord[]; updated: GameRecord; created: GameRecord } | null {
  const target = existingGames.find((g) => g.id === gameId);
  if (!target || target.platforms.length <= 1) return null;

  const entryIdx = target.platforms.findIndex(
    (p) => p.platform === platform && p.externalId === externalId
  );
  if (entryIdx < 0) return null;

  const extracted = { ...target.platforms[entryIdx] };
  const remaining = target.platforms.filter((_, idx) => idx !== entryIdx).map((p) => ({ ...p }));

  const updated = recomputeAggregates({
    ...target,
    platforms: remaining,
    userUpdatedAt: nowIso,
  });

  let newId = `${extracted.platform}-${extracted.externalId}`;
  if (existingGames.some((g) => g.id === newId)) {
    newId = `${newId}-${Date.now()}`;
  }

  const created = recomputeAggregates({
    id: newId,
    normalizedTitle: normalizeGameTitle(extracted.title) || newId,
    title: extracted.title,
    coverUrl: extracted.coverUrl || target.coverUrl || "",
    fallbackCoverUrl: extracted.fallbackCoverUrl || target.fallbackCoverUrl,
    releaseYear: target.releaseYear,
    genres: [...target.genres],
    platforms: [extracted],
    playtimeHours: extracted.playtimeHours,
    playtime2WeeksHours: extracted.playtime2WeeksHours,
    firstPlayedAt: extracted.firstPlayedAt,
    lastPlayedAt: extracted.lastPlayedAt,
    playCount: extracted.playCount,
    trophySummary: extracted.trophySummary,
    syncedAt: extracted.syncedAt || nowIso,
    status: "untagged",
    rating: 0,
    shortReview: "",
    notePath: "",
    userUpdatedAt: nowIso,
  });

  const games = existingGames.map((g) => (g.id === gameId ? updated : g));
  games.push(created);

  return { games, updated, created };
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

export function addManualGame(
  existingGames: GameRecord[],
  input: ManualGameInput,
  nowIso: string
): { games: GameRecord[]; record: GameRecord; mergedIntoExisting: boolean } {
  const title = input.title.trim();
  const hours = roundHours(input.playtimeHours);
  const externalId = input.externalId?.trim() || `manual-${Date.now()}`;
  const incoming: IncomingPlatformGame = {
    displayTitle: title,
    coverUrl: input.coverUrl?.trim() || undefined,
    releaseYear: input.releaseYear,
    genres: input.genres && input.genres.length > 0 ? input.genres : undefined,
    summary: input.description?.trim() ? { description: input.description.trim() } : undefined,
    entry: {
      platform: input.platform,
      externalId,
      title,
      coverUrl: input.coverUrl?.trim() || undefined,
      playtimeHours: hours,
      playtime2WeeksHours: 0,
      lastPlayedAt: hours > 0 ? nowIso : undefined,
      syncedAt: nowIso,
    },
  };

  const mergedRes = mergePlatformGames(existingGames, [incoming], nowIso);
  const mergedIntoExisting = mergedRes.addedCount === 0;
  const targetIdx = mergedRes.games.findIndex((g) =>
    g.platforms.some((p) => p.platform === input.platform && p.externalId === externalId)
  );

  if (targetIdx >= 0) {
    const current = mergedRes.games[targetIdx];
    const nextStatus =
      current.status === "untagged" && input.status !== "untagged"
        ? input.status
        : current.status;
    mergedRes.games[targetIdx] = {
      ...current,
      status: nextStatus,
      userUpdatedAt: nowIso,
    };
    return {
      games: mergedRes.games,
      record: mergedRes.games[targetIdx],
      mergedIntoExisting,
    };
  }

  return {
    games: mergedRes.games,
    record: mergedRes.games[mergedRes.games.length - 1],
    mergedIntoExisting,
  };
}

export function updatePlatformEntryHours(
  existingGames: GameRecord[],
  gameId: string,
  platform: GamePlatform,
  externalId: string,
  nextHours: number,
  nowIso: string
): { games: GameRecord[]; deltaHours: number } | null {
  const target = existingGames.find((g) => g.id === gameId);
  if (!target) return null;

  const entryIdx = target.platforms.findIndex(
    (p) => p.platform === platform && p.externalId === externalId
  );
  if (entryIdx < 0) return null;

  const cleanedHours = roundHours(nextHours);
  const prevHours = target.platforms[entryIdx].playtimeHours || 0;
  const deltaHours = roundHours(cleanedHours - prevHours);

  const nextPlatforms = target.platforms.map((p, idx) =>
    idx === entryIdx
      ? {
          ...p,
          playtimeHours: cleanedHours,
          lastPlayedAt: deltaHours > 0 ? nowIso : p.lastPlayedAt,
          syncedAt: nowIso,
        }
      : { ...p }
  );

  const updated = recomputeAggregates({
    ...target,
    platforms: nextPlatforms,
    userUpdatedAt: nowIso,
  });

  return {
    games: existingGames.map((g) => (g.id === gameId ? updated : g)),
    deltaHours,
  };
}
