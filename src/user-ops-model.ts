import type {
  GamePlatform,
  GameRecord,
  GameStatus,
  LibraryData,
  PlatformEntry,
  TrophySummary,
} from "./types";

export type UserEditableField = "status" | "rating" | "shortReview" | "notePath";

export type FieldOp =
  | {
      v: 1;
      op: "field";
      gameId: string;
      field: "status";
      value: GameStatus;
      updatedAt: number;
    }
  | {
      v: 1;
      op: "field";
      gameId: string;
      field: "rating";
      value: number;
      updatedAt: number;
    }
  | {
      v: 1;
      op: "field";
      gameId: string;
      field: "shortReview" | "notePath";
      value: string;
      updatedAt: number;
    };

export interface ManualEntryOp {
  v: 1;
  op: "manualEntry";
  entryKey: string;
  gameId: string;
  platform: GamePlatform;
  externalId: string;
  title: string;
  coverUrl?: string;
  localCoverPath?: string;
  releaseYear?: number;
  genres?: string[];
  description?: string;
  playtimeHours: number;
  lastPlayedAt?: string;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export interface PlatformHoursOp {
  v: 1;
  op: "platformHours";
  entryKey: string;
  playtimeHours: number;
  lastPlayedAt?: string;
  updatedAt: number;
}

export interface EntryAssignOp {
  v: 1;
  op: "entryAssign";
  entryKey: string;
  targetGameId: string;
  updatedAt: number;
  detachedTitle?: string;
  detachedCoverUrl?: string;
  detachedFallbackCoverUrl?: string;
  detachedReleaseYear?: number;
  detachedGenres?: string[];
}

export interface MergeAliasOp {
  v: 1;
  op: "mergeAlias";
  fromGameId: string;
  toGameId: string | null;
  updatedAt: number;
}

export interface LocalCoverOp {
  v: 1;
  op: "localCover";
  gameId: string;
  localCoverPath: string;
  updatedAt: number;
}

export type UserOpRecord =
  | FieldOp
  | ManualEntryOp
  | PlatformHoursOp
  | EntryAssignOp
  | MergeAliasOp
  | LocalCoverOp;

export interface UserOpsState {
  fields: Record<string, FieldOp>;
  manualEntries: Record<string, ManualEntryOp>;
  platformHours: Record<string, PlatformHoursOp>;
  entryAssigns: Record<string, EntryAssignOp>;
  mergeAliases: Record<string, MergeAliasOp>;
  localCovers: Record<string, LocalCoverOp>;
}

export interface OpKeyRef {
  bucket: keyof UserOpsState;
  key: string;
}

const VALID_PLATFORMS = new Set<GamePlatform>(["steam", "psn", "switch", "xbox"]);
const VALID_STATUSES = new Set<GameStatus>([
  "untagged",
  "playing",
  "completed",
  "paused",
  "wishlist",
]);

/**
 * Normalize a game title for cross-platform matching.
 */
export function normalizeGameTitle(title: string): string {
  const cleaned = title
    .replace(/[™®©]/g, "")
    .replace(
      /(?:\s*[-–—:|/]?\s*(?:\(?\s*(?:for\s+)?(?:ps4\s*[&/]\s*ps5|ps5\s*[&/]\s*ps4|ps4|ps5|xbox\s*series\s*x\s*[|/]\s*s|xbox\s*one|xbox|windows|pc)\s*\)?))+$/i,
      ""
    );
  return cleaned
    .toLowerCase()
    .replace(/[\s\-_:：·•'"’‘“”!?！？()（）[\]【】,，.。/\\]+/g, "")
    .trim();
}

/**
 * Round playtime hours to one decimal place (clamping negatives/non-finite to 0).
 */
export function roundHours(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  return Math.round(hours * 10) / 10;
}

/**
 * Return local YYYY-MM-DD key for activity logging.
 */
export function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Build a stable platform entry composite key.
 */
export function makePlatformEntryKey(
  platform: GamePlatform,
  externalId: string
): string {
  return `${platform}:${externalId}`;
}

/**
 * Parse an ISO date string into positive epoch milliseconds, or 0 if invalid.
 */
export function parseIsoTimestamp(iso?: string): number {
  if (!iso || typeof iso !== "string") return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * Recompute card-level aggregates (total hours, dates, trophy summary) from platform entries.
 */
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

    if (
      entry.firstPlayedAt &&
      (!firstPlayedAt || entry.firstPlayedAt < firstPlayedAt)
    ) {
      firstPlayedAt = entry.firstPlayedAt;
    }
    if (
      entry.lastPlayedAt &&
      (!lastPlayedAt || entry.lastPlayedAt > lastPlayedAt)
    ) {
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

export function makeFieldOpKey(gameId: string, field: UserEditableField): string {
  return `${gameId}\u0000${field}`;
}

export function createEmptyUserOpsState(): UserOpsState {
  return {
    fields: {},
    manualEntries: {},
    platformHours: {},
    entryAssigns: {},
    mergeAliases: {},
    localCovers: {},
  };
}

export function cloneUserOpsState(state: UserOpsState): UserOpsState {
  const next = createEmptyUserOpsState();
  for (const [k, v] of Object.entries(state.fields)) {
    next.fields[k] = { ...v };
  }
  for (const [k, v] of Object.entries(state.manualEntries)) {
    next.manualEntries[k] = {
      ...v,
      ...(v.genres ? { genres: [...v.genres] } : {}),
    };
  }
  for (const [k, v] of Object.entries(state.platformHours)) {
    next.platformHours[k] = { ...v };
  }
  for (const [k, v] of Object.entries(state.entryAssigns)) {
    next.entryAssigns[k] = {
      ...v,
      ...(v.detachedGenres ? { detachedGenres: [...v.detachedGenres] } : {}),
    };
  }
  for (const [k, v] of Object.entries(state.mergeAliases)) {
    next.mergeAliases[k] = { ...v };
  }
  for (const [k, v] of Object.entries(state.localCovers)) {
    next.localCovers[k] = { ...v };
  }
  return next;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function sanitizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string");
  return items.length > 0 ? items : undefined;
}

function parseFieldOp(raw: Record<string, unknown>, updatedAt: number): FieldOp | null {
  if (!isNonEmptyString(raw.gameId)) return null;
  const field = raw.field;
  const value = raw.value;
  if (field === "status") {
    if (typeof value !== "string" || !VALID_STATUSES.has(value as GameStatus)) {
      return null;
    }
    return {
      v: 1,
      op: "field",
      gameId: raw.gameId,
      field: "status",
      value: value as GameStatus,
      updatedAt,
    };
  }
  if (field === "rating") {
    if (!isNonNegativeFiniteNumber(value) || value > 5) {
      return null;
    }
    return {
      v: 1,
      op: "field",
      gameId: raw.gameId,
      field: "rating",
      value,
      updatedAt,
    };
  }
  if (field === "shortReview" || field === "notePath") {
    if (typeof value !== "string") {
      return null;
    }
    return {
      v: 1,
      op: "field",
      gameId: raw.gameId,
      field,
      value,
      updatedAt,
    };
  }
  return null;
}

function parseManualEntryOp(
  raw: Record<string, unknown>,
  updatedAt: number
): ManualEntryOp | null {
  if (
    !isNonEmptyString(raw.entryKey) ||
    !isNonEmptyString(raw.gameId) ||
    !isNonEmptyString(raw.externalId) ||
    !isNonEmptyString(raw.title) ||
    typeof raw.platform !== "string" ||
    !VALID_PLATFORMS.has(raw.platform as GamePlatform) ||
    !isNonNegativeFiniteNumber(raw.playtimeHours) ||
    !isPositiveFiniteNumber(raw.createdAt)
  ) {
    return null;
  }
  const platform = raw.platform as GamePlatform;
  if (raw.entryKey !== makePlatformEntryKey(platform, raw.externalId)) {
    return null;
  }

  const releaseYear =
    typeof raw.releaseYear === "number" &&
    Number.isInteger(raw.releaseYear) &&
    raw.releaseYear >= 1970 &&
    raw.releaseYear <= 2100
      ? raw.releaseYear
      : undefined;

  return {
    v: 1,
    op: "manualEntry",
    entryKey: raw.entryKey,
    gameId: raw.gameId,
    platform,
    externalId: raw.externalId,
    title: raw.title,
    ...(typeof raw.coverUrl === "string" && raw.coverUrl
      ? { coverUrl: raw.coverUrl }
      : {}),
    ...(typeof raw.localCoverPath === "string" && raw.localCoverPath
      ? { localCoverPath: raw.localCoverPath }
      : {}),
    ...(releaseYear !== undefined ? { releaseYear } : {}),
    ...(sanitizeStringArray(raw.genres)
      ? { genres: sanitizeStringArray(raw.genres) }
      : {}),
    ...(typeof raw.description === "string" && raw.description
      ? { description: raw.description }
      : {}),
    playtimeHours: roundHours(raw.playtimeHours),
    ...(typeof raw.lastPlayedAt === "string" && raw.lastPlayedAt
      ? { lastPlayedAt: raw.lastPlayedAt }
      : {}),
    createdAt: raw.createdAt,
    updatedAt,
    ...(raw.deleted === true ? { deleted: true } : {}),
  };
}

function parsePlatformHoursOp(
  raw: Record<string, unknown>,
  updatedAt: number
): PlatformHoursOp | null {
  if (
    !isNonEmptyString(raw.entryKey) ||
    !isNonNegativeFiniteNumber(raw.playtimeHours)
  ) {
    return null;
  }
  return {
    v: 1,
    op: "platformHours",
    entryKey: raw.entryKey,
    playtimeHours: roundHours(raw.playtimeHours),
    ...(typeof raw.lastPlayedAt === "string" && raw.lastPlayedAt
      ? { lastPlayedAt: raw.lastPlayedAt }
      : {}),
    updatedAt,
  };
}

function parseEntryAssignOp(
  raw: Record<string, unknown>,
  updatedAt: number
): EntryAssignOp | null {
  if (!isNonEmptyString(raw.entryKey) || !isNonEmptyString(raw.targetGameId)) {
    return null;
  }
  const detachedReleaseYear =
    typeof raw.detachedReleaseYear === "number" &&
    Number.isInteger(raw.detachedReleaseYear) &&
    raw.detachedReleaseYear >= 1970 &&
    raw.detachedReleaseYear <= 2100
      ? raw.detachedReleaseYear
      : undefined;

  return {
    v: 1,
    op: "entryAssign",
    entryKey: raw.entryKey,
    targetGameId: raw.targetGameId,
    updatedAt,
    ...(typeof raw.detachedTitle === "string" && raw.detachedTitle
      ? { detachedTitle: raw.detachedTitle }
      : {}),
    ...(typeof raw.detachedCoverUrl === "string" && raw.detachedCoverUrl
      ? { detachedCoverUrl: raw.detachedCoverUrl }
      : {}),
    ...(typeof raw.detachedFallbackCoverUrl === "string" &&
    raw.detachedFallbackCoverUrl
      ? { detachedFallbackCoverUrl: raw.detachedFallbackCoverUrl }
      : {}),
    ...(detachedReleaseYear !== undefined ? { detachedReleaseYear } : {}),
    ...(sanitizeStringArray(raw.detachedGenres)
      ? { detachedGenres: sanitizeStringArray(raw.detachedGenres) }
      : {}),
  };
}

function parseMergeAliasOp(
  raw: Record<string, unknown>,
  updatedAt: number
): MergeAliasOp | null {
  if (!isNonEmptyString(raw.fromGameId)) return null;
  if (raw.toGameId !== null && !isNonEmptyString(raw.toGameId)) return null;
  if (raw.toGameId === raw.fromGameId) return null;
  return {
    v: 1,
    op: "mergeAlias",
    fromGameId: raw.fromGameId,
    toGameId: raw.toGameId,
    updatedAt,
  };
}

function parseLocalCoverOp(
  raw: Record<string, unknown>,
  updatedAt: number
): LocalCoverOp | null {
  if (
    !isNonEmptyString(raw.gameId) ||
    typeof raw.localCoverPath !== "string"
  ) {
    return null;
  }
  return {
    v: 1,
    op: "localCover",
    gameId: raw.gameId,
    localCoverPath: raw.localCoverPath,
    updatedAt,
  };
}

/**
 * Parse a single serialized user-op object if valid, returning null otherwise.
 */
export function parseUserOpRecord(raw: unknown): UserOpRecord | null {
  if (!isPlainObject(raw)) return null;
  if (raw.v !== 1 || !isPositiveFiniteNumber(raw.updatedAt)) return null;
  const updatedAt = raw.updatedAt;
  switch (raw.op) {
    case "field":
      return parseFieldOp(raw, updatedAt);
    case "manualEntry":
      return parseManualEntryOp(raw, updatedAt);
    case "platformHours":
      return parsePlatformHoursOp(raw, updatedAt);
    case "entryAssign":
      return parseEntryAssignOp(raw, updatedAt);
    case "mergeAlias":
      return parseMergeAliasOp(raw, updatedAt);
    case "localCover":
      return parseLocalCoverOp(raw, updatedAt);
    default:
      return null;
  }
}

/**
 * Parse a JSONL shard line-by-line, safely skipping blank, corrupted, or truncated lines.
 */
export function parseUserOpsJsonl(raw: string): UserOpRecord[] {
  if (!raw || typeof raw !== "string") return [];
  const results: UserOpRecord[] = [];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const record = parseUserOpRecord(parsed);
      if (record) {
        results.push(record);
      }
    } catch {
      // Skip malformed or partially synced trailing lines without blocking sync.
    }
  }
  return results;
}

/**
 * Count non-empty lines in a JSONL shard string (used for compaction threshold tracking).
 */
export function countJsonlLines(raw: string): number {
  if (!raw) return 0;
  let count = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim()) count += 1;
  }
  return count;
}

/**
 * Serialize user-op records into canonical newline-delimited JSONL text.
 */
export function serializeUserOpsJsonl(ops: readonly UserOpRecord[]): string {
  if (ops.length === 0) return "";
  return `${ops.map((op) => JSON.stringify(op)).join("\n")}\n`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(",")}}`;
}

export function canonicalOpTieKey(op: UserOpRecord): string {
  return stableStringify(op);
}

function shouldWinOp<T extends UserOpRecord>(
  candidate: T,
  current: T | undefined,
  allowEqual: boolean
): boolean {
  if (!current) return true;
  if (candidate.updatedAt > current.updatedAt) return true;
  if (candidate.updatedAt < current.updatedAt) return false;
  if (allowEqual) return true;
  return canonicalOpTieKey(candidate) > canonicalOpTieKey(current);
}

function mergeBucketOp<T extends UserOpRecord>(
  bucket: Record<string, T>,
  key: string,
  op: T,
  allowEqual: boolean
): void {
  if (shouldWinOp(op, bucket[key], allowEqual)) {
    bucket[key] = op;
  }
}

/**
 * Apply an array of ops into a cloned UserOpsState using LWW per bucket key.
 */
export function applyOpsToState(
  state: UserOpsState,
  ops: readonly UserOpRecord[],
  options?: { allowEqual?: boolean }
): UserOpsState {
  const allowEqual = options?.allowEqual ?? true;
  const next = cloneUserOpsState(state);

  for (const op of ops) {
    switch (op.op) {
      case "field":
        mergeBucketOp(
          next.fields,
          makeFieldOpKey(op.gameId, op.field),
          op,
          allowEqual
        );
        break;
      case "manualEntry":
        mergeBucketOp(next.manualEntries, op.entryKey, op, allowEqual);
        break;
      case "platformHours":
        mergeBucketOp(next.platformHours, op.entryKey, op, allowEqual);
        break;
      case "entryAssign":
        mergeBucketOp(next.entryAssigns, op.entryKey, op, allowEqual);
        break;
      case "mergeAlias":
        mergeBucketOp(next.mergeAliases, op.fromGameId, op, allowEqual);
        break;
      case "localCover":
        mergeBucketOp(next.localCovers, op.gameId, op, allowEqual);
        break;
    }
  }

  return next;
}

function mergeTwoStates(
  acc: UserOpsState,
  incoming: UserOpsState,
  allowEqual: boolean
): void {
  for (const [k, op] of Object.entries(incoming.fields)) {
    mergeBucketOp(acc.fields, k, op, allowEqual);
  }
  for (const [k, op] of Object.entries(incoming.manualEntries)) {
    mergeBucketOp(acc.manualEntries, k, op, allowEqual);
  }
  for (const [k, op] of Object.entries(incoming.platformHours)) {
    mergeBucketOp(acc.platformHours, k, op, allowEqual);
  }
  for (const [k, op] of Object.entries(incoming.entryAssigns)) {
    mergeBucketOp(acc.entryAssigns, k, op, allowEqual);
  }
  for (const [k, op] of Object.entries(incoming.mergeAliases)) {
    mergeBucketOp(acc.mergeAliases, k, op, allowEqual);
  }
  for (const [k, op] of Object.entries(incoming.localCovers)) {
    mergeBucketOp(acc.localCovers, k, op, allowEqual);
  }
}

/**
 * Deterministically fold multiple device shards + an in-memory watermark into a monotonic state.
 * Within each device shard, later lines win same-millisecond ties (allowEqual: true).
 * Across shards and the watermark, merges are order-independent (allowEqual: false).
 */
export function mergeUserOpsShards(
  shards: readonly (readonly UserOpRecord[])[],
  watermark?: UserOpsState | null
): UserOpsState {
  const merged = watermark ? cloneUserOpsState(watermark) : createEmptyUserOpsState();
  for (const shardOps of shards) {
    if (shardOps.length === 0) continue;
    const foldedShard = applyOpsToState(createEmptyUserOpsState(), shardOps, {
      allowEqual: true,
    });
    mergeTwoStates(merged, foldedShard, false);
  }
  return merged;
}

/**
 * Compute a strictly monotonic millisecond timestamp above local clock, targeted keys in watermark, and any floor.
 */
export function getNextMonotonicTimestamp(
  watermark: UserOpsState,
  keys: readonly OpKeyRef[],
  nowMs = Date.now(),
  extraFloorMs = 0
): number {
  let floor = Math.max(0, Math.floor(extraFloorMs));
  for (const ref of keys) {
    const bucket = watermark[ref.bucket] as Record<string, UserOpRecord | undefined>;
    const existing = bucket[ref.key];
    if (existing && existing.updatedAt > floor) {
      floor = existing.updatedAt;
    }
  }
  const baseNow = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : Date.now();
  return Math.max(baseNow, floor + 1);
}

/**
 * Follow mergeAlias redirects with cycle guard, stopping at cycles or explicit null tombstones.
 */
export function resolveCanonicalGameId(
  gameId: string,
  state: UserOpsState
): string {
  let current = gameId;
  const visited = new Set<string>([current]);

  while (true) {
    const alias = state.mergeAliases[current];
    if (!alias || !alias.toGameId) {
      return current;
    }
    if (visited.has(alias.toGameId)) {
      return current;
    }
    visited.add(alias.toGameId);
    current = alias.toGameId;
  }
}

interface BaselineFieldTimestamps {
  statusTs: number;
  ratingTs: number;
  shortReviewTs: number;
  notePathTs: number;
}

interface MergedUserFallback {
  status?: GameStatus;
  rating?: number;
  shortReview?: string;
  notePath?: string;
}

function computeBaselineFieldTimestamps(game: GameRecord): BaselineFieldTimestamps {
  const parsed = parseIsoTimestamp(game.userUpdatedAt);
  if (parsed > 0) {
    return {
      statusTs: parsed,
      ratingTs: parsed,
      shortReviewTs: parsed,
      notePathTs: parsed,
    };
  }
  return {
    statusTs: game.status !== "untagged" ? 1 : 0,
    ratingTs: game.rating > 0 ? 1 : 0,
    shortReviewTs: game.shortReview ? 1 : 0,
    notePathTs: game.notePath ? 1 : 0,
  };
}

function getBaselineTsForField(
  ts: BaselineFieldTimestamps | undefined,
  field: UserEditableField
): number {
  if (!ts) return 0;
  switch (field) {
    case "status":
      return ts.statusTs;
    case "rating":
      return ts.ratingTs;
    case "shortReview":
      return ts.shortReviewTs;
    case "notePath":
      return ts.notePathTs;
  }
}

function applyFieldOpToCard(card: GameRecord, op: FieldOp): void {
  switch (op.field) {
    case "status":
      if (VALID_STATUSES.has(op.value)) {
        card.status = op.value;
      }
      break;
    case "rating":
      if (Number.isFinite(op.value)) {
        card.rating = op.value;
      }
      break;
    case "shortReview":
      card.shortReview = op.value;
      break;
    case "notePath":
      card.notePath = op.value;
      break;
  }
}

function cloneGameRecord(game: GameRecord): GameRecord {
  return {
    ...game,
    genres: [...game.genres],
    ...(game.summary ? { summary: { ...game.summary } } : {}),
    ...(game.trophySummary ? { trophySummary: { ...game.trophySummary } } : {}),
    platforms: game.platforms.map((p) => ({
      ...p,
      ...(p.trophySummary ? { trophySummary: { ...p.trophySummary } } : {}),
    })),
  };
}

function hasPlatformEntry(
  card: GameRecord,
  platform: GamePlatform,
  externalId: string
): boolean {
  return card.platforms.some(
    (p) => p.platform === platform && p.externalId === externalId
  );
}

function resolveAssignDestinationId(
  assign: EntryAssignOp,
  state: UserOpsState
): string {
  const alias = state.mergeAliases[assign.targetGameId];
  if (!alias || !alias.toGameId || alias.updatedAt <= assign.updatedAt) {
    return assign.targetGameId;
  }
  return resolveCanonicalGameId(alias.toGameId, state);
}

function isManualPlatformId(externalId: string): boolean {
  return externalId.startsWith("manual-") || externalId.startsWith("bgm-");
}

/**
 * Pure projection from the desktop-owned base library plus merged per-device user ops.
 * Does not mutate baseLibrary or state.
 */
export function materializeLibrary(
  baseLibrary: LibraryData,
  state: UserOpsState
): LibraryData {
  const cardsById = new Map<string, GameRecord>();
  const baselineById = new Map<string, BaselineFieldTimestamps>();
  const fallbackById = new Map<string, MergedUserFallback>();

  for (const rawGame of baseLibrary.games) {
    const cloned = cloneGameRecord(rawGame);
    cardsById.set(cloned.id, cloned);
    baselineById.set(cloned.id, computeBaselineFieldTimestamps(cloned));
  }

  const findEntryCard = (entryKey: string): GameRecord | undefined => {
    for (const card of cardsById.values()) {
      for (const p of card.platforms) {
        if (makePlatformEntryKey(p.platform, p.externalId) === entryKey) {
          return card;
        }
      }
    }
    return undefined;
  };

  // Step B: Materialize manual entries deterministically.
  const sortedManualEntries = Object.values(state.manualEntries).sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.entryKey.localeCompare(b.entryKey);
  });

  for (const manual of sortedManualEntries) {
    if (manual.deleted) continue;
    const existingOwner = findEntryCard(manual.entryKey);
    if (existingOwner) {
      if (!existingOwner.coverUrl && manual.coverUrl) {
        existingOwner.coverUrl = manual.coverUrl;
      }
      if (!existingOwner.localCoverPath && manual.localCoverPath) {
        existingOwner.localCoverPath = manual.localCoverPath;
      }
      if (manual.releaseYear && !existingOwner.releaseYear) {
        existingOwner.releaseYear = manual.releaseYear;
      }
      if (
        manual.genres &&
        manual.genres.length > 0 &&
        existingOwner.genres.length === 0
      ) {
        existingOwner.genres = [...manual.genres];
      }
      if (manual.description && !existingOwner.summary?.description) {
        existingOwner.summary = {
          ...existingOwner.summary,
          description: manual.description,
        };
      }
      continue;
    }

    const explicitAssign = state.entryAssigns[manual.entryKey];
    const targetCardId = explicitAssign
      ? resolveAssignDestinationId(explicitAssign, state)
      : resolveCanonicalGameId(manual.gameId, state);

    const syncedAtIso = new Date(manual.updatedAt).toISOString();
    const entry: PlatformEntry = {
      platform: manual.platform,
      externalId: manual.externalId,
      title: manual.title,
      ...(manual.coverUrl ? { coverUrl: manual.coverUrl } : {}),
      playtimeHours: roundHours(manual.playtimeHours),
      playtime2WeeksHours: 0,
      ...(manual.lastPlayedAt ? { lastPlayedAt: manual.lastPlayedAt } : {}),
      syncedAt: syncedAtIso,
    };

    const targetCard = cardsById.get(targetCardId);
    if (targetCard) {
      if (!hasPlatformEntry(targetCard, entry.platform, entry.externalId)) {
        targetCard.platforms.push(entry);
      }
      if (!targetCard.coverUrl && manual.coverUrl) {
        targetCard.coverUrl = manual.coverUrl;
      }
      if (!targetCard.localCoverPath && manual.localCoverPath) {
        targetCard.localCoverPath = manual.localCoverPath;
      }
      if (manual.releaseYear && !targetCard.releaseYear) {
        targetCard.releaseYear = manual.releaseYear;
      }
      if (
        manual.genres &&
        manual.genres.length > 0 &&
        targetCard.genres.length === 0
      ) {
        targetCard.genres = [...manual.genres];
      }
      if (manual.description && !targetCard.summary?.description) {
        targetCard.summary = {
          ...targetCard.summary,
          description: manual.description,
        };
      }
    } else {
      const createdCard: GameRecord = {
        id: targetCardId,
        normalizedTitle: normalizeGameTitle(manual.title) || targetCardId,
        title: manual.title,
        coverUrl: manual.coverUrl || "",
        ...(manual.localCoverPath ? { localCoverPath: manual.localCoverPath } : {}),
        ...(manual.releaseYear ? { releaseYear: manual.releaseYear } : {}),
        genres: manual.genres ? [...manual.genres] : [],
        ...(manual.description
          ? { summary: { description: manual.description } }
          : {}),
        platforms: [entry],
        playtimeHours: entry.playtimeHours,
        playtime2WeeksHours: 0,
        lastPlayedAt: entry.lastPlayedAt,
        syncedAt: syncedAtIso,
        status: "untagged",
        rating: 0,
        shortReview: "",
        notePath: "",
      };
      cardsById.set(targetCardId, createdCard);
      baselineById.set(targetCardId, {
        statusTs: 0,
        ratingTs: 0,
        shortReviewTs: 0,
        notePathTs: 0,
      });
    }
  }

  // Step C: Apply manual platform hours updates.
  for (const card of cardsById.values()) {
    for (let i = 0; i < card.platforms.length; i += 1) {
      const entry = card.platforms[i];
      const entryKey = makePlatformEntryKey(entry.platform, entry.externalId);
      const hoursOp = state.platformHours[entryKey];
      if (!hoursOp) continue;

      const entrySyncedMs = parseIsoTimestamp(entry.syncedAt);
      const allowApply = isManualPlatformId(entry.externalId)
        ? hoursOp.updatedAt >= entrySyncedMs
        : hoursOp.updatedAt > entrySyncedMs;
      if (!allowApply) continue;

      const nextLastPlayed =
        hoursOp.lastPlayedAt &&
        (!entry.lastPlayedAt || hoursOp.lastPlayedAt > entry.lastPlayedAt)
          ? hoursOp.lastPlayedAt
          : entry.lastPlayedAt;

      card.platforms[i] = {
        ...entry,
        playtimeHours: roundHours(hoursOp.playtimeHours),
        ...(nextLastPlayed ? { lastPlayedAt: nextLastPlayed } : {}),
        syncedAt: new Date(hoursOp.updatedAt).toISOString(),
      };
    }
  }

  // Step D: Apply structural moves (entryAssign + mergeAlias).
  interface PendingEntryMove {
    sourceCard: GameRecord;
    entry: PlatformEntry;
    destGameId: string;
    assign?: EntryAssignOp;
  }
  const pendingMoves: PendingEntryMove[] = [];

  for (const card of cardsById.values()) {
    for (const entry of card.platforms) {
      const entryKey = makePlatformEntryKey(entry.platform, entry.externalId);
      const assign = state.entryAssigns[entryKey];
      let destGameId = card.id;
      if (assign) {
        destGameId = resolveAssignDestinationId(assign, state);
      } else {
        destGameId = resolveCanonicalGameId(card.id, state);
      }
      if (destGameId !== card.id) {
        pendingMoves.push({ sourceCard: card, entry, destGameId, assign });
      }
    }
  }

  const movedEntryKeysBySource = new Map<string, Set<string>>();
  for (const move of pendingMoves) {
    const entryKey = makePlatformEntryKey(move.entry.platform, move.entry.externalId);
    let set = movedEntryKeysBySource.get(move.sourceCard.id);
    if (!set) {
      set = new Set<string>();
      movedEntryKeysBySource.set(move.sourceCard.id, set);
    }
    set.add(entryKey);

    let destCard = cardsById.get(move.destGameId);
    if (!destCard) {
      const manualMeta = state.manualEntries[entryKey];
      const title =
        move.assign?.detachedTitle ||
        manualMeta?.title ||
        move.entry.title ||
        move.sourceCard.title;
      const coverUrl =
        move.assign?.detachedCoverUrl ||
        manualMeta?.coverUrl ||
        move.entry.coverUrl ||
        move.sourceCard.coverUrl ||
        "";
      const fallbackCoverUrl =
        move.assign?.detachedFallbackCoverUrl ||
        move.entry.fallbackCoverUrl ||
        move.sourceCard.fallbackCoverUrl;
      const releaseYear =
        move.assign?.detachedReleaseYear ??
        manualMeta?.releaseYear ??
        move.sourceCard.releaseYear;
      const genres = move.assign?.detachedGenres
        ? [...move.assign.detachedGenres]
        : manualMeta?.genres
          ? [...manualMeta.genres]
          : [...move.sourceCard.genres];

      destCard = {
        id: move.destGameId,
        normalizedTitle: normalizeGameTitle(title) || move.destGameId,
        title,
        coverUrl,
        ...(fallbackCoverUrl ? { fallbackCoverUrl } : {}),
        ...(manualMeta?.localCoverPath
          ? { localCoverPath: manualMeta.localCoverPath }
          : {}),
        ...(releaseYear !== undefined ? { releaseYear } : {}),
        genres,
        ...(manualMeta?.description
          ? { summary: { description: manualMeta.description } }
          : {}),
        platforms: [{ ...move.entry }],
        playtimeHours: move.entry.playtimeHours,
        playtime2WeeksHours: move.entry.playtime2WeeksHours,
        firstPlayedAt: move.entry.firstPlayedAt,
        lastPlayedAt: move.entry.lastPlayedAt,
        playCount: move.entry.playCount,
        trophySummary: move.entry.trophySummary,
        syncedAt: move.entry.syncedAt,
        status: "untagged",
        rating: 0,
        shortReview: "",
        notePath: "",
      };
      cardsById.set(move.destGameId, destCard);
      baselineById.set(move.destGameId, {
        statusTs: 0,
        ratingTs: 0,
        shortReviewTs: 0,
        notePathTs: 0,
      });
    } else {
      if (!hasPlatformEntry(destCard, move.entry.platform, move.entry.externalId)) {
        destCard.platforms.push({ ...move.entry });
      }
      if (!move.assign || state.mergeAliases[move.sourceCard.id]?.toGameId) {
        if (!destCard.coverUrl) destCard.coverUrl = move.sourceCard.coverUrl;
        if (!destCard.fallbackCoverUrl) {
          destCard.fallbackCoverUrl = move.sourceCard.fallbackCoverUrl;
        }
        if (!destCard.localCoverPath && move.sourceCard.localCoverPath) {
          destCard.localCoverPath = move.sourceCard.localCoverPath;
        }
        if (destCard.releaseYear === undefined) {
          destCard.releaseYear = move.sourceCard.releaseYear;
        }
        if (destCard.genres.length === 0 && move.sourceCard.genres.length > 0) {
          destCard.genres = [...move.sourceCard.genres];
        }
        if (!destCard.summary && move.sourceCard.summary) {
          destCard.summary = { ...move.sourceCard.summary };
        }
      }
    }
  }

  for (const [sourceId, removedKeys] of movedEntryKeysBySource) {
    const sourceCard = cardsById.get(sourceId);
    if (!sourceCard) continue;
    sourceCard.platforms = sourceCard.platforms.filter(
      (p) => !removedKeys.has(makePlatformEntryKey(p.platform, p.externalId))
    );
    if (sourceCard.platforms.length === 0) {
      const mergedDestId = resolveCanonicalGameId(sourceId, state);
      if (mergedDestId !== sourceId) {
        const destCard = cardsById.get(mergedDestId);
        if (destCard) {
          const fallback = fallbackById.get(mergedDestId) ?? {};
          if (fallback.status === undefined && sourceCard.status !== "untagged") {
            fallback.status = sourceCard.status;
          }
          if (fallback.rating === undefined && sourceCard.rating > 0) {
            fallback.rating = sourceCard.rating;
          }
          if (fallback.shortReview === undefined && sourceCard.shortReview) {
            fallback.shortReview = sourceCard.shortReview;
          }
          if (fallback.notePath === undefined && sourceCard.notePath) {
            fallback.notePath = sourceCard.notePath;
          }
          fallbackById.set(mergedDestId, fallback);
        }
      }
      cardsById.delete(sourceId);
    }
  }

  // Step E: Apply merged-card fallback user values, per-field ops, and local cover overrides.
  const fieldsByResolvedCard = new Map<string, Partial<Record<UserEditableField, FieldOp>>>();
  for (const fieldOp of Object.values(state.fields)) {
    const resolvedId = resolveCanonicalGameId(fieldOp.gameId, state);
    let bucket = fieldsByResolvedCard.get(resolvedId);
    if (!bucket) {
      bucket = {};
      fieldsByResolvedCard.set(resolvedId, bucket);
    }
    const existing = bucket[fieldOp.field];
    if (shouldWinOp(fieldOp, existing, false)) {
      bucket[fieldOp.field] = fieldOp;
    }
  }

  const coversByResolvedCard = new Map<string, LocalCoverOp>();
  for (const coverOp of Object.values(state.localCovers)) {
    const resolvedId = resolveCanonicalGameId(coverOp.gameId, state);
    const existing = coversByResolvedCard.get(resolvedId);
    if (shouldWinOp(coverOp, existing, false)) {
      coversByResolvedCard.set(resolvedId, coverOp);
    }
  }

  const allFields: readonly UserEditableField[] = [
    "status",
    "rating",
    "shortReview",
    "notePath",
  ];

  const finalGames: GameRecord[] = [];
  for (const card of cardsById.values()) {
    if (card.platforms.length === 0) continue;

    const fallback = fallbackById.get(card.id);
    if (fallback) {
      if (card.status === "untagged" && fallback.status) {
        card.status = fallback.status;
      }
      if (card.rating === 0 && fallback.rating) {
        card.rating = fallback.rating;
      }
      if (!card.shortReview && fallback.shortReview) {
        card.shortReview = fallback.shortReview;
      }
      if (!card.notePath && fallback.notePath) {
        card.notePath = fallback.notePath;
      }
    }

    const baseTs = baselineById.get(card.id);
    const resolvedFields = fieldsByResolvedCard.get(card.id);
    const constMaxBaseTs = Math.max(
      baseTs?.statusTs ?? 0,
      baseTs?.ratingTs ?? 0,
      baseTs?.shortReviewTs ?? 0,
      baseTs?.notePathTs ?? 0
    );
    let maxAppliedOpTs = 0;

    for (const field of allFields) {
      const op = resolvedFields?.[field];
      if (!op) continue;
      const fieldBaselineTs = getBaselineTsForField(baseTs, field);
      if (op.updatedAt >= fieldBaselineTs) {
        applyFieldOpToCard(card, op);
        if (op.updatedAt > maxAppliedOpTs) {
          maxAppliedOpTs = op.updatedAt;
        }
      }
    }

    const effectiveMaxTs = Math.max(constMaxBaseTs, maxAppliedOpTs);
    if (maxAppliedOpTs > 0 && effectiveMaxTs >= constMaxBaseTs) {
      card.userUpdatedAt = new Date(effectiveMaxTs).toISOString();
    }

    const coverOp = coversByResolvedCard.get(card.id);
    if (coverOp && coverOp.localCoverPath) {
      const syncedMs = parseIsoTimestamp(card.syncedAt);
      if (!card.localCoverPath || coverOp.updatedAt > syncedMs) {
        card.localCoverPath = coverOp.localCoverPath;
      }
    }

    finalGames.push(recomputeAggregates(card));
  }

  return {
    ...baseLibrary,
    games: finalGames,
  };
}

/**
 * Compact this device's shard while obeying all sync safety rules:
 * - Only keep keys originally touched by this device (never copy remote-only ops).
 * - Replace locally touched keys with the merged winner (preserving remote updatedAt verbatim).
 */
export function buildCompactOwnOps(
  ownOps: readonly UserOpRecord[],
  mergedState: UserOpsState,
  _baseLibrary?: LibraryData,
  _remoteState?: UserOpsState
): UserOpRecord[] {
  if (ownOps.length === 0) return [];
  const ownFolded = applyOpsToState(createEmptyUserOpsState(), ownOps, {
    allowEqual: true,
  });

  const compacted: UserOpRecord[] = [];

  for (const key of Object.keys(ownFolded.fields)) {
    const winner = mergedState.fields[key] ?? ownFolded.fields[key];
    if (winner) compacted.push({ ...winner });
  }
  for (const key of Object.keys(ownFolded.manualEntries)) {
    const winner = mergedState.manualEntries[key] ?? ownFolded.manualEntries[key];
    if (winner) {
      compacted.push({
        ...winner,
        ...(winner.genres ? { genres: [...winner.genres] } : {}),
      });
    }
  }
  for (const key of Object.keys(ownFolded.platformHours)) {
    const winner = mergedState.platformHours[key] ?? ownFolded.platformHours[key];
    if (winner) compacted.push({ ...winner });
  }
  for (const key of Object.keys(ownFolded.entryAssigns)) {
    const winner = mergedState.entryAssigns[key] ?? ownFolded.entryAssigns[key];
    if (winner) {
      compacted.push({
        ...winner,
        ...(winner.detachedGenres
          ? { detachedGenres: [...winner.detachedGenres] }
          : {}),
      });
    }
  }
  for (const key of Object.keys(ownFolded.mergeAliases)) {
    const winner = mergedState.mergeAliases[key] ?? ownFolded.mergeAliases[key];
    if (winner) compacted.push({ ...winner });
  }
  for (const key of Object.keys(ownFolded.localCovers)) {
    const winner = mergedState.localCovers[key] ?? ownFolded.localCovers[key];
    if (winner) compacted.push({ ...winner });
  }

  compacted.sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
    return canonicalOpTieKey(a).localeCompare(canonicalOpTieKey(b));
  });

  return compacted;
}
