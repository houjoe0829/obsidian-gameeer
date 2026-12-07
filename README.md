# Gameeer

> **All your games across Steam, PlayStation, Nintendo Switch, and Xbox, right inside Obsidian.**

Gameeer is an Obsidian plugin that brings your multi-platform game library into a clean cover wall inside your vault. Sync playtime, trophies, and achievements on desktop, rate and review games with `@` / `[[` vault note links, and browse everything on mobile via Obsidian Sync.

Available in English, 简体中文, 繁體中文, and 日本語.

![Obsidian plugin](https://img.shields.io/badge/Obsidian-Plugin-7c3aed?style=flat-square&logo=obsidian&logoColor=white)
![Version](https://img.shields.io/github/manifest-json/v/houjoe0829/obsidian-gameeer?style=flat-square&color=7c3aed&label=version)
![License](https://img.shields.io/github/license/houjoe0829/obsidian-gameeer?style=flat-square&color=7c3aed)

<p align="center">
  <img src="https://raw.githubusercontent.com/houjoe0829/obsidian-gameeer/main/docs/screenshots/library.png" alt="Gameeer multi-platform game library cover wall" width="800" />
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/houjoe0829/obsidian-gameeer/main/docs/screenshots/stats.png" alt="Gameeer Playtime Dashboard" width="520" />
</p>

## Features

- **Multi-platform cover wall** — browse your entire library with vertical cover art, total playtime overview, status tabs (Playing, Completed, On hold, Wishlist), platform filter chips, instant search, and sorting by last played, playtime, release year, or personal rating.
- **Playtime dashboard** — click the overview card to inspect total playtime, completion rate, platform breakdown across Steam / PlayStation / Switch / Xbox, playtime distribution, and most played titles.
- **Desktop auto-sync for 4 platforms** — pull owned titles, playtime, and trophy/achievement summaries from Steam, PlayStation (PSN), Nintendo Switch, and Xbox.
- **Manual entry & metadata search** — add physical copies, retro titles, or Switch exclusives manually, with optional metadata lookup via Bangumi.
- **Cross-platform merge & split** — combine the same game played across multiple platforms into a single card with combined playtime and per-platform breakdown, or split it back anytime.
- **Personal records & linked vault notes** — track status, 5-star ratings, and short reviews with `@` / `[[` autocomplete to link any note in your vault directly from a game's review.
- **Multi-language UI** — English, 简体中文, 繁體中文, and 日本語. Follows Obsidian's language by default or can be overridden in settings.

## Desktop vs. Mobile

- **Desktop (macOS / Windows / Linux):** Full feature set, including platform credential setup, manual/automatic platform syncing, library browsing, and personal record editing.
- **Mobile (iOS / iPadOS / Android):** Browse your synced game library, filter/search, edit personal status/ratings/reviews, add games manually, and open linked vault notes. Platform syncing is desktop-only; mobile devices receive updated library data via Obsidian Sync (or your preferred vault sync method) without storing platform credentials.

## Installation

### From Obsidian Community Plugins (once approved)

Open **Settings → Community plugins → Browse**, search for **Gameeer**, and install it.

### Manual installation

Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/houjoe0829/obsidian-gameeer/releases) into `<vault>/.obsidian/plugins/gameeer/`, then enable **Gameeer** in **Settings → Community plugins**.

## Platform Setup (Desktop)

All platform integrations are optional. Configure only the platforms you use under **Settings → Gameeer → Desktop platform sync**:

1. **Steam** — Enter your 17-digit Steam 64-bit ID and a personal [Steam Web API key](https://steamcommunity.com/dev/apikey) (set **Game details** to Public in Steam privacy settings).
2. **PlayStation (PSN)** — Sign in at [PlayStation.com](https://my.playstation.com), open the Sony `npsso` cookie endpoint linked in settings, and paste the 64-character `npsso` token.
3. **Nintendo Switch** — Click **Open Nintendo sign-in**, sign in with your Nintendo Account, copy the link address of the "Select this person" button, and paste it into step 2 to connect.
4. **Xbox** — Click **Open Microsoft sign-in**, authorize access, and paste the full redirect URL from the address bar into step 2 to connect directly to Xbox Live.

## Network Usage & Privacy

Gameeer makes **no** background telemetry calls, has **no** author-hosted server, and only contacts external APIs after you explicitly configure a platform or run a search.

### External services used

| Feature | Endpoints contacted | Trigger |
|---|---|---|
| Steam sync | `api.steampowered.com`, `store.steampowered.com`, `shared.akamai.steamstatic.com` | User-configured Steam sync |
| PlayStation sync | `ca.account.sony.com`, `m.np.playstation.com` | User-configured PSN sync |
| Nintendo Switch sync | `accounts.nintendo.com`, `api.accounts.nintendo.com`, `api-lp1.znc.srv.nintendo.net`, and the open-source community signing service `nxapi-auth.fancy.org.uk` / `nxapi-znca-api.fancy.org.uk` | User-configured Switch sync |
| Xbox sync | `login.live.com`, `user.auth.xboxlive.com`, `xsts.auth.xboxlive.com`, `titlehub.xboxlive.com`, `userstats.xboxlive.com` | User-configured Xbox sync |
| Manual game metadata search | `api.bgm.tv` (Bangumi public API) | Only when you click **Search** inside the Add Game modal |

### About the Nintendo Switch signing service

Nintendo's Switch Online app API requires signed request headers (`f`-tokens) that cannot be computed purely offline. When you opt in to Nintendo Switch syncing, Gameeer uses the public, open-source [nxapi-znca-api](https://github.com/samuelthomas2774/nxapi) service (`nxapi-znca-api.fancy.org.uk`) solely to generate those request signatures. Your Nintendo account password is never sent to this service or to Gameeer. If you prefer not to use a third-party signing service, leave Nintendo Switch disconnected and add Switch games manually instead.

### Credential & data storage

- **Sensitive credentials** (Steam API key, PSN `npsso` and OAuth tokens, Nintendo session token, Xbox refresh/XSTS tokens) are stored **only in your desktop machine's local storage** (`localStorage`). They are **never** written into your vault files or synced via Obsidian Sync.
- **Library data** — objective platform library data is written on desktop inside your vault (default `Gameeer/Data/library.json` and `Gameeer/Data/activity-log.json`). Personal edits (status, ratings, short reviews, manual entries, merges, splits, and manual hours) are appended to per-device JSONL shards under `<data folder>/user-ops/<device-id>.jsonl` and merged on read so concurrent edits across desktop and mobile stay conflict-free over Obsidian Sync.
- **Local cover images (optional)** — when **Save cover images locally** is enabled in settings, cover art is resized and compressed to lightweight WebP files inside `<data folder>/covers/` (default `Gameeer/Data/covers/`) for offline viewing and cross-device sync, with automatic fallback to online URLs when a local file is unavailable.

## License

MIT
