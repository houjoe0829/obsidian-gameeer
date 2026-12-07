import {
  ItemView,
  Menu,
  Notice,
  Platform,
  TFile,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import { AddGameModal } from "./add-game-modal";
import { t } from "./i18n";
import type GameeerPlugin from "./main";
import { StatsDashboardModal } from "./stats-modal";
import { loadDesktopCredentials } from "./storage";
import {
  GamePlatform,
  GameRecord,
  GameStatus,
  PLATFORM_LABELS,
  SortOption,
} from "./types";

export const VIEW_TYPE_GAMEEER = "gameeer-library-view";

function getStatusLabel(status: "all" | GameStatus): string {
  switch (status) {
    case "all":
      return t("status.all");
    case "playing":
      return t("status.playing");
    case "completed":
      return t("status.completed");
    case "paused":
      return t("status.paused");
    case "wishlist":
      return t("status.wishlist");
    case "untagged":
    default:
      return t("status.untagged");
  }
}

function getPlatformChipLabel(platform: "all" | GamePlatform): string {
  return platform === "all" ? t("platform.all") : PLATFORM_LABELS[platform];
}

function getSortLabel(sort: SortOption): string {
  switch (sort) {
    case "playtime":
      return t("sort.playtime");
    case "releaseYear":
      return t("sort.releaseYear");
    case "rating":
      return t("sort.rating");
    case "lastPlayed":
    default:
      return t("sort.lastPlayed");
  }
}

const STATUS_TAB_KEYS: Array<"all" | GameStatus> = [
  "all",
  "playing",
  "completed",
  "paused",
  "wishlist",
];

const PLATFORM_CHIP_KEYS: Array<"all" | GamePlatform> = [
  "all",
  "steam",
  "psn",
  "switch",
  "xbox",
];

const SORT_OPTION_KEYS: SortOption[] = [
  "lastPlayed",
  "playtime",
  "releaseYear",
  "rating",
];

function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0h";
  if (hours < 1) {
    const mins = Math.max(1, Math.round(hours * 60));
    return `${mins} min`;
  }
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}h` : `${rounded.toFixed(1)}h`;
}

function formatDateShort(iso?: string): string {
  if (!iso) return t("view.noRecord");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return t("view.noRecord");
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatSyncTime(iso?: string): string {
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

function isManualPlatformEntry(externalId: string): boolean {
  return externalId.startsWith("manual-") || externalId.startsWith("bgm-");
}

interface ReviewMentionTrigger {
  trigger: "@" | "[[";
  start: number;
  query: string;
}

interface ReviewWikiLink {
  linkTarget: string;
  filePart: string;
  displayLabel: string;
}

function findReviewMentionTrigger(value: string, cursorPos: number): ReviewMentionTrigger | null {
  const before = value.slice(0, cursorPos);
  let bracketMatch: ReviewMentionTrigger | null = null;
  const bracketIdx = before.lastIndexOf("[[");
  if (bracketIdx >= 0) {
    const query = before.slice(bracketIdx + 2);
    if (!/[\r\n\]]/.test(query) && query.length <= 60) {
      bracketMatch = { trigger: "[[", start: bracketIdx, query };
    }
  }

  let atMatch: ReviewMentionTrigger | null = null;
  const atIdx = before.lastIndexOf("@");
  if (atIdx >= 0) {
    const prevChar = atIdx > 0 ? before[atIdx - 1] : "";
    const validBoundary = atIdx === 0 || /[\s([{（【，。！？；：、]/.test(prevChar);
    const query = before.slice(atIdx + 1);
    if (validBoundary && !/[\r\n[\]]/.test(query) && query.length <= 60) {
      atMatch = { trigger: "@", start: atIdx, query };
    }
  }

  if (bracketMatch && atMatch) {
    return bracketMatch.start > atMatch.start ? bracketMatch : atMatch;
  }
  return bracketMatch || atMatch;
}

function extractReviewWikiLinks(text: string): ReviewWikiLink[] {
  const seen = new Set<string>();
  const results: ReviewWikiLink[] = [];
  const regex = /\[\[([^\]\r\n]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const inner = match[1].trim();
    if (!inner) continue;
    const pipeIdx = inner.indexOf("|");
    const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
    if (!rawTarget) continue;
    const key = rawTarget.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const filePart = rawTarget.split("#")[0].trim();
    const fallbackLabel = rawTarget.split("/").pop() || rawTarget;
    results.push({
      linkTarget: rawTarget,
      filePart,
      displayLabel: alias || fallbackLabel,
    });
  }
  return results;
}

export class GameeerView extends ItemView {
  private plugin: GameeerPlugin;
  private statusFilter: "all" | GameStatus = "all";
  private platformFilter: "all" | GamePlatform = "all";
  private sortBy: SortOption = "lastPlayed";
  private searchQuery = "";
  private selectedGameId: string | null = null;
  private searchTimer: number | null = null;

  private rootEl!: HTMLElement;
  private syncStatusEl: HTMLElement | null = null;
  private syncBtnEl: HTMLButtonElement | null = null;
  private addBtnLabelEl: HTMLElement | null = null;
  private syncBtnLabelEl: HTMLElement | null = null;
  private settingsBtnEl: HTMLButtonElement | null = null;
  private bannerHostEl!: HTMLElement;
  private overviewHostEl!: HTMLElement;
  private filterHostEl!: HTMLElement;
  private gridHostEl!: HTMLElement;
  private drawerBackdropEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private chipCountEls = new Map<"all" | GamePlatform, HTMLElement>();

  constructor(leaf: WorkspaceLeaf, plugin: GameeerPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_GAMEEER;
  }

  getDisplayText(): string {
    return "Gameeer";
  }

  getIcon(): string {
    return "gamepad-2";
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("gameeer-view-content");

    this.rootEl = this.contentEl.createDiv({ cls: "gameeer-lib gameeer-no-tooltip" });
    this.buildShell();

    this.registerDomEvent(this.containerEl.ownerDocument, "keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Escape" && this.selectedGameId) {
        this.closeDetail();
      }
    });

    await this.plugin.reloadLibraryFromDisk();
    this.renderAll();
  }

  async onClose(): Promise<void> {
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.contentEl.empty();
  }

  refresh(): void {
    if (!this.rootEl) return;
    if (this.addBtnLabelEl) this.addBtnLabelEl.textContent = t("view.add");
    if (this.syncBtnLabelEl) this.syncBtnLabelEl.textContent = t("view.sync");
    if (this.settingsBtnEl) this.settingsBtnEl.setAttribute("aria-label", t("view.openSettings"));
    if (this.drawerEl) this.drawerEl.setAttribute("aria-label", t("detail.title"));
    this.renderAll();
  }

  updateSyncIndicator(): void {
    if (!this.syncStatusEl || !this.syncBtnEl) return;
    const isSyncing = this.plugin.isSyncing;
    const progress = this.plugin.syncProgressText;
    const lib = this.plugin.library;

    this.syncBtnEl.classList.toggle("is-syncing", isSyncing);

    if (isSyncing) {
      this.syncStatusEl.textContent = progress || t("view.syncing");
      this.syncStatusEl.classList.remove("is-error");
    } else if (lib.lastSyncError) {
      this.syncStatusEl.textContent = t("view.syncFailed", { error: lib.lastSyncError });
      this.syncStatusEl.classList.add("is-error");
    } else {
      this.syncStatusEl.textContent = formatSyncTime(lib.lastSyncAt);
      this.syncStatusEl.classList.remove("is-error");
    }
  }

  private buildShell(): void {
    // 1. Header bar
    const hdr = this.rootEl.createDiv({ cls: "gameeer-hdr" });
    const brand = hdr.createDiv({ cls: "gameeer-brand" });
    const logo = brand.createSpan({ cls: "gameeer-logo" });
    setIcon(logo, "gamepad-2");
    brand.createSpan({ cls: "gameeer-title", text: "Gameeer" });

    const actions = hdr.createDiv({ cls: "gameeer-hdr-actions" });

    if (Platform.isDesktop) {
      this.syncStatusEl = actions.createEl("button", {
        cls: "gameeer-sync-hint is-clickable",
        attr: { type: "button" },
      });
      this.syncStatusEl.addEventListener("click", () => {
        this.plugin.openSyncModal({ autoStartIfReady: false });
      });
    }

    const addBtn = actions.createEl("button", {
      cls: "gameeer-action-btn",
      attr: { type: "button" },
    });
    const addIcon = addBtn.createSpan({ cls: "gameeer-btn-icon" });
    setIcon(addIcon, "plus");
    this.addBtnLabelEl = addBtn.createSpan({ text: t("view.add") });
    addBtn.addEventListener("click", () => {
      new AddGameModal(this.app, this.plugin, (gameId) => {
        this.openDetail(gameId);
      }).open();
    });

    if (Platform.isDesktop) {
      this.syncBtnEl = actions.createEl("button", {
        cls: "gameeer-action-btn",
        attr: { type: "button" },
      });
      const iconSpan = this.syncBtnEl.createSpan({ cls: "gameeer-btn-icon" });
      setIcon(iconSpan, "refresh-cw");
      this.syncBtnLabelEl = this.syncBtnEl.createSpan({ text: t("view.sync") });
      this.syncBtnEl.addEventListener("click", () => {
        this.plugin.openSyncModal({ autoStartIfReady: true });
      });
    }

    this.settingsBtnEl = actions.createEl("button", {
      cls: "gameeer-action-btn is-icon-only",
      attr: { type: "button", "aria-label": t("view.openSettings") },
    });
    const settingsIcon = this.settingsBtnEl.createSpan({ cls: "gameeer-btn-icon" });
    setIcon(settingsIcon, "settings");
    this.settingsBtnEl.addEventListener("click", () => {
      this.openPluginSettings();
    });

    // 2. Scrollable surface (banner + overview + toolbar + cover grid)
    const scrollArea = this.rootEl.createDiv({ cls: "gameeer-scroll" });
    this.bannerHostEl = scrollArea.createDiv({ cls: "gameeer-banner-host" });
    this.overviewHostEl = scrollArea.createDiv({ cls: "gameeer-overview-host" });
    this.filterHostEl = scrollArea.createDiv({ cls: "gameeer-toolbar-host" });
    this.gridHostEl = scrollArea.createDiv({ cls: "gameeer-grid-host" });

    // 3. Detail drawer overlay
    this.drawerBackdropEl = this.rootEl.createDiv({ cls: "gameeer-drawer-backdrop" });
    this.drawerBackdropEl.hidden = true;
    this.drawerBackdropEl.addEventListener("click", () => this.closeDetail());

    this.drawerEl = this.rootEl.createDiv({
      cls: "gameeer-drawer",
      attr: { role: "dialog", "aria-modal": "true", "aria-label": t("detail.title") },
    });
    this.drawerEl.hidden = true;
  }

  private isEditingSelectedDetail(): boolean {
    if (this.drawerEl.hidden || !this.selectedGameId) return false;
    const activeEl = this.containerEl.ownerDocument.activeElement;
    if (!activeEl || !this.drawerEl.contains(activeEl)) return false;
    const tag = activeEl.tagName;
    return tag === "TEXTAREA" || tag === "INPUT";
  }

  private renderAll(): void {
    this.updateSyncIndicator();
    this.renderBanner();
    this.renderOverview();
    this.renderToolbar();
    this.renderGrid();
    if (this.selectedGameId) {
      const canonicalId = this.plugin.resolveCanonicalGameId(this.selectedGameId);
      const target =
        this.plugin.library.games.find((g) => g.id === canonicalId) ??
        this.plugin.library.games.find((g) => g.id === this.selectedGameId);
      if (target) {
        const switchedTarget = target.id !== this.selectedGameId;
        this.selectedGameId = target.id;
        if (switchedTarget || !this.isEditingSelectedDetail()) {
          this.renderDetailDrawer(target);
        }
      } else {
        this.closeDetail();
      }
    }
  }

  private renderBanner(): void {
    this.bannerHostEl.empty();
    if (!Platform.isDesktop) return;
    const creds = loadDesktopCredentials();
    const expiredLabels: string[] = [];
    if (creds.psnNeedsReauth) expiredLabels.push("PlayStation");
    if (creds.xboxNeedsReauth) expiredLabels.push("Xbox");
    if (expiredLabels.length === 0) return;

    const banner = this.bannerHostEl.createDiv({ cls: "gameeer-reauth-banner" });
    const textWrap = banner.createDiv({ cls: "gameeer-reauth-text" });
    const iconEl = textWrap.createSpan({ cls: "gameeer-reauth-icon" });
    setIcon(iconEl, "alert-circle");
    textWrap.createSpan({
      text: t("view.reauthBanner", {
        platforms: expiredLabels.join(t("view.listSeparator")),
      }),
    });

    const expiredPlatforms: GamePlatform[] = [];
    if (creds.psnNeedsReauth) expiredPlatforms.push("psn");
    if (creds.xboxNeedsReauth) expiredPlatforms.push("xbox");

    const actionBtn = banner.createEl("button", {
      cls: "gameeer-reauth-btn",
      text: t("view.reauthAction"),
      attr: { type: "button" },
    });
    actionBtn.addEventListener("click", () => {
      this.openPluginSettings(expiredPlatforms.length === 1 ? expiredPlatforms[0] : undefined);
    });
  }

  private getMinPlaytimeMinutes(): number {
    const raw = this.plugin.settings.minPlaytimeMinutes;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  }

  private isBelowPlaytimeThreshold(game: GameRecord): boolean {
    if (game.status !== "untagged") return false;
    const minMinutes = this.getMinPlaytimeMinutes();
    const hours = game.playtimeHours || 0;
    if (minMinutes <= 0) {
      return hours <= 0;
    }
    return Math.round(hours * 60) <= minMinutes;
  }

  private renderOverview(): void {
    this.overviewHostEl.empty();
    const games = this.plugin.library.games;
    const totalHours = games.reduce((sum, g) => sum + (g.playtimeHours || 0), 0);
    const hideLow = this.plugin.settings.hideZeroPlaytime;
    const playedCount = games.filter(
      (g) => !(hideLow && this.isBelowPlaytimeThreshold(g))
    ).length;
    const completedCount = games.filter((g) => g.status === "completed").length;

    const overview = this.overviewHostEl.createEl("button", {
      cls: "gameeer-overview is-interactive",
      attr: {
        type: "button",
        "aria-label": t("view.openStats"),
      },
    });
    overview.addEventListener("click", () => {
      new StatsDashboardModal(this.app, this.plugin, playedCount, (gameId) => {
        this.openDetail(gameId);
      }).open();
    });

    const totalBlock = overview.createDiv({ cls: "gameeer-stat-block" });
    totalBlock.createDiv({ cls: "gameeer-stat-caption", text: t("view.statTotalPlaytime") });
    totalBlock.createDiv({ cls: "gameeer-stat-value", text: formatHours(totalHours) });

    const countBlock = overview.createDiv({ cls: "gameeer-stat-block" });
    countBlock.createDiv({ cls: "gameeer-stat-caption", text: t("view.statGamesPlayed") });
    countBlock.createDiv({
      cls: "gameeer-stat-value",
      text: t("view.gamesCount", { count: playedCount }),
    });

    const doneBlock = overview.createDiv({ cls: "gameeer-stat-block gameeer-stat-done" });
    doneBlock.createDiv({ cls: "gameeer-stat-caption", text: t("view.statCompleted") });
    doneBlock.createDiv({
      cls: "gameeer-stat-value",
      text: t("view.gamesCount", { count: completedCount }),
    });

    const expandIcon = overview.createSpan({ cls: "gameeer-overview-chevron" });
    expandIcon.setAttribute("aria-hidden", "true");
    setIcon(expandIcon, "chevron-right");
  }

  private renderToolbar(): void {
    this.filterHostEl.empty();
    const toolbar = this.filterHostEl.createDiv({ cls: "gameeer-toolbar" });

    // Row 1: status segmented control + search & sort
    const rowTop = toolbar.createDiv({ cls: "gameeer-toolbar-row" });

    const statusTabs = rowTop.createDiv({
      cls: "gameeer-segmented",
      attr: { role: "tablist" },
    });
    for (const tabKey of STATUS_TAB_KEYS) {
      const btn = statusTabs.createEl("button", {
        cls: `gameeer-seg-btn${this.statusFilter === tabKey ? " is-active" : ""}`,
        text: getStatusLabel(tabKey),
        attr: {
          type: "button",
          role: "tab",
          "aria-selected": String(this.statusFilter === tabKey),
        },
      });
      btn.addEventListener("click", () => {
        this.statusFilter = tabKey;
        this.renderToolbar();
        this.renderGrid();
      });
    }

    const controls = rowTop.createDiv({ cls: "gameeer-toolbar-controls" });

    // Search input
    const searchWrap = controls.createDiv({ cls: "gameeer-search-wrap" });
    const searchIcon = searchWrap.createSpan({ cls: "gameeer-search-icon" });
    setIcon(searchIcon, "search");
    const searchInput = searchWrap.createEl("input", {
      cls: "gameeer-search-input",
      attr: {
        type: "search",
        placeholder: t("view.searchPlaceholder"),
      },
    });
    searchInput.value = this.searchQuery;
    searchInput.addEventListener("input", () => {
      const nextValue = searchInput.value;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchQuery = nextValue.trim().toLowerCase();
        this.updatePlatformChipCounts();
        this.renderGrid();
      }, 120);
    });

    // Sort dropdown trigger (uses Obsidian themed Menu instead of native macOS select)
    const sortBtn = controls.createEl("button", {
      cls: "gameeer-sort-btn",
      attr: { type: "button" },
    });
    sortBtn.createSpan({ cls: "gameeer-sort-label", text: getSortLabel(this.sortBy) });
    const chevron = sortBtn.createSpan({ cls: "gameeer-sort-chevron" });
    setIcon(chevron, "chevron-down");
    sortBtn.addEventListener("click", (evt: MouseEvent) => {
      evt.stopPropagation();
      const menu = new Menu();
      if (typeof menu.setUseNativeMenu === "function") {
        menu.setUseNativeMenu(false);
      }
      for (const sortKey of SORT_OPTION_KEYS) {
        menu.addItem((item) => {
          item
            .setTitle(getSortLabel(sortKey))
            .setChecked(sortKey === this.sortBy)
            .onClick(() => {
              if (this.sortBy === sortKey) return;
              this.sortBy = sortKey;
              this.renderToolbar();
              this.renderGrid();
            });
        });
      }
      const rect = sortBtn.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    });

    // Row 2: platform filter chips + zero-playtime toggle hint
    const rowBottom = toolbar.createDiv({ cls: "gameeer-toolbar-subrow" });
    const chips = rowBottom.createDiv({ cls: "gameeer-chips" });

    this.chipCountEls.clear();
    const chipCounts = this.computePlatformCounts();

    for (const chipKey of PLATFORM_CHIP_KEYS) {
      const btn = chips.createEl("button", {
        cls: `gameeer-chip${this.platformFilter === chipKey ? " is-active" : ""}`,
        attr: { type: "button" },
      });
      btn.createSpan({ text: getPlatformChipLabel(chipKey) });
      const countEl = btn.createSpan({
        cls: "gameeer-chip-count",
        text: String(chipCounts[chipKey]),
      });
      this.chipCountEls.set(chipKey, countEl);
      btn.addEventListener("click", () => {
        this.platformFilter = chipKey;
        this.renderToolbar();
        this.renderGrid();
      });
    }

    const hiddenCandidateCount = this.plugin.library.games.filter((g) =>
      this.isBelowPlaytimeThreshold(g)
    ).length;

    if (hiddenCandidateCount > 0) {
      const minMinutes = this.getMinPlaytimeMinutes();
      const isHidden = this.plugin.settings.hideZeroPlaytime;
      const toggleText =
        minMinutes > 0
          ? isHidden
            ? t("view.hiddenUnderMin", { count: hiddenCandidateCount, minutes: minMinutes })
            : t("view.hideUnderMin", { count: hiddenCandidateCount, minutes: minMinutes })
          : isHidden
            ? t("view.hiddenZero", { count: hiddenCandidateCount })
            : t("view.hideZero", { count: hiddenCandidateCount });

      const toggleBtn = rowBottom.createEl("button", {
        cls: "gameeer-text-toggle",
        type: "button",
        text: toggleText,
      });
      toggleBtn.addEventListener("click", () => {
        void (async () => {
          this.plugin.settings.hideZeroPlaytime = !this.plugin.settings.hideZeroPlaytime;
          await this.plugin.saveSettings();
          this.renderAll();
        })();
      });
    }
  }

  private computePlatformCounts(): Record<"all" | GamePlatform, number> {
    const hideLow = this.plugin.settings.hideZeroPlaytime;
    const q = this.searchQuery;
    const counts: Record<"all" | GamePlatform, number> = {
      all: 0,
      steam: 0,
      psn: 0,
      switch: 0,
      xbox: 0,
    };

    for (const game of this.plugin.library.games) {
      if (hideLow && this.isBelowPlaytimeThreshold(game)) {
        continue;
      }
      if (this.statusFilter !== "all" && game.status !== this.statusFilter) {
        continue;
      }
      if (q) {
        const hay = `${game.title} ${game.genres.join(" ")} ${game.shortReview}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      counts.all += 1;
      const plats = new Set(game.platforms.map((p) => p.platform));
      for (const plat of plats) {
        counts[plat] += 1;
      }
    }

    return counts;
  }

  private updatePlatformChipCounts(): void {
    const counts = this.computePlatformCounts();
    for (const [key, el] of this.chipCountEls) {
      el.setText(String(counts[key]));
    }
  }

  private getFilteredGames(): GameRecord[] {
    const hideLow = this.plugin.settings.hideZeroPlaytime;
    const q = this.searchQuery;

    const list = this.plugin.library.games.filter((game) => {
      if (hideLow && this.isBelowPlaytimeThreshold(game)) {
        return false;
      }
      if (this.statusFilter !== "all" && game.status !== this.statusFilter) {
        return false;
      }
      if (
        this.platformFilter !== "all" &&
        !game.platforms.some((p) => p.platform === this.platformFilter)
      ) {
        return false;
      }
      if (q) {
        const hay = `${game.title} ${game.genres.join(" ")} ${game.shortReview}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      switch (this.sortBy) {
        case "playtime":
          return (b.playtimeHours || 0) - (a.playtimeHours || 0);
        case "playtime2Weeks":
          return (
            (b.playtime2WeeksHours || 0) - (a.playtime2WeeksHours || 0) ||
            (b.playtimeHours || 0) - (a.playtimeHours || 0)
          );
        case "releaseYear":
          return (b.releaseYear || 0) - (a.releaseYear || 0);
        case "rating":
          return (b.rating || 0) - (a.rating || 0) || (b.playtimeHours || 0) - (a.playtimeHours || 0);
        case "lastPlayed":
        default: {
          const tA = a.lastPlayedAt || "";
          const tB = b.lastPlayedAt || "";
          if (tA !== tB) return tB.localeCompare(tA);
          return (b.playtimeHours || 0) - (a.playtimeHours || 0);
        }
      }
    });

    return list;
  }

  private renderGrid(): void {
    this.gridHostEl.empty();
    const allGames = this.plugin.library.games;
    const filtered = this.getFilteredGames();

    if (allGames.length === 0) {
      const empty = this.gridHostEl.createDiv({ cls: "gameeer-empty" });
      empty.createDiv({ cls: "gameeer-empty-title", text: t("view.emptyTitle") });
      if (Platform.isDesktop) {
        const creds = loadDesktopCredentials();
        const hasCreds = Boolean(
          (creds.steamId && creds.steamApiKey) ||
            creds.psnNpsso ||
            creds.psnTokens?.refreshToken ||
            creds.nintendoTokens?.sessionToken ||
            creds.xboxTokens?.refreshToken
        );
        empty.createDiv({
          cls: "gameeer-empty-desc",
          text: hasCreds ? t("view.emptyHasCredsDesc") : t("view.emptyNoCredsDesc"),
        });
        const btn = empty.createEl("button", {
          cls: "gameeer-primary-btn",
          text: hasCreds ? t("view.emptySyncNow") : t("view.emptyOpenSettings"),
          attr: { type: "button" },
        });
        btn.addEventListener("click", () => {
          if (hasCreds) {
            this.plugin.openSyncModal({ autoStartIfReady: true });
          } else {
            this.plugin.openSyncModal({ autoStartIfReady: false });
          }
        });
      } else {
        empty.createDiv({
          cls: "gameeer-empty-desc",
          text: t("view.emptyMobileDesc"),
        });
      }
      return;
    }

    if (filtered.length === 0) {
      const empty = this.gridHostEl.createDiv({ cls: "gameeer-empty" });
      empty.createDiv({ cls: "gameeer-empty-title", text: t("view.filterEmptyTitle") });
      empty.createDiv({
        cls: "gameeer-empty-desc",
        text: t("view.filterEmptyDesc"),
      });
      return;
    }

    const grid = this.gridHostEl.createDiv({ cls: "gameeer-grid" });
    const frag = createFragment();

    for (const game of filtered) {
      const card = this.createGameCard(game);
      frag.appendChild(card);
    }

    grid.appendChild(frag);
  }

  private createGameCard(game: GameRecord): HTMLElement {
    const card = createEl("article", {
      cls: "gameeer-card",
      attr: { tabindex: "0", role: "button" },
    });

    card.addEventListener("click", () => this.openDetail(game.id));
    card.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        this.openDetail(game.id);
      }
    });

    // Cover slot (2/3 vertical ratio)
    const coverSlot = card.createDiv({ cls: "gameeer-cover-slot" });
    const coverBox = coverSlot.createDiv({ cls: "gameeer-cover" });
    this.renderCoverMedia(coverBox, game);
    if (game.status === "completed") {
      coverBox.createSpan({ cls: "gameeer-cover-completed", text: getStatusLabel("completed") });
    }

    // Compact metadata below cover
    const info = card.createDiv({ cls: "gameeer-card-info" });
    info.createDiv({
      cls: "gameeer-card-title",
      text: game.title,
    });

    const metaRow = info.createDiv({ cls: "gameeer-card-meta" });
    metaRow.createSpan({
      cls: "gameeer-card-hours",
      text: formatHours(game.playtimeHours),
    });

    const badgeGroup = metaRow.createSpan({ cls: "gameeer-card-badges" });
    const uniquePlatforms = Array.from(new Set(game.platforms.map((p) => p.platform)));
    for (const plat of uniquePlatforms) {
      badgeGroup.createSpan({
        cls: `gameeer-plat-tag is-${plat}`,
        text: plat === "psn" ? "PS" : PLATFORM_LABELS[plat],
      });
    }

    if (game.status !== "untagged" && game.status !== "completed") {
      badgeGroup.createSpan({
        cls: `gameeer-status-tag is-${game.status}`,
        text: getStatusLabel(game.status),
      });
    }

    // If merged across multiple distinct platforms, show concise per-platform breakdown
    if (uniquePlatforms.length > 1) {
      const hoursByPlat = new Map<GamePlatform, number>();
      for (const p of game.platforms) {
        hoursByPlat.set(p.platform, (hoursByPlat.get(p.platform) ?? 0) + (p.playtimeHours || 0));
      }
      const splitText = uniquePlatforms
        .map(
          (plat) =>
            `${plat === "psn" ? "PS" : PLATFORM_LABELS[plat]} ${formatHours(
              hoursByPlat.get(plat) ?? 0
            )}`
        )
        .join(" · ");
      info.createDiv({ cls: "gameeer-card-split", text: splitText });
    }

    return card;
  }

  private renderCoverMedia(container: HTMLElement, game: GameRecord): void {
    const showPlaceholder = () => {
      for (const child of Array.from(container.children)) {
        if (!child.classList.contains("gameeer-cover-completed")) {
          child.remove();
        }
      }
      container.addClass("is-placeholder");
      const firstPlat = game.platforms[0]?.platform;
      const badge = createDiv({
        cls: "gameeer-ph-badge",
        text: firstPlat ? PLATFORM_LABELS[firstPlat] : "GAME",
      });
      const title = createDiv({
        cls: "gameeer-ph-title",
        text: game.title,
      });
      container.prepend(badge, title);
    };

    const sources: string[] = [];
    if (this.plugin.settings.saveCoversLocally && game.localCoverPath) {
      sources.push(this.app.vault.adapter.getResourcePath(game.localCoverPath));
    }
    if (game.coverUrl) {
      sources.push(game.coverUrl);
    }
    if (game.fallbackCoverUrl && game.fallbackCoverUrl !== game.coverUrl) {
      sources.push(game.fallbackCoverUrl);
    }

    if (sources.length === 0) {
      showPlaceholder();
      return;
    }

    let sourceIndex = 0;
    const img = container.createEl("img", {
      cls: "gameeer-cover-img",
      attr: {
        src: sources[0],
        alt: game.title,
        loading: "lazy",
        decoding: "async",
      },
    });

    img.addEventListener("error", () => {
      sourceIndex += 1;
      if (sourceIndex < sources.length) {
        img.src = sources[sourceIndex];
        return;
      }
      showPlaceholder();
    });
  }

  private openDetail(gameId: string): void {
    const game = this.plugin.library.games.find((g) => g.id === gameId);
    if (!game) return;
    this.selectedGameId = gameId;
    this.drawerBackdropEl.hidden = false;
    this.drawerEl.hidden = false;
    this.renderDetailDrawer(game);
  }

  private closeDetail(): void {
    this.selectedGameId = null;
    this.drawerBackdropEl.hidden = true;
    this.drawerEl.hidden = true;
    this.drawerEl.empty();
  }

  private renderDetailDrawer(game: GameRecord): void {
    this.drawerEl.empty();

    // Header
    const head = this.drawerEl.createDiv({ cls: "gameeer-drawer-head" });
    head.createSpan({ cls: "gameeer-drawer-head-label", text: t("detail.title") });
    const closeBtn = head.createEl("button", {
      cls: "gameeer-icon-btn",
      attr: { type: "button", "aria-label": t("detail.close") },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.closeDetail());

    const body = this.drawerEl.createDiv({ cls: "gameeer-drawer-body" });

    // Top section: cover + basic facts
    const hero = body.createDiv({ cls: "gameeer-detail-hero" });
    const coverWrap = hero.createDiv({ cls: "gameeer-detail-cover" });
    this.renderCoverMedia(coverWrap, game);

    const heroInfo = hero.createDiv({ cls: "gameeer-detail-info" });
    heroInfo.createEl("h3", { cls: "gameeer-detail-title", text: game.title });

    const subMeta: string[] = [];
    const platNames = Array.from(
      new Set(game.platforms.map((p) => PLATFORM_LABELS[p.platform]))
    );
    if (platNames.length > 0) subMeta.push(platNames.join(" / "));
    if (game.releaseYear) subMeta.push(t("detail.releaseYear", { year: game.releaseYear }));
    if (game.summary?.developers?.length) subMeta.push(game.summary.developers[0]);
    if (subMeta.length > 0) {
      heroInfo.createDiv({ cls: "gameeer-detail-sub", text: subMeta.join(" · ") });
    }

    if (game.genres.length > 0) {
      const genreRow = heroInfo.createDiv({ cls: "gameeer-detail-genres" });
      for (const genre of game.genres.slice(0, 5)) {
        genreRow.createSpan({ cls: "gameeer-genre-pill", text: genre });
      }
    }

    // Key metrics grid
    const statsGrid = body.createDiv({ cls: "gameeer-detail-stats" });
    const addMetric = (label: string, val: string) => {
      const box = statsGrid.createDiv({ cls: "gameeer-metric-box" });
      box.createDiv({ cls: "gameeer-metric-label", text: label });
      box.createDiv({ cls: "gameeer-metric-val", text: val });
    };
    addMetric(t("detail.metricPlaytime"), formatHours(game.playtimeHours));
    if (game.playtime2WeeksHours > 0) {
      addMetric(t("detail.metricRecent"), formatHours(game.playtime2WeeksHours));
    }
    addMetric(t("detail.metricLastPlayed"), formatDateShort(game.lastPlayedAt));
    if (game.summary?.metacriticScore) {
      addMetric(t("detail.metricMetacritic"), String(game.summary.metacriticScore));
    }

    // Platform breakdown
    const hasManualEntry = game.platforms.some((p) => isManualPlatformEntry(p.externalId));
    if (game.platforms.length > 1 || hasManualEntry) {
      const platSec = body.createDiv({ cls: "gameeer-detail-section" });
      platSec.createDiv({ cls: "gameeer-section-title", text: t("detail.sectionPlatforms") });
      const platList = platSec.createDiv({ cls: "gameeer-plat-list" });
      for (const entry of game.platforms) {
        const row = platList.createDiv({ cls: "gameeer-plat-row" });
        const left = row.createDiv({ cls: "gameeer-plat-row-left" });
        left.createSpan({
          cls: "gameeer-plat-row-name",
          text: PLATFORM_LABELS[entry.platform],
        });
        if (entry.title && entry.title !== game.title) {
          left.createSpan({
            cls: "gameeer-plat-row-sub",
            text: entry.title,
          });
        }
        const right = row.createDiv({ cls: "gameeer-plat-row-right" });
        if (isManualPlatformEntry(entry.externalId)) {
          const editWrap = right.createDiv({ cls: "gameeer-hours-edit" });
          const hoursInput = editWrap.createEl("input", {
            cls: "gameeer-hours-input",
            attr: { type: "number", min: "0", step: "0.5" },
          });
          hoursInput.value = String(entry.playtimeHours || 0);
          editWrap.createSpan({ cls: "gameeer-hours-unit", text: "h" });

          const commitHours = async () => {
            const parsed = Number(hoursInput.value);
            if (!Number.isFinite(parsed) || parsed < 0) {
              hoursInput.value = String(entry.playtimeHours || 0);
              return;
            }
            if (Math.round(parsed * 10) / 10 === entry.playtimeHours) return;
            const ok = await this.plugin.updatePlatformHours(
              game.id,
              entry.platform,
              entry.externalId,
              parsed
            );
            if (ok) {
              new Notice(
                t("detail.platformHoursUpdated", {
                  platform: PLATFORM_LABELS[entry.platform],
                  hours: formatHours(parsed),
                })
              );
            }
          };

          hoursInput.addEventListener("blur", () => {
            void commitHours();
          });
          hoursInput.addEventListener("keydown", (evt: KeyboardEvent) => {
            if (evt.key === "Enter") {
              evt.preventDefault();
              hoursInput.blur();
            }
          });
        } else {
          right.createSpan({
            cls: "gameeer-plat-row-val",
            text: formatHours(entry.playtimeHours),
          });
        }
        if (game.platforms.length > 1) {
          const splitBtn = right.createEl("button", {
            cls: "gameeer-split-btn",
            text: t("detail.split"),
            attr: { type: "button" },
          });
          splitBtn.addEventListener("click", () => {
            void (async () => {
              const ok = await this.plugin.splitGamePlatform(
                game.id,
                entry.platform,
                entry.externalId
              );
              if (ok) {
                new Notice(t("detail.splitNotice", { title: entry.title }));
              }
            })();
          });
        }
      }
    }

    // Lightweight achievement / trophy summary
    if (game.trophySummary && game.trophySummary.total > 0) {
      const trophy = game.trophySummary;
      const trophySec = body.createDiv({ cls: "gameeer-detail-section" });
      const headRow = trophySec.createDiv({ cls: "gameeer-trophy-head" });
      headRow.createSpan({ cls: "gameeer-section-title", text: t("detail.sectionAchievements") });
      const summaryParts = [`${trophy.unlocked} / ${trophy.total} (${trophy.percentage}%)`];
      if (trophy.platinum && trophy.platinum > 0) {
        summaryParts.push(t("detail.platinum", { count: trophy.platinum }));
      }
      headRow.createSpan({
        cls: "gameeer-trophy-meta",
        text: summaryParts.join(" · "),
      });
      const bar = trophySec.createDiv({ cls: "gameeer-trophy-bar" });
      const fill = bar.createDiv({ cls: "gameeer-trophy-fill" });
      fill.setCssStyles({ width: `${Math.min(100, Math.max(0, trophy.percentage))}%` });
    }

    // Summary description
    if (game.summary?.description) {
      const descSec = body.createDiv({ cls: "gameeer-detail-section" });
      descSec.createDiv({ cls: "gameeer-section-title", text: t("detail.sectionSummary") });
      descSec.createDiv({ cls: "gameeer-detail-desc", text: game.summary.description });
    }

    // Personal record section
    const personalSec = body.createDiv({ cls: "gameeer-detail-section gameeer-personal" });
    personalSec.createDiv({ cls: "gameeer-section-title", text: t("detail.sectionPersonal") });

    // 1. Status buttons
    const statusRow = personalSec.createDiv({ cls: "gameeer-status-picker" });
    const allStatuses: GameStatus[] = ["playing", "completed", "paused", "wishlist", "untagged"];
    for (const st of allStatuses) {
      const btn = statusRow.createEl("button", {
        cls: `gameeer-status-btn${game.status === st ? " is-active" : ""}`,
        text: getStatusLabel(st),
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        void (async () => {
          await this.plugin.updateUserGameFields(game.id, { status: st });
          this.renderAll();
        })();
      });
    }

    // 2. Rating (0-5 stars)
    const ratingRow = personalSec.createDiv({ cls: "gameeer-rating-row" });
    ratingRow.createSpan({ cls: "gameeer-field-label", text: t("detail.ratingLabel") });
    const starsWrap = ratingRow.createDiv({ cls: "gameeer-stars" });
    for (let i = 1; i <= 5; i += 1) {
      const starBtn = starsWrap.createEl("button", {
        cls: `gameeer-star-btn${i <= game.rating ? " is-filled" : ""}`,
        text: i <= game.rating ? "★" : "☆",
        attr: {
          type: "button",
          "aria-label": t("detail.rateStars", { count: i }),
          "aria-pressed": String(i <= game.rating),
        },
      });
      starBtn.addEventListener("click", () => {
        void (async () => {
          const nextRating = game.rating === i ? 0 : i;
          await this.plugin.updateUserGameFields(game.id, { rating: nextRating });
          this.renderAll();
        })();
      });
    }
    ratingRow.createSpan({
      cls: "gameeer-rating-text",
      text: game.rating > 0 ? `${game.rating} / 5` : t("detail.unrated"),
    });

    // 3. Short review with @ / [[ note mention autocomplete and linked note chips
    const reviewWrap = personalSec.createDiv({ cls: "gameeer-review-wrap" });
    reviewWrap.createDiv({ cls: "gameeer-field-label", text: t("detail.shortReviewLabel") });
    const reviewBox = reviewWrap.createDiv({ cls: "gameeer-review-box" });
    const textarea = reviewBox.createEl("textarea", {
      cls: "gameeer-review-input",
      attr: { rows: "3", placeholder: t("detail.shortReviewPlaceholder") },
    });
    textarea.value = game.shortReview || "";

    const suggestEl = reviewBox.createDiv({ cls: "gameeer-review-suggest" });
    suggestEl.hidden = true;

    const linksRow = reviewWrap.createDiv({ cls: "gameeer-review-links" });
    linksRow.hidden = true;

    const saveHint = reviewWrap.createDiv({ cls: "gameeer-save-hint" });
    let lastSavedReview = (game.shortReview || "").trim();
    let activeTrigger: ReviewMentionTrigger | null = null;
    let suggestMatches: TFile[] = [];
    let suggestActiveIdx = 0;

    const saveReview = async () => {
      const trimmed = textarea.value.trim();
      if (trimmed === lastSavedReview) return;
      lastSavedReview = trimmed;
      await this.plugin.updateUserGameFields(game.id, { shortReview: trimmed });
      saveHint.textContent = t("detail.saved");
      window.setTimeout(() => {
        if (saveHint.isConnected) saveHint.textContent = "";
      }, 1500);
    };

    const renderLinkedNotes = () => {
      linksRow.empty();
      const links = extractReviewWikiLinks(textarea.value);
      const resolvedPaths = new Set<string>();

      const items: Array<{ label: string; linkTarget: string; missing: boolean; titleAttr: string }> = [];
      for (const link of links) {
        const dest = link.filePart
          ? this.app.metadataCache.getFirstLinkpathDest(link.filePart, "")
          : null;
        if (dest) resolvedPaths.add(dest.path);
        items.push({
          label: link.displayLabel,
          linkTarget: link.linkTarget,
          missing: !dest,
          titleAttr: dest ? dest.path : link.linkTarget,
        });
      }

      // Backward compatibility: surface legacy game.notePath if file still exists and is not already linked
      if (game.notePath && !resolvedPaths.has(game.notePath)) {
        const legacyFile = this.app.vault.getAbstractFileByPath(game.notePath);
        if (legacyFile instanceof TFile) {
          items.push({
            label: legacyFile.basename,
            linkTarget: legacyFile.path,
            missing: false,
            titleAttr: legacyFile.path,
          });
        }
      }

      if (items.length === 0) {
        linksRow.hidden = true;
        return;
      }

      linksRow.hidden = false;
      for (const item of items) {
        const chip = linksRow.createEl("button", {
          cls: `gameeer-review-link-chip${item.missing ? " is-missing" : ""}`,
          attr: { type: "button", title: item.titleAttr },
        });
        const iconSpan = chip.createSpan({ cls: "gameeer-btn-icon" });
        setIcon(iconSpan, "file-text");
        chip.createSpan({ cls: "gameeer-review-link-label", text: item.label });
        chip.addEventListener("click", () => {
          void this.app.workspace.openLinkText(item.linkTarget, "", false);
        });
      }
    };

    const closeSuggest = () => {
      activeTrigger = null;
      suggestMatches = [];
      suggestActiveIdx = 0;
      suggestEl.hidden = true;
      suggestEl.empty();
    };

    const searchMarkdownNotes = (query: string): TFile[] => {
      const files = this.app.vault.getMarkdownFiles();
      const q = query.trim().toLowerCase();
      if (!q) {
        return [...files].sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, 8);
      }

      const scored: Array<{ file: TFile; score: number }> = [];
      for (const file of files) {
        const base = file.basename.toLowerCase();
        const full = file.path.toLowerCase();
        let score = 0;
        if (base === q) score = 4;
        else if (base.startsWith(q)) score = 3;
        else if (base.includes(q)) score = 2;
        else if (full.includes(q)) score = 1;
        if (score > 0) scored.push({ file, score });
      }

      scored.sort((a, b) => b.score - a.score || b.file.stat.mtime - a.file.stat.mtime);
      return scored.slice(0, 8).map((entry) => entry.file);
    };

    const applySuggestFile = (file: TFile) => {
      if (!activeTrigger) return;
      const cursorPos = textarea.selectionStart ?? textarea.value.length;
      const before = textarea.value.slice(0, activeTrigger.start);
      let after = textarea.value.slice(cursorPos);
      if (activeTrigger.trigger === "[[" && after.startsWith("]]")) {
        after = after.slice(2);
      }
      const linktext = this.app.metadataCache.fileToLinktext(file, "");
      const inserted = `[[${linktext}]]`;
      textarea.value = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;
      textarea.setSelectionRange(nextCursor, nextCursor);
      textarea.focus();
      closeSuggest();
      renderLinkedNotes();
      void saveReview();
    };

    const renderSuggestList = () => {
      suggestEl.empty();
      if (suggestMatches.length === 0) {
        suggestEl.createDiv({
          cls: "gameeer-review-suggest-empty",
          text: t("detail.noteSuggestEmpty"),
        });
        suggestEl.hidden = false;
        return;
      }

      suggestMatches.forEach((file, idx) => {
        const itemBtn = suggestEl.createEl("button", {
          cls: `gameeer-review-suggest-item${idx === suggestActiveIdx ? " is-active" : ""}`,
          attr: { type: "button" },
        });
        itemBtn.createSpan({ cls: "gameeer-review-suggest-title", text: file.basename });
        const folderPath = file.parent && file.parent.path ? file.parent.path : "";
        if (folderPath) {
          itemBtn.createSpan({ cls: "gameeer-review-suggest-path", text: folderPath });
        }
        itemBtn.addEventListener("mousedown", (e) => {
          e.preventDefault();
          applySuggestFile(file);
        });
      });
      suggestEl.hidden = false;
    };

    const updateSuggest = () => {
      const cursorPos = textarea.selectionStart ?? textarea.value.length;
      const trigger = findReviewMentionTrigger(textarea.value, cursorPos);
      if (!trigger) {
        closeSuggest();
        return;
      }
      activeTrigger = trigger;
      suggestMatches = searchMarkdownNotes(trigger.query);
      suggestActiveIdx = 0;
      renderSuggestList();
    };

    textarea.addEventListener("input", () => {
      renderLinkedNotes();
      updateSuggest();
    });

    textarea.addEventListener("click", () => {
      updateSuggest();
    });

    textarea.addEventListener("keydown", (e) => {
      if (suggestEl.hidden) return;
      if (e.key === "ArrowDown") {
        if (suggestMatches.length > 0) {
          e.preventDefault();
          suggestActiveIdx = (suggestActiveIdx + 1) % suggestMatches.length;
          renderSuggestList();
        }
      } else if (e.key === "ArrowUp") {
        if (suggestMatches.length > 0) {
          e.preventDefault();
          suggestActiveIdx = (suggestActiveIdx - 1 + suggestMatches.length) % suggestMatches.length;
          renderSuggestList();
        }
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (suggestMatches.length > 0) {
          e.preventDefault();
          applySuggestFile(suggestMatches[suggestActiveIdx]);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeSuggest();
      }
    });

    textarea.addEventListener("blur", () => {
      closeSuggest();
      void saveReview();
    });

    renderLinkedNotes();

    // 4. Manual merge toggle
    const noteRow = personalSec.createDiv({ cls: "gameeer-note-row" });

    const mergeToggleBtn = noteRow.createEl("button", {
      cls: "gameeer-note-btn",
      attr: { type: "button" },
    });
    const mergeIcon = mergeToggleBtn.createSpan({ cls: "gameeer-btn-icon" });
    setIcon(mergeIcon, "git-merge");
    mergeToggleBtn.createSpan({ text: t("detail.mergeDuplicates") });

    const mergePanel = personalSec.createDiv({ cls: "gameeer-merge-panel" });
    mergePanel.hidden = true;

    const renderMergeCandidates = (keyword: string) => {
      listEl.empty();
      const q = keyword.trim().toLowerCase();
      const candidates = this.plugin.library.games
        .filter((other) => other.id !== game.id)
        .filter((other) => {
          if (!q) return true;
          const hay = `${other.title} ${other.platforms.map((p) => p.title).join(" ")}`.toLowerCase();
          return hay.includes(q);
        })
        .sort((a, b) => (b.playtimeHours || 0) - (a.playtimeHours || 0))
        .slice(0, 12);

      if (candidates.length === 0) {
        listEl.createDiv({
          cls: "gameeer-merge-empty",
          text: q ? t("detail.mergeNoMatch") : t("detail.mergeNoCandidates"),
        });
        return;
      }

      for (const other of candidates) {
        const itemBtn = listEl.createEl("button", {
          cls: "gameeer-merge-item",
          attr: { type: "button" },
        });
        itemBtn.createSpan({ cls: "gameeer-merge-item-title", text: other.title });
        const plats = Array.from(
          new Set(other.platforms.map((p) => (p.platform === "psn" ? "PS" : PLATFORM_LABELS[p.platform])))
        ).join(" / ");
        itemBtn.createSpan({
          cls: "gameeer-merge-item-meta",
          text: `${plats} · ${formatHours(other.playtimeHours)}`,
        });
        itemBtn.addEventListener("click", () => {
          void (async () => {
            const merged = await this.plugin.mergeGames(game.id, other.id);
            if (merged) {
              new Notice(t("detail.mergedNotice", { source: other.title, target: merged.title }));
            }
          })();
        });
      }
    };

    mergePanel.createDiv({
      cls: "gameeer-merge-hint",
      text: t("detail.mergeHint"),
    });
    const mergeSearch = mergePanel.createEl("input", {
      cls: "gameeer-merge-input",
      attr: { type: "search", placeholder: t("detail.mergeSearchPlaceholder") },
    });
    const listEl = mergePanel.createDiv({ cls: "gameeer-merge-list" });

    mergeSearch.addEventListener("input", () => {
      renderMergeCandidates(mergeSearch.value);
    });

    mergeToggleBtn.addEventListener("click", () => {
      mergePanel.hidden = !mergePanel.hidden;
      if (!mergePanel.hidden) {
        mergeSearch.value = "";
        renderMergeCandidates("");
        mergeSearch.focus();
      }
    });
  }

  private openPluginSettings(platform?: GamePlatform): void {
    this.plugin.openSettings(platform);
  }
}
