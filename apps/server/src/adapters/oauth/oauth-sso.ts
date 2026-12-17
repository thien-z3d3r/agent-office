import crypto from "node:crypto";
import type { SecretStorePort } from "../../ports/index.ts";
import { HttpError, validateUpstreamBaseUrl } from "../http/http-utils.ts";

const DEFAULT_OAUTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DEFAULT_OAUTH_SCOPES =
  "openid email profile https://www.googleapis.com/auth/generative-language.retriever";

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 50;
const REFRESH_LEEWAY_MS = 60_000;
const TOKEN_REQUEST_TIMEOUT_MS = 15_000;

export type OAuthFetchFn = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

interface PendingPkceState {
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

export interface OAuthSsoStatus {
  configured: boolean;
  connected: boolean;
  hasRefreshToken: boolean;
  expiresAt: number | null;
  redirectUri: string;
  authUrl: string;
}

export interface OAuthSsoManager {
  getStatus(redirectUri: string): OAuthSsoStatus;
  startAuthorization(redirectUri: string): {
    authorizeUrl: string;
    state: string;
    redirectUri: string;
  };
  handleCallback(
    code: string,
    state: string
  ): Promise<{ ok: true; expiresAt: number | null }>;
  disconnect(): void;
}

function getOAuthEndpoints(): {
  authUrl: string;
  tokenUrl: string;
  scopes: string;
} {
  const rawAuth =
    process.env["ANTIGRAVITY_OAUTH_AUTH_URL"]?.trim() || DEFAULT_OAUTH_AUTH_URL;
  const rawToken =
    process.env["ANTIGRAVITY_OAUTH_TOKEN_URL"]?.trim() ||
    DEFAULT_OAUTH_TOKEN_URL;
  const scopes =
    process.env["ANTIGRAVITY_OAUTH_SCOPES"]?.trim() || DEFAULT_OAUTH_SCOPES;
  return {
    authUrl: validateUpstreamBaseUrl(rawAuth),
    tokenUrl: validateUpstreamBaseUrl(rawToken),
    scopes,
  };
}

function resolveClientCredentials(secrets: SecretStorePort): {
  clientId: string;
  clientSecret: string;
} {
  const clientId =
    secrets.getSecret("ANTIGRAVITY_OAUTH_CLIENT_ID")?.trim() ||
    process.env["GOOGLE_OAUTH_CLIENT_ID"]?.trim() ||
    "";
  const clientSecret =
    secrets.getSecret("ANTIGRAVITY_OAUTH_CLIENT_SECRET")?.trim() ||
    process.env["GOOGLE_OAUTH_CLIENT_SECRET"]?.trim() ||
    "";
  return { clientId, clientSecret };
}

function parseExpiresAt(raw: string | null): number | null {
  if (!raw) return null;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function persistTokenResponse(
  secrets: SecretStorePort,
  data: {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
  },
  nowMs: number
): { accessToken: string; expiresAt: number | null } {
  if (typeof data.access_token !== "string" || !data.access_token.trim()) {
    throw new HttpError(502, "OAuth token response missing access_token");
  }
  const accessToken = data.access_token.trim();
  secrets.setSecret("ANTIGRAVITY_OAUTH_TOKEN", accessToken);

  if (typeof data.refresh_token === "string" && data.refresh_token.trim()) {
    secrets.setSecret(
      "ANTIGRAVITY_OAUTH_REFRESH_TOKEN",
      data.refresh_token.trim()
    );
  }

  let expiresAt: number | null = null;
  if (
    typeof data.expires_in === "number" &&
    Number.isFinite(data.expires_in) &&
    data.expires_in > 0
  ) {
    expiresAt = nowMs + Math.round(data.expires_in * 1000);
    secrets.setSecret("ANTIGRAVITY_OAUTH_EXPIRES_AT", String(expiresAt));
  }

  return { accessToken, expiresAt };
}

export function createOAuthSsoManager(
  secrets: SecretStorePort,
  deps?: {
    fetchFn?: OAuthFetchFn;
    nowFn?: () => number;
  }
): OAuthSsoManager {
  const fetchFn: OAuthFetchFn =
    deps?.fetchFn ?? ((input, init) => fetch(input, init));
  const nowFn = deps?.nowFn ?? (() => Date.now());
  const pendingStates = new Map<string, PendingPkceState>();

  const pruneExpired = (now: number) => {
    for (const [k, entry] of pendingStates.entries()) {
      if (now - entry.createdAt > STATE_TTL_MS) {
        pendingStates.delete(k);
      }
    }
    while (pendingStates.size >= MAX_PENDING_STATES) {
      const oldestKey = pendingStates.keys().next().value;
      if (!oldestKey) break;
      pendingStates.delete(oldestKey);
    }
  };

  return {
    getStatus(redirectUri: string): OAuthSsoStatus {
      const { clientId } = resolveClientCredentials(secrets);
      const { authUrl } = getOAuthEndpoints();
      const accessToken = secrets.getSecret("ANTIGRAVITY_OAUTH_TOKEN")?.trim();
      const refreshToken = secrets
        .getSecret("ANTIGRAVITY_OAUTH_REFRESH_TOKEN")
        ?.trim();
      const expiresAt = parseExpiresAt(
        secrets.getSecret("ANTIGRAVITY_OAUTH_EXPIRES_AT")
      );
      return {
        configured: Boolean(clientId),
        connected: Boolean(accessToken),
        hasRefreshToken: Boolean(refreshToken),
        expiresAt,
        redirectUri,
        authUrl,
      };
    },

    startAuthorization(redirectUri: string) {
      const { clientId } = resolveClientCredentials(secrets);
      if (!clientId) {
        throw new HttpError(
          400,
          "Configure ANTIGRAVITY_OAUTH_CLIENT_ID first (free Google OAuth Client ID, no paid billing required)."
        );
      }
      const { authUrl, scopes } = getOAuthEndpoints();
      const now = nowFn();
      pruneExpired(now);

      const codeVerifier = crypto.randomBytes(32).toString("base64url");
      const codeChallenge = crypto
        .createHash("sha256")
        .update(codeVerifier)
        .digest("base64url");
      const state = crypto.randomBytes(24).toString("base64url");

      pendingStates.set(state, {
        codeVerifier,
        redirectUri,
        createdAt: now,
      });

      const target = new URL(authUrl);
      target.searchParams.set("client_id", clientId);
      target.searchParams.set("redirect_uri", redirectUri);
      target.searchParams.set("response_type", "code");
      target.searchParams.set("scope", scopes);
      target.searchParams.set("state", state);
      target.searchParams.set("code_challenge", codeChallenge);
      target.searchParams.set("code_challenge_method", "S256");
      target.searchParams.set("access_type", "offline");
      target.searchParams.set("prompt", "consent");

      return {
        authorizeUrl: target.toString(),
        state,
        redirectUri,
      };
    },

    async handleCallback(code: string, state: string) {
      const now = nowFn();
      const pending = pendingStates.get(state);
      pendingStates.delete(state);
      if (!pending || now - pending.createdAt > STATE_TTL_MS) {
        throw new HttpError(400, "Invalid or expired OAuth state parameter");
      }

      const { clientId, clientSecret } = resolveClientCredentials(secrets);
      if (!clientId) {
        throw new HttpError(400, "ANTIGRAVITY_OAUTH_CLIENT_ID is missing");
      }

      const { tokenUrl } = getOAuthEndpoints();
      const params = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.redirectUri,
        client_id: clientId,
        code_verifier: pending.codeVerifier,
      });
      if (clientSecret) {
        params.set("client_secret", clientSecret);
      }

      const res = await fetchFn(tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: params.toString(),
        signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        throw new HttpError(
          502,
          `OAuth token exchange failed (HTTP ${res.status}): ${bodyText.slice(0, 200)}`
        );
      }

      const payload = (await res.json()) as {
        access_token?: unknown;
        refresh_token?: unknown;
        expires_in?: unknown;
      };
      const saved = persistTokenResponse(secrets, payload, now);
      return { ok: true as const, expiresAt: saved.expiresAt };
    },

    disconnect(): void {
      secrets.setSecret("ANTIGRAVITY_OAUTH_TOKEN", "");
      secrets.setSecret("ANTIGRAVITY_OAUTH_REFRESH_TOKEN", "");
      secrets.setSecret("ANTIGRAVITY_OAUTH_EXPIRES_AT", "");
    },
  };
}

export async function ensureFreshAntigravityOAuthToken(
  secrets: SecretStorePort,
  deps?: {
    fetchFn?: OAuthFetchFn;
    nowFn?: () => number;
  }
): Promise<string | null> {
  const current = secrets.getSecret("ANTIGRAVITY_OAUTH_TOKEN")?.trim() || null;
  const refreshToken = secrets
    .getSecret("ANTIGRAVITY_OAUTH_REFRESH_TOKEN")
    ?.trim();
  const expiresAt = parseExpiresAt(
    secrets.getSecret("ANTIGRAVITY_OAUTH_EXPIRES_AT")
  );
  const { clientId, clientSecret } = resolveClientCredentials(secrets);
  const now = (deps?.nowFn ?? (() => Date.now()))();

  const needsRefresh =
    Boolean(refreshToken && clientId) &&
    (!current || (expiresAt !== null && expiresAt - now <= REFRESH_LEEWAY_MS));

  if (!needsRefresh) {
    return current;
  }

  const fetchFn: OAuthFetchFn =
    deps?.fetchFn ?? ((input, init) => fetch(input, init));
  const { tokenUrl } = getOAuthEndpoints();
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken!,
    client_id: clientId,
  });
  if (clientSecret) {
    params.set("client_secret", clientSecret);
  }

  try {
    const res = await fetchFn(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      return current;
    }
    const payload = (await res.json()) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
    };
    const saved = persistTokenResponse(secrets, payload, now);
    return saved.accessToken;
  } catch {
    return current;
  }
}
