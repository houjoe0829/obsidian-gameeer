import { requestUrl } from "obsidian";
import { t } from "./i18n";
import {
  IncomingPlatformGame,
  loadDesktopCredentials,
  roundHours,
  saveDesktopCredentials,
} from "./storage";
import { DesktopCredentials, TrophySummary, XboxTokenCache } from "./types";

// Public Microsoft OAuth client ID used by Playnite's open-source Xbox integration
const XBOX_CLIENT_ID = "38cd2fa8-66fd-4760-afb2-405eb65d5b0c";
export const XBOX_REDIRECT_URI = "https://login.live.com/oauth20_desktop.srf";
const XBOX_SCOPE = "Xboxlive.signin Xboxlive.offline_access";

const LIVE_AUTH_URL = "https://login.live.com/oauth20_authorize.srf";
const LIVE_TOKEN_URL = "https://login.live.com/oauth20_token.srf";
const XBL_USER_AUTH_URL = "https://user.auth.xboxlive.com/user/authenticate";
const XBL_XSTS_AUTH_URL = "https://xsts.auth.xboxlive.com/xsts/authorize";
const XBL_TITLEHUB_BASE = "https://titlehub.xboxlive.com";
const XBL_USERSTATS_BATCH_URL = "https://userstats.xboxlive.com/batch";

const STATS_BATCH_SIZE = 80;

export class XboxAuthExpiredError extends Error {
  constructor(message = t("xbox.expiredDefault")) {
    super(message);
    this.name = "XboxAuthExpiredError";
  }
}

export interface XboxSyncProgress {
  stage: "auth" | "titles" | "stats";
  message: string;
}

export interface XboxSyncResult {
  incoming: IncomingPlatformGame[];
  totalFetched: number;
  playtimeMatched: number;
}

interface LiveTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface XblAuthResponse {
  Token?: string;
  NotAfter?: string;
  DisplayClaims?: {
    xui?: Array<{
      uhs?: string;
      xid?: string;
      gtg?: string;
    }>;
  };
  XErr?: number;
  Message?: string;
}

interface XboxTitleImage {
  url?: string;
  type?: string;
}

interface XboxTitleItem {
  titleId?: string;
  name?: string;
  type?: string;
  displayImage?: string;
  images?: XboxTitleImage[];
  devices?: string[];
  titleHistory?: {
    lastTimePlayed?: string;
  };
  achievement?: {
    currentAchievements?: number;
    totalAchievements?: number;
    progressPercentage?: number;
    currentGamerscore?: number;
    totalGamerscore?: number;
  };
  detail?: {
    description?: string;
    shortDescription?: string;
    publisherName?: string;
    developerName?: string;
    releaseDate?: string;
    genres?: string[];
  };
}

interface XboxTitleHistoryResponse {
  xuid?: string;
  titles?: XboxTitleItem[];
}

interface XboxUserStatsResponse {
  statlistscollection?: Array<{
    stats?: Array<{
      titleid?: string;
      value?: string;
    }>;
  }>;
}

export function buildXboxAuthUrl(): string {
  const params = new URLSearchParams({
    client_id: XBOX_CLIENT_ID,
    response_type: "code",
    approval_prompt: "auto",
    scope: XBOX_SCOPE,
    redirect_uri: XBOX_REDIRECT_URI,
  });
  return `${LIVE_AUTH_URL}?${params.toString()}`;
}

export function extractXboxCodeFromRedirect(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Support pasting the full callback URL: https://login.live.com/oauth20_desktop.srf?code=M.C5...
  const codeMatch = trimmed.match(/[?&#]code=([^&#\s]+)/i);
  if (codeMatch?.[1]) {
    try {
      return decodeURIComponent(codeMatch[1]);
    } catch {
      return codeMatch[1];
    }
  }

  // Also support pasting the raw authorization code directly
  if (!trimmed.includes(" ") && !trimmed.includes("://") && trimmed.length >= 16) {
    return trimmed;
  }

  return null;
}

async function requestLiveToken(params: Record<string, string>): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}> {
  const body = new URLSearchParams({
    ...params,
    scope: XBOX_SCOPE,
    client_id: XBOX_CLIENT_ID,
    redirect_uri: XBOX_REDIRECT_URI,
  }).toString();

  const resp = await requestUrl({
    url: LIVE_TOKEN_URL,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    throw: false,
  });

  const data = (resp.json ?? {}) as LiveTokenResponse;
  if (resp.status !== 200 || !data.access_token) {
    const errDetail = data.error_description || data.error || `HTTP ${resp.status}`;
    if (
      params.grant_type === "refresh_token" &&
      (resp.status === 400 || resp.status === 401 || data.error === "invalid_grant")
    ) {
      throw new XboxAuthExpiredError();
    }
    throw new Error(t("xbox.oauthFailed", { error: errDetail }));
  }

  const expiresInSec = typeof data.expires_in === "number" ? data.expires_in : 3600;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || params.refresh_token || "",
    expiresAt: Date.now() + expiresInSec * 1000,
  };
}

async function exchangeAccessTokenForXsts(accessToken: string): Promise<{
  xstsToken: string;
  uhs: string;
  xuid: string;
  gamertag?: string;
  xstsExpiresAt: number;
}> {
  const userAuthResp = await requestUrl({
    url: XBL_USER_AUTH_URL,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-xbl-contract-version": "1",
    },
    body: JSON.stringify({
      RelyingParty: "http://auth.xboxlive.com",
      TokenType: "JWT",
      Properties: {
        AuthMethod: "RPS",
        SiteName: "user.auth.xboxlive.com",
        RpsTicket: `d=${accessToken}`,
      },
    }),
    throw: false,
  });

  if (userAuthResp.status !== 200) {
    throw new Error(t("xbox.userAuthFailed", { status: userAuthResp.status }));
  }
  const userAuth = (userAuthResp.json ?? {}) as XblAuthResponse;
  if (!userAuth.Token) {
    throw new Error(t("xbox.missingUserToken"));
  }

  const xstsResp = await requestUrl({
    url: XBL_XSTS_AUTH_URL,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-xbl-contract-version": "1",
    },
    body: JSON.stringify({
      RelyingParty: "http://xboxlive.com",
      TokenType: "JWT",
      Properties: {
        SandboxId: "RETAIL",
        UserTokens: [userAuth.Token],
      },
    }),
    throw: false,
  });

  const xsts = (xstsResp.json ?? {}) as XblAuthResponse;
  if (xstsResp.status !== 200 || !xsts.Token) {
    if (xsts.XErr === 2148916233) {
      throw new Error(t("xbox.noProfile"));
    }
    if (xsts.XErr === 2148916238) {
      throw new Error(t("xbox.childAccount"));
    }
    throw new Error(t("xbox.xstsFailed", { status: xstsResp.status }));
  }

  const xui = xsts.DisplayClaims?.xui?.[0];
  if (!xui?.uhs || !xui?.xid) {
    throw new Error(t("xbox.missingXuid"));
  }

  const parsedExpiry = xsts.NotAfter ? new Date(xsts.NotAfter).getTime() : 0;
  const xstsExpiresAt =
    Number.isFinite(parsedExpiry) && parsedExpiry > Date.now()
      ? parsedExpiry
      : Date.now() + 12 * 3600 * 1000;

  return {
    xstsToken: xsts.Token,
    uhs: xui.uhs,
    xuid: xui.xid,
    gamertag: xui.gtg || undefined,
    xstsExpiresAt,
  };
}

export async function exchangeXboxAuthCode(code: string): Promise<XboxTokenCache> {
  const live = await requestLiveToken({
    grant_type: "authorization_code",
    code,
  });
  if (!live.refreshToken) {
    throw new Error(t("xbox.missingRefreshToken"));
  }
  const xsts = await exchangeAccessTokenForXsts(live.accessToken);
  return {
    refreshToken: live.refreshToken,
    accessToken: live.accessToken,
    accessExpiresAt: live.expiresAt,
    xstsToken: xsts.xstsToken,
    uhs: xsts.uhs,
    xuid: xsts.xuid,
    gamertag: xsts.gamertag,
    xstsExpiresAt: xsts.xstsExpiresAt,
  };
}

function markXboxReauthNeeded(): void {
  const latest = loadDesktopCredentials();
  saveDesktopCredentials({
    ...latest,
    xboxNeedsReauth: true,
  });
}

function saveRefreshedXboxTokens(tokens: XboxTokenCache): void {
  const latest = loadDesktopCredentials();
  saveDesktopCredentials({
    ...latest,
    xboxTokens: tokens,
    xboxNeedsReauth: false,
  });
}

async function ensureValidXboxTokens(
  creds: DesktopCredentials,
  forceRefresh = false
): Promise<XboxTokenCache> {
  const existing = creds.xboxTokens;
  if (!existing?.refreshToken) {
    throw new XboxAuthExpiredError(t("xbox.notBound"));
  }

  const now = Date.now();
  const safetyBufferMs = 5 * 60 * 1000;

  if (
    !forceRefresh &&
    existing.xstsToken &&
    existing.uhs &&
    existing.xuid &&
    existing.xstsExpiresAt > now + safetyBufferMs
  ) {
    return existing;
  }

  try {
    let accessToken = existing.accessToken;
    let refreshToken = existing.refreshToken;
    let accessExpiresAt = existing.accessExpiresAt;

    if (forceRefresh || !accessToken || accessExpiresAt <= now + safetyBufferMs) {
      const live = await requestLiveToken({
        grant_type: "refresh_token",
        refresh_token: existing.refreshToken,
      });
      accessToken = live.accessToken;
      refreshToken = live.refreshToken || existing.refreshToken;
      accessExpiresAt = live.expiresAt;
    }

    const xsts = await exchangeAccessTokenForXsts(accessToken);
    const updated: XboxTokenCache = {
      refreshToken,
      accessToken,
      accessExpiresAt,
      xstsToken: xsts.xstsToken,
      uhs: xsts.uhs,
      xuid: xsts.xuid,
      gamertag: xsts.gamertag || existing.gamertag,
      xstsExpiresAt: xsts.xstsExpiresAt,
    };
    saveRefreshedXboxTokens(updated);
    return updated;
  } catch (err) {
    if (err instanceof XboxAuthExpiredError) {
      markXboxReauthNeeded();
    }
    throw err;
  }
}

function buildXboxHeaders(tokens: XboxTokenCache): Record<string, string> {
  return {
    Authorization: `XBL3.0 x=${tokens.uhs};${tokens.xstsToken}`,
    "x-xbl-contract-version": "2",
    "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8",
    Accept: "application/json",
  };
}

function pickXboxCoverUrl(item: XboxTitleItem): { coverUrl: string; fallbackCoverUrl?: string } {
  const images = item.images ?? [];
  // Prefer 2:3 vertical poster art, then box art, then fallback to displayImage
  const preferredTypes = ["Poster", "TitledHeroArt", "BoxArt", "BrandedKeyArt", "SuperHeroArt"];
  for (const typeName of preferredTypes) {
    const found = images.find(
      (img) => img.url && img.type?.toLowerCase() === typeName.toLowerCase()
    );
    if (found?.url) {
      const fallback = item.displayImage && item.displayImage !== found.url ? item.displayImage : undefined;
      return { coverUrl: found.url, fallbackCoverUrl: fallback };
    }
  }
  return { coverUrl: item.displayImage || "" };
}

function extractReleaseYear(iso?: string): number | undefined {
  if (!iso) return undefined;
  const match = iso.match(/^(\d{4})/);
  if (!match) return undefined;
  const year = Number(match[1]);
  return year >= 1970 && year <= 2100 ? year : undefined;
}

function normalizeIsoDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime()) || parsed.getFullYear() < 2001) {
    return undefined;
  }
  return parsed.toISOString();
}

function mapXboxTrophySummary(
  ach: XboxTitleItem["achievement"],
  nowIso: string
): TrophySummary | undefined {
  if (!ach) return undefined;
  const total = ach.totalAchievements ?? 0;
  const unlocked = ach.currentAchievements ?? 0;
  if (total <= 0) return undefined;
  const percentage =
    typeof ach.progressPercentage === "number" && Number.isFinite(ach.progressPercentage)
      ? Math.round(ach.progressPercentage)
      : Math.round((unlocked / total) * 100);
  return {
    unlocked,
    total,
    percentage,
    updatedAt: nowIso,
  };
}

async function fetchXboxTitleHistory(tokens: XboxTokenCache): Promise<XboxTitleItem[]> {
  const url = `${XBL_TITLEHUB_BASE}/users/xuid(${encodeURIComponent(tokens.xuid)})/titles/titlehistory/decoration/achievement,image,detail`;
  const resp = await requestUrl({
    url,
    method: "GET",
    headers: buildXboxHeaders(tokens),
    throw: false,
  });

  if (resp.status === 401 || resp.status === 403) {
    throw new XboxAuthExpiredError();
  }
  if (resp.status !== 200) {
    throw new Error(t("xbox.titlesFailed", { status: resp.status }));
  }

  const data = (resp.json ?? {}) as XboxTitleHistoryResponse;
  return data.titles ?? [];
}

async function fetchXboxMinutesPlayedMap(
  tokens: XboxTokenCache,
  titleIds: string[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (titleIds.length === 0) return result;

  for (let i = 0; i < titleIds.length; i += STATS_BATCH_SIZE) {
    const chunk = titleIds.slice(i, i + STATS_BATCH_SIZE);
    const resp = await requestUrl({
      url: XBL_USERSTATS_BATCH_URL,
      method: "POST",
      headers: {
        ...buildXboxHeaders(tokens),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        arrangebyfield: "xuid",
        xuids: [tokens.xuid],
        stats: chunk.map((titleid) => ({
          name: "MinutesPlayed",
          titleid,
        })),
      }),
      throw: false,
    });

    if (resp.status !== 200) {
      // UserStats is optional per-batch; keep title list even if stats endpoint rate-limits
      continue;
    }

    const data = (resp.json ?? {}) as XboxUserStatsResponse;
    const statsList = data.statlistscollection?.[0]?.stats ?? [];
    for (const stat of statsList) {
      if (!stat.titleid || stat.value === undefined || stat.value === null) continue;
      const mins = Number(stat.value);
      if (Number.isFinite(mins) && mins > 0) {
        result.set(String(stat.titleid), mins);
      }
    }
  }

  return result;
}

export async function syncXboxLibrary(
  creds: DesktopCredentials,
  options: { onProgress?: (progress: XboxSyncProgress) => void }
): Promise<XboxSyncResult> {
  const nowIso = new Date().toISOString();

  options.onProgress?.({ stage: "auth", message: t("xbox.progressAuth") });
  let tokens = await ensureValidXboxTokens(creds, false);

  options.onProgress?.({ stage: "titles", message: t("xbox.progressTitles") });
  let rawTitles: XboxTitleItem[];
  try {
    rawTitles = await fetchXboxTitleHistory(tokens);
  } catch (err) {
    if (err instanceof XboxAuthExpiredError) {
      // Retry once with forced refresh before asking user to rebind
      tokens = await ensureValidXboxTokens(loadDesktopCredentials(), true);
      rawTitles = await fetchXboxTitleHistory(tokens);
    } else {
      throw err;
    }
  }

  // Keep only actual games (exclude system apps like Microsoft Store, Edge, YouTube, Netflix)
  const gameTitles = rawTitles.filter(
    (item) => item.titleId && item.name && item.type?.toLowerCase() === "game"
  );

  const uniqueTitleIds = Array.from(new Set(gameTitles.map((item) => String(item.titleId))));
  options.onProgress?.({
    stage: "stats",
    message: t("xbox.progressStats", { count: uniqueTitleIds.length }),
  });
  const minutesMap = await fetchXboxMinutesPlayedMap(tokens, uniqueTitleIds);

  const incoming: IncomingPlatformGame[] = [];
  let playtimeMatched = 0;

  for (const item of gameTitles) {
    const titleId = String(item.titleId);
    const title = (item.name || "").replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
    if (!title) continue;

    const mins = minutesMap.get(titleId) ?? 0;
    if (mins > 0) playtimeMatched += 1;
    const hours = roundHours(mins / 60);

    const { coverUrl, fallbackCoverUrl } = pickXboxCoverUrl(item);
    const lastPlayedAt = normalizeIsoDate(item.titleHistory?.lastTimePlayed);
    const trophySummary = mapXboxTrophySummary(item.achievement, nowIso);
    const releaseYear = extractReleaseYear(item.detail?.releaseDate);
    const genres = (item.detail?.genres ?? []).filter(Boolean).slice(0, 4);
    const description = (item.detail?.shortDescription || item.detail?.description || "").trim();
    const developers = item.detail?.developerName ? [item.detail.developerName] : undefined;
    const publishers = item.detail?.publisherName ? [item.detail.publisherName] : undefined;

    incoming.push({
      entry: {
        platform: "xbox",
        externalId: titleId,
        title,
        coverUrl: coverUrl || undefined,
        fallbackCoverUrl,
        playtimeHours: hours,
        playtime2WeeksHours: 0,
        lastPlayedAt,
        trophySummary,
        syncedAt: nowIso,
      },
      displayTitle: title,
      coverUrl: coverUrl || undefined,
      fallbackCoverUrl,
      releaseYear,
      genres: genres.length > 0 ? genres : undefined,
      summary:
        description || developers || publishers
          ? {
              description: description || undefined,
              developers,
              publishers,
            }
          : undefined,
    });
  }

  return {
    incoming,
    totalFetched: incoming.length,
    playtimeMatched,
  };
}
