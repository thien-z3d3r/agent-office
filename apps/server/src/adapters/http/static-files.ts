import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";
import zlib from "node:zlib";
import { isContainedWithinRealRoot } from "../git/path-guard.ts";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".txt": "text/plain; charset=utf-8",
};

const COMPRESSIBLE_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
]);

const MIN_COMPRESS_BYTES = 1024;

function resolveCacheControl(normalizedPathname: string, ext: string): string {
  if (normalizedPathname.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }
  if (normalizedPathname.startsWith("/models/")) {
    return "public, max-age=86400";
  }
  if (ext === ".html" || normalizedPathname === "/") {
    return "no-cache";
  }
  return "no-cache";
}

function pickEncoding(
  acceptEncodingHeader: string | string[] | undefined
): "br" | "gzip" | null {
  const raw = Array.isArray(acceptEncodingHeader)
    ? acceptEncodingHeader.join(",")
    : (acceptEncodingHeader ?? "");
  if (!raw) return null;
  if (/\bbr\b/i.test(raw)) return "br";
  if (/\bgzip\b/i.test(raw)) return "gzip";
  return null;
}

export async function tryServeStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  resolvedStaticDir: string,
  pathname: string
): Promise<boolean> {
  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return false;
  }

  const relPath =
    decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const resolved = path.resolve(resolvedStaticDir, relPath);
  if (
    resolved !== resolvedStaticDir &&
    !resolved.startsWith(resolvedStaticDir + path.sep)
  ) {
    return false;
  }

  let realStaticRoot: string;
  let realTarget: string;
  try {
    realStaticRoot = await fsp.realpath(resolvedStaticDir);
    realTarget = await fsp.realpath(resolved);
  } catch {
    return false;
  }

  if (!isContainedWithinRealRoot(realStaticRoot, realTarget)) {
    return false;
  }

  let stat: fs.Stats;
  try {
    stat = await fsp.stat(realTarget);
  } catch {
    return false;
  }
  if (!stat.isFile()) {
    return false;
  }

  const relNormalized =
    "/" + path.relative(realStaticRoot, realTarget).replace(/\\/g, "/");
  const ext = path.extname(realTarget).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const cacheControl = resolveCacheControl(relNormalized, ext);
  const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;

  const ifNoneMatch = req.headers["if-none-match"];
  const normalizedEtag = etag.replace(/^W\//, "");
  const etagMatched =
    typeof ifNoneMatch === "string" &&
    ifNoneMatch
      .split(",")
      .some((part) => {
        const candidate = part.trim();
        return (
          candidate === "*" ||
          candidate === etag ||
          candidate.replace(/^W\//, "") === normalizedEtag
        );
      });
  if (etagMatched) {
    res.writeHead(304, {
      etag,
      "cache-control": cacheControl,
      "x-content-type-options": "nosniff",
      vary: "Accept-Encoding",
    });
    res.end();
    return true;
  }

  const encoding =
    COMPRESSIBLE_EXTS.has(ext) && stat.size >= MIN_COMPRESS_BYTES
      ? pickEncoding(req.headers["accept-encoding"])
      : null;

  const headers: Record<string, string> = {
    "content-type": mime,
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
    etag,
    vary: "Accept-Encoding",
  };
  if (encoding) {
    headers["content-encoding"] = encoding;
  } else {
    headers["content-length"] = String(stat.size);
  }

  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return true;
  }

  const fileStream = fs.createReadStream(realTarget);
  const opened = await new Promise<boolean>((resolve) => {
    fileStream.once("open", () => resolve(true));
    fileStream.once("error", () => resolve(false));
  });
  if (!opened) {
    fileStream.destroy();
    return false;
  }

  res.writeHead(200, headers);
  const onPipelineDone = (err: NodeJS.ErrnoException | null) => {
    if (err && !res.destroyed) {
      res.destroy(err);
    }
  };
  if (encoding === "br") {
    pipeline(
      fileStream,
      zlib.createBrotliCompress({
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      }),
      res,
      onPipelineDone
    );
  } else if (encoding === "gzip") {
    pipeline(fileStream, zlib.createGzip({ level: 6 }), res, onPipelineDone);
  } else {
    pipeline(fileStream, res, onPipelineDone);
  }
  return true;
}
