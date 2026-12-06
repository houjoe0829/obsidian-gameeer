import { App, Modal, Notice, requestUrl } from "obsidian";
import { t } from "./i18n";
import type GameeerPlugin from "./main";
import { GamePlatform, GameStatus, PLATFORM_LABELS } from "./types";

interface BangumiSubject {
  id?: number;
  name?: string;
  name_cn?: string;
  date?: string;
  summary?: string;
  images?: {
    large?: string;
    common?: string;
    medium?: string;
    small?: string;
  };
  meta_tags?: string[];
}

interface GameSearchCandidate {
  externalId: string;
  title: string;
  subtitle?: string;
  releaseYear?: number;
  coverUrl: string;
  genres: string[];
  description: string;
}

const IGNORED_META_TAGS = new Set([
  "游戏",
  "NS",
  "NS2",
  "Switch",
  "Nintendo Switch",
  "PS4",
  "PS5",
  "PC",
  "Steam",
  "Xbox",
  "Xbox Series X/S",
  "Xbox One",
  "iOS",
  "Android",
  "Web",
  "GBA",
  "NDS",
  "3DS",
  "Wii",
  "Wii U",
  "PSP",
  "PSV",
]);

function getStatusLabel(status: GameStatus): string {
  switch (status) {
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

async function searchBangumiGames(keyword: string): Promise<GameSearchCandidate[]> {
  const resp = await requestUrl({
    url: "https://api.bgm.tv/v0/search/subjects?limit=6",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Gameeer-Obsidian/0.1 (https://github.com/houjoe0829/obsidian-gameeer)",
    },
    body: JSON.stringify({
      keyword,
      filter: { type: [4] },
    }),
    throw: false,
  });

  if (resp.status !== 200) {
    throw new Error(t("modal.searchFailed", { status: resp.status }));
  }

  const json = resp.json as { data?: BangumiSubject[] };
  const list = json.data ?? [];
  const results: GameSearchCandidate[] = [];

  for (const item of list) {
    const title = (item.name_cn || item.name || "").trim();
    if (!title) continue;
    const yearMatch = (item.date || "").match(/^(\d{4})/);
    const releaseYear = yearMatch ? Number(yearMatch[1]) : undefined;
    const coverUrl =
      item.images?.large || item.images?.common || item.images?.medium || "";
    const genres = (item.meta_tags ?? [])
      .filter((tag) => tag && !IGNORED_META_TAGS.has(tag))
      .slice(0, 4);
    const description = (item.summary || "")
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    results.push({
      externalId: item.id ? `bgm-${item.id}` : `manual-${Date.now()}`,
      title,
      subtitle: item.name_cn && item.name && item.name_cn !== item.name ? item.name : undefined,
      releaseYear,
      coverUrl,
      genres,
      description,
    });
  }

  return results;
}

export class AddGameModal extends Modal {
  private plugin: GameeerPlugin;
  private onAdded?: (gameId: string) => void;

  private selectedExternalId: string | undefined;
  private selectedGenres: string[] = [];
  private selectedDescription = "";
  private selectedPlatform: GamePlatform = "switch";
  private selectedStatus: GameStatus = "playing";

  constructor(app: App, plugin: GameeerPlugin, onAdded?: (gameId: string) => void) {
    super(app);
    this.plugin = plugin;
    this.onAdded = onAdded;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("gameeer-add-modal");

    contentEl.createEl("h3", { cls: "gameeer-modal-title", text: t("modal.title") });

    // 1. Online search bar (Bangumi)
    const searchSection = contentEl.createDiv({ cls: "gameeer-modal-search-sec" });
    searchSection.createDiv({
      cls: "gameeer-modal-hint",
      text: t("modal.searchHint"),
    });

    const searchRow = searchSection.createDiv({ cls: "gameeer-modal-search-row" });
    const searchInput = searchRow.createEl("input", {
      cls: "gameeer-modal-input",
      attr: { type: "search", placeholder: t("modal.searchPlaceholder") },
    });
    const searchBtn = searchRow.createEl("button", {
      cls: "gameeer-modal-btn",
      text: t("modal.searchBtn"),
      attr: { type: "button" },
    });

    const resultsHost = searchSection.createDiv({ cls: "gameeer-modal-results" });
    resultsHost.hidden = true;

    // 2. Form fields
    const form = contentEl.createDiv({ cls: "gameeer-modal-form" });

    // Title
    const titleField = form.createDiv({ cls: "gameeer-modal-field" });
    titleField.createDiv({ cls: "gameeer-modal-label", text: t("modal.labelTitle") });
    const titleInput = titleField.createEl("input", {
      cls: "gameeer-modal-input",
      attr: { type: "text", placeholder: t("modal.placeholderTitle") },
    });

    // Platform picker
    const platField = form.createDiv({ cls: "gameeer-modal-field" });
    platField.createDiv({ cls: "gameeer-modal-label", text: t("modal.labelPlatform") });
    const platRow = platField.createDiv({ cls: "gameeer-modal-pills" });
    const platButtons = new Map<GamePlatform, HTMLButtonElement>();
    const platforms: GamePlatform[] = ["switch", "psn", "steam", "xbox"];
    for (const plat of platforms) {
      const btn = platRow.createEl("button", {
        cls: `gameeer-modal-pill${plat === this.selectedPlatform ? " is-active" : ""}`,
        text: PLATFORM_LABELS[plat],
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.selectedPlatform = plat;
        for (const [k, b] of platButtons) {
          b.classList.toggle("is-active", k === plat);
        }
      });
      platButtons.set(plat, btn);
    }

    // Status picker
    const statusField = form.createDiv({ cls: "gameeer-modal-field" });
    statusField.createDiv({ cls: "gameeer-modal-label", text: t("modal.labelStatus") });
    const statusRow = statusField.createDiv({ cls: "gameeer-modal-pills" });
    const statusButtons = new Map<GameStatus, HTMLButtonElement>();
    const statuses: GameStatus[] = ["playing", "completed", "paused", "wishlist", "untagged"];
    for (const st of statuses) {
      const btn = statusRow.createEl("button", {
        cls: `gameeer-modal-pill${st === this.selectedStatus ? " is-active" : ""}`,
        text: getStatusLabel(st),
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        this.selectedStatus = st;
        for (const [k, b] of statusButtons) {
          b.classList.toggle("is-active", k === st);
        }
      });
      statusButtons.set(st, btn);
    }

    // Hours + Release Year in two columns
    const twoCol = form.createDiv({ cls: "gameeer-modal-two-col" });

    const hoursField = twoCol.createDiv({ cls: "gameeer-modal-field" });
    hoursField.createDiv({ cls: "gameeer-modal-label", text: t("modal.labelHours") });
    const hoursInput = hoursField.createEl("input", {
      cls: "gameeer-modal-input",
      attr: { type: "number", min: "0", step: "0.5", placeholder: t("modal.placeholderHours") },
    });

    const yearField = twoCol.createDiv({ cls: "gameeer-modal-field" });
    yearField.createDiv({ cls: "gameeer-modal-label", text: t("modal.labelYear") });
    const yearInput = yearField.createEl("input", {
      cls: "gameeer-modal-input",
      attr: { type: "number", min: "1970", max: "2100", placeholder: t("modal.placeholderYear") },
    });

    // Cover URL + preview
    const coverField = form.createDiv({ cls: "gameeer-modal-field" });
    coverField.createDiv({ cls: "gameeer-modal-label", text: t("modal.labelCover") });
    const coverRow = coverField.createDiv({ cls: "gameeer-modal-cover-row" });
    const previewBox = coverRow.createDiv({ cls: "gameeer-modal-cover-preview" });
    const coverInput = coverRow.createEl("input", {
      cls: "gameeer-modal-input",
      attr: { type: "url", placeholder: t("modal.placeholderCover") },
    });

    const updateCoverPreview = (url: string) => {
      previewBox.empty();
      const trimmed = url.trim();
      if (!trimmed) {
        previewBox.createSpan({ cls: "gameeer-modal-cover-ph", text: t("modal.noCover") });
        return;
      }
      const img = previewBox.createEl("img", {
        attr: { src: trimmed, alt: t("modal.coverAlt") },
      });
      img.addEventListener("error", () => {
        previewBox.empty();
        previewBox.createSpan({ cls: "gameeer-modal-cover-ph", text: t("modal.coverFailed") });
      });
    };
    updateCoverPreview("");

    coverInput.addEventListener("input", () => {
      updateCoverPreview(coverInput.value);
    });

    // Search handler
    const runSearch = async () => {
      const keyword = searchInput.value.trim();
      if (!keyword) {
        new Notice(t("modal.searchEmptyNotice"));
        return;
      }
      searchBtn.disabled = true;
      searchBtn.textContent = t("modal.searchingBtn");
      resultsHost.hidden = false;
      resultsHost.empty();
      resultsHost.createDiv({ cls: "gameeer-modal-search-state", text: t("modal.searchingState") });

      try {
        const items = await searchBangumiGames(keyword);
        resultsHost.empty();
        if (items.length === 0) {
          resultsHost.createDiv({
            cls: "gameeer-modal-search-state",
            text: t("modal.noResults"),
          });
          return;
        }
        for (const item of items) {
          const rowBtn = resultsHost.createEl("button", {
            cls: "gameeer-modal-result-item",
            attr: { type: "button" },
          });
          const thumb = rowBtn.createDiv({ cls: "gameeer-modal-result-thumb" });
          if (item.coverUrl) {
            thumb.createEl("img", { attr: { src: item.coverUrl, alt: item.title } });
          }
          const info = rowBtn.createDiv({ cls: "gameeer-modal-result-info" });
          info.createDiv({ cls: "gameeer-modal-result-title", text: item.title });
          const metaParts: string[] = [];
          if (item.releaseYear) metaParts.push(t("detail.releaseYear", { year: item.releaseYear }));
          if (item.genres.length > 0) metaParts.push(item.genres.slice(0, 3).join(" / "));
          if (item.subtitle) metaParts.push(item.subtitle);
          if (metaParts.length > 0) {
            info.createDiv({
              cls: "gameeer-modal-result-meta",
              text: metaParts.join(" · "),
            });
          }

          rowBtn.addEventListener("click", () => {
            this.selectedExternalId = item.externalId;
            this.selectedGenres = [...item.genres];
            this.selectedDescription = item.description;
            titleInput.value = item.title;
            yearInput.value = item.releaseYear ? String(item.releaseYear) : "";
            coverInput.value = item.coverUrl;
            updateCoverPreview(item.coverUrl);
            resultsHost.hidden = true;
            new Notice(t("modal.filledNotice", { title: item.title }));
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        resultsHost.empty();
        resultsHost.createDiv({ cls: "gameeer-modal-search-state", text: msg });
      } finally {
        searchBtn.disabled = false;
        searchBtn.textContent = t("modal.searchBtn");
      }
    };

    searchBtn.addEventListener("click", () => {
      void runSearch();
    });
    searchInput.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        void runSearch();
      }
    });

    // 3. Footer actions
    const footer = contentEl.createDiv({ cls: "gameeer-modal-footer" });
    const cancelBtn = footer.createEl("button", {
      cls: "gameeer-modal-btn",
      text: t("modal.cancel"),
      attr: { type: "button" },
    });
    cancelBtn.addEventListener("click", () => this.close());

    const submitBtn = footer.createEl("button", {
      cls: "gameeer-modal-btn is-primary",
      text: t("modal.submit"),
      attr: { type: "button" },
    });

    const handleSubmit = async () => {
      const title = titleInput.value.trim();
      if (!title) {
        new Notice(t("modal.titleRequired"));
        titleInput.focus();
        return;
      }

      const rawHours = Number(hoursInput.value);
      const playtimeHours = Number.isFinite(rawHours) && rawHours >= 0 ? rawHours : 0;
      const rawYear = Number(yearInput.value);
      const releaseYear =
        Number.isInteger(rawYear) && rawYear >= 1970 && rawYear <= 2100
          ? rawYear
          : undefined;

      submitBtn.disabled = true;
      try {
        const { record, mergedIntoExisting } = await this.plugin.addManualGameEntry({
          title,
          platform: this.selectedPlatform,
          externalId: this.selectedExternalId,
          coverUrl: coverInput.value.trim() || undefined,
          releaseYear,
          genres: this.selectedGenres,
          description: this.selectedDescription,
          playtimeHours,
          status: this.selectedStatus,
        });
        new Notice(
          mergedIntoExisting
            ? t("modal.mergedNotice", {
                platform: PLATFORM_LABELS[this.selectedPlatform],
                title: record.title,
              })
            : t("modal.addedNotice", { title: record.title })
        );
        this.close();
        this.onAdded?.(record.id);
      } finally {
        submitBtn.disabled = false;
      }
    };

    submitBtn.addEventListener("click", () => {
      void handleSubmit();
    });

    window.setTimeout(() => searchInput.focus(), 30);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
