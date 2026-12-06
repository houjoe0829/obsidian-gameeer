import { App, Modal, setIcon } from "obsidian";
import { t } from "./i18n";
import type GameeerPlugin from "./main";
import { loadDesktopCredentials } from "./storage";
import type { DesktopCredentials, GamePlatform } from "./types";

type PlatformBindStatus = "connected" | "warning" | "idle";

interface PlatformMeta {
  id: GamePlatform;
  label: string;
  descKey:
    | "syncModal.descSteam"
    | "syncModal.descPsn"
    | "syncModal.descSwitch"
    | "syncModal.descXbox";
}

const PLATFORMS: ReadonlyArray<PlatformMeta> = [
  { id: "steam", label: "Steam", descKey: "syncModal.descSteam" },
  { id: "psn", label: "PlayStation", descKey: "syncModal.descPsn" },
  { id: "switch", label: "Nintendo Switch", descKey: "syncModal.descSwitch" },
  { id: "xbox", label: "Xbox", descKey: "syncModal.descXbox" },
];

function getBindStatus(platform: GamePlatform, creds: DesktopCredentials): PlatformBindStatus {
  switch (platform) {
    case "steam":
      return creds.steamId.trim() && creds.steamApiKey.trim() ? "connected" : "idle";
    case "psn":
      if (creds.psnNeedsReauth) return "warning";
      return creds.psnNpsso.trim() || creds.psnTokens?.refreshToken ? "connected" : "idle";
    case "switch":
      return creds.nintendoTokens?.sessionToken ? "connected" : "idle";
    case "xbox":
      if (creds.xboxNeedsReauth) return "warning";
      return creds.xboxTokens?.refreshToken ? "connected" : "idle";
  }
}

function getAccountName(platform: GamePlatform, creds: DesktopCredentials): string | undefined {
  if (platform === "switch") {
    return creds.nintendoTokens?.nickname?.trim() || undefined;
  }
  if (platform === "xbox") {
    return creds.xboxTokens?.gamertag?.trim() || undefined;
  }
  return undefined;
}

function formatRelativeSyncTime(iso?: string): string {
  if (!iso) return t("view.neverSynced");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t("view.neverSynced");
  const diffMs = Date.now() - d.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return t("view.syncedJustNow");
  if (mins < 60) return t("view.syncedMinsAgo", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("view.syncedHoursAgo", { count: hours });
  const days = Math.floor(hours / 24);
  return t("view.syncedDaysAgo", { count: days });
}

export class SyncModal extends Modal {
  private plugin: GameeerPlugin;
  private unsubscribe: (() => void) | null = null;
  private bodyEl!: HTMLElement;

  constructor(app: App, plugin: GameeerPlugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen(): void {
    this.modalEl.addClass("gameeer-sync-modal-shell");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("gameeer-sync-modal");

    contentEl.createEl("h2", {
      cls: "gameeer-modal-title",
      text: t("syncModal.title"),
    });

    this.bodyEl = contentEl.createDiv({ cls: "gameeer-sync-body" });
    this.render();

    this.unsubscribe = this.plugin.onSyncStateChange(() => {
      this.render();
    });
  }

  onClose(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.contentEl.empty();
  }

  private countGamesForPlatform(platform: GamePlatform): number {
    let count = 0;
    for (const game of this.plugin.library.games) {
      if (game.platforms.some((p) => p.platform === platform)) {
        count += 1;
      }
    }
    return count;
  }

  private openPlatformSettings(platform: GamePlatform): void {
    this.close();
    this.plugin.openSettings(platform);
  }

  private render(): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();

    const creds = loadDesktopCredentials();
    const syncState = this.plugin.syncState;
    const isSyncing = syncState.isSyncing;

    const boundItems: Array<{ meta: PlatformMeta; bindStatus: PlatformBindStatus }> = [];
    const unboundItems: Array<{ meta: PlatformMeta; bindStatus: PlatformBindStatus }> = [];

    for (const meta of PLATFORMS) {
      const bindStatus = getBindStatus(meta.id, creds);
      if (bindStatus === "idle") {
        unboundItems.push({ meta, bindStatus });
      } else {
        boundItems.push({ meta, bindStatus });
      }
    }

    const hasBound = boundItems.length > 0;
    const hasReady = boundItems.some((item) => item.bindStatus === "connected");

    this.renderSummaryBox(hasBound, hasReady, isSyncing);

    if (!hasBound) {
      this.bodyEl.createDiv({
        cls: "gameeer-sync-section-label",
        text: t("syncModal.sectionAvailable", { count: unboundItems.length }),
      });
      const listEl = this.bodyEl.createDiv({ cls: "gameeer-sync-list" });
      for (const item of unboundItems) {
        this.renderPlatformRow(listEl, item.meta, item.bindStatus, creds, isSyncing);
      }
      return;
    }

    this.bodyEl.createDiv({
      cls: "gameeer-sync-section-label",
      text: t("syncModal.sectionConnected", { count: boundItems.length }),
    });
    const boundListEl = this.bodyEl.createDiv({ cls: "gameeer-sync-list" });
    for (const item of boundItems) {
      this.renderPlatformRow(boundListEl, item.meta, item.bindStatus, creds, isSyncing);
    }

    if (unboundItems.length > 0) {
      this.bodyEl.createDiv({
        cls: "gameeer-sync-section-label",
        text: t("syncModal.sectionUnconnected", { count: unboundItems.length }),
      });
      const unboundListEl = this.bodyEl.createDiv({ cls: "gameeer-sync-list" });
      for (const item of unboundItems) {
        this.renderPlatformRow(unboundListEl, item.meta, item.bindStatus, creds, isSyncing);
      }
    }
  }

  private renderSummaryBox(hasBound: boolean, hasReady: boolean, isSyncing: boolean): void {
    const syncState = this.plugin.syncState;
    const lib = this.plugin.library;
    const box = this.bodyEl.createDiv({
      cls: `gameeer-sync-summary${isSyncing ? " is-syncing" : ""}`,
    });

    const left = box.createDiv({ cls: "gameeer-sync-summary-text" });

    if (!hasBound) {
      left.createDiv({
        cls: "gameeer-sync-summary-title",
        text: t("syncModal.emptyTitle"),
      });
      left.createDiv({
        cls: "gameeer-sync-summary-desc",
        text: t("syncModal.emptyDesc"),
      });
      return;
    }

    if (isSyncing) {
      const titleRow = left.createDiv({ cls: "gameeer-sync-summary-title is-with-icon" });
      const iconEl = titleRow.createSpan({ cls: "gameeer-sync-spin-icon" });
      setIcon(iconEl, "refresh-cw");

      let titleText: string;
      if (syncState.stage === "covers") {
        titleText = t("syncModal.syncingCoversTitle");
      } else if (syncState.totalCount > 1) {
        const currentStep = Math.min(syncState.completedCount + 1, syncState.totalCount);
        titleText = t("syncModal.syncingProgressTitle", {
          current: currentStep,
          total: syncState.totalCount,
        });
      } else {
        titleText = t("syncModal.syncingTitle");
      }
      titleRow.createSpan({ text: titleText });

      left.createDiv({
        cls: "gameeer-sync-summary-desc",
        text:
          syncState.stage === "covers" && syncState.progressText
            ? syncState.progressText
            : t("syncModal.backgroundHint"),
      });

      const btn = box.createEl("button", {
        cls: "gameeer-sync-all-btn is-running",
        text: t("syncModal.btnSyncing"),
        attr: { type: "button", disabled: "true" },
      });
      btn.disabled = true;
      return;
    }

    if (!hasReady) {
      left.createDiv({
        cls: "gameeer-sync-summary-title",
        text: t("syncModal.allExpiredTitle"),
      });
      left.createDiv({
        cls: "gameeer-sync-summary-desc",
        text: t("syncModal.allExpiredDesc"),
      });
      return;
    }

    left.createDiv({
      cls: "gameeer-sync-summary-title",
      text: formatRelativeSyncTime(lib.lastSyncAt),
    });

    let descText = t("syncModal.idleDesc");
    let descIsError = false;
    if (lib.lastSyncError) {
      descText = t("view.syncFailed", { error: lib.lastSyncError });
      descIsError = true;
    } else if (
      syncState.lastRunFinishedAt &&
      (typeof syncState.lastRunAdded === "number" ||
        typeof syncState.lastRunUpdated === "number")
    ) {
      descText = t("syncModal.lastRunChanges", {
        added: syncState.lastRunAdded ?? 0,
        updated: syncState.lastRunUpdated ?? 0,
      });
    }

    left.createDiv({
      cls: `gameeer-sync-summary-desc${descIsError ? " is-error" : ""}`,
      text: descText,
    });

    const syncAllBtn = box.createEl("button", {
      cls: "gameeer-sync-all-btn",
      text: t("syncModal.btnSyncAll"),
      attr: { type: "button" },
    });
    syncAllBtn.addEventListener("click", () => {
      void this.plugin.syncNow({ manual: true });
    });
  }

  private renderPlatformRow(
    container: HTMLElement,
    meta: PlatformMeta,
    bindStatus: PlatformBindStatus,
    creds: DesktopCredentials,
    isGlobalSyncing: boolean
  ): void {
    const runStatus = this.plugin.syncState.platforms[meta.id];
    const isRunningThis = isGlobalSyncing && runStatus.state === "syncing";

    const rowClasses = ["gameeer-sync-row"];
    if (bindStatus === "warning") rowClasses.push("is-warning");
    else if (isRunningThis) rowClasses.push("is-active");
    else if (runStatus.state === "error" && bindStatus === "connected") {
      rowClasses.push("is-error");
    }

    const row = container.createDiv({ cls: rowClasses.join(" ") });

    const info = row.createDiv({ cls: "gameeer-sync-row-info" });
    const head = info.createDiv({ cls: "gameeer-sync-row-head" });

    let dotClass = "is-idle";
    if (bindStatus === "warning") {
      dotClass = "is-warning";
    } else if (bindStatus === "connected") {
      if (isRunningThis) dotClass = "is-syncing";
      else if (runStatus.state === "error") dotClass = "is-error";
      else dotClass = "is-connected";
    }
    head.createSpan({
      cls: `gameeer-sync-dot ${dotClass}`,
      attr: { "aria-hidden": "true" },
    });

    head.createSpan({ cls: "gameeer-sync-plat-name", text: meta.label });

    const accountName = getAccountName(meta.id, creds);
    if (bindStatus === "connected") {
      const badgeText = accountName
        ? t("syncModal.badgeConnectedAccount", { account: accountName })
        : t("syncModal.badgeConnected");
      head.createSpan({
        cls: `gameeer-sync-badge${isRunningThis ? " is-syncing" : " is-connected"}`,
        text: badgeText,
      });
    } else if (bindStatus === "warning") {
      head.createSpan({
        cls: "gameeer-sync-badge is-warning",
        text: t("syncModal.badgeReauth"),
      });
    } else {
      head.createSpan({
        cls: "gameeer-sync-badge is-idle",
        text: t("syncModal.badgeUnconnected"),
      });
    }

    // Sub-line status text
    let subText = "";
    let subClass = "gameeer-sync-row-sub";
    if (bindStatus === "idle") {
      subText = t(meta.descKey);
    } else if (bindStatus === "warning") {
      subText =
        runStatus.state === "skipped"
          ? runStatus.message
          : t("syncModal.reauthNeededDesc");
      subClass += " is-warning";
    } else if (runStatus.state === "syncing") {
      subText = runStatus.message || t("view.syncing");
      subClass += " is-syncing";
    } else if (runStatus.state === "queued") {
      subText = runStatus.message || t("syncModal.statusQueued");
    } else if (runStatus.state === "done") {
      subText = runStatus.message;
      subClass += " is-done";
    } else if (runStatus.state === "error") {
      subText = runStatus.message;
      subClass += " is-error";
    } else {
      const count = this.countGamesForPlatform(meta.id);
      subText =
        count > 0
          ? t("syncModal.libraryCount", { count })
          : t("syncModal.readyToSync");
    }
    info.createDiv({ cls: subClass, text: subText });

    // Right actions
    const actions = row.createDiv({ cls: "gameeer-sync-row-actions" });

    if (bindStatus === "idle") {
      const bindBtn = actions.createEl("button", {
        cls: "gameeer-sync-btn",
        text: t("syncModal.btnBind"),
        attr: { type: "button" },
      });
      bindBtn.addEventListener("click", () => {
        this.openPlatformSettings(meta.id);
      });
      return;
    }

    if (bindStatus === "warning") {
      const reauthBtn = actions.createEl("button", {
        cls: "gameeer-sync-btn is-warning",
        text: t("syncModal.btnReauth"),
        attr: { type: "button" },
      });
      reauthBtn.addEventListener("click", () => {
        this.openPlatformSettings(meta.id);
      });
      return;
    }

    const singleSyncBtn = actions.createEl("button", {
      cls: `gameeer-sync-btn${isRunningThis ? " is-running" : ""}`,
      text: isRunningThis ? t("syncModal.btnPlatformSyncing") : t("syncModal.btnSyncOne"),
      attr: { type: "button" },
    });
    singleSyncBtn.disabled = isGlobalSyncing;
    singleSyncBtn.addEventListener("click", () => {
      void this.plugin.syncNow({ manual: true, platform: meta.id });
    });

    const settingsBtn = actions.createEl("button", {
      cls: "gameeer-sync-icon-btn",
      attr: {
        type: "button",
        "aria-label": t("syncModal.btnManagePlatform", { platform: meta.label }),
      },
    });
    setIcon(settingsBtn, "settings");
    settingsBtn.addEventListener("click", () => {
      this.openPlatformSettings(meta.id);
    });
  }
}
