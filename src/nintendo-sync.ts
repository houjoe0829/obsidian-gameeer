import { requestUrl } from "obsidian";
import { t } from "./i18n";
import { IncomingPlatformGame, normalizeGameTitle, roundHours } from "./storage";
import { NintendoTokenCache } from "./types";

const NA_CLIENT_ID = "71b963c1b7b6d119";
export const NINTENDO_REDIRECT_URI = `npf${NA_CLIENT_ID}://auth`;
const NA_SCOPE = "openid user user.birthday user.screenName";
const NA_AUTH_BASE = "https://accounts.nintendo.com/connect/1.0.0";
const NA_API_BASE = "https://api.accounts.nintendo.com/2.0.0";
const CORAL_BASE = "https://api-lp1.znc.srv.nintendo.net";

// Community signing service (nxapi-znca-api) required for Nintendo Coral API encryption
const SIGNER_TOKEN_URL = "https://nxapi-auth.fancy.org.uk/api/oauth/token";
const SIGNER_CLIENT_ID = "PWel8OIrEux7ABhjDItZ3g";
const SIGNER_API_BASE = "https://nxapi-znca-api.fancy.org.uk/api/znca/";
const SIGNER_CLIENT_VERSION = "d8fAZDPzwimzQ7c6";
const USER_AGENT =
  "Gameeer-Obsidian/0.1 (+https://github.com/houjoe0829/obsidian-gameeer)";

const MEDIA_APP_REGEX =
  /^(youtube|netflix|hulu|twitch|crunchyroll|funimation|disney\+|prime video|amazon prime video|spotify|pluto tv|plex|dazn|abema|niconico|u-next|tubi|vevo|bilibili)$/i;

export interface NintendoAuthSession {
  url: string;
  verifier: string;
}

export interface NintendoSyncProgress {
  stage: "auth" | "signer" | "playlog";
  message: string;
}

export interface NintendoSyncResult {
  incoming: IncomingPlatformGame[];
  totalFetched: number;
}

interface SignerSession {
  token: string;
  expires: number;
  version: string;
}

interface CoralLoginState {
  token: string;
  nsaId: string;
  expires: number;
}

interface CoralEnvelope<T> {
  status?: number;
  result?: T;
  errorMessage?: string;
}

interface RawNintendoPlayedGame {
  name?: string;
  imageUri?: string | null;
  shopUri?: string | null;
  totalPlayTime?: number;
  firstPlayedAt?: number;
}

let cachedSigner: SignerSession | null = null;
let cachedCoral: { login: CoralLoginState; session: SignerSession; owner: string } | null = null;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64ToBytes(text: string): Uint8Array {
  const plain = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = plain + "=".repeat((4 - (plain.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomBytes(count: number): Uint8Array {
  const values = new Uint8Array(count);
  crypto.getRandomValues(values);
  return values;
}

function cleanNintendoTitle(name: string): string {
  return name.replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
}

function isMediaApp(name: string): boolean {
  return MEDIA_APP_REGEX.test(cleanNintendoTitle(name));
}

export async function createNintendoAuthSession(): Promise<NintendoAuthSession> {
  const verifier = bytesToBase64Url(randomBytes(32));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  const params = new URLSearchParams({
    state: bytesToBase64Url(randomBytes(36)),
    redirect_uri: NINTENDO_REDIRECT_URI,
    client_id: NA_CLIENT_ID,
    scope: NA_SCOPE,
    response_type: "session_token_code",
    session_token_code_challenge: bytesToBase64Url(new Uint8Array(digest)),
    session_token_code_challenge_method: "S256",
    theme: "login_form",
  });
  return {
    url: `${NA_AUTH_BASE}/authorize?${params.toString()}`,
    verifier,
  };
}

export function extractNintendoCodeFromRedirect(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(NINTENDO_REDIRECT_URI)) {
    const match = /[?&#]session_token_code=([^&#]+)/.exec(trimmed);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  }
  // Allow pasting a raw session_token_code directly if it contains no spaces
  if (/^[A-Za-z0-9._-]{20,}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

async function fetchSessionToken(code: string, verifier: string): Promise<string> {
  const resp = await requestUrl({
    url: `${NA_AUTH_BASE}/api/session_token`,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": "NASDKAPI; Android",
    },
    body: new URLSearchParams({
      client_id: NA_CLIENT_ID,
      session_token_code: code,
      session_token_code_verifier: verifier,
    }).toString(),
    throw: false,
  });

  if (resp.status !== 200) {
    throw new Error(
      t("switch.exchangeFailed", { status: resp.status })
    );
  }
  const token = (resp.json as { session_token?: string }).session_token;
  if (!token) {
    throw new Error(t("switch.noSessionToken"));
  }
  return token;
}

async function fetchNaToken(sessionToken: string): Promise<{ idToken: string; accessToken: string }> {
  const resp = await requestUrl({
    url: `${NA_AUTH_BASE}/api/token`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "Dalvik/2.1.0 (Linux; U; Android 8.0.0)",
    },
    body: JSON.stringify({
      client_id: NA_CLIENT_ID,
      session_token: sessionToken,
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer-session-token",
    }),
    throw: false,
  });

  if (resp.status !== 200) {
    throw new Error(t("switch.authFailed", { status: resp.status }));
  }
  const json = resp.json as { id_token?: string; access_token?: string };
  if (!json.id_token || !json.access_token) {
    throw new Error(t("switch.incompleteTokens"));
  }
  return { idToken: json.id_token, accessToken: json.access_token };
}

async function fetchNaUser(
  accessToken: string
): Promise<{ id: string; language: string; nickname?: string }> {
  const resp = await requestUrl({
    url: `${NA_API_BASE}/users/me`,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      "User-Agent": "NASDKAPI; Android",
    },
    throw: false,
  });
  if (resp.status !== 200) {
    throw new Error(t("switch.profileFailed", { status: resp.status }));
  }
  const json = resp.json as { id?: string; language?: string; nickname?: string };
  if (!json.id) {
    throw new Error(t("switch.missingAccountId"));
  }
  return {
    id: json.id,
    language: json.language || "zh-CN",
    nickname: json.nickname,
  };
}

export async function exchangeNintendoAuthCode(
  code: string,
  verifier: string
): Promise<NintendoTokenCache> {
  const sessionToken = await fetchSessionToken(code, verifier);
  const na = await fetchNaToken(sessionToken);
  const user = await fetchNaUser(na.accessToken);
  return {
    sessionToken,
    naId: user.id,
    nickname: user.nickname,
  };
}

async function getSignerSession(): Promise<SignerSession> {
  if (cachedSigner && cachedSigner.expires > Date.now() + 60000) {
    return cachedSigner;
  }

  const [tokenResp, configResp] = await Promise.all([
    requestUrl({
      url: SIGNER_TOKEN_URL,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: SIGNER_CLIENT_ID,
        scope: "ca:gf ca:er ca:dr",
      }).toString(),
      throw: false,
    }),
    requestUrl({
      url: `${SIGNER_API_BASE}config`,
      headers: { "User-Agent": USER_AGENT },
      throw: false,
    }),
  ]);

  if (tokenResp.status !== 200 || configResp.status !== 200) {
    throw new Error(
      t("switch.signerFailed", { tokenStatus: tokenResp.status, configStatus: configResp.status })
    );
  }

  const tokenJson = tokenResp.json as { access_token?: string; expires_in?: number };
  const versions =
    (configResp.json as { versions?: Array<{ platform?: string; version?: string }> }).versions ??
    [];
  const version = versions.find((v) => v.platform === "Android")?.version;

  if (!tokenJson.access_token || !version) {
    throw new Error(t("switch.signerBadConfig"));
  }

  cachedSigner = {
    token: tokenJson.access_token,
    expires: Date.now() + (tokenJson.expires_in ?? 600) * 1000,
    version,
  };
  return cachedSigner;
}

async function signerPost(
  session: SignerSession,
  path: string,
  body: unknown,
  accept = "application/json"
): Promise<{ status: number; text: string }> {
  const resp = await requestUrl({
    url: SIGNER_API_BASE + path,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: accept,
      "User-Agent": USER_AGENT,
      "X-znca-Platform": "Android",
      "X-znca-Version": session.version,
      "X-znca-Client-Version": SIGNER_CLIENT_VERSION,
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify(body),
    throw: false,
  });
  return { status: resp.status, text: resp.text };
}

async function decodeCoralResponse<T>(
  session: SignerSession,
  resp: { status: number; arrayBuffer: ArrayBuffer }
): Promise<T> {
  let envelope: CoralEnvelope<T>;
  try {
    envelope = JSON.parse(new TextDecoder().decode(resp.arrayBuffer)) as CoralEnvelope<T>;
  } catch {
    const decrypted = await signerPost(
      session,
      "decrypt-response",
      { data: bytesToBase64(new Uint8Array(resp.arrayBuffer)) },
      "text/plain"
    );
    if (decrypted.status !== 200) {
      throw new Error(t("switch.decryptFailed", { status: decrypted.status }));
    }
    envelope = JSON.parse(decrypted.text) as CoralEnvelope<T>;
  }

  if (envelope.status !== 0 || envelope.result === undefined) {
    throw new Error(
      envelope.errorMessage
        ? t("switch.apiError", { message: envelope.errorMessage })
        : t("switch.apiStatusFailed", { status: envelope.status ?? resp.status })
    );
  }
  return envelope.result;
}

async function coralLogin(
  session: SignerSession,
  idToken: string,
  user: { id: string; language: string }
): Promise<CoralLoginState> {
  const url = `${CORAL_BASE}/v4/Account/Login`;
  const signed = await signerPost(session, "f", {
    hash_method: "1",
    token: idToken,
    na_id: user.id,
    encrypt_token_request: {
      url,
      parameter: {
        naIdToken: idToken,
        language: user.language,
        timestamp: 0,
        requestId: "",
        f: "",
      },
    },
  });

  if (signed.status !== 200) {
    throw new Error(t("switch.signLoginFailed", { status: signed.status }));
  }

  const encryptedBody = (JSON.parse(signed.text) as { encrypted_token_request?: string })
    .encrypted_token_request;
  if (!encryptedBody) {
    throw new Error(t("switch.signLoginEmpty"));
  }

  const resp = await requestUrl({
    url,
    method: "POST",
    headers: {
      "X-Platform": "Android",
      "X-ProductVersion": session.version,
      "Content-Type": "application/octet-stream",
      Accept: "application/octet-stream,application/json",
      "User-Agent": `com.nintendo.znca/${session.version}(Android/12)`,
    },
    body: base64ToBytes(encryptedBody).buffer as ArrayBuffer,
    throw: false,
  });

  const result = await decodeCoralResponse<{
    user?: { nsaId?: string };
    webApiServerCredential?: { accessToken?: string; expiresIn?: number };
  }>(session, resp);

  const token = result.webApiServerCredential?.accessToken;
  const nsaId = result.user?.nsaId;
  if (!token || !nsaId) {
    throw new Error(t("switch.missingCoralToken"));
  }

  return {
    token,
    nsaId,
    expires: Date.now() + (result.webApiServerCredential?.expiresIn ?? 7200) * 1000,
  };
}

async function coralCall<T>(
  session: SignerSession,
  login: CoralLoginState,
  path: string,
  parameter: Record<string, unknown>,
  acceptLanguage: string
): Promise<T> {
  const url = CORAL_BASE + path;
  const sealed = await signerPost(session, "encrypt-request", {
    url,
    token: login.token,
    data: JSON.stringify({ parameter }),
  });

  if (sealed.status !== 200) {
    throw new Error(t("switch.encryptFailed", { status: sealed.status }));
  }

  const data = (JSON.parse(sealed.text) as { data?: string }).data;
  if (!data) {
    throw new Error(t("switch.encryptEmpty"));
  }

  const resp = await requestUrl({
    url,
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      Accept: "application/octet-stream,application/json",
      "Accept-Language": acceptLanguage,
      "User-Agent": `com.nintendo.znca/${session.version}(Android/12)`,
      Authorization: `Bearer ${login.token}`,
      Pragma: "no-cache",
      "Cache-Control": "no-cache",
    },
    body: base64ToBytes(data).buffer as ArrayBuffer,
    throw: false,
  });

  return decodeCoralResponse<T>(session, resp);
}

export async function syncNintendoLibrary(
  tokens: NintendoTokenCache,
  options: { onProgress?: (progress: NintendoSyncProgress) => void }
): Promise<NintendoSyncResult> {
  const report = (stage: NintendoSyncProgress["stage"], message: string) => {
    options.onProgress?.({ stage, message });
  };

  let acceptLanguage = "zh-CN";
  const soon = Date.now() + 60000;
  let held =
    cachedCoral &&
    cachedCoral.owner === tokens.sessionToken &&
    cachedCoral.login.expires > soon &&
    cachedCoral.session.expires > soon
      ? cachedCoral
      : null;

  if (!held) {
    cachedCoral = null;
    cachedSigner = null;

    report("signer", t("switch.progressSigner"));
    const session = await getSignerSession();

    report("auth", t("switch.progressAuth"));
    const na = await fetchNaToken(tokens.sessionToken);
    const user = await fetchNaUser(na.accessToken);
    acceptLanguage = user.language || "zh-CN";

    const login = await coralLogin(session, na.idToken, user);
    held = { login, session, owner: tokens.sessionToken };
    cachedCoral = held;
  }

  report("playlog", t("switch.progressPlaylog"));
  let rawGames: RawNintendoPlayedGame[];
  try {
    rawGames = await coralCall<RawNintendoPlayedGame[]>(
      held.session,
      held.login,
      "/v4/User/PlayLog/Show",
      { nsaId: held.login.nsaId },
      acceptLanguage
    );
  } catch (err) {
    cachedCoral = null;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const incoming: IncomingPlatformGame[] = [];

  for (const raw of rawGames ?? []) {
    if (!raw.name || isMediaApp(raw.name)) continue;
    const title = cleanNintendoTitle(raw.name);
    if (!title) continue;

    const minutes = Number(raw.totalPlayTime) || 0;
    const hours = roundHours(minutes / 60);
    const firstPlayedAt =
      typeof raw.firstPlayedAt === "number" && raw.firstPlayedAt > 0
        ? new Date(raw.firstPlayedAt * 1000).toISOString()
        : undefined;
    const norm = normalizeGameTitle(title);
    const externalId = `ns-${norm || title.toLowerCase().slice(0, 32)}`;

    incoming.push({
      displayTitle: title,
      coverUrl: raw.imageUri || undefined,
      entry: {
        platform: "switch",
        externalId,
        title,
        coverUrl: raw.imageUri || undefined,
        playtimeHours: hours,
        playtime2WeeksHours: 0,
        firstPlayedAt,
        syncedAt: nowIso,
      },
    });
  }

  return {
    incoming,
    totalFetched: incoming.length,
  };
}
