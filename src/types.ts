import type { LanguagePreference } from "./languages";

export type GamePlatform = "steam" | "psn" | "switch" | "xbox";

export type GameStatus = "untagged" | "playing" | "completed" | "paused" | "wishlist";

export type SortOption =
  | "lastPlayed"
  | "playtime"
  | "playtime2Weeks"
  | "releaseYear"
  | "rating";

export interface TrophySummary {
  unlocked: number;
  total: number;
  percentage: number;
  platinum?: number;
  gold?: number;
  silver?: number;
  bronze?: number;
  updatedAt?: string;
}

export interface GameSummary {
  description?: string;
  developers?: string[];
  publishers?: string[];
  metacriticScore?: number;
}

export interface PlatformEntry {
  platform: GamePlatform;
  externalId: string;
  title: string;
  coverUrl?: string;
  fallbackCoverUrl?: string;
  playtimeHours: number;
  playtime2WeeksHours: number;
  firstPlayedAt?: string;
  lastPlayedAt?: string;
  playCount?: number;
  trophySummary?: TrophySummary;
  syncedAt: string;
}

export interface GameRecord {
  id: string;
  normalizedTitle: string;
  title: string;
  coverUrl: string;
  fallbackCoverUrl?: string;
  localCoverPath?: string;
  releaseYear?: number;
  genres: string[];
  summary?: GameSummary;
  platforms: PlatformEntry[];
  playtimeHours: number;
  playtime2WeeksHours: number;
  firstPlayedAt?: string;
  lastPlayedAt?: string;
  playCount?: number;
  trophySummary?: TrophySummary;
  syncedAt: string;
  // User-owned fields (preserved across platform syncs)
  status: GameStatus;
  rating: number;
  shortReview: string;
  notePath: string;
  userUpdatedAt?: string;
}

export interface LibraryData {
  version: 1;
  updatedAt: string;
  lastSyncAt?: string;
  lastSyncError?: string;
  games: GameRecord[];
}

export interface PsnTokenCache {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshExpiresAt: number;
}

export interface NintendoTokenCache {
  sessionToken: string;
  naId: string;
  nickname?: string;
}

export interface XboxTokenCache {
  refreshToken: string;
  accessToken: string;
  accessExpiresAt: number;
  xstsToken: string;
  uhs: string;
  xuid: string;
  gamertag?: string;
  xstsExpiresAt: number;
}

export interface DesktopCredentials {
  steamId: string;
  steamApiKey: string;
  psnNpsso: string;
  psnTokens?: PsnTokenCache;
  psnNeedsReauth?: boolean;
  nintendoTokens?: NintendoTokenCache;
  xboxTokens?: XboxTokenCache;
  xboxNeedsReauth?: boolean;
}

export interface ActivityLogEntry {
  date: string;
  totalDeltaHours: number;
  byPlatform: Partial<Record<GamePlatform, number>>;
  games: Record<string, number>;
}

export interface ActivityLogData {
  version: 1;
  updatedAt: string;
  days: Record<string, ActivityLogEntry>;
}

export interface GameeerSettings {
  language: LanguagePreference;
  dataFolder: string;
  notesFolder: string;
  hideZeroPlaytime: boolean;
  minPlaytimeMinutes: number;
  autoSyncIntervalHours: number;
  fetchSteamDetails: boolean;
  saveCoversLocally: boolean;
}

export const DEFAULT_SETTINGS: GameeerSettings = {
  language: "system",
  dataFolder: "Gameeer/Data",
  notesFolder: "Gameeer/Game records",
  hideZeroPlaytime: true,
  minPlaytimeMinutes: 0,
  autoSyncIntervalHours: 12,
  fetchSteamDetails: true,
  saveCoversLocally: false,
};

export const PLATFORM_LABELS: Record<GamePlatform, string> = {
  steam: "Steam",
  psn: "PlayStation",
  switch: "Switch",
  xbox: "Xbox",
};

export const STATUS_LABELS: Record<GameStatus, string> = {
  untagged: "未标记",
  playing: "在玩",
  completed: "已通关",
  paused: "搁置",
  wishlist: "想玩",
};
