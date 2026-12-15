import crypto from "node:crypto";
import type http from "node:http";
import net from "node:net";

const DEFAULT_MAX_BODY_BYTES = 1_048_576;
const BODY_READ_TIMEOUT_MS = 15_000;

export function tokensEqual(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "127.0.0.1" ||
    lower === "localhost" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

export function parseAllowedOrigins(raw?: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        out.push(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entries.
    }
  }
  return out;
}

export function isHostHeaderValid(
  hostHeader: string | undefined,
  boundHost: string,
  isLoopback: boolean
): boolean {
  if (!hostHeader) return true;
  if (/[\s/\\@]/.test(hostHeader)) return false;
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) return false;
  if (isLoopback) {
    return isLoopbackHostname(hostname);
  }
  const boundLower = boundHost.toLowerCase();
  if (boundLower === "0.0.0.0" || boundLower === "::" || boundLower === "[::]") {
    return true;
  }
  return hostname === boundLower || isLoopbackHostname(hostname);
}

export function isOriginAllowed(
  originHeader: string | undefined,
  boundHost: string,
  isLoopback: boolean,
  allowedOrigins?: readonly string[]
): boolean {
  if (!originHeader) return true;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (allowedOrigins && allowedOrigins.length > 0) {
    return allowedOrigins.includes(parsed.origin.toLowerCase());
  }
  if (isLoopback && isLoopbackHostname(hostname)) {
    return true;
  }
  if (!isLoopback && hostname === boundHost.toLowerCase()) {
    return true;
  }
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(bare)) {
    const octets = bare.split(".").map(Number);
    const [a, b] = octets;
    if (a === undefined || b === undefined) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(bare)) {
    if (bare === "::1" || bare === "::") return true;
    if (bare.startsWith("::ffff:")) {
      return isPrivateOrReservedIp(bare.slice(7));
    }
    if (bare.startsWith("fc") || bare.startsWith("fd")) return true;
    if (
      bare.startsWith("fe8") ||
      bare.startsWith("fe9") ||
      bare.startsWith("fea") ||
      bare.startsWith("feb")
    ) {
      return true;
    }
  }
  return false;
}

export function validateUpstreamBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, `Invalid upstream baseUrl: "${rawUrl}"`);
  }
  const allowInsecure = process.env["OFFICE_ALLOW_INSECURE_BASE_URL"] === "1";
  if (parsed.protocol !== "https:" && !(allowInsecure && parsed.protocol === "http:")) {
    throw new HttpError(
      400,
      `Upstream baseUrl must use https:// (received ${parsed.protocol})`
    );
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, "Upstream baseUrl must not include credentials");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !allowInsecure &&
    (isLoopbackHostname(host) ||
      host === "0.0.0.0" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      isPrivateOrReservedIp(host))
  ) {
    throw new HttpError(
      400,
      `Refusing upstream baseUrl targeting private or loopback host "${host}"`
    );
  }
  return trimmed.replace(/\/+$/, "");
}

export interface CorsContext {
  host: string;
  isLoopback: boolean;
  allowedOrigins?: readonly string[];
}

export function buildCorsHeaders(
  req: http.IncomingMessage,
  cors: CorsContext
): Record<string, string> {
  const origin = req.headers.origin;
  const headers: Record<string, string> = {
    "access-control-allow-methods": "GET,POST,PATCH,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
    vary: "Origin",
  };
  if (
    origin &&
    isOriginAllowed(origin, cors.host, cors.isLoopback, cors.allowedOrigins)
  ) {
    headers["access-control-allow-origin"] = origin;
  }
  return headers;
}

export function sendJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  cors: CorsContext
): void {
  const corsHeaders = buildCorsHeaders(req, cors);
  if (status === 204) {
    res.writeHead(204, corsHeaders);
    res.end();
    return;
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...corsHeaders,
  });
  res.end(JSON.stringify(payload));
}

export async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES
): Promise<Record<string, unknown>> {
  const contentLength = Number(req.headers["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    req.resume();
    throw new HttpError(413, `Request body exceeds ${maxBytes} byte limit`);
  }

  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  const hasJsonContentType =
    contentType.includes("application/json") ||
    contentType.includes("+json");

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    req.destroy(new HttpError(408, "Request body read timed out"));
  }, BODY_READ_TIMEOUT_MS);
  timeoutTimer.unref?.();

  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        req.resume();
        throw new HttpError(413, `Request body exceeds ${maxBytes} byte limit`);
      }
      if (buf.byteLength > 0 && !hasJsonContentType) {
        req.resume();
        throw new HttpError(
          415,
          "Content-Type must be application/json for non-empty request bodies"
        );
      }
      chunks.push(buf);
    }
  } catch (err) {
    if (timedOut) {
      throw new HttpError(408, "Request body read timed out");
    }
    throw err;
  } finally {
    clearTimeout(timeoutTimer);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON request body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "JSON request body must be an object");
  }
  return parsed as Record<string, unknown>;
}
