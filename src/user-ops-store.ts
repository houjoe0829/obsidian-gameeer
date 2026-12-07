import { App, Platform, normalizePath } from "obsidian";
import type { LibraryData } from "./types";
import {
  UserOpRecord,
  UserOpsState,
  applyOpsToState,
  buildCompactOwnOps,
  canonicalOpTieKey,
  cloneUserOpsState,
  countJsonlLines,
  createEmptyUserOpsState,
  mergeUserOpsShards,
  parseUserOpsJsonl,
  serializeUserOpsJsonl,
} from "./user-ops-model";

export const USER_OPS_SUBDIR = "user-ops";
export const DEVICE_ID_STORAGE_KEY = "gameeer-sync-device-id-v1";
export const COMPACT_LINE_THRESHOLD = 200;

interface VaultLocalStorageHost {
  loadLocalStorage?(key: string): unknown;
  saveLocalStorage?(key: string, data: unknown): void;
}

export function sanitizeDeviceId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned.length >= 4 ? cleaned : "";
}

function generateDeviceId(): string {
  const platformTag = Platform.isDesktop ? "desktop" : "mobile";
  const cryptoObj = typeof window !== "undefined" ? window.crypto : undefined;
  const randomPart =
    cryptoObj && typeof cryptoObj.randomUUID === "function"
      ? cryptoObj.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return sanitizeDeviceId(`dev-${platformTag}-${randomPart}`) || `dev-${platformTag}-local`;
}

/**
 * Resolve a persistent non-synced device identifier stored in local vault storage / localStorage.
 */
export function resolveSyncDeviceId(app: App): string {
  const host = app as unknown as VaultLocalStorageHost;

  let existing = "";
  if (typeof host.loadLocalStorage === "function") {
    try {
      existing = sanitizeDeviceId(host.loadLocalStorage(DEVICE_ID_STORAGE_KEY));
    } catch {
      existing = "";
    }
  }
  if (!existing && typeof window !== "undefined") {
    try {
      existing = sanitizeDeviceId(window.localStorage.getItem(DEVICE_ID_STORAGE_KEY));
    } catch {
      existing = "";
    }
  }

  const deviceId = existing || generateDeviceId();

  if (typeof host.saveLocalStorage === "function") {
    try {
      host.saveLocalStorage(DEVICE_ID_STORAGE_KEY, deviceId);
    } catch {
      // Ignore host storage write error and rely on window.localStorage fallback below.
    }
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
    } catch {
      // Ignore localStorage quota/availability errors.
    }
  }

  return deviceId;
}

export interface ReadAllShardsResult {
  state: UserOpsState;
  ownOps: UserOpRecord[];
  remoteState: UserOpsState;
}

/**
 * Manages per-device append-only user-ops JSONL shards inside `<dataFolder>/user-ops/`.
 */
export class UserOpsStore {
  readonly deviceId: string;
  private watermark: UserOpsState = createEmptyUserOpsState();
  private writeQueue: Promise<void> = Promise.resolve();
  private ownLineCount = 0;

  constructor(private app: App, private getDataFolder: () => string) {
    this.deviceId = resolveSyncDeviceId(app);
  }

  private get baseDataFolder(): string {
    return this.getDataFolder().trim() || "Gameeer/Data";
  }

  get shardDir(): string {
    return normalizePath(`${this.baseDataFolder}/${USER_OPS_SUBDIR}`);
  }

  get ownShardPath(): string {
    return normalizePath(`${this.shardDir}/${this.deviceId}.jsonl`);
  }

  isShardPath(path: string): boolean {
    const normalized = normalizePath(path);
    const prefix = `${this.shardDir}/`;
    return (
      normalized.startsWith(prefix) &&
      normalized.endsWith(".jsonl") &&
      !normalized.slice(prefix.length).includes("/")
    );
  }

  isOwnShardPath(path: string): boolean {
    return normalizePath(path) === this.ownShardPath;
  }

  isRemoteShardPath(path: string): boolean {
    return this.isShardPath(path) && !this.isOwnShardPath(path);
  }

  resetForDataFolderChange(): void {
    this.watermark = createEmptyUserOpsState();
    this.ownLineCount = 0;
  }

  getWatermark(): UserOpsState {
    return cloneUserOpsState(this.watermark);
  }

  private async ensureFolder(folderPath: string): Promise<void> {
    const normalized = normalizePath(folderPath);
    const parts = normalized.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.app.vault.adapter.exists(current))) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
  }

  private async readShardsFromDisk(): Promise<{
    ownOps: UserOpRecord[];
    remoteShards: UserOpRecord[][];
    ownRawLines: number;
  }> {
    let files: string[] = [];
    try {
      const listed = await this.app.vault.adapter.list(this.shardDir);
      files = listed.files
        .filter((f) => this.isShardPath(f))
        .sort((a, b) => a.localeCompare(b));
    } catch {
      files = [];
    }

    let ownOps: UserOpRecord[] = [];
    let ownRawLines = 0;
    const remoteShards: UserOpRecord[][] = [];

    for (const filePath of files) {
      try {
        const raw = await this.app.vault.adapter.read(filePath);
        const parsed = parseUserOpsJsonl(raw);
        if (this.isOwnShardPath(filePath)) {
          ownOps = parsed;
          ownRawLines = countJsonlLines(raw);
        } else {
          remoteShards.push(parsed);
        }
      } catch {
        // Skip transiently unavailable shard files without blocking the merge.
      }
    }

    return { ownOps, remoteShards, ownRawLines };
  }

  async readAllAndMerge(): Promise<ReadAllShardsResult> {
    const { ownOps, remoteShards, ownRawLines } = await this.readShardsFromDisk();
    this.ownLineCount = ownRawLines;

    const remoteState = mergeUserOpsShards(remoteShards, null);
    const merged = mergeUserOpsShards([...remoteShards, ownOps], this.watermark);
    this.watermark = merged;

    return {
      state: cloneUserOpsState(merged),
      ownOps,
      remoteState,
    };
  }

  private async verifyTailMatches(
    expectedTail: readonly UserOpRecord[]
  ): Promise<boolean> {
    if (expectedTail.length === 0) return true;
    try {
      const raw = await this.app.vault.adapter.read(this.ownShardPath);
      const parsed = parseUserOpsJsonl(raw);
      if (parsed.length < expectedTail.length) return false;
      const start = parsed.length - expectedTail.length;
      for (let i = 0; i < expectedTail.length; i += 1) {
        if (
          canonicalOpTieKey(parsed[start + i]) !==
          canonicalOpTieKey(expectedTail[i])
        ) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private async writeFullWithVerify(
    records: readonly UserOpRecord[],
    verifyTail: readonly UserOpRecord[]
  ): Promise<void> {
    const text = serializeUserOpsJsonl(records);
    await this.app.vault.adapter.write(this.ownShardPath, text);
    const ok = await this.verifyTailMatches(verifyTail);
    if (!ok) {
      throw new Error("User ops shard write verification failed");
    }
  }

  private async appendBatchSerial(
    ops: readonly UserOpRecord[],
    getBaseLibrary: () => LibraryData
  ): Promise<void> {
    await this.ensureFolder(this.shardDir);
    const payload = serializeUserOpsJsonl(ops);
    const exists = await this.app.vault.adapter.exists(this.ownShardPath);

    let appendedCleanly = false;
    if (!exists) {
      await this.app.vault.adapter.write(this.ownShardPath, payload);
      appendedCleanly = await this.verifyTailMatches(ops);
    } else if (typeof this.app.vault.adapter.append === "function") {
      try {
        await this.app.vault.adapter.append(this.ownShardPath, payload);
        appendedCleanly = await this.verifyTailMatches(ops);
      } catch {
        appendedCleanly = false;
      }
    }

    if (!appendedCleanly) {
      let existingRaw = "";
      try {
        if (await this.app.vault.adapter.exists(this.ownShardPath)) {
          existingRaw = await this.app.vault.adapter.read(this.ownShardPath);
        }
      } catch {
        existingRaw = "";
      }
      const existingOps = parseUserOpsJsonl(existingRaw);
      const combined = [...existingOps, ...ops];
      await this.writeFullWithVerify(combined, ops);
    }

    this.ownLineCount += ops.length;

    if (this.ownLineCount >= COMPACT_LINE_THRESHOLD) {
      await this.compactOwnShardSerial(getBaseLibrary);
    }
  }

  private async compactOwnShardSerial(
    getBaseLibrary: () => LibraryData
  ): Promise<void> {
    const { ownOps, remoteShards } = await this.readShardsFromDisk();
    if (ownOps.length === 0) {
      this.ownLineCount = 0;
      return;
    }
    const remoteState = mergeUserOpsShards(remoteShards, null);
    const mergedState = mergeUserOpsShards([...remoteShards, ownOps], this.watermark);
    this.watermark = mergedState;

    const compacted = buildCompactOwnOps(
      ownOps,
      mergedState,
      getBaseLibrary(),
      remoteState
    );
    await this.writeFullWithVerify(compacted, compacted);
    this.ownLineCount = compacted.length;
  }

  /**
   * Immediately apply ops to the in-memory watermark, then persist serially with readback verification.
   */
  enqueueAppend(
    ops: readonly UserOpRecord[],
    getBaseLibrary: () => LibraryData
  ): Promise<UserOpsState> {
    if (ops.length === 0) {
      return Promise.resolve(this.getWatermark());
    }

    this.watermark = applyOpsToState(this.watermark, ops, { allowEqual: true });
    const batchCopy = ops.map((op) => ({ ...op }));

    const task = this.writeQueue.then(async () => {
      await this.appendBatchSerial(batchCopy, getBaseLibrary);
      return this.getWatermark();
    });
    this.writeQueue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }
}
