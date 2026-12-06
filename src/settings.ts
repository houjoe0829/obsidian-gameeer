import {
  App,
  ButtonComponent,
  Modal,
  Notice,
  Platform,
  PluginSettingTab,
  Setting,
  addIcon,
  setIcon,
} from "obsidian";
import {
  LANGUAGE_PROFILES,
  SUPPORTED_LOCALES,
  normalizeLanguage,
  setLanguage,
  t,
} from "./i18n";
import type GameeerPlugin from "./main";
import {
  createNintendoAuthSession,
  exchangeNintendoAuthCode,
  extractNintendoCodeFromRedirect,
} from "./nintendo-sync";
import {
  extractPsnNpsso,
  loadDesktopCredentials,
  saveDesktopCredentials,
} from "./storage";
import type { DesktopCredentials, GamePlatform } from "./types";
import {
  buildXboxAuthUrl,
  exchangeXboxAuthCode,
  extractXboxCodeFromRedirect,
} from "./xbox-sync";

// Simple Icons brand marks, CC0-1.0. Vendored for offline use through Obsidian's icon API.
const ABOUT_BRAND_ICONS = {
  github:
    '<g transform="scale(4.1666666667)"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12c0 5.303 3.438 9.8 8.205 11.385c.6.113.82-.258.82-.577c0-.285-.01-1.04-.015-2.04c-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729c1.205.084 1.838 1.236 1.838 1.236c1.07 1.835 2.809 1.305 3.495.998c.108-.776.417-1.305.76-1.605c-2.665-.3-5.466-1.332-5.466-5.93c0-1.31.465-2.38 1.235-3.22c-.135-.303-.54-1.523.105-3.176c0 0 1.005-.322 3.3 1.23c.96-.267 1.98-.399 3-.405c1.02.006 2.04.138 3 .405c2.28-1.552 3.285-1.23 3.285-1.23c.645 1.653.24 2.873.12 3.176c.765.84 1.23 1.91 1.23 3.22c0 4.61-2.805 5.625-5.475 5.92c.42.36.81 1.096.81 2.22c0 1.606-.015 2.896-.015 3.286c0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></g>',
  x: '<g transform="scale(4.1666666667)"><path fill="currentColor" d="M14.234 10.162L22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299l-.929-1.329L3.076 1.56h3.182l5.965 8.532l.929 1.329l7.754 11.09h-3.182z"/></g>',
} as const;

const CONTACT_EMAIL = "houqiao829@gmail.com";

const PLATFORM_TABS: ReadonlyArray<{ id: GamePlatform; label: string }> = [
  { id: "steam", label: "Steam" },
  { id: "psn", label: "PlayStation" },
  { id: "switch", label: "Nintendo Switch" },
  { id: "xbox", label: "Xbox" },
];

type PlatformStatus = "connected" | "warning" | "idle";

function getPlatformStatus(platform: GamePlatform, creds: DesktopCredentials): PlatformStatus {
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

export class GameeerSettingTab extends PluginSettingTab {
  private plugin: GameeerPlugin;
  private pendingNintendoVerifier = "";
  private activePlatformTab: GamePlatform = "steam";
  private platformDotEls = new Map<GamePlatform, HTMLElement>();

  constructor(app: App, plugin: GameeerPlugin) {
    super(app, plugin);
    this.plugin = plugin;
    for (const [name, svg] of Object.entries(ABOUT_BRAND_ICONS)) {
      addIcon(`gameeer-${name}`, svg);
    }
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName(t("settings.headingGeneral")).setHeading();

    // Language selector (follows Obsidian by default)
    new Setting(containerEl)
      .setName(t("settings.languageName"))
      .setDesc(t("settings.languageDesc"))
      .addDropdown((drop) => {
        drop.addOption("system", t("settings.languageSystem"));
        for (const loc of SUPPORTED_LOCALES) {
          drop.addOption(loc, LANGUAGE_PROFILES[loc].nativeName);
        }
        drop
          .setValue(this.plugin.settings.language)
          .onChange(async (value) => {
            const next = normalizeLanguage(value);
            this.plugin.settings.language = next;
            setLanguage(next);
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
            this.display();
          });
      });

    // Cross-device general settings
    new Setting(containerEl)
      .setName(t("settings.hideZeroName"))
      .setDesc(t("settings.hideZeroDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.hideZeroPlaytime)
          .onChange(async (value) => {
            this.plugin.settings.hideZeroPlaytime = value;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.minPlaytimeName"))
      .setDesc(t("settings.minPlaytimeDesc"))
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.step = "5";
        text
          .setPlaceholder("0")
          .setValue(String(this.plugin.settings.minPlaytimeMinutes ?? 0))
          .onChange(async (value) => {
            const parsed = Number(value);
            const nextMinutes =
              Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
            if (this.plugin.settings.minPlaytimeMinutes === nextMinutes) return;
            this.plugin.settings.minPlaytimeMinutes = nextMinutes;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
          });
      });

    new Setting(containerEl)
      .setName(t("settings.dataFolderName"))
      .setDesc(t("settings.dataFolderDesc"))
      .addText((text) =>
        text
          .setPlaceholder("Gameeer/Data")
          .setValue(this.plugin.settings.dataFolder)
          .onChange(async (value) => {
            this.plugin.settings.dataFolder = value.trim() || "Gameeer/Data";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.notesFolderName"))
      .setDesc(t("settings.notesFolderDesc"))
      .addText((text) =>
        text
          .setPlaceholder("Gameeer/Game records")
          .setValue(this.plugin.settings.notesFolder)
          .onChange(async (value) => {
            this.plugin.settings.notesFolder = value.trim() || "Gameeer/Game records";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.saveCoversName"))
      .setDesc(t("settings.saveCoversDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.saveCoversLocally)
          .onChange(async (value) => {
            this.plugin.settings.saveCoversLocally = value;
            await this.plugin.saveSettings();
            this.plugin.refreshViews();
            this.display();
          })
      );

    if (this.plugin.settings.saveCoversLocally && Platform.isDesktop) {
      new Setting(containerEl)
        .setName(t("settings.downloadCoversName"))
        .setDesc(t("settings.downloadCoversDesc"))
        .addButton((btn) => {
          btn.setButtonText(
            this.plugin.isDownloadingCovers
              ? t("settings.downloadingCoversBtn")
              : t("settings.downloadCoversBtn")
          );
          if (this.plugin.isDownloadingCovers) {
            btn.setDisabled(true);
          }
          btn.onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText(t("settings.downloadingCoversBtn"));
            try {
              await this.plugin.downloadAllCoversNow({
                onProgress: (completed, total) => {
                  btn.setButtonText(
                    t("covers.downloadingProgress", { completed, total })
                  );
                },
              });
            } finally {
              btn.setDisabled(false);
              btn.setButtonText(t("settings.downloadCoversBtn"));
            }
          });
        });
    }

    // Desktop-only sync configuration
    new Setting(containerEl).setName(t("settings.headingDesktop")).setHeading();

    if (!Platform.isDesktop) {
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text: t("settings.mobileNotice"),
      });
      this.renderAbout(containerEl);
      return;
    }

    this.renderPlatformTabsSection(containerEl);

    new Setting(containerEl)
      .setName(t("settings.autoSyncName"))
      .setDesc(t("settings.autoSyncDesc"))
      .addDropdown((drop) =>
        drop
          .addOption("0", t("settings.autoSyncManual"))
          .addOption("6", t("settings.autoSync6h"))
          .addOption("12", t("settings.autoSync12h"))
          .addOption("24", t("settings.autoSync24h"))
          .setValue(String(this.plugin.settings.autoSyncIntervalHours))
          .onChange(async (value) => {
            this.plugin.settings.autoSyncIntervalHours = Number(value) || 0;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName(t("settings.syncAllName"))
      .setDesc(t("settings.syncAllDesc"))
      .addButton((btn) =>
        btn
          .setButtonText(t("settings.syncAllBtn"))
          .setCta()
          .onClick(() => {
            void this.plugin.syncNow({ manual: true });
          })
      );

    this.renderAbout(containerEl);
  }

  private renderPlatformTabsSection(containerEl: HTMLElement): void {
    const creds = loadDesktopCredentials();
    this.platformDotEls.clear();

    const tabBar = containerEl.createDiv({
      cls: "gameeer-settings-plat-tabs",
      attr: { role: "tablist", "aria-label": t("settings.platformTabListLabel") },
    });

    const panelHost = containerEl.createDiv({
      cls: "gameeer-settings-plat-panel",
      attr: { role: "tabpanel" },
    });

    const tabButtons = new Map<GamePlatform, HTMLButtonElement>();

    const renderActivePanel = () => {
      panelHost.empty();
      const latestCreds = loadDesktopCredentials();
      for (const [id, btn] of tabButtons) {
        const active = id === this.activePlatformTab;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", String(active));
      }
      switch (this.activePlatformTab) {
        case "steam":
          this.renderSteamSettings(panelHost, latestCreds);
          break;
        case "psn":
          this.renderPsnSettings(panelHost, latestCreds);
          break;
        case "switch":
          this.renderSwitchSettings(panelHost, latestCreds);
          break;
        case "xbox":
          this.renderXboxSettings(panelHost, latestCreds);
          break;
      }
    };

    for (const tab of PLATFORM_TABS) {
      const btn = tabBar.createEl("button", {
        cls: `gameeer-settings-plat-tab${tab.id === this.activePlatformTab ? " is-active" : ""}`,
        attr: {
          type: "button",
          role: "tab",
          "aria-selected": String(tab.id === this.activePlatformTab),
        },
      });
      const dot = btn.createSpan({
        cls: `gameeer-settings-plat-dot is-${getPlatformStatus(tab.id, creds)}`,
        attr: { "aria-hidden": "true" },
      });
      btn.createSpan({ text: tab.label });
      this.platformDotEls.set(tab.id, dot);
      tabButtons.set(tab.id, btn);

      btn.addEventListener("click", () => {
        if (this.activePlatformTab === tab.id) return;
        this.activePlatformTab = tab.id;
        renderActivePanel();
      });
    }

    renderActivePanel();
  }

  private refreshPlatformDot(platform: GamePlatform): void {
    const dot = this.platformDotEls.get(platform);
    if (!dot) return;
    const status = getPlatformStatus(platform, loadDesktopCredentials());
    dot.classList.remove("is-connected", "is-warning", "is-idle");
    dot.classList.add(`is-${status}`);
  }

  private renderSteamSettings(containerEl: HTMLElement, creds: DesktopCredentials): void {
    const steamIdDesc = createFragment();
    if (t("settings.steamIdDescPre")) {
      steamIdDesc.append(t("settings.steamIdDescPre"));
    }
    steamIdDesc.createEl("a", {
      text: t("settings.steamIdDescLink"),
      href: "https://store.steampowered.com/account/",
      attr: { target: "_blank", rel: "noopener noreferrer" },
    });
    steamIdDesc.append(t("settings.steamIdDescPost"));

    new Setting(containerEl)
      .setName(t("settings.steamIdName"))
      .setDesc(steamIdDesc)
      .addText((text) =>
        text
          .setPlaceholder(t("settings.steamIdPlaceholder"))
          .setValue(creds.steamId)
          .onChange((value) => {
            const latest = loadDesktopCredentials();
            saveDesktopCredentials({ ...latest, steamId: value });
            this.refreshPlatformDot("steam");
          })
      );

    const apiKeyDesc = createFragment();
    if (t("settings.steamKeyDescPre")) {
      apiKeyDesc.append(t("settings.steamKeyDescPre"));
    }
    apiKeyDesc.createEl("a", {
      text: t("settings.steamKeyDescLink"),
      href: "https://steamcommunity.com/dev/apikey",
      attr: { target: "_blank", rel: "noopener noreferrer" },
    });
    apiKeyDesc.append(t("settings.steamKeyDescMid1"));
    const copyPill = apiKeyDesc.createEl("code", {
      cls: "gameeer-copy-pill",
      text: "localhost",
      attr: {
        role: "button",
        tabindex: "0",
      },
    });
    const copyLocalhost = () => {
      void navigator.clipboard.writeText("localhost").then(() => {
        new Notice(t("settings.copiedLocalhost"));
      });
    };
    copyPill.addEventListener("click", copyLocalhost);
    copyPill.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Enter" || evt.key === " ") {
        evt.preventDefault();
        copyLocalhost();
      }
    });
    apiKeyDesc.append(t("settings.steamKeyDescMid2"));
    apiKeyDesc.createEl("a", {
      text: t("settings.steamKeyDescPrivacyLink"),
      href: "https://steamcommunity.com/my/edit/settings",
      attr: { target: "_blank", rel: "noopener noreferrer" },
    });
    apiKeyDesc.append(t("settings.steamKeyDescPost"));

    new Setting(containerEl)
      .setName(t("settings.steamKeyName"))
      .setDesc(apiKeyDesc)
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder(t("settings.steamKeyPlaceholder"))
          .setValue(creds.steamApiKey)
          .onChange((value) => {
            const latest = loadDesktopCredentials();
            saveDesktopCredentials({ ...latest, steamApiKey: value });
            this.refreshPlatformDot("steam");
          });
      })
      .addButton((btn) =>
        btn.setButtonText(t("settings.steamSyncBtn")).onClick(() => {
          void this.plugin.syncNow({ manual: true, platform: "steam" });
        })
      );

    new Setting(containerEl)
      .setName(t("settings.steamDetailsName"))
      .setDesc(t("settings.steamDetailsDesc"))
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.fetchSteamDetails)
          .onChange(async (value) => {
            this.plugin.settings.fetchSteamDetails = value;
            await this.plugin.saveSettings();
          })
      );
  }

  private renderPsnSettings(containerEl: HTMLElement, creds: DesktopCredentials): void {
    const psnDesc = createFragment();
    psnDesc.append(t("settings.psnDescStep1"));
    psnDesc.createEl("a", {
      text: t("settings.psnDescLink1"),
      href: "https://my.playstation.com",
      attr: { target: "_blank", rel: "noopener noreferrer" },
    });
    psnDesc.append(t("settings.psnDescStep2"));
    psnDesc.createEl("a", {
      text: t("settings.psnDescLink2"),
      href: "https://ca.account.sony.com/api/v1/ssocookie",
      attr: { target: "_blank", rel: "noopener noreferrer" },
    });
    psnDesc.append(t("settings.psnDescPost"));
    if (creds.psnNeedsReauth) {
      psnDesc.createDiv({
        cls: "gameeer-setting-warn",
        text: t("settings.psnExpiredWarn"),
      });
    }

    new Setting(containerEl)
      .setName(t("settings.psnName"))
      .setDesc(psnDesc)
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder(t("settings.psnPlaceholder"))
          .setValue(creds.psnNpsso)
          .onChange((value) => {
            const latest = loadDesktopCredentials();
            const cleaned = extractPsnNpsso(value);
            saveDesktopCredentials({
              ...latest,
              psnNpsso: cleaned,
              psnTokens: undefined,
              psnNeedsReauth: false,
            });
            this.refreshPlatformDot("psn");
            this.plugin.refreshViews();
          });
      })
      .addButton((btn) =>
        btn.setButtonText(t("settings.psnSyncBtn")).onClick(() => {
          void this.plugin.syncNow({ manual: true, platform: "psn" });
        })
      );
  }

  private renderSwitchSettings(containerEl: HTMLElement, creds: DesktopCredentials): void {
    if (creds.nintendoTokens?.sessionToken) {
      const accountLabel = creds.nintendoTokens.nickname
        ? creds.nintendoTokens.nickname
        : t("settings.connected");
      new Setting(containerEl)
        .setName(t("settings.switchName"))
        .setDesc(t("settings.switchConnectedDesc", { account: accountLabel }))
        .addButton((btn) =>
          btn.setButtonText(t("settings.switchSyncBtn")).onClick(() => {
            void this.plugin.syncNow({ manual: true, platform: "switch" });
          })
        )
        .addButton((btn) =>
          btn.setButtonText(t("settings.unbind")).onClick(() => {
            const latest = loadDesktopCredentials();
            saveDesktopCredentials({ ...latest, nintendoTokens: undefined });
            new Notice(t("settings.switchUnboundNotice"));
            this.display();
          })
        );
      return;
    }

    let redirectInputValue = "";
    new Setting(containerEl)
      .setName(t("settings.switchStep1Name"))
      .setDesc(t("settings.switchStep1Desc"))
      .addButton((btn) =>
        btn.setButtonText(t("settings.switchOpenLoginBtn")).onClick(async () => {
          const session = await createNintendoAuthSession();
          this.pendingNintendoVerifier = session.verifier;
          window.open(session.url, "_blank", "noopener,noreferrer");
          new Notice(t("settings.switchLoginOpenedNotice"));
        })
      );

    new Setting(containerEl)
      .setName(t("settings.switchStep2Name"))
      .setDesc(t("settings.switchStep2Desc"))
      .addText((text) =>
        text
          .setPlaceholder(t("settings.switchPlaceholder"))
          .onChange((value) => {
            redirectInputValue = value;
          })
      )
      .addButton((btn) =>
        btn.setButtonText(t("settings.bind")).onClick(async () => {
          if (!this.pendingNintendoVerifier) {
            new Notice(t("settings.switchNeedStep1"));
            return;
          }
          const code = extractNintendoCodeFromRedirect(redirectInputValue);
          if (!code) {
            new Notice(t("settings.switchInvalidLink"));
            return;
          }
          btn.setDisabled(true);
          btn.setButtonText(t("settings.binding"));
          try {
            const tokens = await exchangeNintendoAuthCode(
              code,
              this.pendingNintendoVerifier
            );
            const latest = loadDesktopCredentials();
            saveDesktopCredentials({ ...latest, nintendoTokens: tokens });
            this.pendingNintendoVerifier = "";
            new Notice(
              tokens.nickname
                ? t("settings.switchBoundNamed", { name: tokens.nickname })
                : t("settings.switchBound")
            );
            this.display();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(t("settings.bindFailed", { error: msg }));
          } finally {
            btn.setDisabled(false);
            btn.setButtonText(t("settings.bind"));
          }
        })
      );
  }

  private renderXboxSettings(containerEl: HTMLElement, creds: DesktopCredentials): void {
    if (creds.xboxTokens?.refreshToken) {
      const xboxDesc = createFragment();
      const accountLabel = creds.xboxTokens.gamertag
        ? creds.xboxTokens.gamertag
        : t("settings.connected");
      xboxDesc.append(t("settings.xboxConnectedDesc", { account: accountLabel }));
      if (creds.xboxNeedsReauth) {
        xboxDesc.createDiv({
          cls: "gameeer-setting-warn",
          text: t("settings.xboxExpiredWarn"),
        });
      }
      new Setting(containerEl)
        .setName(t("settings.xboxName"))
        .setDesc(xboxDesc)
        .addButton((btn) =>
          btn.setButtonText(t("settings.xboxSyncBtn")).onClick(() => {
            void this.plugin.syncNow({ manual: true, platform: "xbox" });
          })
        )
        .addButton((btn) =>
          btn.setButtonText(t("settings.unbind")).onClick(() => {
            const latest = loadDesktopCredentials();
            saveDesktopCredentials({
              ...latest,
              xboxTokens: undefined,
              xboxNeedsReauth: false,
            });
            new Notice(t("settings.xboxUnboundNotice"));
            this.plugin.refreshViews();
            this.display();
          })
        );
      return;
    }

    let xboxRedirectValue = "";
    new Setting(containerEl)
      .setName(t("settings.xboxStep1Name"))
      .setDesc(t("settings.xboxStep1Desc"))
      .addButton((btn) =>
        btn.setButtonText(t("settings.xboxOpenLoginBtn")).onClick(() => {
          window.open(buildXboxAuthUrl(), "_blank", "noopener,noreferrer");
          new Notice(t("settings.xboxLoginOpenedNotice"));
        })
      );

    new Setting(containerEl)
      .setName(t("settings.xboxStep2Name"))
      .setDesc(t("settings.xboxStep2Desc"))
      .addText((text) =>
        text
          .setPlaceholder(t("settings.xboxPlaceholder"))
          .onChange((value) => {
            xboxRedirectValue = value;
          })
      )
      .addButton((btn) =>
        btn.setButtonText(t("settings.bind")).onClick(async () => {
          const code = extractXboxCodeFromRedirect(xboxRedirectValue);
          if (!code) {
            new Notice(t("settings.xboxInvalidCode"));
            return;
          }
          btn.setDisabled(true);
          btn.setButtonText(t("settings.binding"));
          try {
            const tokens = await exchangeXboxAuthCode(code);
            const latest = loadDesktopCredentials();
            saveDesktopCredentials({
              ...latest,
              xboxTokens: tokens,
              xboxNeedsReauth: false,
            });
            new Notice(
              tokens.gamertag
                ? t("settings.xboxBoundNamed", { name: tokens.gamertag })
                : t("settings.xboxBound")
            );
            this.plugin.refreshViews();
            this.display();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(t("settings.xboxBindFailed", { error: msg }));
          } finally {
            btn.setDisabled(false);
            btn.setButtonText(t("settings.bind"));
          }
        })
      );
  }

  private renderAbout(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t("settings.aboutHeading")).setHeading();

    const about = containerEl.createDiv({ cls: "gameeer-settings-about gameeer-no-tooltip" });
    const title = about.createDiv({ cls: "gameeer-settings-about-title" });
    const icon = title.createSpan({
      cls: "gameeer-settings-about-product-icon",
      attr: { "aria-hidden": "true" },
    });
    setIcon(icon, "gamepad-2");
    icon.querySelector("svg")?.setAttribute("focusable", "false");
    title.createSpan({ cls: "gameeer-settings-about-title-text", text: "Gameeer" });

    about.createDiv({
      cls: "gameeer-settings-about-version",
      text: t("settings.aboutVersion", { version: this.plugin.manifest.version }),
    });

    const description = about.createDiv({ cls: "gameeer-settings-about-description" });
    description.createEl("p", { text: t("settings.aboutIntro") });

    const actions = about.createDiv({ cls: "gameeer-settings-about-actions" });
    const links: ReadonlyArray<readonly [string, string, "github" | "x", string]> = [
      [
        t("settings.aboutRepository"),
        t("settings.aboutGithub"),
        "github",
        "https://github.com/houjoe0829/obsidian-gameeer",
      ],
      [
        t("settings.aboutAuthorX"),
        t("settings.aboutX"),
        "x",
        "https://x.com/houjoe1",
      ],
    ];
    for (const [descLabel, brandLabel, iconName, url] of links) {
      const link = actions.createEl("a", {
        cls: "gameeer-settings-about-link gameeer-settings-about-btn",
        attr: {
          href: url,
          target: "_blank",
          rel: "noopener noreferrer",
          "aria-label": `${brandLabel} · ${descLabel}`,
        },
      });
      const glyph = link.createSpan({
        cls: "gameeer-settings-about-icon",
        attr: { "aria-hidden": "true" },
      });
      setIcon(glyph, `gameeer-${iconName}`);
      glyph.querySelector("svg")?.setAttribute("focusable", "false");
    }

    const emailButton = actions.createEl("button", {
      cls: "gameeer-settings-about-btn gameeer-settings-about-email",
      attr: {
        type: "button",
        "aria-label": t("settings.contactTitle"),
        "aria-haspopup": "dialog",
      },
    });
    const emailIcon = emailButton.createSpan({
      cls: "gameeer-settings-about-icon",
      attr: { "aria-hidden": "true" },
    });
    setIcon(emailIcon, "mail");
    emailIcon.querySelector("svg")?.setAttribute("focusable", "false");
    emailButton.addEventListener("click", () => {
      new EmailContactModal(this.app).open();
    });
  }
}

/** Contact choices stay local until the user explicitly copies or opens their email app. */
class EmailContactModal extends Modal {
  constructor(app: App) {
    super(app);
    this.modalEl.addClass("gameeer-email-contact-modal", "gameeer-no-tooltip");
  }

  onOpen(): void {
    const { contentEl, titleEl } = this;
    contentEl.empty();
    titleEl.setText(t("settings.contactTitle"));
    contentEl.createEl("p", {
      cls: "gameeer-email-contact-description",
      text: t("settings.contactDescription"),
    });
    contentEl.createDiv({
      cls: "gameeer-email-contact-address",
      text: CONTACT_EMAIL,
    });
    const actions = contentEl.createDiv({ cls: "gameeer-email-contact-actions" });
    new ButtonComponent(actions)
      .setButtonText(t("settings.contactCopy"))
      .onClick(() => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(CONTACT_EMAIL);
            new Notice(t("settings.contactCopied"));
          } catch (error) {
            console.error("[Gameeer] Could not copy contact email", error);
            new Notice(t("settings.contactCopyFailed"));
          }
        })();
      });
    new ButtonComponent(actions)
      .setButtonText(t("settings.contactOpen"))
      .setCta()
      .onClick(() => {
        try {
          window.open(`mailto:${CONTACT_EMAIL}`, "_blank");
        } catch (error) {
          console.error("[Gameeer] Could not open email app", error);
          new Notice(t("settings.contactOpenFailed"));
        }
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
