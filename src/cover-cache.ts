import { App, normalizePath, requestUrl } from "obsidian";
import { GameRecord } from "./types";

const DOWNLOAD_CONCURRENCY = 4;
const MAX_COVER_EDGE = 600;
const WEBP_QUALITY = 0.82;
const RECOMPRESS_WEBP_THRESHOLD_BYTES = 150 * 1024;

export interface CoverDownloadSummary {
  games: GameRecord[];
  downloaded: number;
  optimized: number;
  skipped: number;
  failed: number;
}

export function getCoversFolderPath(dataFolder: string): string {
  const base = dataFolder.trim() || "Gameeer/Data";
  return normalizePath(`${base}/covers`);
}

function sanitizeCoverFileBase(gameId: string): string {
  const cleaned = gameId.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "cover";
}

function inferImageExtension(contentType: string | undefined, url: string): string {
  const ct = (contentType || "").toLowerCase().split(";")[0].trim();
  if (ct === "image/png") return "png";
  if (ct === "image/webp") return "webp";
  if (ct === "image/avif") return "avif";
  if (ct === "image/gif") return "gif";
  if (ct === "image/jpeg" || ct === "image/jpg") return "jpg";

  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith(".png")) return "png";
    if (pathname.endsWith(".webp")) return "webp";
    if (pathname.endsWith(".avif")) return "avif";
    if (pathname.endsWith(".gif")) return "gif";
    if (pathname.endsWith(".jpeg") || pathname.endsWith(".jpg")) return "jpg";
  } catch {
    // Ignore malformed URLs and fall back to jpg.
  }
  return "jpg";
}

function extToMime(ext: string): string {
  switch (ext.toLowerCase()) {
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "gif":
      return "image/gif";
    default:
      return "image/jpeg";
  }
}

async function ensureFolderExists(app: App, folderPath: string): Promise<void> {
  const normalized = normalizePath(folderPath);
  const parts = normalized.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!(await app.vault.adapter.exists(current))) {
      await app.vault.adapter.mkdir(current);
    }
  }
}

/**
 * Resizes an image so its longest edge is at most MAX_COVER_EDGE and encodes it as WebP.
 * Falls back to the original buffer if the runtime cannot decode or encode the image.
 */
async function compressCoverBuffer(
  data: ArrayBuffer,
  originalExt: string
): Promise<{ data: ArrayBuffer; ext: string; changed: boolean }> {
  if (
    typeof createImageBitmap !== "function" ||
    typeof document === "undefined"
  ) {
    return { data, ext: originalExt, changed: false };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    const blob = new Blob([data], { type: extToMime(originalExt) });
    bitmap = await createImageBitmap(blob);
    const maxEdge = Math.max(bitmap.width, bitmap.height);
    if (maxEdge <= 0) {
      return { data, ext: originalExt, changed: false };
    }

    const scale = maxEdge > MAX_COVER_EDGE ? MAX_COVER_EDGE / maxEdge : 1;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return { data, ext: originalExt, changed: false };
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const webpBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), "image/webp", WEBP_QUALITY);
    });
    if (!webpBlob || webpBlob.size === 0) {
      return { data, ext: originalExt, changed: false };
    }

    const webpBuf = await webpBlob.arrayBuffer();
    if (webpBuf.byteLength === 0) {
      return { data, ext: originalExt, changed: false };
    }

    // Keep original if it was already a smaller WebP at or below target size.
    if (
      originalExt.toLowerCase() === "webp" &&
      scale === 1 &&
      webpBuf.byteLength >= data.byteLength
    ) {
      return { data, ext: originalExt, changed: false };
    }

    return { data: webpBuf, ext: "webp", changed: true };
  } catch {
    return { data, ext: originalExt, changed: false };
  } finally {
    bitmap?.close();
  }
}

async function fetchCoverBinary(
  url: string
): Promise<{ data: ArrayBuffer; ext: string } | null> {
  try {
    const res = await requestUrl({
      url,
      method: "GET",
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) return null;
    if (!res.arrayBuffer || res.arrayBuffer.byteLength === 0) return null;

    const headerKey = Object.keys(res.headers || {}).find(
      (k) => k.toLowerCase() === "content-type"
    );
    const contentType = headerKey ? res.headers[headerKey] : undefined;
    if (contentType && contentType.toLowerCase().startsWith("text/")) {
      return null;
    }

    return {
      data: res.arrayBuffer,
      ext: inferImageExtension(contentType, url),
    };
  } catch {
    return null;
  }
}

/**
 * Downloads and compresses the cover image for a single game into `<dataFolder>/covers/`.
 * Returns the relative vault path if saved, or null if unavailable/failed.
 */
export async function downloadCoverForGame(
  app: App,
  game: GameRecord,
  dataFolder: string
): Promise<string | null> {
  const candidates: string[] = [];
  if (game.coverUrl) candidates.push(game.coverUrl);
  if (game.fallbackCoverUrl && game.fallbackCoverUrl !== game.coverUrl) {
    candidates.push(game.fallbackCoverUrl);
  }
  if (candidates.length === 0) return null;

  let fetched: { data: ArrayBuffer; ext: string } | null = null;
  for (const url of candidates) {
    fetched = await fetchCoverBinary(url);
    if (fetched) break;
  }
  if (!fetched) return null;

  const processed = await compressCoverBuffer(fetched.data, fetched.ext);
  const coversFolder = getCoversFolderPath(dataFolder);
  await ensureFolderExists(app, coversFolder);

  const fileBase = sanitizeCoverFileBase(game.id);
  const filePath = normalizePath(`${coversFolder}/${fileBase}.${processed.ext}`);
  await app.vault.adapter.writeBinary(filePath, processed.data);

  if (game.localCoverPath && game.localCoverPath !== filePath) {
    if (await app.vault.adapter.exists(game.localCoverPath)) {
      await app.vault.adapter.remove(game.localCoverPath);
    }
  }

  return filePath;
}

async function optimizeExistingCoverFile(
  app: App,
  game: GameRecord,
  dataFolder: string
): Promise<string | null> {
  if (!game.localCoverPath) return null;
  const oldPath = game.localCoverPath;
  const extMatch = oldPath.match(/\.([a-zA-Z0-9]+)$/);
  const oldExt = extMatch ? extMatch[1].toLowerCase() : "jpg";

  const raw = await app.vault.adapter.readBinary(oldPath);
  if (raw.byteLength === 0) return null;

  if (oldExt === "webp" && raw.byteLength <= RECOMPRESS_WEBP_THRESHOLD_BYTES) {
    return null;
  }

  const processed = await compressCoverBuffer(raw, oldExt);
  if (!processed.changed) return null;

  const coversFolder = getCoversFolderPath(dataFolder);
  await ensureFolderExists(app, coversFolder);
  const fileBase = sanitizeCoverFileBase(game.id);
  const newPath = normalizePath(`${coversFolder}/${fileBase}.${processed.ext}`);

  await app.vault.adapter.writeBinary(newPath, processed.data);
  if (oldPath !== newPath && (await app.vault.adapter.exists(oldPath))) {
    await app.vault.adapter.remove(oldPath);
  }
  return newPath;
}

/**
 * Downloads missing local cover images (and optionally compresses existing non-WebP/oversized covers)
 * with bounded concurrency.
 */
export async function downloadMissingCovers(
  app: App,
  games: GameRecord[],
  dataFolder: string,
  options?: {
    optimizeExisting?: boolean;
    onProgress?: (completed: number, total: number) => void;
  }
): Promise<CoverDownloadSummary> {
  const nextGames = games.map((g) => ({ ...g }));
  const tasks: Array<{ index: number; mode: "download" | "optimize" }> = [];
  let skipped = 0;

  for (let i = 0; i < nextGames.length; i += 1) {
    const game = nextGames[i];
    const hasLocalFile =
      Boolean(game.localCoverPath) &&
      (await app.vault.adapter.exists(game.localCoverPath!));

    if (hasLocalFile) {
      if (options?.optimizeExisting) {
        const isWebp = game.localCoverPath!.toLowerCase().endsWith(".webp");
        const stat = isWebp
          ? await app.vault.adapter.stat(game.localCoverPath!)
          : null;
        if (!isWebp || (stat && stat.size > RECOMPRESS_WEBP_THRESHOLD_BYTES)) {
          tasks.push({ index: i, mode: "optimize" });
          continue;
        }
      }
      skipped += 1;
      continue;
    }

    if (!game.coverUrl && !game.fallbackCoverUrl) {
      skipped += 1;
      continue;
    }
    tasks.push({ index: i, mode: "download" });
  }

  const total = tasks.length;
  if (total === 0) {
    return { games: nextGames, downloaded: 0, optimized: 0, skipped, failed: 0 };
  }

  let cursor = 0;
  let completed = 0;
  let downloaded = 0;
  let optimized = 0;
  let failed = 0;

  const worker = async () => {
    while (cursor < total) {
      const task = tasks[cursor];
      cursor += 1;
      if (task.mode === "optimize") {
        const nextPath = await optimizeExistingCoverFile(
          app,
          nextGames[task.index],
          dataFolder
        );
        if (nextPath) {
          nextGames[task.index] = {
            ...nextGames[task.index],
            localCoverPath: nextPath,
          };
          optimized += 1;
        } else {
          skipped += 1;
        }
      } else {
        const savedPath = await downloadCoverForGame(
          app,
          nextGames[task.index],
          dataFolder
        );
        if (savedPath) {
          nextGames[task.index] = {
            ...nextGames[task.index],
            localCoverPath: savedPath,
          };
          downloaded += 1;
        } else {
          failed += 1;
        }
      }
      completed += 1;
      options?.onProgress?.(completed, total);
    }
  };

  const workerCount = Math.min(DOWNLOAD_CONCURRENCY, total);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    games: nextGames,
    downloaded,
    optimized,
    skipped,
    failed,
  };
}
