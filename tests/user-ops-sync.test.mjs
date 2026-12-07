import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const REPO_ROOT = process.cwd();
let tmpDir = "";
let model;
let syncState;

function makeGame(overrides = {}) {
  const id = overrides.id ?? "steam-100";
  const platforms = overrides.platforms ?? [
    {
      platform: "steam",
      externalId: "100",
      title: overrides.title ?? "Hollow Knight",
      playtimeHours: 10,
      playtime2WeeksHours: 0,
      syncedAt: "2026-12-01T00:00:00.000Z",
    },
  ];
  return {
    id,
    normalizedTitle: "hollowknight",
    title: "Hollow Knight",
    coverUrl: "",
    genres: ["Metroidvania"],
    platforms,
    playtimeHours: 10,
    playtime2WeeksHours: 0,
    syncedAt: "2026-12-01T00:00:00.000Z",
    status: "untagged",
    rating: 0,
    shortReview: "",
    notePath: "",
    ...overrides,
  };
}

function makeBaseLibrary(games, overrides = {}) {
  return {
    version: 1,
    updatedAt: "2026-12-01T00:00:00.000Z",
    lastSyncAt: "2026-12-01T00:00:00.000Z",
    games,
    ...overrides,
  };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gameeer-sync-test-"));
  const modelOut = path.join(tmpDir, "user-ops-model.mjs");
  const syncOut = path.join(tmpDir, "vault-sync-state.mjs");

  esbuild.buildSync({
    entryPoints: [path.join(REPO_ROOT, "src/user-ops-model.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2020",
    outfile: modelOut,
  });

  esbuild.buildSync({
    entryPoints: [path.join(REPO_ROOT, "src/vault-sync-state.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2020",
    outfile: syncOut,
  });

  model = await import(pathToFileURL(modelOut).href);
  syncState = await import(pathToFileURL(syncOut).href);
});

after(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("1. Old device cannot resurrect reset user fields or merged duplicate card", () => {
  const t1 = Date.parse("2026-12-01T10:00:00.000Z");
  const t2 = Date.parse("2026-12-02T10:00:00.000Z");
  const t3 = Date.parse("2026-12-03T10:00:00.000Z");

  const base = makeBaseLibrary([
    makeGame({
      id: "steam-100",
      title: "Hollow Knight",
      status: "completed",
      rating: 5,
      shortReview: "Masterpiece",
      notePath: "Games/HK.md",
      userUpdatedAt: new Date(t1).toISOString(),
    }),
    makeGame({
      id: "switch-200",
      normalizedTitle: "hollowknight",
      title: "Hollow Knight (Switch)",
      platforms: [
        {
          platform: "switch",
          externalId: "ns-200",
          title: "Hollow Knight",
          playtimeHours: 6,
          playtime2WeeksHours: 0,
          syncedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    }),
  ]);

  const deviceAOps = [
    { v: 1, op: "field", gameId: "steam-100", field: "status", value: "untagged", updatedAt: t3 },
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 0, updatedAt: t3 },
    { v: 1, op: "field", gameId: "steam-100", field: "shortReview", value: "", updatedAt: t3 },
    { v: 1, op: "field", gameId: "steam-100", field: "notePath", value: "", updatedAt: t3 },
    { v: 1, op: "entryAssign", entryKey: "switch:ns-200", targetGameId: "steam-100", updatedAt: t3 },
    { v: 1, op: "mergeAlias", fromGameId: "switch-200", toGameId: "steam-100", updatedAt: t3 },
  ];

  // Offline Device B reconnects with stale edits from t2 < t3
  const deviceBOps = [
    { v: 1, op: "field", gameId: "steam-100", field: "status", value: "completed", updatedAt: t2 },
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 5, updatedAt: t2 },
    { v: 1, op: "field", gameId: "steam-100", field: "shortReview", value: "Masterpiece", updatedAt: t2 },
  ];

  const mergedState = model.mergeUserOpsShards([deviceBOps, deviceAOps], null);
  const lib = model.materializeLibrary(base, mergedState);

  assert.equal(lib.games.length, 1);
  const hk = lib.games[0];
  assert.equal(hk.id, "steam-100");
  assert.equal(hk.status, "untagged");
  assert.equal(hk.rating, 0);
  assert.equal(hk.shortReview, "");
  assert.equal(hk.notePath, "");
  assert.equal(hk.playtimeHours, 16);
  assert.equal(hk.platforms.length, 2);

  // Device B compaction keeps reset tombstones with exact remote timestamp t3 and does not clone untouched keys
  const remoteStateForB = model.mergeUserOpsShards([deviceAOps], null);
  const compactedB = model.buildCompactOwnOps(deviceBOps, mergedState, base, remoteStateForB);
  assert.equal(compactedB.length, 3);
  for (const op of compactedB) {
    assert.equal(op.op, "field");
    assert.equal(op.updatedAt, t3);
  }
  assert.equal(compactedB.find((o) => o.field === "status").value, "untagged");
  assert.equal(compactedB.find((o) => o.field === "rating").value, 0);
  assert.equal(compactedB.find((o) => o.field === "shortReview").value, "");
});

test("2. Passive sync never copies remote-only ops or stamps newer timestamps", () => {
  const t1 = 1_700_000_001_000;
  const t2 = 1_700_000_002_000;

  const deviceAOps = [
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 4, updatedAt: t2 },
    {
      v: 1,
      op: "manualEntry",
      entryKey: "switch:manual-1",
      gameId: "switch-manual-1",
      platform: "switch",
      externalId: "manual-1",
      title: "Zelda TotK",
      playtimeHours: 42,
      createdAt: t2,
      updatedAt: t2,
    },
  ];

  const deviceBOps = [
    { v: 1, op: "field", gameId: "xbox-300", field: "status", value: "playing", updatedAt: t1 },
    { v: 1, op: "field", gameId: "xbox-300", field: "status", value: "paused", updatedAt: t1 + 50 },
  ];

  const merged = model.mergeUserOpsShards([deviceAOps, deviceBOps], null);
  assert.equal(merged.fields[model.makeFieldOpKey("steam-100", "rating")].updatedAt, t2);

  const compactedB = model.buildCompactOwnOps(deviceBOps, merged);
  assert.equal(compactedB.length, 1);
  assert.equal(compactedB[0].gameId, "xbox-300");
  assert.equal(compactedB[0].value, "paused");
  assert.equal(compactedB[0].updatedAt, t1 + 50);
});

test("3. In-memory monotonic watermark blocks delayed stale shard replicas from rolling back", () => {
  const t1 = 1_700_000_010_000;
  const t2 = 1_700_000_020_000;
  const base = makeBaseLibrary([makeGame({ id: "steam-100" })]);

  const newerShard = [
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 5, updatedAt: t2 },
    { v: 1, op: "field", gameId: "steam-100", field: "shortReview", value: "Updated", updatedAt: t2 },
  ];
  const watermark = model.mergeUserOpsShards([newerShard], null);

  // Delayed stale replica with older state at t1 arrives from Obsidian Sync
  const staleReplicaShard = [
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 2, updatedAt: t1 },
    { v: 1, op: "field", gameId: "steam-100", field: "shortReview", value: "Draft", updatedAt: t1 },
  ];
  const afterStale = model.mergeUserOpsShards([staleReplicaShard], watermark);
  const lib = model.materializeLibrary(base, afterStale);

  assert.equal(lib.games[0].rating, 5);
  assert.equal(lib.games[0].shortReview, "Updated");
  assert.equal(Date.parse(lib.games[0].userUpdatedAt), t2);
});

test("4. Vault sync busy detection and settle waiter defer work until settled or timed out", () => {
  assert.equal(syncState.isVaultSyncBusy(null), false);
  assert.equal(
    syncState.isVaultSyncBusy({
      internalPlugins: {
        getPluginById: () => ({ enabled: false, instance: { syncing: true } }),
      },
    }),
    false
  );
  assert.equal(
    syncState.isVaultSyncBusy({
      internalPlugins: {
        getPluginById: () => ({
          enabled: true,
          instance: { pause: true, syncing: true, syncStatus: "Uploading a.jsonl" },
        }),
      },
    }),
    false
  );
  assert.equal(
    syncState.isVaultSyncBusy({
      internalPlugins: {
        getPluginById: () => ({
          enabled: true,
          instance: { vaultId: null, syncStatus: "Downloading a.jsonl" },
        }),
      },
    }),
    false
  );
  assert.equal(
    syncState.isVaultSyncBusy({
      internalPlugins: {
        getPluginById: () => ({
          enabled: true,
          instance: { syncStatus: "Downloading user-ops/dev.jsonl" },
        }),
      },
    }),
    true
  );
  assert.equal(
    syncState.isVaultSyncBusy({
      internalPlugins: {
        getPluginById: () => ({
          enabled: true,
          instance: { syncStatus: "Connecting to server" },
        }),
      },
    }),
    true
  );
  assert.equal(
    syncState.isVaultSyncBusy({
      internalPlugins: {
        getPluginById: () => ({
          enabled: true,
          instance: { syncStatus: "Fully synced", getStatus: () => "synced" },
        }),
      },
    }),
    false
  );

  // Test waiter with deterministic fake clock and event listener
  let listeners = [];
  let nextTimerId = 1;
  const timers = new Map();
  let fakeNow = 1000;
  const fakeClock = {
    setTimeout(cb, ms) {
      const id = nextTimerId++;
      timers.set(id, { cb, fireAt: fakeNow + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  const flushDueTimers = (advanceTo) => {
    fakeNow = advanceTo;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.fireAt <= fakeNow) {
        timers.delete(id);
        entry.cb();
      }
    }
  };

  const instance = {
    syncStatus: "Downloading Gameeer/Data/library.json",
    getStatus: () => "syncing",
    on: (name, cb) => {
      if (name === "status-change") listeners.push(cb);
      return cb;
    },
    offref: (ref) => {
      listeners = listeners.filter((fn) => fn !== ref);
    },
  };
  const mockApp = {
    internalPlugins: {
      getPluginById: () => ({ enabled: true, instance }),
    },
  };

  const waiter = syncState.createVaultSyncWaiter(mockApp, {
    timeoutMs: 15000,
    settleDelayMs: 400,
    now: () => fakeNow,
    clock: fakeClock,
  });

  let results = [];
  waiter.whenSettled((timedOut) => results.push({ timedOut, at: fakeNow }));
  assert.equal(results.length, 0);

  // Brief idle flicker followed immediately by busy should reset settle debounce
  instance.syncStatus = "Fully synced";
  instance.getStatus = () => "synced";
  listeners.forEach((fn) => fn());
  fakeNow += 200;
  instance.syncStatus = "Uploading user-ops/dev.jsonl";
  instance.getStatus = () => "syncing";
  listeners.forEach((fn) => fn());
  flushDueTimers(fakeNow + 250);
  assert.equal(results.length, 0);

  // Real settle -> fires timedOut: false after 400ms settleDelayMs
  instance.syncStatus = "Fully synced";
  instance.getStatus = () => "synced";
  listeners.forEach((fn) => fn());
  assert.equal(results.length, 0);
  flushDueTimers(fakeNow + 400);
  assert.deepEqual(results, [{ timedOut: false, at: fakeNow }]);

  // Timeout fallback when sync stays busy -> fires timedOut: true once
  results = [];
  instance.syncStatus = "Connecting to server";
  instance.getStatus = () => "uninitialized";
  waiter.whenSettled((timedOut) => results.push({ timedOut }));
  assert.equal(results.length, 0);
  flushDueTimers(fakeNow + 15000);
  assert.deepEqual(results, [{ timedOut: true }]);

  waiter.dispose();
  assert.equal(listeners.length, 0);
});

test("5. Independent field concurrent edits merge cleanly and same-ms ties are commutative", () => {
  const base = makeBaseLibrary([makeGame({ id: "steam-100" })]);

  const shardA = [
    { v: 1, op: "field", gameId: "steam-100", field: "status", value: "playing", updatedAt: 5000 },
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 3, updatedAt: 6000 },
  ];
  const shardB = [
    { v: 1, op: "field", gameId: "steam-100", field: "shortReview", value: "Cozy", updatedAt: 5000 },
    { v: 1, op: "field", gameId: "steam-100", field: "rating", value: 5, updatedAt: 6000 },
  ];

  const mergedAB = model.mergeUserOpsShards([shardA, shardB], null);
  const mergedBA = model.mergeUserOpsShards([shardB, shardA], null);

  assert.deepEqual(mergedAB, mergedBA);

  const libAB = model.materializeLibrary(base, mergedAB);
  const libBA = model.materializeLibrary(base, mergedBA);
  assert.equal(libAB.games[0].status, "playing");
  assert.equal(libAB.games[0].shortReview, "Cozy");
  assert.equal(libAB.games[0].rating, libBA.games[0].rating);
  assert.ok([3, 5].includes(libAB.games[0].rating));

  // Within one single shard, later line wins same-millisecond updates
  const sequentialSameShard = [
    { v: 1, op: "field", gameId: "steam-100", field: "status", value: "playing", updatedAt: 7000 },
    { v: 1, op: "field", gameId: "steam-100", field: "status", value: "completed", updatedAt: 7000 },
  ];
  const singleMerged = model.mergeUserOpsShards([sequentialSameShard], null);
  assert.equal(
    singleMerged.fields[model.makeFieldOpKey("steam-100", "status")].value,
    "completed"
  );
});

test("6. Malformed JSONL lines, partial trailing line, invalid values, and alias cycles do not break sync", () => {
  const raw = [
    "",
    "   ",
    "{not valid json",
    JSON.stringify({ v: 1, op: "unknownOp", updatedAt: 1000 }),
    JSON.stringify({ v: 1, op: "field", gameId: "steam-1", field: "status", value: "invalidStatus", updatedAt: 1000 }),
    JSON.stringify({ v: 1, op: "field", gameId: "steam-1", field: "rating", value: 99, updatedAt: 1000 }),
    JSON.stringify({ v: 1, op: "field", gameId: "steam-1", field: "rating", value: 4, updatedAt: -1 }),
    JSON.stringify({ v: 1, op: "mergeAlias", fromGameId: "steam-1", toGameId: "steam-1", updatedAt: 1000 }),
    JSON.stringify({ v: 1, op: "field", gameId: "steam-1", field: "status", value: "playing", updatedAt: 2000 }),
    JSON.stringify({ v: 1, op: "mergeAlias", fromGameId: "steam-A", toGameId: "steam-B", updatedAt: 2000 }),
    JSON.stringify({ v: 1, op: "mergeAlias", fromGameId: "steam-B", toGameId: "steam-A", updatedAt: 2000 }),
    '{"v":1,"op":"field","gameId":"steam-1","field":"shortReview","value":"half-synced',
  ].join("\n");

  const parsed = model.parseUserOpsJsonl(raw);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].value, "playing");

  const state = model.mergeUserOpsShards([parsed], null);
  assert.doesNotThrow(() => model.resolveCanonicalGameId("steam-A", state));

  const base = makeBaseLibrary([
    makeGame({ id: "steam-A", platforms: [{ platform: "steam", externalId: "A", title: "Game A", playtimeHours: 1, playtime2WeeksHours: 0, syncedAt: "" }] }),
    makeGame({ id: "steam-B", platforms: [{ platform: "steam", externalId: "B", title: "Game B", playtimeHours: 2, playtime2WeeksHours: 0, syncedAt: "" }] }),
  ]);

  const lib = model.materializeLibrary(base, state);
  assert.equal(lib.games.length, 2);
});

test("7. Manual games/hours survive desktop overwrite, legacy split stays detached across syncs, and merge-then-split tombstones prevent snap-back", () => {
  // 7a. Mobile manual entry + playtime update survive desktop base overwrite
  const t1 = Date.parse("2026-12-06T08:00:00.000Z");
  const t2 = Date.parse("2026-12-06T09:00:00.000Z");
  const desktopBaseOnlySteam = makeBaseLibrary([
    makeGame({ id: "steam-100", title: "Elden Ring" }),
  ]);
  const mobileShardManual = [
    {
      v: 1,
      op: "manualEntry",
      entryKey: "switch:manual-zelda",
      gameId: "switch-manual-zelda",
      platform: "switch",
      externalId: "manual-zelda",
      title: "Xenoblade 3",
      playtimeHours: 12.5,
      createdAt: t1,
      updatedAt: t1,
    },
    {
      v: 1,
      op: "field",
      gameId: "switch-manual-zelda",
      field: "status",
      value: "playing",
      updatedAt: t1,
    },
    {
      v: 1,
      op: "platformHours",
      entryKey: "switch:manual-zelda",
      playtimeHours: 18,
      lastPlayedAt: new Date(t2).toISOString(),
      updatedAt: t2,
    },
  ];

  const manualState = model.mergeUserOpsShards([mobileShardManual], null);
  const libWithManual = model.materializeLibrary(desktopBaseOnlySteam, manualState);
  const manualCard = libWithManual.games.find((g) => g.id === "switch-manual-zelda");
  assert.ok(manualCard);
  assert.equal(manualCard.playtimeHours, 18);
  assert.equal(manualCard.status, "playing");

  // 7b. Splitting a card that is already merged in legacy library.json receives future platform hours on both split cards
  const legacyMergedBase = makeBaseLibrary([
    makeGame({
      id: "steam-274190",
      title: "Broforce",
      normalizedTitle: "broforce",
      platforms: [
        {
          platform: "steam",
          externalId: "274190",
          title: "Broforce",
          playtimeHours: 40,
          playtime2WeeksHours: 0,
          syncedAt: "2026-12-06T12:00:00.000Z",
        },
        {
          platform: "switch",
          externalId: "ns-broforce",
          title: "Broforce",
          playtimeHours: 25,
          playtime2WeeksHours: 0,
          syncedAt: "2026-12-06T12:00:00.000Z",
        },
      ],
    }),
  ]);
  const splitOps = [
    {
      v: 1,
      op: "entryAssign",
      entryKey: "switch:ns-broforce",
      targetGameId: "switch-ns-broforce",
      updatedAt: t2,
      detachedTitle: "Broforce",
    },
  ];
  const splitState = model.mergeUserOpsShards([splitOps], null);
  const splitLib = model.materializeLibrary(legacyMergedBase, splitState);
  assert.equal(splitLib.games.length, 2);
  const steamHalf = splitLib.games.find((g) => g.id === "steam-274190");
  const switchHalf = splitLib.games.find((g) => g.id === "switch-ns-broforce");
  assert.ok(steamHalf);
  assert.ok(switchHalf);
  assert.equal(steamHalf.playtimeHours, 40);
  assert.equal(switchHalf.playtimeHours, 25);

  // 7c. Merge B -> A, then regret & split B back out with null cancel tombstone + offline edit tracking
  const twoCardsBase = makeBaseLibrary([
    makeGame({
      id: "steam-1",
      title: "Hades",
      normalizedTitle: "hades",
      rating: 4,
      userUpdatedAt: new Date(t1).toISOString(),
      platforms: [
        {
          platform: "steam",
          externalId: "1",
          title: "Hades",
          playtimeHours: 30,
          playtime2WeeksHours: 0,
          syncedAt: "2026-12-06T00:00:00.000Z",
        },
      ],
    }),
    makeGame({
      id: "switch-2",
      title: "Hades",
      normalizedTitle: "hades",
      platforms: [
        {
          platform: "switch",
          externalId: "2",
          title: "Hades",
          playtimeHours: 10,
          playtime2WeeksHours: 0,
          syncedAt: "2026-12-06T00:00:00.000Z",
        },
      ],
    }),
  ]);

  const mergeOps = [
    { v: 1, op: "entryAssign", entryKey: "switch:2", targetGameId: "steam-1", updatedAt: t1 + 100 },
    { v: 1, op: "mergeAlias", fromGameId: "switch-2", toGameId: "steam-1", updatedAt: t1 + 100 },
    { v: 1, op: "field", gameId: "steam-1", field: "rating", value: 4, updatedAt: t1 + 100 },
  ];
  const offlineEditBeforeMergeSeen = [
    { v: 1, op: "field", gameId: "switch-2", field: "shortReview", value: "Portable!", updatedAt: t1 + 500 },
    { v: 1, op: "field", gameId: "switch-2", field: "rating", value: 2, updatedAt: t1 + 50 },
  ];

  const mergedOnlyState = model.mergeUserOpsShards(
    [mergeOps, offlineEditBeforeMergeSeen],
    null
  );
  assert.equal(model.resolveCanonicalGameId("switch-2", mergedOnlyState), "steam-1");
  const mergedLib = model.materializeLibrary(twoCardsBase, mergedOnlyState);
  assert.equal(mergedLib.games.length, 1);
  // Newer offline review on switch-2 redirects onto steam-1; older rating on switch-2 does NOT overwrite steam-1's kept rating 4
  assert.equal(mergedLib.games[0].shortReview, "Portable!");
  assert.equal(mergedLib.games[0].rating, 4);

  // Now undo the merge by splitting switch:2 back out with mergeAlias null tombstone
  const undoSplitOps = [
    {
      v: 1,
      op: "entryAssign",
      entryKey: "switch:2",
      targetGameId: "switch-2",
      updatedAt: t2,
      detachedTitle: "Hades",
    },
    { v: 1, op: "mergeAlias", fromGameId: "switch-2", toGameId: null, updatedAt: t2 },
  ];
  const unmergedState = model.mergeUserOpsShards(
    [mergeOps, undoSplitOps],
    null
  );
  assert.equal(model.resolveCanonicalGameId("switch-2", unmergedState), "switch-2");
  const unmergedLib = model.materializeLibrary(twoCardsBase, unmergedState);
  assert.equal(unmergedLib.games.length, 2);
});
