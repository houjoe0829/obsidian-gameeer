import test from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(__dirname, "../src/cli.ts");
const mod = new Module(entry);
mod._compile(
  buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
  }).outputFiles[0].text,
  entry
);

const { GAMEEER_CLI_COMMANDS, registerGameeerCli } = mod.exports;

function makeLibrary() {
  return {
    version: 1,
    updatedAt: "2027-01-01T00:00:00.000Z",
    lastSyncAt: "2027-01-01T01:00:00.000Z",
    lastSyncError: undefined,
    games: [
      {
        id: "g1",
        normalizedTitle: "hollowknight",
        title: "Hollow Knight",
        coverUrl: "",
        genres: ["Action"],
        platforms: [{ platform: "steam", externalId: "1", title: "Hollow Knight", playtimeHours: 40.26, playtime2WeeksHours: 3.5, lastPlayedAt: "2026-12-30T00:00:00Z", syncedAt: "" }],
        playtimeHours: 40.26,
        playtime2WeeksHours: 3.5,
        lastPlayedAt: "2026-12-30T00:00:00Z",
        syncedAt: "",
        status: "playing",
        rating: 9,
        shortReview: "神作",
        notePath: "",
      },
      {
        id: "g2",
        normalizedTitle: "zelda",
        title: "Zelda TOTK",
        coverUrl: "",
        genres: ["Adventure"],
        platforms: [{ platform: "switch", externalId: "2", title: "Zelda TOTK", playtimeHours: 120, playtime2WeeksHours: 0, lastPlayedAt: "2026-11-01T00:00:00Z", syncedAt: "" }],
        playtimeHours: 120,
        playtime2WeeksHours: 0,
        lastPlayedAt: "2026-11-01T00:00:00Z",
        syncedAt: "",
        status: "completed",
        rating: 10,
        shortReview: "",
        notePath: "",
      },
    ],
  };
}

function makeHost(opts = {}) {
  const handlers = new Map();
  const synced = [];
  const host = {
    isDesktop: () => opts.desktop ?? true,
    isSyncing: () => opts.syncing ?? false,
    ensureReady: async () => undefined,
    getLibrary: () => makeLibrary(),
    getSyncStateSummary: () => ({ lastRunAdded: 0, lastRunUpdated: 1 }),
    syncNow: async (platform) => {
      synced.push(platform ?? "all");
    },
    registerCliHandler: (command, description, flags, handler) => {
      handlers.set(command, { description, flags, handler });
    },
  };
  return { host, handlers, synced };
}

test("registerGameeerCli skips safely when registerCliHandler is missing", () => {
  const { host } = makeHost();
  delete host.registerCliHandler;
  assert.doesNotThrow(() => registerGameeerCli(host));
});

test("gameeer:list, stats, and sync work with validation", async () => {
  const { host, handlers, synced } = makeHost();
  registerGameeerCli(host);
  assert.deepEqual(Array.from(handlers.keys()), Object.values(GAMEEER_CLI_COMMANDS));

  const listRes = JSON.parse(await handlers.get(GAMEEER_CLI_COMMANDS.list).handler({ platform: "steam", sort: "playtime" }));
  assert.equal(listRes.ok, true);
  assert.equal(listRes.count, 1);
  assert.equal(listRes.games[0].playtimeHours, 40.3);

  const statsRes = JSON.parse(await handlers.get(GAMEEER_CLI_COMMANDS.stats).handler({}));
  assert.equal(statsRes.ok, true);
  assert.equal(statsRes.totalGames, 2);
  assert.equal(statsRes.totalPlaytimeHours, 160.3);
  assert.equal(statsRes.byPlatform.switch.count, 1);
  assert.equal(statsRes.byStatus.playing, 1);

  const badPlatform = JSON.parse(await handlers.get(GAMEEER_CLI_COMMANDS.sync).handler({ platform: "atari" }));
  assert.equal(badPlatform.ok, false);

  const syncRes = JSON.parse(await handlers.get(GAMEEER_CLI_COMMANDS.sync).handler({ platform: "psn" }));
  assert.equal(syncRes.ok, true);
  assert.deepEqual(synced, ["psn"]);

  const mobile = makeHost({ desktop: false });
  registerGameeerCli(mobile.host);
  const mobileSync = JSON.parse(await mobile.handlers.get(GAMEEER_CLI_COMMANDS.sync).handler({}));
  assert.equal(mobileSync.ok, false);
});
