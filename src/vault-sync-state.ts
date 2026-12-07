export const SYNC_SETTLE_TIMEOUT_MS = 15_000;
export const SYNC_SETTLE_DELAY_MS = 400;

const ACTIVE_FILE_SYNC_EXACT = new Set([
  "Initializing...",
  "Indexing...",
  "Resumed",
]);

const ACTIVE_FILE_SYNC_PREFIXES = [
  "Uploading ",
  "Downloading ",
  "Computing hash ",
  "Comparing ",
  "Merging ",
  "Deleting ",
  "Renaming conflicted file ",
];

export interface SyncInternalInstance {
  id?: string;
  statusIconEl?: HTMLElement | null;
  syncStatus?: string;
  pause?: boolean;
  error?: boolean;
  vaultId?: string | null;
  syncing?: boolean;
  getStatus?(): string;
  on?(name: string, callback: () => void): unknown;
  offref?(ref: unknown): void;
}

export interface SyncPluginHostApp {
  internalPlugins?: {
    getPluginById?(id: string): {
      enabled?: boolean;
      instance?: SyncInternalInstance | null;
    } | null;
  };
}

export interface TimerClock {
  setTimeout: (cb: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

export interface VaultSyncWaiter {
  isBusy(): boolean;
  whenSettled(callback: (timedOut: boolean) => void): void;
  dispose(): void;
}

/**
 * Determine whether Obsidian Sync's raw status string indicates active file transfer or diffing.
 */
export function isActiveFileSyncStatus(rawStatus: string): boolean {
  if (!rawStatus) return false;
  if (ACTIVE_FILE_SYNC_EXACT.has(rawStatus)) return true;
  return ACTIVE_FILE_SYNC_PREFIXES.some((prefix) => rawStatus.startsWith(prefix));
}

/**
 * Determine whether Obsidian Sync is connecting to the remote sync server.
 */
export function isConnectingSyncStatus(rawStatus: string): boolean {
  return rawStatus === "Connecting to server";
}

/**
 * Resolve the enabled Obsidian internal Sync plugin instance if present.
 */
export function getSyncInstance(
  app: SyncPluginHostApp | null | undefined
): SyncInternalInstance | null {
  const plugin = app?.internalPlugins?.getPluginById?.("sync") ?? null;
  if (!plugin || plugin.enabled === false) return null;
  return plugin.instance ?? null;
}

function readGetStatusSafe(instance: SyncInternalInstance): string {
  if (typeof instance.getStatus !== "function") return "";
  try {
    const status = instance.getStatus();
    return typeof status === "string" ? status : "";
  } catch {
    return "";
  }
}

function isTerminalIdleStatus(status: string): boolean {
  return (
    status === "Fully synced" ||
    status === "Paused" ||
    status === "Error" ||
    status === "paused" ||
    status === "error" ||
    status === "disconnected"
  );
}

function isBusyStatusString(status: string): boolean {
  return (
    status === "syncing" ||
    status === "uninitialized" ||
    status === "Uninitialized" ||
    isConnectingSyncStatus(status) ||
    isActiveFileSyncStatus(status)
  );
}

/**
 * Return true while Obsidian Sync is actively connecting, indexing, uploading, downloading, or merging.
 */
export function isVaultSyncBusy(
  app: SyncPluginHostApp | null | undefined
): boolean {
  const instance = getSyncInstance(app);
  if (!instance || instance.pause === true || instance.error === true) {
    return false;
  }
  if (instance.vaultId === null) {
    return false;
  }

  const fromGetStatus = readGetStatusSafe(instance);
  const fromSyncStatus =
    typeof instance.syncStatus === "string" ? instance.syncStatus : "";

  if (
    isTerminalIdleStatus(fromGetStatus) ||
    isTerminalIdleStatus(fromSyncStatus)
  ) {
    return false;
  }

  if (instance.syncing === true) {
    return true;
  }

  return isBusyStatusString(fromGetStatus) || isBusyStatusString(fromSyncStatus);
}

/**
 * Defer work until Obsidian Sync enters a settled state (debounced) or reaches timeoutMs.
 */
export function createVaultSyncWaiter(
  app: SyncPluginHostApp | null | undefined,
  options?: {
    timeoutMs?: number;
    settleDelayMs?: number;
    now?: () => number;
    clock?: TimerClock | null;
  }
): VaultSyncWaiter {
  const timeoutMs = options?.timeoutMs ?? SYNC_SETTLE_TIMEOUT_MS;
  const settleDelayMs = options?.settleDelayMs ?? SYNC_SETTLE_DELAY_MS;
  const now = options?.now ?? (() => Date.now());
  const clock: TimerClock | null =
    options?.clock !== undefined
      ? options.clock
      : typeof window !== "undefined"
        ? window
        : null;

  const pending = new Set<(timedOut: boolean) => void>();
  let deferTimer: number | null = null;
  let settleTimer: number | null = null;
  let deferSince: number | null = null;
  let syncStatusRef: { instance: SyncInternalInstance; eventRef: unknown } | null =
    null;
  let disposed = false;

  const clearDeferTimer = () => {
    if (deferTimer !== null) {
      clock?.clearTimeout(deferTimer);
      deferTimer = null;
    }
  };

  const clearSettleTimer = () => {
    if (settleTimer !== null) {
      clock?.clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const resetWaitTimers = () => {
    clearDeferTimer();
    clearSettleTimer();
    deferSince = null;
  };

  const flush = (timedOut: boolean) => {
    if (disposed || pending.size === 0) return;
    resetWaitTimers();
    const callbacks = Array.from(pending);
    pending.clear();
    for (const callback of callbacks) {
      try {
        callback(timedOut);
      } catch (error) {
        console.error("[Gameeer] Deferred sync callback failed", error);
      }
    }
  };

  const scheduleSettleFlush = () => {
    if (disposed || pending.size === 0) return;
    if (settleDelayMs <= 0 || !clock) {
      flush(false);
      return;
    }
    if (settleTimer !== null) return;
    settleTimer = clock.setTimeout(() => {
      settleTimer = null;
      if (disposed || pending.size === 0) return;
      if (!isVaultSyncBusy(app)) {
        flush(false);
      }
    }, settleDelayMs);
  };

  const ensureSyncStatusListener = () => {
    const syncInstance = getSyncInstance(app);
    if (!syncInstance || typeof syncInstance.on !== "function") return;
    if (syncStatusRef?.instance === syncInstance) return;
    if (syncStatusRef) {
      syncStatusRef.instance.offref?.(syncStatusRef.eventRef);
      syncStatusRef = null;
    }
    const eventRef = syncInstance.on("status-change", () => {
      if (disposed || pending.size === 0) return;
      if (isVaultSyncBusy(app)) {
        clearSettleTimer();
      } else {
        scheduleSettleFlush();
      }
    });
    if (eventRef !== undefined) {
      syncStatusRef = { instance: syncInstance, eventRef };
    }
  };

  const whenSettled = (callback: (timedOut: boolean) => void) => {
    if (disposed || typeof callback !== "function") return;
    ensureSyncStatusListener();

    if (!isVaultSyncBusy(app)) {
      resetWaitTimers();
      callback(false);
      return;
    }

    if (deferSince === null) {
      deferSince = now();
    }
    const elapsed = Math.max(0, now() - deferSince);
    if (elapsed >= timeoutMs) {
      resetWaitTimers();
      callback(true);
      return;
    }

    pending.add(callback);
    if (deferTimer === null && clock) {
      const remaining = Math.max(1, timeoutMs - elapsed);
      deferTimer = clock.setTimeout(() => {
        flush(true);
      }, remaining);
    }
  };

  const dispose = () => {
    disposed = true;
    resetWaitTimers();
    pending.clear();
    if (syncStatusRef) {
      syncStatusRef.instance.offref?.(syncStatusRef.eventRef);
      syncStatusRef = null;
    }
  };

  return {
    isBusy: () => isVaultSyncBusy(app),
    whenSettled,
    dispose,
  };
}
