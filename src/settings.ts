import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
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
import {
  buildXboxAuthUrl,
  exchangeXboxAuthCode,
  extractXboxCodeFromRedirect,
} from "./xbox-sync";

export class GameeerSettingTab extends PluginSettingTab {
  private plugin: GameeerPlugin;
  private pendingNintendoVerifier = "";

  constructor(app: App, plugin: GameeerPlugin) {
    super(app, plugin);
    this.plugin = plugin;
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

    // Desktop-only sync configuration
    new Setting(containerEl).setName(t("settings.headingDesktop")).setHeading();

    if (!Platform.isDesktop) {
      containerEl.createEl("p", {
        cls: "setting-item-description",
        text: t("settings.mobileNotice"),
      });
      return;
    }

    const creds = loadDesktopCredentials();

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
          });
      });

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

    // PlayStation (PSN) desktop credentials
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
            this.plugin.refreshViews();
          });
      })
      .addButton((btn) =>
        btn.setButtonText(t("settings.psnSyncBtn")).onClick(() => {
          void this.plugin.syncNow({ manual: true, platform: "psn" });
        })
      );

    // Nintendo Switch desktop credentials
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
    } else {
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

    // Xbox Live desktop credentials (direct Microsoft OAuth, no third-party relay)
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
    } else {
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
  }
}
