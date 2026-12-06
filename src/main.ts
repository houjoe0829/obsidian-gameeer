import { Notice, Platform, Plugin, TAbstractFile } from "obsidian";
import { downloadCoverForGame, downloadMissingCovers } from "./cover-cache";
import { normalizeLanguage, setLanguage, t } from "./i18n";
import { syncNintendoLibrary } from "./nintendo-sync";
import { PsnAuthExpiredError, syncPsnLibrary } from "./psn-sync";
import { GameeerSettingTab } from "./settings";
import { syncSteamLibrary } from "./steam-sync";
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
  GamePlatform,
  GameRecord,
  GameeerSettings,
  LibraryData,
} from "./types";
import { GameeerView, VIEW_TYPE_GAMEEER } from "./view";

export default class GameeerPlugin extends Plugin {
  settings: GameeerSettings = { ...DEFAULT_SETTINGS };
  library: LibraryData = createEmptyLibrary();
  activityLog: ActivityLogData = createEmptyActivityLog();
  storage!: GameeerStorage;

  isSyncing = false;
  isDownloadingCovers = false;
  syncProgressText = "";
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
          void this.syncNow({ manual: true });
        },
      });
    }

    this.addSettingTab(new GameeerSettingTab(this.app, this));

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
    const hasSteam = Boolean(creds.steamId && creds.steamApiKey);
    const hasPsn = Boolean(creds.psnNpsso || creds.psnTokens?.refreshToken);
    const hasSwitch = Boolean(creds.nintendoTokens?.sessionToken);
    const hasXbox = Boolean(creds.xboxTokens?.refreshToken);

    const runSteam = options.platform ? options.platform === "steam" : hasSteam;
    const runPsn = options.platform ? options.platform === "psn" : hasPsn;
    const runSwitch = options.platform ? options.platform === "switch" : hasSwitch;
    const runXbox = options.platform ? options.platform === "xbox" : hasXbox;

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

    this.isSyncing = true;
    this.syncProgressText = t("sync.preparing");
    this.updateViewSyncIndicators();

    try {
      await this.reloadLibraryFromDisk();
      const incomingAll: IncomingPlatformGame[] = [];
      const summaries: string[] = [];
      const errors: string[] = [];

      if (runSteam) {
        try {
          const steamResult = await syncSteamLibrary(creds, this.library.games, {
            fetchDetails: this.settings.fetchSteamDetails,
            onProgress: (p) => {
              this.syncProgressText = p.message;
              this.updateViewSyncIndicators();
            },
          });
          incomingAll.push(...steamResult.incoming);
          const detailTip =
            steamResult.detailsEnriched > 0
              ? t("sync.summarySteamDetails", { count: steamResult.detailsEnriched })
              : "";
          summaries.push(
            t("sync.summarySteam", { count: steamResult.totalFetched, details: detailTip })
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`Steam: ${msg}`);
        }
      }

      if (runPsn) {
        try {
          const psnResult = await syncPsnLibrary(loadDesktopCredentials(), {
            onProgress: (p) => {
              this.syncProgressText = p.message;
              this.updateViewSyncIndicators();
            },
          });
          incomingAll.push(...psnResult.incoming);
          const trophyTip =
            psnResult.trophiesMatched > 0
              ? t("sync.summaryPsnTrophies", { count: psnResult.trophiesMatched })
              : "";
          summaries.push(
            t("sync.summaryPsn", { count: psnResult.totalFetched, trophies: trophyTip })
          );
        } catch (err) {
          const msg =
            err instanceof PsnAuthExpiredError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          errors.push(`PlayStation: ${msg}`);
        }
      }

      if (runSwitch && creds.nintendoTokens) {
        try {
          const nsResult = await syncNintendoLibrary(creds.nintendoTokens, {
            onProgress: (p) => {
              this.syncProgressText = p.message;
              this.updateViewSyncIndicators();
            },
          });
          incomingAll.push(...nsResult.incoming);
          summaries.push(t("sync.summarySwitch", { count: nsResult.totalFetched }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`Switch: ${msg}`);
        }
      }

      if (runXbox) {
        try {
          const xboxResult = await syncXboxLibrary(loadDesktopCredentials(), {
            onProgress: (p) => {
              this.syncProgressText = p.message;
              this.updateViewSyncIndicators();
            },
          });
          incomingAll.push(...xboxResult.incoming);
          summaries.push(t("sync.summaryXbox", { count: xboxResult.totalFetched }));
        } catch (err) {
          const msg =
            err instanceof XboxAuthExpiredError
              ? err.message
              : err instanceof Error
                ? err.message
                : String(err);
          errors.push(`Xbox: ${msg}`);
        }
      }

      const now = new Date();
      const nowIso = now.toISOString();

      if (incomingAll.length > 0) {
        const merged = mergePlatformGames(this.library.games, incomingAll, nowIso);
        let finalGames = merged.games;

        if (this.settings.saveCoversLocally) {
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
                this.updateViewSyncIndicators();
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
      if (options.manual) {
        new Notice(t("sync.failedNotice", { error: message }));
      }
    } finally {
      this.isSyncing = false;
      this.syncProgressText = "";
      this.refreshViews();
    }
  }
}
