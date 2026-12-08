import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";
import zlib from "node:zlib";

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

function resolveCacheControl(pathname: string, ext: string): string {
  if (pathname.startsWith("/assets/")) {
    return "public, max-age=31536000, immutable";
  }
  if (pathname.startsWith("/models/")) {
    return "public, max-age=86400";
  }
  if (ext === ".html" || pathname === "/") {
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

  let stat: fs.Stats;
  try {
    stat = await fsp.stat(resolved);
  } catch {
    return false;
  }
  if (!stat.isFile()) {
    return false;
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const cacheControl = resolveCacheControl(decodedPath, ext);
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
    etag,
    vary: "Accept-Encoding",
  };
  if (encoding) {
    headers["content-encoding"] = encoding;
  } else {
    headers["content-length"] = String(stat.size);
  }

  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  const fileStream = fs.createReadStream(resolved);
  if (encoding === "br") {
    pipeline(
      fileStream,
      zlib.createBrotliCompress({
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      }),
      res,
      () => {}
    );
  } else if (encoding === "gzip") {
    pipeline(fileStream, zlib.createGzip({ level: 6 }), res, () => {});
  } else {
    pipeline(fileStream, res, () => {});
  }
  return true;
}
