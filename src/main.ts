import {
  EventRef,
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  normalizePath,
} from "obsidian";
import { downloadCoverForGame, downloadMissingCovers } from "./cover-cache";
import { normalizeLanguage, setLanguage, t } from "./i18n";
import { syncNintendoLibrary } from "./nintendo-sync";
import { PsnAuthExpiredError, syncPsnLibrary } from "./psn-sync";
import { GameeerSettingTab } from "./settings";
import { syncSteamLibrary } from "./steam-sync";
import { SyncModal } from "./sync-modal";
import { XboxAuthExpiredError, syncXboxLibrary } from "./xbox-sync";
import {
  GameeerStorage,
  IncomingPlatformGame,
  ManualGameInput,
  appendActivityDeltas,
  createEmptyActivityLog,
  createEmptyLibrary,
  loadDesktopCredentials,
  mergePlatformGames,
} from "./storage";
import { type RegisterCliHandlerFn, registerGameeerCli } from "./cli";

function getOptionalCliRegistrar(plugin: Plugin): RegisterCliHandlerFn | undefined {
  const candidate = plugin as unknown as { registerCliHandler?: RegisterCliHandlerFn };
  const fn = candidate.registerCliHandler;
  if (typeof fn !== "function") return undefined;
  return (command, description, flags, handler) => {
    fn.call(plugin, command, description, flags, handler);
  };
}
import {
  ActivityLogData,
  DEFAULT_SETTINGS,
  DesktopCredentials,
  GamePlatform,
  GameRecord,
  GameeerSettings,
  LibraryData,
} from "./types";
import {
  EntryAssignOp,
  FieldOp,
  LocalCoverOp,
  ManualEntryOp,
  OpKeyRef,
  PlatformHoursOp,
  UserOpRecord,
  getNextMonotonicTimestamp,
  makeFieldOpKey,
  makePlatformEntryKey,
  materializeLibrary,
  normalizeGameTitle,
  parseIsoTimestamp,
  resolveCanonicalGameId,
  roundHours,
} from "./user-ops-model";
import { UserOpsStore } from "./user-ops-store";
import {
  SyncPluginHostApp,
  VaultSyncWaiter,
  createVaultSyncWaiter,
  isVaultSyncBusy,
} from "./vault-sync-state";
import { GameeerView, VIEW_TYPE_GAMEEER } from "./view";

interface RawVaultEvents {
  on(name: "raw", callback: (path: string) => void): EventRef;
}

export type PlatformSyncRunState =
  | "idle"
  | "queued"
  | "syncing"
  | "done"
  | "error"
  | "skipped";

export interface PlatformSyncStatus {
  state: PlatformSyncRunState;
  message: string;
  fetchedCount?: number;
  updatedAt?: string;
}

export interface SyncRuntimeState {
  isSyncing: boolean;
  stage: "idle" | "platforms" | "covers";
  progressText: string;
  activePlatforms: GamePlatform[];
  completedCount: number;
  totalCount: number;
  platforms: Record<GamePlatform, PlatformSyncStatus>;
  lastRunAdded?: number;
  lastRunUpdated?: number;
  lastRunFinishedAt?: string;
}

function createInitialPlatformStatuses(): Record<GamePlatform, PlatformSyncStatus> {
  return {
    steam: { state: "idle", message: "" },
    psn: { state: "idle", message: "" },
    switch: { state: "idle", message: "" },
    xbox: { state: "idle", message: "" },
  };
}

export default class GameeerPlugin extends Plugin {
  settings: GameeerSettings = { ...DEFAULT_SETTINGS };
  baseLibrary: LibraryData = createEmptyLibrary();
  library: LibraryData = createEmptyLibrary();
  activityLog: ActivityLogData = createEmptyActivityLog();
  storage!: GameeerStorage;
  userOpsStore!: UserOpsStore;

  isSyncing = false;
  isDownloadingCovers = false;
  syncProgressText = "";
  syncState: SyncRuntimeState = {
    isSyncing: false,
    stage: "idle",
    progressText: "",
    activePlatforms: [],
    completedCount: 0,
    totalCount: 0,
    platforms: createInitialPlatformStatuses(),
  };
  private settingTab: GameeerSettingTab | null = null;
  private syncListeners = new Set<() => void>();
  private syncWaiter: VaultSyncWaiter | null = null;
  private startupSyncTimer: number | null = null;
  private remoteReloadTimer: number | null = null;
  private remoteReloadIncludeBase = false;
  private dataFolderReloadTimer: number | null = null;
  private isWritingBaseLibrary = false;
  private lastBaseWriteAt = 0;
  private libraryLoaded = false;
  private isUnloaded = false;

  async onload(): Promise<void> {
    this.isUnloaded = false;
    await this.loadSettings();
    this.storage = new GameeerStorage(this.app, () => this.settings);
    this.userOpsStore = new UserOpsStore(
      this.app,
      () => this.settings.dataFolder
    );
    this.syncWaiter = createVaultSyncWaiter(
      this.app as unknown as SyncPluginHostApp
    );

    this.registerView(VIEW_TYPE_GAMEEER, (leaf) => new GameeerView(leaf, this));

    this.addRibbonIcon("gamepad-2", "Gameeer", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-library",
      name: t("command.openLibrary"),
      callback: () => {
        void this.activateView();
      },
    });

    if (Platform.isDesktop) {
      this.addCommand({
        id: "sync-platforms",
        name: t("command.syncPlatforms"),
        callback: () => {
          this.openSyncModal({ autoStartIfReady: true });
        },
      });
    }

    this.settingTab = new GameeerSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);

    // Reload view automatically when remote user-ops shards or desktop base files update via Obsidian Sync
    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        this.handleVaultPathChange(file.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) => {
        this.handleVaultPathChange(file.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        this.handleVaultPathChange(file.path);
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        this.handleVaultPathChange(oldPath);
        this.handleVaultPathChange(file.path);
      })
    );
    this.registerEvent(
      (this.app.vault as unknown as RawVaultEvents).on(
        "raw",
        (path: string) => {
          this.handleVaultPathChange(path);
        }
      )
    );

    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") {
        this.scheduleRemoteReload({ includeBase: true });
      }
    });

    this.app.workspace.onLayoutReady(() => {
      void this.reloadLibraryFromDisk().then(() => {
        if (this.isUnloaded) return;
        this.refreshViews();
        if (isVaultSyncBusy(this.app as unknown as SyncPluginHostApp)) {
          this.syncWaiter?.whenSettled(() => {
            if (this.isUnloaded) return;
            void this.reloadLibraryFromDisk().then(() => {
              if (!this.isUnloaded) {
                this.refreshViews();
              }
            });
          });
        }
        this.scheduleDesktopAutoSync();
      });
    });

    registerGameeerCli({
      isDesktop: () => Platform.isDesktop,
      isSyncing: () => this.isSyncing,
      ensureReady: async () => {
        if (!this.libraryLoaded) {
          await this.reloadLibraryFromDisk();
        }
      },
      getLibrary: () => this.library,
      getSyncStateSummary: () => ({
        lastRunAdded: this.syncState.lastRunAdded ?? 0,
        lastRunUpdated: this.syncState.lastRunUpdated ?? 0,
        lastRunFinishedAt: this.syncState.lastRunFinishedAt ?? null,
        platforms: this.syncState.platforms,
      }),
      syncNow: async (platform) => {
        await this.syncNow({ manual: false, platform });
      },
      registerCliHandler: getOptionalCliRegistrar(this),
    });
  }

  onunload(): void {
    this.isUnloaded = true;
    if (this.startupSyncTimer !== null) {
      window.clearTimeout(this.startupSyncTimer);
      this.startupSyncTimer = null;
    }
    if (this.remoteReloadTimer !== null) {
      window.clearTimeout(this.remoteReloadTimer);
      this.remoteReloadTimer = null;
    }
    if (this.dataFolderReloadTimer !== null) {
      window.clearTimeout(this.dataFolderReloadTimer);
      this.dataFolderReloadTimer = null;
    }
    this.syncWaiter?.dispose();
    this.syncWaiter = null;
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<GameeerSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved ?? {});
    this.settings.language = normalizeLanguage(this.settings.language);
    setLanguage(this.settings.language);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  handleDataFolderChanged(): void {
    if (this.dataFolderReloadTimer !== null) {
      window.clearTimeout(this.dataFolderReloadTimer);
    }
    this.dataFolderReloadTimer = window.setTimeout(() => {
      this.dataFolderReloadTimer = null;
      if (this.isUnloaded) return;
      this.userOpsStore.resetForDataFolderChange();
      void this.reloadLibraryFromDisk().then(() => {
        if (!this.isUnloaded) {
          this.refreshViews();
        }
      });
    }, 400);
  }

  resolveCanonicalGameId(gameId: string): string {
    return resolveCanonicalGameId(gameId, this.userOpsStore.getWatermark());
  }

  private rematerializeFromWatermark(): void {
    this.library = materializeLibrary(
      this.baseLibrary,
      this.userOpsStore.getWatermark()
    );
  }

  private handleVaultPathChange(path: string): void {
    if (!path) return;
    const norm = normalizePath(path);
    if (this.userOpsStore.isOwnShardPath(norm)) {
      return;
    }
    if (this.userOpsStore.isRemoteShardPath(norm)) {
      this.scheduleRemoteReload({ includeBase: false });
      return;
    }
    if (
      norm === this.storage.libraryPath ||
      norm === this.storage.activityLogPath
    ) {
      if (
        Platform.isDesktop &&
        (this.isWritingBaseLibrary || Date.now() - this.lastBaseWriteAt < 1200)
      ) {
        return;
      }
      this.scheduleRemoteReload({ includeBase: true });
    }
  }

  private scheduleRemoteReload(options: { includeBase: boolean }): void {
    this.remoteReloadIncludeBase =
      this.remoteReloadIncludeBase || options.includeBase;
    if (this.remoteReloadTimer !== null) {
      window.clearTimeout(this.remoteReloadTimer);
    }
    this.remoteReloadTimer = window.setTimeout(() => {
      this.remoteReloadTimer = null;
      if (this.isUnloaded) return;
      const includeBase = this.remoteReloadIncludeBase;
      this.remoteReloadIncludeBase = false;
      const runReload = () => {
        if (this.isUnloaded) return;
        void this.reloadLibraryFromDisk({ includeBase }).then(() => {
          if (!this.isUnloaded) {
            this.refreshViews();
          }
        });
      };
      if (
        this.syncWaiter &&
        isVaultSyncBusy(this.app as unknown as SyncPluginHostApp)
      ) {
        this.syncWaiter.whenSettled(() => runReload());
      } else {
        runReload();
      }
    }, 300);
  }

  async reloadLibraryFromDisk(options?: {
    includeBase?: boolean;
  }): Promise<void> {
    const includeBase = options?.includeBase !== false;
    if (includeBase) {
      const [lib, log, opsRes] = await Promise.all([
        this.storage.loadLibrary(),
        this.storage.loadActivityLog(),
        this.userOpsStore.readAllAndMerge(),
      ]);
      this.baseLibrary = lib;
      this.activityLog = log;
      this.library = materializeLibrary(this.baseLibrary, opsRes.state);
      this.libraryLoaded = true;
      return;
    }
    const opsRes = await this.userOpsStore.readAllAndMerge();
    this.library = materializeLibrary(this.baseLibrary, opsRes.state);
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_GAMEEER);
    if (existing.length > 0) {
      await workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = workspace.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE_GAMEEER, active: true });
    await workspace.revealLeaf(leaf);
  }

  refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GAMEEER)) {
      const view = leaf.view;
      if (view instanceof GameeerView) {
        view.refresh();
      }
    }
  }

  private updateViewSyncIndicators(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_GAMEEER)) {
      const view = leaf.view;
      if (view instanceof GameeerView) {
        view.updateSyncIndicator();
      }
    }
  }

  onSyncStateChange(listener: () => void): () => void {
    this.syncListeners.add(listener);
    return () => {
      this.syncListeners.delete(listener);
    };
  }

  private emitSyncState(): void {
    this.updateViewSyncIndicators();
    for (const listener of this.syncListeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors so sync loop never breaks
      }
    }
  }

  hasReadySyncPlatforms(creds: DesktopCredentials = loadDesktopCredentials()): boolean {
    const hasSteam = Boolean(creds.steamId.trim() && creds.steamApiKey.trim());
    const hasPsn =
      !creds.psnNeedsReauth &&
      Boolean(creds.psnNpsso.trim() || creds.psnTokens?.refreshToken);
    const hasSwitch = Boolean(creds.nintendoTokens?.sessionToken);
    const hasXbox = !creds.xboxNeedsReauth && Boolean(creds.xboxTokens?.refreshToken);
    return hasSteam || hasPsn || hasSwitch || hasXbox;
  }

  openSettings(platform?: GamePlatform): void {
    if (platform && this.settingTab) {
      this.settingTab.setActivePlatformTab(platform);
    }
    const settingApi = (
      this.app as unknown as {
        setting?: { open(): void; openTabById(id: string): void };
      }
    ).setting;
    settingApi?.open();
    settingApi?.openTabById(this.manifest.id);
  }

  openSyncModal(options?: { autoStartIfReady?: boolean }): void {
    if (!Platform.isDesktop) {
      new Notice(t("sync.desktopOnly"));
      return;
    }
    if (options?.autoStartIfReady && !this.isSyncing && this.hasReadySyncPlatforms()) {
      void this.syncNow({ manual: true });
    }
    new SyncModal(this.app, this).open();
  }

  async updateUserGameFields(
    gameId: string,
    patch: Partial<Pick<GameRecord, "status" | "rating" | "shortReview" | "notePath">>
  ): Promise<void> {
    const canonicalId = this.resolveCanonicalGameId(gameId);
    const card = this.library.games.find((g) => g.id === canonicalId);
    if (!card) return;

    const keyRefs: OpKeyRef[] = [];
    if (patch.status !== undefined) {
      keyRefs.push({
        bucket: "fields",
        key: makeFieldOpKey(canonicalId, "status"),
      });
    }
    if (patch.rating !== undefined) {
      keyRefs.push({
        bucket: "fields",
        key: makeFieldOpKey(canonicalId, "rating"),
      });
    }
    if (patch.shortReview !== undefined) {
      keyRefs.push({
        bucket: "fields",
        key: makeFieldOpKey(canonicalId, "shortReview"),
      });
    }
    if (patch.notePath !== undefined) {
      keyRefs.push({
        bucket: "fields",
        key: makeFieldOpKey(canonicalId, "notePath"),
      });
    }
    if (keyRefs.length === 0) return;

    const ts = getNextMonotonicTimestamp(
      this.userOpsStore.getWatermark(),
      keyRefs,
      Date.now(),
      parseIsoTimestamp(card.userUpdatedAt)
    );

    const ops: FieldOp[] = [];
    if (patch.status !== undefined) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonicalId,
        field: "status",
        value: patch.status,
        updatedAt: ts,
      });
    }
    if (patch.rating !== undefined) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonicalId,
        field: "rating",
        value: patch.rating,
        updatedAt: ts,
      });
    }
    if (patch.shortReview !== undefined) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonicalId,
        field: "shortReview",
        value: patch.shortReview,
        updatedAt: ts,
      });
    }
    if (patch.notePath !== undefined) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonicalId,
        field: "notePath",
        value: patch.notePath,
        updatedAt: ts,
      });
    }

    const nextState = await this.userOpsStore.enqueueAppend(
      ops,
      () => this.baseLibrary
    );
    this.library = materializeLibrary(this.baseLibrary, nextState);
  }

  async mergeGames(primaryId: string, secondaryId: string): Promise<GameRecord | null> {
    const canonPrimary = this.resolveCanonicalGameId(primaryId);
    const canonSecondary = this.resolveCanonicalGameId(secondaryId);
    if (canonPrimary === canonSecondary) return null;

    const primary = this.library.games.find((g) => g.id === canonPrimary);
    const secondary = this.library.games.find((g) => g.id === canonSecondary);
    if (!primary || !secondary) return null;

    const watermark = this.userOpsStore.getWatermark();
    const keyRefs: OpKeyRef[] = [
      { bucket: "mergeAliases", key: canonSecondary },
      { bucket: "fields", key: makeFieldOpKey(canonPrimary, "status") },
      { bucket: "fields", key: makeFieldOpKey(canonPrimary, "rating") },
      { bucket: "fields", key: makeFieldOpKey(canonPrimary, "shortReview") },
      { bucket: "fields", key: makeFieldOpKey(canonPrimary, "notePath") },
    ];
    for (const entry of secondary.platforms) {
      keyRefs.push({
        bucket: "entryAssigns",
        key: makePlatformEntryKey(entry.platform, entry.externalId),
      });
    }

    const floorMs = Math.max(
      parseIsoTimestamp(primary.userUpdatedAt),
      parseIsoTimestamp(secondary.userUpdatedAt)
    );
    const ts = getNextMonotonicTimestamp(watermark, keyRefs, Date.now(), floorMs);

    const ops: UserOpRecord[] = [];
    for (const entry of secondary.platforms) {
      ops.push({
        v: 1,
        op: "entryAssign",
        entryKey: makePlatformEntryKey(entry.platform, entry.externalId),
        targetGameId: canonPrimary,
        updatedAt: ts,
      });
    }
    ops.push({
      v: 1,
      op: "mergeAlias",
      fromGameId: canonSecondary,
      toGameId: canonPrimary,
      updatedAt: ts,
    });

    const nextStatus =
      primary.status !== "untagged" ? primary.status : secondary.status;
    if (
      nextStatus !== primary.status ||
      (nextStatus !== "untagged" &&
        (secondary.status !== "untagged" ||
          Boolean(watermark.fields[makeFieldOpKey(canonSecondary, "status")])))
    ) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonPrimary,
        field: "status",
        value: nextStatus,
        updatedAt: ts,
      });
    }

    const nextRating = primary.rating > 0 ? primary.rating : secondary.rating;
    if (
      nextRating !== primary.rating ||
      (nextRating > 0 &&
        (secondary.rating > 0 ||
          Boolean(watermark.fields[makeFieldOpKey(canonSecondary, "rating")])))
    ) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonPrimary,
        field: "rating",
        value: nextRating,
        updatedAt: ts,
      });
    }

    const nextShortReview =
      primary.shortReview &&
      secondary.shortReview &&
      primary.shortReview !== secondary.shortReview
        ? `${primary.shortReview}\n${secondary.shortReview}`
        : primary.shortReview || secondary.shortReview || "";
    if (
      nextShortReview !== primary.shortReview ||
      (nextShortReview !== "" &&
        (secondary.shortReview !== "" ||
          Boolean(
            watermark.fields[makeFieldOpKey(canonSecondary, "shortReview")]
          )))
    ) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonPrimary,
        field: "shortReview",
        value: nextShortReview,
        updatedAt: ts,
      });
    }

    const nextNotePath = primary.notePath || secondary.notePath || "";
    if (
      nextNotePath !== primary.notePath ||
      (nextNotePath !== "" &&
        (secondary.notePath !== "" ||
          Boolean(watermark.fields[makeFieldOpKey(canonSecondary, "notePath")])))
    ) {
      ops.push({
        v: 1,
        op: "field",
        gameId: canonPrimary,
        field: "notePath",
        value: nextNotePath,
        updatedAt: ts,
      });
    }

    const nextState = await this.userOpsStore.enqueueAppend(
      ops,
      () => this.baseLibrary
    );
    this.library = materializeLibrary(this.baseLibrary, nextState);
    this.refreshViews();
    return this.library.games.find((g) => g.id === canonPrimary) ?? null;
  }

  async splitGamePlatform(
    gameId: string,
    platform: GamePlatform,
    externalId: string
  ): Promise<boolean> {
    const canonicalId = this.resolveCanonicalGameId(gameId);
    const target = this.library.games.find((g) => g.id === canonicalId);
    if (!target || target.platforms.length <= 1) return false;

    const entry = target.platforms.find(
      (p) => p.platform === platform && p.externalId === externalId
    );
    if (!entry) return false;

    let newGameId = `${entry.platform}-${entry.externalId}`;
    if (this.library.games.some((g) => g.id === newGameId)) {
      newGameId = `${newGameId}-${Date.now()}`;
    }

    const entryKey = makePlatformEntryKey(entry.platform, entry.externalId);
    const watermark = this.userOpsStore.getWatermark();
    const ts = getNextMonotonicTimestamp(
      watermark,
      [
        { bucket: "entryAssigns", key: entryKey },
        { bucket: "mergeAliases", key: newGameId },
      ],
      Date.now(),
      parseIsoTimestamp(target.userUpdatedAt)
    );

    const coverUrl = entry.coverUrl || target.coverUrl || undefined;
    const fallbackCoverUrl =
      entry.fallbackCoverUrl || target.fallbackCoverUrl || undefined;

    const assignOp: EntryAssignOp = {
      v: 1,
      op: "entryAssign",
      entryKey,
      targetGameId: newGameId,
      updatedAt: ts,
      detachedTitle: entry.title,
      ...(coverUrl ? { detachedCoverUrl: coverUrl } : {}),
      ...(fallbackCoverUrl ? { detachedFallbackCoverUrl: fallbackCoverUrl } : {}),
      ...(target.releaseYear !== undefined
        ? { detachedReleaseYear: target.releaseYear }
        : {}),
      ...(target.genres.length > 0
        ? { detachedGenres: [...target.genres] }
        : {}),
    };

    const ops: UserOpRecord[] = [assignOp];
    if (watermark.mergeAliases[newGameId]?.toGameId) {
      ops.push({
        v: 1,
        op: "mergeAlias",
        fromGameId: newGameId,
        toGameId: null,
        updatedAt: ts,
      });
    }

    const nextState = await this.userOpsStore.enqueueAppend(
      ops,
      () => this.baseLibrary
    );
    this.library = materializeLibrary(this.baseLibrary, nextState);
    this.refreshViews();
    return true;
  }

  async addManualGameEntry(
    input: ManualGameInput
  ): Promise<{ record: GameRecord; mergedIntoExisting: boolean }> {
    const title = input.title.trim();
    const hours = roundHours(input.playtimeHours);
    const externalId =
      input.externalId?.trim() ||
      `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const entryKey = makePlatformEntryKey(input.platform, externalId);
    const normalized = normalizeGameTitle(title);

    let existingMatch = this.library.games.find((g) =>
      g.platforms.some(
        (p) => p.platform === input.platform && p.externalId === externalId
      )
    );
    if (!existingMatch && normalized) {
      existingMatch = this.library.games.find(
        (g) => g.normalizedTitle === normalized
      );
    }

    const mergedIntoExisting = Boolean(existingMatch);
    const targetGameId = existingMatch
      ? existingMatch.id
      : `${input.platform}-${externalId}`;
    const coverUrl = input.coverUrl?.trim() || undefined;
    const description = input.description?.trim() || undefined;

    let savedLocalCoverPath: string | undefined;
    if (Platform.isDesktop && this.settings.saveCoversLocally && coverUrl) {
      const tempRecord: GameRecord = {
        id: targetGameId,
        normalizedTitle: normalized || targetGameId,
        title,
        coverUrl,
        genres: [],
        platforms: [],
        playtimeHours: hours,
        playtime2WeeksHours: 0,
        syncedAt: "",
        status: input.status,
        rating: 0,
        shortReview: "",
        notePath: "",
      };
      savedLocalCoverPath =
        (await downloadCoverForGame(
          this.app,
          tempRecord,
          this.settings.dataFolder
        )) ?? undefined;
    }

    const watermark = this.userOpsStore.getWatermark();
    const ts = getNextMonotonicTimestamp(
      watermark,
      [
        { bucket: "manualEntries", key: entryKey },
        { bucket: "fields", key: makeFieldOpKey(targetGameId, "status") },
      ],
      Date.now(),
      existingMatch ? parseIsoTimestamp(existingMatch.userUpdatedAt) : 0
    );
    const nowIso = new Date(ts).toISOString();

    const manualOp: ManualEntryOp = {
      v: 1,
      op: "manualEntry",
      entryKey,
      gameId: targetGameId,
      platform: input.platform,
      externalId,
      title,
      ...(coverUrl ? { coverUrl } : {}),
      ...(savedLocalCoverPath ? { localCoverPath: savedLocalCoverPath } : {}),
      ...(input.releaseYear !== undefined
        ? { releaseYear: input.releaseYear }
        : {}),
      ...(input.genres && input.genres.length > 0
        ? { genres: [...input.genres] }
        : {}),
      ...(description ? { description } : {}),
      playtimeHours: hours,
      ...(hours > 0 ? { lastPlayedAt: nowIso } : {}),
      createdAt: ts,
      updatedAt: ts,
    };

    const ops: UserOpRecord[] = [manualOp];
    if (
      (!existingMatch || existingMatch.status === "untagged") &&
      input.status !== "untagged"
    ) {
      ops.push({
        v: 1,
        op: "field",
        gameId: targetGameId,
        field: "status",
        value: input.status,
        updatedAt: ts,
      });
    }

    const nextState = await this.userOpsStore.enqueueAppend(
      ops,
      () => this.baseLibrary
    );
    this.library = materializeLibrary(this.baseLibrary, nextState);
    this.refreshViews();

    const record =
      this.library.games.find((g) =>
        g.platforms.some(
          (p) => p.platform === input.platform && p.externalId === externalId
        )
      ) ??
      this.library.games.find((g) => g.id === targetGameId) ??
      this.library.games[this.library.games.length - 1];

    return { record, mergedIntoExisting };
  }

  async downloadAllCoversNow(options?: {
    onProgress?: (completed: number, total: number) => void;
  }): Promise<void> {
    if (!Platform.isDesktop) {
      new Notice(t("sync.desktopOnly"));
      return;
    }
    if (this.isSyncing || this.isDownloadingCovers) {
      new Notice(t("sync.alreadyRunning"));
      return;
    }

    this.isDownloadingCovers = true;
    try {
      await this.reloadLibraryFromDisk();
      const res = await downloadMissingCovers(
        this.app,
        this.library.games,
        this.settings.dataFolder,
        {
          optimizeExisting: true,
          onProgress: options?.onProgress,
        }
      );

      const updatedCount = res.downloaded + res.optimized;
      if (updatedCount > 0) {
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const coverById = new Map<string, string>();
        for (const g of res.games) {
          if (g.localCoverPath) {
            coverById.set(g.id, g.localCoverPath);
          }
        }

        let baseChanged = false;
        const baseGameIds = new Set<string>();
        const nextBaseGames = this.baseLibrary.games.map((baseGame) => {
          baseGameIds.add(baseGame.id);
          const nextCover = coverById.get(baseGame.id);
          if (nextCover && nextCover !== baseGame.localCoverPath) {
            baseChanged = true;
            return { ...baseGame, localCoverPath: nextCover };
          }
          return baseGame;
        });

        if (baseChanged) {
          this.isWritingBaseLibrary = true;
          try {
            this.baseLibrary = await this.storage.saveBaseLibrary({
              ...this.baseLibrary,
              updatedAt: nowIso,
              games: nextBaseGames,
            });
          } finally {
            this.isWritingBaseLibrary = false;
            this.lastBaseWriteAt = Date.now();
          }
        }

        const watermark = this.userOpsStore.getWatermark();
        const nonBaseGames = res.games.filter(
          (g) => !baseGameIds.has(g.id) && Boolean(g.localCoverPath)
        );
        if (nonBaseGames.length > 0) {
          const ts = getNextMonotonicTimestamp(
            watermark,
            nonBaseGames.map((g) => ({ bucket: "localCovers", key: g.id })),
            nowMs
          );
          const coverOps: LocalCoverOp[] = [];
          for (const g of nonBaseGames) {
            const path = g.localCoverPath;
            if (!path) continue;
            if (watermark.localCovers[g.id]?.localCoverPath !== path) {
              coverOps.push({
                v: 1,
                op: "localCover",
                gameId: g.id,
                localCoverPath: path,
                updatedAt: ts,
              });
            }
          }
          if (coverOps.length > 0) {
            await this.userOpsStore.enqueueAppend(
              coverOps,
              () => this.baseLibrary
            );
          }
        }

        this.rematerializeFromWatermark();
        this.refreshViews();
      }

      if (updatedCount === 0 && res.failed === 0) {
        new Notice(t("covers.allUpToDate"));
      } else if (res.failed > 0) {
        new Notice(
          t("covers.doneWithErrors", {
            downloaded: updatedCount,
            failed: res.failed,
          })
        );
      } else {
        new Notice(t("covers.doneSummary", { downloaded: updatedCount }));
      }
    } finally {
      this.isDownloadingCovers = false;
    }
  }

  async updatePlatformHours(
    gameId: string,
    platform: GamePlatform,
    externalId: string,
    hours: number
  ): Promise<boolean> {
    const canonicalId = this.resolveCanonicalGameId(gameId);
    const target = this.library.games.find((g) => g.id === canonicalId);
    const entry = target?.platforms.find(
      (p) => p.platform === platform && p.externalId === externalId
    );
    if (!target || !entry) return false;

    const cleanedHours = roundHours(hours);
    const prevHours = entry.playtimeHours || 0;
    const deltaHours = roundHours(cleanedHours - prevHours);
    const entryKey = makePlatformEntryKey(platform, externalId);

    const watermark = this.userOpsStore.getWatermark();
    const ts = getNextMonotonicTimestamp(
      watermark,
      [{ bucket: "platformHours", key: entryKey }],
      Date.now(),
      parseIsoTimestamp(entry.syncedAt)
    );
    const now = new Date(ts);
    const nowIso = now.toISOString();

    const op: PlatformHoursOp = {
      v: 1,
      op: "platformHours",
      entryKey,
      playtimeHours: cleanedHours,
      ...(deltaHours > 0 ? { lastPlayedAt: nowIso } : {}),
      updatedAt: ts,
    };

    const nextState = await this.userOpsStore.enqueueAppend(
      [op],
      () => this.baseLibrary
    );
    this.library = materializeLibrary(this.baseLibrary, nextState);

    if (Platform.isDesktop && deltaHours > 0) {
      const log = await this.storage.loadActivityLog();
      const nextLog = appendActivityDeltas(
        log,
        [{ gameId: target.id, platform, deltaHours }],
        now
      );
      this.lastBaseWriteAt = Date.now();
      await this.storage.saveActivityLog(nextLog);
      this.activityLog = nextLog;
    }

    this.refreshViews();
    return true;
  }

  private scheduleDesktopAutoSync(): void {
    if (!Platform.isDesktop) return;
    const intervalHours = this.settings.autoSyncIntervalHours;
    if (!intervalHours || intervalHours <= 0) return;

    const creds = loadDesktopCredentials();
    const hasSteam = Boolean(creds.steamId && creds.steamApiKey);
    const hasPsn = Boolean(creds.psnNpsso || creds.psnTokens?.refreshToken);
    const hasSwitch = Boolean(creds.nintendoTokens?.sessionToken);
    const hasXbox = Boolean(creds.xboxTokens?.refreshToken);
    if (!hasSteam && !hasPsn && !hasSwitch && !hasXbox) return;

    const runCheck = () => {
      if (this.isUnloaded) return;
      void this.reloadLibraryFromDisk()
        .then(() => {
          if (this.isUnloaded) return;
          const lastSyncMs = this.baseLibrary.lastSyncAt
            ? new Date(this.baseLibrary.lastSyncAt).getTime()
            : 0;
          const intervalMs = intervalHours * 3600 * 1000;
          if (lastSyncMs > 0 && Date.now() - lastSyncMs < intervalMs) {
            return;
          }
          if (this.startupSyncTimer !== null) {
            window.clearTimeout(this.startupSyncTimer);
          }
          this.startupSyncTimer = window.setTimeout(() => {
            this.startupSyncTimer = null;
            if (!this.isUnloaded && !this.isSyncing) {
              void this.syncNow({ manual: false });
            }
          }, 3000);
        })
        .catch(() => {
          // Ignore startup disk read failures during auto-sync check.
        });
    };

    if (this.syncWaiter) {
      this.syncWaiter.whenSettled(() => runCheck());
    } else {
      runCheck();
    }
  }

  async syncNow(options: { manual: boolean; platform?: GamePlatform }): Promise<void> {
    if (!Platform.isDesktop) {
      if (options.manual) {
        new Notice(t("sync.desktopOnly"));
      }
      return;
    }

    if (this.isSyncing) {
      if (options.manual) {
        new Notice(t("sync.alreadyRunning"));
      }
      return;
    }

    const creds = loadDesktopCredentials();
    const hasSteam = Boolean(creds.steamId.trim() && creds.steamApiKey.trim());
    const hasPsn = Boolean(creds.psnNpsso.trim() || creds.psnTokens?.refreshToken);
    const hasSwitch = Boolean(creds.nintendoTokens?.sessionToken);
    const hasXbox = Boolean(creds.xboxTokens?.refreshToken);

    const psnExpiredSkip = !options.platform && hasPsn && Boolean(creds.psnNeedsReauth);
    const xboxExpiredSkip = !options.platform && hasXbox && Boolean(creds.xboxNeedsReauth);

    const runSteam = options.platform ? options.platform === "steam" : hasSteam;
    const runPsn = options.platform
      ? options.platform === "psn"
      : hasPsn && !psnExpiredSkip;
    const runSwitch = options.platform ? options.platform === "switch" : hasSwitch;
    const runXbox = options.platform
      ? options.platform === "xbox"
      : hasXbox && !xboxExpiredSkip;

    if (runSteam && !hasSteam) {
      if (options.manual) {
        new Notice(t("sync.needSteam"));
      }
      return;
    }
    if (runPsn && !hasPsn) {
      if (options.manual) {
        new Notice(t("sync.needPsn"));
      }
      return;
    }
    if (runSwitch && !hasSwitch) {
      if (options.manual) {
        new Notice(t("sync.needSwitch"));
      }
      return;
    }
    if (runXbox && !hasXbox) {
      if (options.manual) {
        new Notice(t("sync.needXbox"));
      }
      return;
    }
    if (!runSteam && !runPsn && !runSwitch && !runXbox) {
      if (options.manual) {
        new Notice(t("sync.needAny"));
      }
      return;
    }

    const activePlatforms: GamePlatform[] = [];
    if (runSteam) activePlatforms.push("steam");
    if (runPsn) activePlatforms.push("psn");
    if (runSwitch) activePlatforms.push("switch");
    if (runXbox) activePlatforms.push("xbox");

    const nextPlatformStatuses: Record<GamePlatform, PlatformSyncStatus> = options.platform
      ? { ...this.syncState.platforms }
      : createInitialPlatformStatuses();

    for (const p of activePlatforms) {
      nextPlatformStatuses[p] = {
        state: "queued",
        message: t("syncModal.statusQueued"),
      };
    }
    if (psnExpiredSkip) {
      nextPlatformStatuses.psn = {
        state: "skipped",
        message: t("syncModal.skippedReauth"),
      };
    }
    if (xboxExpiredSkip) {
      nextPlatformStatuses.xbox = {
        state: "skipped",
        message: t("syncModal.skippedReauth"),
      };
    }

    this.isSyncing = true;
    this.syncProgressText = t("sync.preparing");
    this.syncState = {
      isSyncing: true,
      stage: "platforms",
      progressText: this.syncProgressText,
      activePlatforms,
      completedCount: 0,
      totalCount: activePlatforms.length,
      platforms: nextPlatformStatuses,
    };
    this.emitSyncState();

    const setPlatformProgress = (platform: GamePlatform, message: string) => {
      this.syncProgressText = message;
      this.syncState.progressText = message;
      this.syncState.platforms[platform] = {
        state: "syncing",
        message,
      };
      this.emitSyncState();
    };

    try {
      await this.reloadLibraryFromDisk();
      const incomingAll: IncomingPlatformGame[] = [];
      const summaries: string[] = [];
      const errors: string[] = [];

      if (runSteam) {
        setPlatformProgress("steam", t("sync.preparing"));
        try {
          const steamResult = await syncSteamLibrary(creds, this.baseLibrary.games, {
            fetchDetails: this.settings.fetchSteamDetails,
            onProgress: (p) => setPlatformProgress("steam", p.message),
          });
          incomingAll.push(...steamResult.incoming);
          const detailTip =
            steamResult.detailsEnriched > 0
              ? t("sync.summarySteamDetails", { count: steamResult.detailsEnriched })
              : "";
          summaries.push(
            t("sync.summarySteam", { count: steamResult.totalFetched, details: detailTip })
          );
          this.syncState.platforms.steam = {
            state: "done",
            fetchedCount: steamResult.totalFetched,
            message: t("syncModal.platformDone", { count: steamResult.totalFetched }),
            updatedAt: new Date().toISOString(),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`Steam: ${msg}`);
          this.syncState.platforms.steam = {
            state: "error",
            message: msg,
            updatedAt: new Date().toISOString(),
          };
        } finally {
          this.syncState.completedCount += 1;
          this.emitSyncState();
        }
      }

      if (runPsn) {
        setPlatformProgress("psn", t("sync.preparing"));
        try {
          const psnResult = await syncPsnLibrary(loadDesktopCredentials(), {
            onProgress: (p) => setPlatformProgress("psn", p.message),
          });
          incomingAll.push(...psnResult.incoming);
          const trophyTip =
            psnResult.trophiesMatched > 0
              ? t("sync.summaryPsnTrophies", { count: psnResult.trophiesMatched })
              : "";
          summaries.push(
            t("sync.summaryPsn", { count: psnResult.totalFetched, trophies: trophyTip })
          );
          this.syncState.platforms.psn = {
            state: "done",
            fetchedCount: psnResult.totalFetched,
            message: t("syncModal.platformDone", { count: psnResult.totalFetched }),
            updatedAt: new Date().toISOString(),
          };
        } catch (err) {
          const msg =
            err instanceof PsnAuthExpiredError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          errors.push(`PlayStation: ${msg}`);
          this.syncState.platforms.psn = {
            state: "error",
            message: msg,
            updatedAt: new Date().toISOString(),
          };
        } finally {
          this.syncState.completedCount += 1;
          this.emitSyncState();
        }
      }

      if (runSwitch && creds.nintendoTokens) {
        setPlatformProgress("switch", t("sync.preparing"));
        try {
          const nsResult = await syncNintendoLibrary(creds.nintendoTokens, {
            onProgress: (p) => setPlatformProgress("switch", p.message),
          });
          incomingAll.push(...nsResult.incoming);
          summaries.push(t("sync.summarySwitch", { count: nsResult.totalFetched }));
          this.syncState.platforms.switch = {
            state: "done",
            fetchedCount: nsResult.totalFetched,
            message: t("syncModal.platformDone", { count: nsResult.totalFetched }),
            updatedAt: new Date().toISOString(),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`Switch: ${msg}`);
          this.syncState.platforms.switch = {
            state: "error",
            message: msg,
            updatedAt: new Date().toISOString(),
          };
        } finally {
          this.syncState.completedCount += 1;
          this.emitSyncState();
        }
      }

      if (runXbox) {
        setPlatformProgress("xbox", t("sync.preparing"));
        try {
          const xboxResult = await syncXboxLibrary(loadDesktopCredentials(), {
            onProgress: (p) => setPlatformProgress("xbox", p.message),
          });
          incomingAll.push(...xboxResult.incoming);
          summaries.push(t("sync.summaryXbox", { count: xboxResult.totalFetched }));
          this.syncState.platforms.xbox = {
            state: "done",
            fetchedCount: xboxResult.totalFetched,
            message: t("syncModal.platformDone", { count: xboxResult.totalFetched }),
            updatedAt: new Date().toISOString(),
          };
        } catch (err) {
          const msg =
            err instanceof XboxAuthExpiredError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          errors.push(`Xbox: ${msg}`);
          this.syncState.platforms.xbox = {
            state: "error",
            message: msg,
            updatedAt: new Date().toISOString(),
          };
        } finally {
          this.syncState.completedCount += 1;
          this.emitSyncState();
        }
      }

      const now = new Date();
      const nowIso = now.toISOString();

      const diskBase = await this.storage.loadLibrary();
      const latestBase =
        diskBase.games.length > 0 || this.baseLibrary.games.length === 0
          ? diskBase
          : this.baseLibrary;

      const saveBaseLocked = async (nextBase: LibraryData): Promise<LibraryData> => {
        this.isWritingBaseLibrary = true;
        try {
          return await this.storage.saveBaseLibrary(nextBase);
        } finally {
          this.isWritingBaseLibrary = false;
          this.lastBaseWriteAt = Date.now();
        }
      };

      if (incomingAll.length > 0) {
        const merged = mergePlatformGames(latestBase.games, incomingAll, nowIso);
        let finalGames = merged.games;

        if (this.settings.saveCoversLocally) {
          this.syncState.stage = "covers";
          const coverRes = await downloadMissingCovers(
            this.app,
            finalGames,
            this.settings.dataFolder,
            {
              onProgress: (completed, total) => {
                this.syncProgressText = t("covers.downloadingProgress", {
                  completed,
                  total,
                });
                this.syncState.progressText = this.syncProgressText;
                this.emitSyncState();
              },
            }
          );
          finalGames = coverRes.games;
        }

        this.baseLibrary = await saveBaseLocked({
          version: 1,
          updatedAt: nowIso,
          lastSyncAt: nowIso,
          lastSyncError: errors.length > 0 ? errors.join("; ") : undefined,
          games: finalGames,
        });

        this.syncState.lastRunAdded = merged.addedCount;
        this.syncState.lastRunUpdated = merged.updatedCount;
        this.syncState.lastRunFinishedAt = nowIso;

        if (merged.deltaByGame.length > 0) {
          const log = await this.storage.loadActivityLog();
          const nextLog = appendActivityDeltas(log, merged.deltaByGame, now);
          this.lastBaseWriteAt = Date.now();
          await this.storage.saveActivityLog(nextLog);
          this.activityLog = nextLog;
        }

        const opsRes = await this.userOpsStore.readAllAndMerge();
        this.library = materializeLibrary(this.baseLibrary, opsRes.state);

        if (options.manual) {
          const baseText = t("sync.doneSummary", {
            summary: summaries.join(t("view.listSeparator")),
            added: merged.addedCount,
            updated: merged.updatedCount,
          });
          new Notice(
            errors.length > 0
              ? t("sync.donePartialErrors", { base: baseText, errors: errors.join("; ") })
              : baseText
          );
        }
      } else if (errors.length > 0) {
        this.baseLibrary = await saveBaseLocked({
          ...latestBase,
          updatedAt: nowIso,
          lastSyncError: errors.join("; "),
        });
        const opsRes = await this.userOpsStore.readAllAndMerge();
        this.library = materializeLibrary(this.baseLibrary, opsRes.state);
        this.syncState.lastRunFinishedAt = nowIso;
        if (options.manual) {
          new Notice(t("sync.failedNotice", { error: errors.join("; ") }));
        }
      } else {
        this.baseLibrary = await saveBaseLocked({
          ...latestBase,
          updatedAt: nowIso,
          lastSyncAt: nowIso,
          lastSyncError: undefined,
        });
        const opsRes = await this.userOpsStore.readAllAndMerge();
        this.library = materializeLibrary(this.baseLibrary, opsRes.state);
        this.syncState.lastRunFinishedAt = nowIso;
        if (options.manual) {
          new Notice(t("sync.doneNoChanges"));
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const nowIso = new Date().toISOString();
      this.isWritingBaseLibrary = true;
      try {
        this.baseLibrary = await this.storage.saveBaseLibrary({
          ...this.baseLibrary,
          updatedAt: nowIso,
          lastSyncError: message,
        });
      } finally {
        this.isWritingBaseLibrary = false;
        this.lastBaseWriteAt = Date.now();
      }
      this.rematerializeFromWatermark();
      this.syncState.lastRunFinishedAt = nowIso;
      if (options.manual) {
        new Notice(t("sync.failedNotice", { error: message }));
      }
    } finally {
      this.isSyncing = false;
      this.syncProgressText = "";
      this.syncState.isSyncing = false;
      this.syncState.stage = "idle";
      this.syncState.progressText = "";
      this.refreshViews();
      this.emitSyncState();
    }
  }
}
