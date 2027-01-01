import type { GamePlatform, GameRecord, GameStatus, LibraryData, SortOption } from "./types";

export interface CliData {
  [key: string]: string;
}

export interface CliFlag {
  value?: string;
  description: string;
  required?: boolean;
}

export type CliFlags = Record<string, CliFlag>;
export type CliHandler = (params: CliData) => string | Promise<string>;
export type RegisterCliHandlerFn = (
  command: string,
  description: string,
  flags: CliFlags | null,
  handler: CliHandler
) => void;

export interface GameeerCliHost {
  isDesktop(): boolean;
  isSyncing(): boolean;
  ensureReady(): Promise<void>;
  getLibrary(): LibraryData;
  getSyncStateSummary(): Record<string, unknown>;
  syncNow(platform?: GamePlatform): Promise<void>;
  registerCliHandler?: RegisterCliHandlerFn;
}

export const GAMEEER_CLI_COMMANDS = {
  list: "gameeer:list",
  stats: "gameeer:stats",
  sync: "gameeer:sync",
} as const;

const VALID_PLATFORMS: GamePlatform[] = ["steam", "psn", "switch", "xbox"];
const VALID_STATUSES: GameStatus[] = [
  "playing",
  "completed",
  "paused",
  "wishlist",
  "untagged",
];
const VALID_SORTS: SortOption[] = [
  "lastPlayed",
  "playtime",
  "playtime2Weeks",
  "releaseYear",
  "rating",
];

function okJson(data: Record<string, unknown>): string {
  return JSON.stringify({ ok: true, ...data }, null, 2);
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Unknown error";
}

function errorJson(error: unknown): string {
  return JSON.stringify({ ok: false, error: formatError(error) }, null, 2);
}

async function runCliJson(
  fn: () => Promise<Record<string, unknown>> | Record<string, unknown>
): Promise<string> {
  try {
    return okJson(await fn());
  } catch (error) {
    return errorJson(error);
  }
}

function cleanParam(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePositiveLimit(raw: string | undefined, fallback: number): number {
  const cleaned = cleanParam(raw);
  if (!cleaned) return fallback;
  const num = Number(cleaned);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`limit 必须是正整数：${cleaned}`);
  }
  return num;
}

function roundHours(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseTimestamp(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function serializeGame(game: GameRecord): Record<string, unknown> {
  return {
    id: game.id,
    title: game.title,
    platforms: game.platforms.map((p) => ({
      platform: p.platform,
      playtimeHours: roundHours(p.playtimeHours),
      playtime2WeeksHours: roundHours(p.playtime2WeeksHours),
      lastPlayedAt: p.lastPlayedAt ?? null,
    })),
    playtimeHours: roundHours(game.playtimeHours),
    playtime2WeeksHours: roundHours(game.playtime2WeeksHours),
    status: game.status,
    rating: game.rating,
    shortReview: game.shortReview,
    notePath: game.notePath,
    releaseYear: game.releaseYear ?? null,
    genres: game.genres,
    lastPlayedAt: game.lastPlayedAt ?? null,
    firstPlayedAt: game.firstPlayedAt ?? null,
    trophySummary: game.trophySummary ?? null,
  };
}

function compareGames(a: GameRecord, b: GameRecord, sort: SortOption): number {
  if (sort === "playtime") return b.playtimeHours - a.playtimeHours;
  if (sort === "playtime2Weeks") return b.playtime2WeeksHours - a.playtime2WeeksHours;
  if (sort === "releaseYear") return (b.releaseYear ?? 0) - (a.releaseYear ?? 0);
  if (sort === "rating") return b.rating - a.rating || b.playtimeHours - a.playtimeHours;
  return parseTimestamp(b.lastPlayedAt) - parseTimestamp(a.lastPlayedAt);
}

export function registerGameeerCli(host: GameeerCliHost): void {
  if (typeof host.registerCliHandler !== "function") {
    return;
  }

  host.registerCliHandler(
    GAMEEER_CLI_COMMANDS.list,
    "查询 Gameeer 游戏库记录",
    {
      platform: {
        value: "<platform>",
        description: "按平台筛选：steam|psn|switch|xbox",
      },
      status: {
        value: "<status>",
        description: "按状态筛选：playing|completed|paused|wishlist|untagged",
      },
      query: { value: "<text>", description: "按游戏名称或短评关键词筛选" },
      sort: {
        value: "<sort>",
        description: "排序方式：lastPlayed|playtime|playtime2Weeks|releaseYear|rating",
      },
      limit: { value: "<number>", description: "最多返回条数（默认 30）" },
    },
    async (params) =>
      runCliJson(async () => {
        await host.ensureReady();
        const rawPlatform = cleanParam(params.platform)?.toLowerCase();
        if (rawPlatform && !VALID_PLATFORMS.includes(rawPlatform as GamePlatform)) {
          throw new Error(
            `不支持的 platform 参数：${rawPlatform}。可选值：${VALID_PLATFORMS.join(", ")}`
          );
        }
        const platform = rawPlatform as GamePlatform | undefined;

        const rawStatus = cleanParam(params.status)?.toLowerCase();
        if (rawStatus && !VALID_STATUSES.includes(rawStatus as GameStatus)) {
          throw new Error(
            `不支持的 status 参数：${rawStatus}。可选值：${VALID_STATUSES.join(", ")}`
          );
        }
        const status = rawStatus as GameStatus | undefined;

        const rawSort = cleanParam(params.sort) ?? "lastPlayed";
        if (!VALID_SORTS.includes(rawSort as SortOption)) {
          throw new Error(
            `不支持的 sort 参数：${rawSort}。可选值：${VALID_SORTS.join(", ")}`
          );
        }
        const sort = rawSort as SortOption;

        const query = cleanParam(params.query)?.toLowerCase();
        const limit = parsePositiveLimit(params.limit, 30);
        const library = host.getLibrary();

        let games = [...library.games];
        if (platform) {
          games = games.filter((game) =>
            game.platforms.some((entry) => entry.platform === platform)
          );
        }
        if (status) {
          games = games.filter((game) => game.status === status);
        }
        if (query) {
          games = games.filter(
            (game) =>
              game.title.toLowerCase().includes(query)
              || game.shortReview.toLowerCase().includes(query)
          );
        }

        games.sort((a, b) => compareGames(a, b, sort));
        const total = games.length;
        const sliced = games.slice(0, limit);

        return {
          count: sliced.length,
          total,
          lastSyncAt: library.lastSyncAt ?? null,
          games: sliced.map(serializeGame),
        };
      })
  );

  host.registerCliHandler(
    GAMEEER_CLI_COMMANDS.stats,
    "返回 Gameeer 游戏库汇总统计",
    null,
    async () =>
      runCliJson(async () => {
        await host.ensureReady();
        const library = host.getLibrary();
        const byPlatform: Record<GamePlatform, { count: number; playtimeHours: number }> = {
          steam: { count: 0, playtimeHours: 0 },
          psn: { count: 0, playtimeHours: 0 },
          switch: { count: 0, playtimeHours: 0 },
          xbox: { count: 0, playtimeHours: 0 },
        };
        const byStatus: Record<GameStatus, number> = {
          playing: 0,
          completed: 0,
          paused: 0,
          wishlist: 0,
          untagged: 0,
        };

        let totalPlaytimeHours = 0;
        let totalPlaytime2WeeksHours = 0;

        for (const game of library.games) {
          totalPlaytimeHours += game.playtimeHours;
          totalPlaytime2WeeksHours += game.playtime2WeeksHours;
          byStatus[game.status] = (byStatus[game.status] ?? 0) + 1;
          for (const entry of game.platforms) {
            byPlatform[entry.platform].count += 1;
            byPlatform[entry.platform].playtimeHours = roundHours(
              byPlatform[entry.platform].playtimeHours + entry.playtimeHours
            );
          }
        }

        const recentTop5 = [...library.games]
          .sort((a, b) => parseTimestamp(b.lastPlayedAt) - parseTimestamp(a.lastPlayedAt))
          .slice(0, 5)
          .map((g) => ({
            id: g.id,
            title: g.title,
            playtimeHours: roundHours(g.playtimeHours),
            lastPlayedAt: g.lastPlayedAt ?? null,
            status: g.status,
          }));

        return {
          totalGames: library.games.length,
          totalPlaytimeHours: roundHours(totalPlaytimeHours),
          totalPlaytime2WeeksHours: roundHours(totalPlaytime2WeeksHours),
          byPlatform,
          byStatus,
          recentTop5,
          lastSyncAt: library.lastSyncAt ?? null,
          lastSyncError: library.lastSyncError ?? null,
        };
      })
  );

  host.registerCliHandler(
    GAMEEER_CLI_COMMANDS.sync,
    "在桌面端触发 Gameeer 游戏库同步（支持按平台指定）",
    {
      platform: {
        value: "<platform>",
        description: "仅同步指定平台：steam|psn|switch|xbox（不传同步全部已配置平台）",
      },
    },
    async (params) =>
      runCliJson(async () => {
        if (!host.isDesktop()) {
          throw new Error("游戏平台同步仅支持桌面端 Obsidian。");
        }
        if (host.isSyncing()) {
          throw new Error("当前正在执行同步，请稍后再试。");
        }
        const rawPlatform = cleanParam(params.platform)?.toLowerCase();
        if (rawPlatform && !VALID_PLATFORMS.includes(rawPlatform as GamePlatform)) {
          throw new Error(
            `不支持的 platform 参数：${rawPlatform}。可选值：${VALID_PLATFORMS.join(", ")}`
          );
        }
        const platform = rawPlatform as GamePlatform | undefined;

        await host.ensureReady();
        await host.syncNow(platform);
        const library = host.getLibrary();
        return {
          platform: platform ?? "all",
          syncedAt: library.lastSyncAt ?? null,
          totalGames: library.games.length,
          lastSyncError: library.lastSyncError ?? null,
          syncState: host.getSyncStateSummary(),
        };
      })
  );
}
