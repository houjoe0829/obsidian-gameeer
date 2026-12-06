import { Notice, Platform, Plugin, TAbstractFile } from "obsidian";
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
  addManualGame,
  appendActivityDeltas,
  createEmptyActivityLog,
  createEmptyLibrary,
  loadDesktopCredentials,
  mergePlatformGames,
  mergeTwoGames,
  splitPlatformEntry,
  updatePlatformEntryHours,
} from "./storage";
import {
  ActivityLogData,
  DEFAULT_SETTINGS,
  DesktopCredentials,
  GamePlatform,
  GameRecord,
  GameeerSettings,
  LibraryData,
} from "./types";
import { GameeerView, VIEW_TYPE_GAMEEER } from "./view";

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
  library: LibraryData = createEmptyLibrary();
  activityLog: ActivityLogData = createEmptyActivityLog();
  storage!: GameeerStorage;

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
  private startupSyncTimer: number | null = null;
  private lastInternalWriteAt = 0;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.storage = new GameeerStorage(this.app, () => this.settings);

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

    // Reload view automatically when library.json or activity-log.json is updated via Obsidian Sync
    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) => {
        if (
          file.path !== this.storage.libraryPath &&
          file.path !== this.storage.activityLogPath
        ) {
          return;
        }
        if (Date.now() - this.lastInternalWriteAt < 1500) return;
        void this.reloadLibraryFromDisk().then(() => this.refreshViews());
      })
    );

    this.app.workspace.onLayoutReady(() => {
      void this.reloadLibraryFromDisk().then(() => {
        this.refreshViews();
        this.scheduleDesktopAutoSync();
      });
    });
  }

  onunload(): void {
    if (this.startupSyncTimer !== null) {
      window.clearTimeout(this.startupSyncTimer);
      this.startupSyncTimer = null;
    }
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

  async reloadLibraryFromDisk(): Promise<void> {
    const [lib, log] = await Promise.all([
      this.storage.loadLibrary(),
      this.storage.loadActivityLog(),
    ]);
    this.library = lib;
    this.activityLog = log;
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
    const idx = this.library.games.findIndex((g) => g.id === gameId);
    if (idx < 0) return;

    const nowIso = new Date().toISOString();
    const updatedGames = [...this.library.games];
    updatedGames[idx] = {
      ...updatedGames[idx],
      ...patch,
      userUpdatedAt: nowIso,
    };

    this.lastInternalWriteAt = Date.now();
    this.library = await this.storage.saveLibrary({
      ...this.library,
      updatedAt: nowIso,
      games: updatedGames,
    });
  }

  async mergeGames(primaryId: string, secondaryId: string): Promise<GameRecord | null> {
    const nowIso = new Date().toISOString();
    const res = mergeTwoGames(this.library.games, primaryId, secondaryId, nowIso);
    if (!res) return null;

    this.lastInternalWriteAt = Date.now();
    this.library = await this.storage.saveLibrary({
      ...this.library,
      updatedAt: nowIso,
      games: res.games,
    });
    this.refreshViews();
    return res.merged;
  }

  async splitGamePlatform(
    gameId: string,
    platform: GamePlatform,
    externalId: string
  ): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const res = splitPlatformEntry(this.library.games, gameId, platform, externalId, nowIso);
    if (!res) return false;

    this.lastInternalWriteAt = Date.now();
    this.library = await this.storage.saveLibrary({
      ...this.library,
      updatedAt: nowIso,
      games: res.games,
    });
    this.refreshViews();
    return true;
  }

  async addManualGameEntry(
    input: ManualGameInput
  ): Promise<{ record: GameRecord; mergedIntoExisting: boolean }> {
    const nowIso = new Date().toISOString();
    const res = addManualGame(this.library.games, input, nowIso);
    let games = res.games;
    let record = res.record;

    if (
      Platform.isDesktop &&
      this.settings.saveCoversLocally &&
      (record.coverUrl || record.fallbackCoverUrl)
    ) {
      const savedPath = await downloadCoverForGame(
        this.app,
        record,
        this.settings.dataFolder
      );
      if (savedPath) {
        record = { ...record, localCoverPath: savedPath };
        games = games.map((g) => (g.id === record.id ? record : g));
      }
    }

    this.lastInternalWriteAt = Date.now();
    this.library = await this.storage.saveLibrary({
      ...this.library,
      updatedAt: nowIso,
      games,
    });
    this.refreshViews();
    return { record, mergedIntoExisting: res.mergedIntoExisting };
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
        const nowIso = new Date().toISOString();
        this.lastInternalWriteAt = Date.now();
        this.library = await this.storage.saveLibrary({
          ...this.library,
          updatedAt: nowIso,
          games: res.games,
        });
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
    const now = new Date();
    const nowIso = now.toISOString();
    const res = updatePlatformEntryHours(
      this.library.games,
      gameId,
      platform,
      externalId,
      hours,
      nowIso
    );
    if (!res) return false;

    this.lastInternalWriteAt = Date.now();
    this.library = await this.storage.saveLibrary({
      ...this.library,
      updatedAt: nowIso,
      games: res.games,
    });

    if (res.deltaHours > 0) {
      const log = await this.storage.loadActivityLog();
      const nextLog = appendActivityDeltas(
        log,
        [{ gameId, platform, deltaHours: res.deltaHours }],
        now
      );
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

    const lastSyncMs = this.library.lastSyncAt
      ? new Date(this.library.lastSyncAt).getTime()
      : 0;
    const intervalMs = intervalHours * 3600 * 1000;
    if (lastSyncMs > 0 && Date.now() - lastSyncMs < intervalMs) {
      return;
    }

    this.startupSyncTimer = window.setTimeout(() => {
      this.startupSyncTimer = null;
      void this.syncNow({ manual: false });
    }, 8000);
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
          const steamResult = await syncSteamLibrary(creds, this.library.games, {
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

      if (incomingAll.length > 0) {
        const merged = mergePlatformGames(this.library.games, incomingAll, nowIso);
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

        this.lastInternalWriteAt = Date.now();
        this.library = await this.storage.saveLibrary({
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
          await this.storage.saveActivityLog(nextLog);
          this.activityLog = nextLog;
        }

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
        this.lastInternalWriteAt = Date.now();
        this.library = await this.storage.saveLibrary({
          ...this.library,
          updatedAt: nowIso,
          lastSyncError: errors.join("; "),
        });
        this.syncState.lastRunFinishedAt = nowIso;
        if (options.manual) {
          new Notice(t("sync.failedNotice", { error: errors.join("; ") }));
        }
      } else {
        this.lastInternalWriteAt = Date.now();
        this.library = await this.storage.saveLibrary({
          ...this.library,
          updatedAt: nowIso,
          lastSyncAt: nowIso,
          lastSyncError: undefined,
        });
        this.syncState.lastRunFinishedAt = nowIso;
        if (options.manual) {
          new Notice(t("sync.doneNoChanges"));
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const nowIso = new Date().toISOString();
      this.lastInternalWriteAt = Date.now();
      this.library = await this.storage.saveLibrary({
        ...this.library,
        updatedAt: nowIso,
        lastSyncError: message,
      });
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
