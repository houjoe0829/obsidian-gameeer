import { Platform, requestUrl } from "obsidian";
import { t } from "./i18n";
import {
  IncomingPlatformGame,
  loadDesktopCredentials,
  normalizeGameTitle,
  roundHours,
  saveDesktopCredentials,
} from "./storage";
import { DesktopCredentials, PsnTokenCache, TrophySummary } from "./types";

const PSN_CLIENT_ID = "09515159-7237-4370-9b40-3806e67c0891";
const PSN_CLIENT_BASIC =
  "MDk1MTUxNTktNzIzNy00MzcwLTliNDAtMzgwNmU2N2MwODkxOnVjUGprYTV0bnRCMktxc1A=";
const PSN_REDIRECT_URI = "com.scee.psxandroid.scecompcall://redirect";
const PSN_SCOPE = "psn:mobile.v2.core psn:clientapp";
const PSN_AUTH_BASE = "https://ca.account.sony.com/api/authz/v3/oauth";
const PSN_API_BASE = "https://m.np.playstation.com/api";

export class PsnAuthExpiredError extends Error {
  constructor(message = t("psn.expiredDefault")) {
    super(message);
    this.name = "PsnAuthExpiredError";
  }
}

export interface PsnSyncProgress {
  stage: "auth" | "titles" | "trophies";
  message: string;
}

export interface PsnSyncResult {
  incoming: IncomingPlatformGame[];
  totalFetched: number;
  trophiesMatched: number;
}

interface NodeHttpsIncomingMessage {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
  resume(): void;
}

interface NodeHttpsClientRequest {
  on(event: "error", cb: (err: Error) => void): void;
  setTimeout(ms: number, cb: () => void): void;
  destroy(err?: Error): void;
  end(): void;
}

interface NodeHttpsModule {
  request(
    url: string,
    options: { method?: string; headers?: Record<string, string> },
    cb: (res: NodeHttpsIncomingMessage) => void
  ): NodeHttpsClientRequest;
}

interface RawPlayedTitle {
  titleId?: string;
  name?: string;
  imageUrl?: string;
  category?: string;
  playCount?: number;
  firstPlayedDateTime?: string;
  lastPlayedDateTime?: string;
  playDuration?: string;
  concept?: {
    id?: number;
    media?: { images?: Array<{ url?: string; type?: string }> };
  };
  media?: {
    images?: Array<{ url?: string; type?: string }>;
  };
}

interface RawTrophyCounts {
  platinum?: number;
  gold?: number;
  silver?: number;
  bronze?: number;
}

interface RawTrophyTitle {
  npCommunicationId?: string;
  trophyTitleName?: string;
  definedTrophies?: RawTrophyCounts;
  earnedTrophies?: RawTrophyCounts;
  progress?: number;
  lastUpdatedDateTime?: string;
}

function cleanPsnTitle(name: string): string {
  return name.replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
}

export function parseIsoDurationToHours(duration: string | undefined): number {
  if (!duration) return 0;
  const match = duration.match(
    /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/
  );
  if (!match) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const mins = Number(match[3] ?? 0);
  const secs = Number(match[4] ?? 0);
  const totalHours = days * 24 + hours + mins / 60 + secs / 3600;
  return roundHours(totalHours);
}

function deviceLabelForCategory(category: string | undefined): string {
  switch (category) {
    case "ps5_native_game":
      return "PS5";
    case "ps4_game":
      return "PS4";
    default:
      return "PlayStation";
  }
}

function pickBestCover(raw: RawPlayedTitle): { coverUrl: string; fallbackCoverUrl?: string } {
  const byType: Record<string, string> = {};
  const allImages = [
    ...(raw.media?.images ?? []),
    ...(raw.concept?.media?.images ?? []),
  ];
  for (const img of allImages) {
    if (img.type && img.url && !byType[img.type]) {
      byType[img.type] = img.url;
    }
  }

  const preferred =
    byType.PORTRAIT_BANNER ||
    byType.MASTER ||
    byType.GAMEHUB_COVER_ART ||
    raw.imageUrl ||
    "";

  const fallback =
    raw.imageUrl && raw.imageUrl !== preferred
      ? raw.imageUrl
      : byType.MASTER && byType.MASTER !== preferred
        ? byType.MASTER
        : undefined;

  return { coverUrl: preferred, fallbackCoverUrl: fallback };
}

function getDesktopNodeHttps(): NodeHttpsModule {
  if (!Platform.isDesktop) {
    throw new Error(t("psn.desktopOnly"));
  }
  const reqFn = (window as unknown as { require?: (id: string) => unknown }).require;
  if (typeof reqFn !== "function") {
    throw new Error(t("psn.envUnsupported"));
  }
  return reqFn("https") as NodeHttpsModule;
}

/**
 * Exchanges an npsso cookie for an OAuth authorization code without following redirects.
 */
async function exchangeNpssoForCode(npsso: string): Promise<string> {
  const httpsMod = getDesktopNodeHttps();
  const params = [
    "access_type=offline",
    `client_id=${PSN_CLIENT_ID}`,
    `redirect_uri=${encodeURIComponent(PSN_REDIRECT_URI)}`,
    "response_type=code",
    `scope=${encodeURIComponent(PSN_SCOPE)}`,
  ].join("&");
  const authorizeUrl = `${PSN_AUTH_BASE}/authorize?${params}`;

  return new Promise<string>((resolve, reject) => {
    const req = httpsMod.request(
      authorizeUrl,
      {
        method: "GET",
        headers: {
          Cookie: `npsso=${npsso}`,
          "User-Agent": "PlayStation/21090100 CFNetwork/1240.0.4 Darwin/20.6.0",
        },
      },
      (res) => {
        res.resume();
        const rawLoc = res.headers.location;
        const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
        if (!location) {
          reject(new PsnAuthExpiredError(t("psn.npssoInvalid")));
          return;
        }
        const match = location.match(/[?&]code=([^&#]+)/);
        if (!match?.[1]) {
          reject(new PsnAuthExpiredError(t("psn.npssoExpired")));
          return;
        }
        resolve(decodeURIComponent(match[1]));
      }
    );

    req.setTimeout(15000, () => {
      req.destroy(new Error(t("psn.authTimeout")));
    });
    req.on("error", (err) => {
      reject(new Error(t("psn.authConnectError", { error: err.message })));
    });
    req.end();
  });
}

async function requestPsnToken(fields: Record<string, string>): Promise<PsnTokenCache | null> {
  const body = Object.keys(fields)
    .map((key) => `${key}=${encodeURIComponent(fields[key] ?? "")}`)
    .join("&");

  const resp = await requestUrl({
    url: `${PSN_AUTH_BASE}/token`,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${PSN_CLIENT_BASIC}`,
    },
    body,
    throw: false,
  });

  if (resp.status !== 200) {
    return null;
  }

  const json = resp.json as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    refresh_token_expires_in?: number;
  };
  if (!json.access_token || !json.refresh_token) {
    return null;
  }

  const now = Date.now();
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: now + (json.expires_in ?? 3600) * 1000,
    refreshExpiresAt: now + (json.refresh_token_expires_in ?? 5184000) * 1000,
  };
}

function persistPsnTokenState(tokens: PsnTokenCache | undefined, needsReauth: boolean): void {
  const latest = loadDesktopCredentials();
  saveDesktopCredentials({
    ...latest,
    psnTokens: tokens,
    psnNeedsReauth: needsReauth,
  });
}

async function resolveValidAccessToken(
  creds: DesktopCredentials,
  forceRefresh = false
): Promise<string> {
  const now = Date.now();
  const cached = creds.psnTokens;

  // 1. Reuse cached access token if still valid (60s safety buffer)
  if (!forceRefresh && cached && cached.expiresAt - 60000 > now) {
    return cached.accessToken;
  }

  // 2. Try refresh_token if available and not expired
  if (cached && cached.refreshToken && cached.refreshExpiresAt - 60000 > now) {
    const refreshed = await requestPsnToken({
      refresh_token: cached.refreshToken,
      grant_type: "refresh_token",
      scope: PSN_SCOPE,
      token_format: "jwt",
    });
    if (refreshed) {
      persistPsnTokenState(refreshed, false);
      return refreshed.accessToken;
    }
  }

  // 3. Fall back to npsso exchange
  if (!creds.psnNpsso) {
    persistPsnTokenState(undefined, true);
    throw new PsnAuthExpiredError();
  }

  try {
    const code = await exchangeNpssoForCode(creds.psnNpsso);
    const fresh = await requestPsnToken({
      code,
      redirect_uri: PSN_REDIRECT_URI,
      grant_type: "authorization_code",
      token_format: "jwt",
    });
    if (!fresh) {
      persistPsnTokenState(undefined, true);
      throw new PsnAuthExpiredError(t("psn.tokenExchangeFailed"));
    }
    persistPsnTokenState(fresh, false);
    return fresh.accessToken;
  } catch (err) {
    if (err instanceof PsnAuthExpiredError) {
      persistPsnTokenState(undefined, true);
    }
    throw err;
  }
}

async function psnGetJson<T>(
  accessToken: string,
  path: string,
  language = ""
): Promise<{ status: number; data: T | null }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  if (language) {
    headers["Accept-Language"] = language;
  }
  const resp = await requestUrl({
    url: `${PSN_API_BASE}${path}`,
    headers,
    throw: false,
  });
  if (resp.status !== 200) {
    return { status: resp.status, data: null };
  }
  return { status: 200, data: resp.json as T };
}

async function fetchPlayedTitles(accessToken: string): Promise<RawPlayedTitle[]> {
  const all: RawPlayedTitle[] = [];
  for (let offset = 0; offset < 5000; offset += 200) {
    const res = await psnGetJson<{ titles?: RawPlayedTitle[]; totalItemCount?: number }>(
      accessToken,
      `/gamelist/v2/users/me/titles?categories=ps4_game,ps5_native_game&limit=200&offset=${offset}`,
      "zh-CN"
    );
    if (res.status === 401) {
      throw new PsnAuthExpiredError();
    }
    if (res.status !== 200 || !res.data) {
      if (offset === 0) {
        throw new Error(t("psn.titlesFailed", { status: res.status }));
      }
      break;
    }
    const batch = res.data.titles ?? [];
    all.push(...batch);
    if (batch.length < 200 || offset + 200 >= (res.data.totalItemCount ?? 0)) {
      break;
    }
  }
  return all;
}

async function fetchTrophySummaryMap(
  accessToken: string,
  titleIds: string[]
): Promise<{
  byCommId: Map<string, TrophySummary>;
  byNormName: Map<string, TrophySummary>;
  titleToCommId: Map<string, string>;
}> {
  const byCommId = new Map<string, TrophySummary>();
  const byNormName = new Map<string, TrophySummary>();
  const titleToCommId = new Map<string, string>();

  // 1. Fetch all trophy titles for the user
  for (let offset = 0; offset < 5000; offset += 800) {
    const res = await psnGetJson<{ trophyTitles?: RawTrophyTitle[]; totalItemCount?: number }>(
      accessToken,
      `/trophy/v1/users/me/trophyTitles?limit=800&offset=${offset}`,
      "zh-CN"
    );
    if (res.status !== 200 || !res.data) break;

    for (const raw of res.data.trophyTitles ?? []) {
      const earnedPlat = raw.earnedTrophies?.platinum ?? 0;
      const earnedGold = raw.earnedTrophies?.gold ?? 0;
      const earnedSilver = raw.earnedTrophies?.silver ?? 0;
      const earnedBronze = raw.earnedTrophies?.bronze ?? 0;
      const unlocked = earnedPlat + earnedGold + earnedSilver + earnedBronze;

      const total =
        (raw.definedTrophies?.platinum ?? 0) +
        (raw.definedTrophies?.gold ?? 0) +
        (raw.definedTrophies?.silver ?? 0) +
        (raw.definedTrophies?.bronze ?? 0);

      if (total <= 0) continue;

      const summary: TrophySummary = {
        unlocked,
        total,
        percentage:
          typeof raw.progress === "number"
            ? Math.round(raw.progress)
            : Math.round((unlocked / total) * 100),
        platinum: earnedPlat,
        gold: earnedGold,
        silver: earnedSilver,
        bronze: earnedBronze,
        updatedAt: raw.lastUpdatedDateTime,
      };

      if (raw.npCommunicationId) {
        byCommId.set(raw.npCommunicationId, summary);
      }
      if (raw.trophyTitleName) {
        const norm = normalizeGameTitle(cleanPsnTitle(raw.trophyTitleName));
        if (norm && !byNormName.has(norm)) {
          byNormName.set(norm, summary);
        }
      }
    }

    if (offset + 800 >= (res.data.totalItemCount ?? 0)) {
      break;
    }
  }

  // 2. Map titleIds -> npCommunicationId in small batches (5 per request, Sony limit)
  if (byCommId.size > 0 && titleIds.length > 0) {
    const limitedIds = titleIds.slice(0, 150);
    for (let i = 0; i < limitedIds.length; i += 5) {
      const batch = limitedIds.slice(i, i + 5);
      const res = await psnGetJson<{
        titles?: Array<{
          npTitleId?: string;
          trophyTitles?: Array<{ npCommunicationId?: string }>;
        }>;
      }>(
        accessToken,
        `/trophy/v1/users/me/titles/trophyTitles?npTitleIds=${batch
          .map(encodeURIComponent)
          .join(",")}`
      );
      if (res.status !== 200 || !res.data) continue;
      for (const item of res.data.titles ?? []) {
        const commId = item.trophyTitles?.[0]?.npCommunicationId;
        if (item.npTitleId && commId) {
          titleToCommId.set(item.npTitleId, commId);
        }
      }
    }
  }

  return { byCommId, byNormName, titleToCommId };
}

export async function syncPsnLibrary(
  creds: DesktopCredentials,
  options: { onProgress?: (progress: PsnSyncProgress) => void }
): Promise<PsnSyncResult> {
  const report = (stage: PsnSyncProgress["stage"], message: string) => {
    options.onProgress?.({ stage, message });
  };

  report("auth", t("psn.progressAuth"));
  let accessToken = await resolveValidAccessToken(creds, false);

  report("titles", t("psn.progressTitles"));
  let rawTitles: RawPlayedTitle[];
  try {
    rawTitles = await fetchPlayedTitles(accessToken);
  } catch (err) {
    if (err instanceof PsnAuthExpiredError) {
      // Retry once with a forced refresh / npsso re-exchange
      accessToken = await resolveValidAccessToken(creds, true);
      rawTitles = await fetchPlayedTitles(accessToken);
    } else {
      throw err;
    }
  }

  const validTitles = rawTitles.filter((t) => Boolean(t.titleId && t.name));

  report("trophies", t("psn.progressTrophies"));
  let trophyLookup: {
    byCommId: Map<string, TrophySummary>;
    byNormName: Map<string, TrophySummary>;
    titleToCommId: Map<string, string>;
  } = {
    byCommId: new Map(),
    byNormName: new Map(),
    titleToCommId: new Map(),
  };

  try {
    trophyLookup = await fetchTrophySummaryMap(
      accessToken,
      validTitles.map((t) => t.titleId as string)
    );
  } catch {
    // Trophy sync failure should not block the game library
  }

  const nowIso = new Date().toISOString();
  const incoming: IncomingPlatformGame[] = [];
  let trophiesMatched = 0;

  for (const raw of validTitles) {
    const titleId = raw.titleId as string;
    const title = cleanPsnTitle(raw.name as string);
    const hours = parseIsoDurationToHours(raw.playDuration);
    const deviceLabel = deviceLabelForCategory(raw.category);
    const { coverUrl, fallbackCoverUrl } = pickBestCover(raw);

    const commId = trophyLookup.titleToCommId.get(titleId);
    const trophySummary =
      (commId ? trophyLookup.byCommId.get(commId) : undefined) ||
      trophyLookup.byNormName.get(normalizeGameTitle(title));
    if (trophySummary) {
      trophiesMatched += 1;
    }

    incoming.push({
      displayTitle: title,
      coverUrl,
      fallbackCoverUrl,
      entry: {
        platform: "psn",
        externalId: titleId,
        title,
        coverUrl,
        fallbackCoverUrl,
        playtimeHours: hours,
        playtime2WeeksHours: 0,
        playtimeByDevice: hours > 0 ? { [deviceLabel]: hours } : undefined,
        firstPlayedAt: raw.firstPlayedDateTime,
        lastPlayedAt: raw.lastPlayedDateTime,
        playCount: typeof raw.playCount === "number" ? raw.playCount : undefined,
        trophySummary,
        syncedAt: nowIso,
      },
    });
  }

  return {
    incoming,
    totalFetched: validTitles.length,
    trophiesMatched,
  };
}
