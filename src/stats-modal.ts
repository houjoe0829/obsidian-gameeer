import { App, Modal, setIcon } from "obsidian";
import { t } from "./i18n";
import type GameeerPlugin from "./main";
import { GamePlatform, GameRecord, PLATFORM_LABELS } from "./types";

interface PlatformStat {
  platform: GamePlatform;
  hours: number;
  playedCount: number;
  avgHours: number;
  sharePct: number;
}

interface DepthBucket {
  label: string;
  count: number;
}

const ALL_PLATFORMS: GamePlatform[] = ["steam", "psn", "switch", "xbox"];

function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0h";
  if (hours < 1) {
    const mins = Math.max(1, Math.round(hours * 60));
    return `${mins} min`;
  }
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}h` : `${rounded.toFixed(1)}h`;
}

function formatOneDecimal(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export class StatsDashboardModal extends Modal {
  private plugin: GameeerPlugin;
  private playedCount: number;
  private onSelectGame: (gameId: string) => void;

  constructor(
    app: App,
    plugin: GameeerPlugin,
    playedCount: number,
    onSelectGame: (gameId: string) => void
  ) {
    super(app);
    this.plugin = plugin;
    this.playedCount = playedCount;
    this.onSelectGame = onSelectGame;
  }

  onOpen(): void {
    const { modalEl, contentEl } = this;
    modalEl.addClass("gameeer-stats-modal-shell");
    contentEl.empty();
    contentEl.addClass("gameeer-stats-modal");

    const games = this.plugin.library.games;

    // Header
    const header = contentEl.createDiv({ cls: "gameeer-stats-header" });
    header.createEl("h2", { cls: "gameeer-stats-title", text: t("stats.title") });
    header.createDiv({ cls: "gameeer-stats-subtitle", text: t("stats.subtitle") });

    const playedWithHours = games
      .filter((g) => (g.playtimeHours || 0) > 0)
      .sort((a, b) => (b.playtimeHours || 0) - (a.playtimeHours || 0));

    if (games.length === 0) {
      contentEl.createDiv({ cls: "gameeer-stats-empty", text: t("stats.empty") });
      return;
    }

    // 1. Hero KPI strip
    this.renderHeroSection(contentEl, games);

    // 2. Platform breakdown
    this.renderPlatformSection(contentEl, games);

    // 3. Playtime depth distribution + top concentration
    if (playedWithHours.length > 0) {
      this.renderDepthSection(contentEl, playedWithHours);
    }

    // 4. Most played leaderboard
    if (playedWithHours.length > 0) {
      this.renderTopGamesSection(contentEl, playedWithHours.slice(0, 10));
    }
  }

  onClose(): void {
    this.modalEl.removeClass("gameeer-stats-modal-shell");
    this.contentEl.empty();
  }

  private renderHeroSection(container: HTMLElement, games: GameRecord[]): void {
    const totalHours = games.reduce((sum, g) => sum + (g.playtimeHours || 0), 0);
    const days = formatOneDecimal(totalHours / 24);
    const completedCount = games.filter((g) => g.status === "completed").length;
    const completionRate =
      this.playedCount > 0 ? formatOneDecimal((completedCount / this.playedCount) * 100) : "0";
    const multiPlatformCount = games.filter((g) => (g.platforms?.length || 0) >= 2).length;

    const grid = container.createDiv({ cls: "gameeer-stats-kpi-grid" });

    this.createKpiCard(
      grid,
      t("view.statTotalPlaytime"),
      formatHours(totalHours),
      t("stats.daysEquivalent", { days })
    );
    this.createKpiCard(
      grid,
      t("view.statGamesPlayed"),
      t("view.gamesCount", { count: this.playedCount }),
      t("stats.libraryTotal", { count: games.length })
    );
    this.createKpiCard(
      grid,
      t("view.statCompleted"),
      t("view.gamesCount", { count: completedCount }),
      t("stats.completionRate", { rate: completionRate })
    );
    this.createKpiCard(
      grid,
      t("stats.multiPlatform"),
      t("view.gamesCount", { count: multiPlatformCount }),
      t("stats.multiPlatformSub")
    );
  }

  private createKpiCard(
    parent: HTMLElement,
    label: string,
    value: string,
    sub: string
  ): void {
    const card = parent.createDiv({ cls: "gameeer-stats-kpi-card" });
    card.createDiv({ cls: "gameeer-stats-kpi-label", text: label });
    card.createDiv({ cls: "gameeer-stats-kpi-value", text: value });
    card.createDiv({ cls: "gameeer-stats-kpi-sub", text: sub });
  }

  private renderPlatformSection(container: HTMLElement, games: GameRecord[]): void {
    const map = new Map<GamePlatform, { hours: number; playedCount: number }>();
    for (const p of ALL_PLATFORMS) {
      map.set(p, { hours: 0, playedCount: 0 });
    }

    for (const game of games) {
      for (const entry of game.platforms || []) {
        const bucket = map.get(entry.platform);
        if (!bucket) continue;
        const h = entry.playtimeHours || 0;
        bucket.hours += h;
        if (h > 0) {
          bucket.playedCount += 1;
        }
      }
    }

    const totalPlatformHours = Array.from(map.values()).reduce((sum, item) => sum + item.hours, 0);
    const items: PlatformStat[] = ALL_PLATFORMS.map((platform) => {
      const raw = map.get(platform)!;
      return {
        platform,
        hours: raw.hours,
        playedCount: raw.playedCount,
        avgHours: raw.playedCount > 0 ? raw.hours / raw.playedCount : 0,
        sharePct: totalPlatformHours > 0 ? (raw.hours / totalPlatformHours) * 100 : 0,
      };
    })
      .filter((item) => item.hours > 0 || item.playedCount > 0)
      .sort((a, b) => b.hours - a.hours);

    if (items.length === 0) return;

    const section = container.createEl("section", { cls: "gameeer-stats-section" });
    const head = section.createDiv({ cls: "gameeer-stats-sec-head" });
    head.createEl("h3", { cls: "gameeer-stats-sec-title", text: t("stats.platformSection") });

    // Segmented proportional bar
    if (totalPlatformHours > 0) {
      const bar = section.createDiv({ cls: "gameeer-stats-plat-bar" });
      for (const item of items) {
        if (item.sharePct <= 0) continue;
        const seg = bar.createDiv({
          cls: `gameeer-stats-plat-seg is-${item.platform}`,
        });
        seg.style.width = `${Math.max(item.sharePct, 1.5)}%`;
        seg.setAttribute(
          "aria-label",
          `${PLATFORM_LABELS[item.platform]} ${formatHours(item.hours)} (${formatOneDecimal(item.sharePct)}%)`
        );
      }
    }

    // Platform cards
    const cards = section.createDiv({ cls: "gameeer-stats-plat-grid" });
    for (const item of items) {
      const card = cards.createDiv({ cls: "gameeer-stats-plat-card" });

      const topRow = card.createDiv({ cls: "gameeer-stats-plat-top" });
      const nameWrap = topRow.createDiv({ cls: "gameeer-stats-plat-name-wrap" });
      nameWrap.createSpan({ cls: `gameeer-stats-plat-dot is-${item.platform}` });
      nameWrap.createSpan({
        cls: "gameeer-stats-plat-name",
        text: PLATFORM_LABELS[item.platform],
      });
      topRow.createSpan({
        cls: "gameeer-stats-plat-hours",
        text: formatHours(item.hours),
      });

      const metaRow = card.createDiv({ cls: "gameeer-stats-plat-meta" });
      metaRow.createSpan({
        text: t("stats.platformGamesCount", { count: item.playedCount }),
      });
      metaRow.createSpan({ cls: "gameeer-stats-dot-sep", text: "·" });
      metaRow.createSpan({
        text: t("stats.platformAvg", { hours: formatHours(item.avgHours) }),
      });
      metaRow.createSpan({ cls: "gameeer-stats-dot-sep", text: "·" });
      metaRow.createSpan({
        text: t("stats.platformShare", { pct: formatOneDecimal(item.sharePct) }),
      });
    }
  }

  private renderDepthSection(container: HTMLElement, playedGames: GameRecord[]): void {
    const buckets: DepthBucket[] = [
      { label: "100h+", count: 0 },
      { label: "50–100h", count: 0 },
      { label: "20–50h", count: 0 },
      { label: "5–20h", count: 0 },
      { label: "1–5h", count: 0 },
      { label: "<1h", count: 0 },
    ];

    let totalHours = 0;
    for (const g of playedGames) {
      const h = g.playtimeHours || 0;
      totalHours += h;
      if (h >= 100) buckets[0].count += 1;
      else if (h >= 50) buckets[1].count += 1;
      else if (h >= 20) buckets[2].count += 1;
      else if (h >= 5) buckets[3].count += 1;
      else if (h >= 1) buckets[4].count += 1;
      else buckets[5].count += 1;
    }

    const topN = Math.min(10, playedGames.length);
    const topHours = playedGames
      .slice(0, topN)
      .reduce((sum, g) => sum + (g.playtimeHours || 0), 0);
    const topPct = totalHours > 0 ? Math.round((topHours / totalHours) * 100) : 0;

    const section = container.createEl("section", { cls: "gameeer-stats-section" });
    const head = section.createDiv({ cls: "gameeer-stats-sec-head" });
    head.createEl("h3", { cls: "gameeer-stats-sec-title", text: t("stats.depthSection") });
    if (topN > 0 && totalHours > 0) {
      head.createSpan({
        cls: "gameeer-stats-badge",
        text: t("stats.topShareBadge", { n: topN, pct: topPct }),
      });
    }

    const maxCount = Math.max(1, ...buckets.map((b) => b.count));
    const list = section.createDiv({ cls: "gameeer-stats-depth-list" });

    for (const bucket of buckets) {
      const row = list.createDiv({ cls: "gameeer-stats-depth-row" });
      row.createSpan({ cls: "gameeer-stats-depth-label", text: bucket.label });

      const track = row.createDiv({ cls: "gameeer-stats-depth-track" });
      const fill = track.createDiv({ cls: "gameeer-stats-depth-fill" });
      const widthPct = bucket.count > 0 ? Math.max((bucket.count / maxCount) * 100, 3) : 0;
      fill.style.width = `${widthPct}%`;

      row.createSpan({
        cls: "gameeer-stats-depth-count",
        text: t("stats.bucketGamesCount", { count: bucket.count }),
      });
    }
  }

  private renderTopGamesSection(container: HTMLElement, topGames: GameRecord[]): void {
    const section = container.createEl("section", { cls: "gameeer-stats-section" });
    const head = section.createDiv({ cls: "gameeer-stats-sec-head" });
    head.createEl("h3", { cls: "gameeer-stats-sec-title", text: t("stats.topGamesSection") });
    head.createSpan({ cls: "gameeer-stats-sec-hint", text: t("stats.topGamesHint") });

    const maxHours = Math.max(1, topGames[0]?.playtimeHours || 1);
    const list = section.createDiv({ cls: "gameeer-stats-rank-list" });

    topGames.forEach((game, idx) => {
      const row = list.createEl("button", {
        cls: "gameeer-stats-rank-row",
        attr: { type: "button" },
      });
      row.addEventListener("click", () => {
        this.close();
        this.onSelectGame(game.id);
      });

      const rankNum = row.createSpan({
        cls: `gameeer-stats-rank-num${idx < 3 ? " is-top" : ""}`,
        text: String(idx + 1),
      });
      rankNum.setAttribute("aria-hidden", "true");

      // Cover thumbnail
      const thumb = row.createDiv({ cls: "gameeer-stats-rank-thumb" });
      this.renderThumb(thumb, game);

      // Center info
      const info = row.createDiv({ cls: "gameeer-stats-rank-info" });
      info.createDiv({ cls: "gameeer-stats-rank-title", text: game.title });

      const meta = info.createDiv({ cls: "gameeer-stats-rank-meta" });
      for (const entry of game.platforms || []) {
        meta.createSpan({
          cls: "gameeer-stats-rank-plat",
          text: PLATFORM_LABELS[entry.platform],
        });
      }
      if (game.rating > 0) {
        const ratingWrap = meta.createSpan({ cls: "gameeer-stats-rank-rating" });
        const starIcon = ratingWrap.createSpan({ cls: "gameeer-stats-star-icon" });
        setIcon(starIcon, "star");
        ratingWrap.createSpan({ text: String(game.rating) });
      }

      // Progress line under info
      const barWrap = info.createDiv({ cls: "gameeer-stats-rank-bar-track" });
      const barFill = barWrap.createDiv({ cls: "gameeer-stats-rank-bar-fill" });
      barFill.style.width = `${Math.max(((game.playtimeHours || 0) / maxHours) * 100, 2)}%`;

      // Right value
      row.createSpan({
        cls: "gameeer-stats-rank-hours",
        text: formatHours(game.playtimeHours || 0),
      });
    });
  }

  private renderThumb(container: HTMLElement, game: GameRecord): void {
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

    const showFallback = () => {
      container.empty();
      container.addClass("is-placeholder");
      const iconEl = container.createSpan({ cls: "gameeer-stats-thumb-icon" });
      setIcon(iconEl, "gamepad-2");
    };

    if (sources.length === 0) {
      showFallback();
      return;
    }

    let sourceIdx = 0;
    const img = container.createEl("img", {
      attr: {
        src: sources[sourceIdx],
        alt: "",
        loading: "lazy",
        decoding: "async",
      },
    });
    img.addEventListener("error", () => {
      sourceIdx += 1;
      if (sourceIdx < sources.length) {
        img.src = sources[sourceIdx];
      } else {
        showFallback();
      }
    });
  }
}
