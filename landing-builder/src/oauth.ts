import { createHash, randomBytes } from "node:crypto";
import type { Config } from "./config.js";

// Getting a store's tokens, in the two ways an app is installed:
// - the consent page: OAuth 2.0's authorization code flow with PKCE (an
//   install from /install, or one the app starts from the App Store);
// - the managed install from the App Store: the session token the
//   dashboard gives the embedded settings page, exchanged for tokens
//   (RFC 8693 token exchange).
// Both answer the same tokens, and refresh the same way.
// See https://developers-docs.easyorders.ai/authentication

export interface Tokens {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
  store_id: string;
}

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    description: string,
    readonly status: number
  ) {
    super(`${code}: ${description}`);
  }
}

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function redirectUri(config: Config): string {
  return config.appUrl + config.callbackPath;
}

// The consent page's address, where the merchant approves the app.
// storeId, for an install started from the App Store (its signed link's
// store, checked), picks that store on the consent page when the merchant
// owns it.
export function authorizeUrl(config: Config, state: string, verifier: string, storeId?: string): string {
  const url = new URL(config.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri(config));
  url.searchParams.set("scope", config.scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  if (storeId) url.searchParams.set("store_id", storeId);
  return url.toString();
}

export function exchangeCode(config: Config, code: string, verifier: string): Promise<Tokens> {
  return requestTokens(config, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(config),
    code_verifier: verifier,
  });
}

const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const JWT_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:jwt";

// The managed install: a session token works for one exchange only (its
// jti), and each exchange gives a new pair of tokens and ends the refresh
// tokens of the exchanges before it.
export function exchangeSessionToken(config: Config, sessionToken: string): Promise<Tokens> {
  return requestTokens(config, {
    grant_type: TOKEN_EXCHANGE_GRANT,
    subject_token: sessionToken,
    subject_token_type: JWT_TOKEN_TYPE,
  });
}

// A refresh token works once: keep the new one the answer gives.
export function refreshTokens(config: Config, refreshToken: string): Promise<Tokens> {
  return requestTokens(config, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
}

async function requestTokens(config: Config, grant: Record<string, string>): Promise<Tokens> {
  const response = await fetch(`${config.oauthUrl}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...grant,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  const body = (await response.json().catch(() => ({}))) as Partial<Tokens> & {
    error?: string;
    error_description?: string;
  };
  if (!response.ok) {
    throw new OAuthError(
      body.error ?? "server_error",
      body.error_description ?? `the token endpoint answered ${response.status}`,
      response.status
    );
  }
  if (!body.access_token || !body.refresh_token || !body.store_id) {
    throw new OAuthError("server_error", "the token endpoint's answer has no tokens", response.status);
  }
  return body as Tokens;
}
