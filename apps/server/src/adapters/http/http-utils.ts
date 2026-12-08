import crypto from "node:crypto";
import type http from "node:http";

const DEFAULT_MAX_BODY_BYTES = 1_048_576;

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
  if (isLoopbackHostname(hostname)) {
    return true;
  }
  if (
    allowedOrigins &&
    allowedOrigins.length > 0 &&
    allowedOrigins.includes(parsed.origin.toLowerCase())
  ) {
    return true;
  }
  if (!isLoopback && hostname === boundHost.toLowerCase()) {
    return true;
  }
  return false;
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
    throw new HttpError(413, `Request body exceeds ${maxBytes} byte limit`);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) {
      throw new HttpError(413, `Request body exceeds ${maxBytes} byte limit`);
    }
    chunks.push(buf);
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
