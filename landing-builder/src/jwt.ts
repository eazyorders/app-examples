import { createHmac, timingSafeEqual } from "node:crypto";

// What the platform's two JWTs share: the session token of the embedded
// settings page (session-token.ts) and the storefront token of the store's
// pages (storefront-token.ts). Both are signed with HS256 with the client
// secret and name one store. Each has its own iss, token_use and aud, so
// one is never taken for the other.

// Why a token failed: "missing" (none was sent), "expired" (it was
// valid, but its time is over) or "invalid" (anything else).
export type TokenProblem = "missing" | "invalid" | "expired";

// The claims of a token that passed.
export interface JwtClaims {
  store_id: string;
  iat: number;
  exp: number;
}

export type JwtResult =
  | { ok: true; token: JwtClaims }
  | { ok: false; problem: TokenProblem };

// What one kind of token must say.
export interface JwtRules {
  issuer: string;
  tokenUse: string;
  audience: string;
  // The longest life a token may claim, from iat to exp.
  maxLifetimeSeconds: number;
}

// How far this server's clock may be from the platform's.
const CLOCK_SKEW_SECONDS = 10;
// Far more than a real token, which is about 300 characters.
const MAX_TOKEN_LENGTH = 4096;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

// Checks a token, as https://www.rfc-editor.org/rfc/rfc7519 says, for this
// app only: the header must say HS256 (no other algorithm, and never
// "none"), the signature must be one of secrets' (the current client secret,
// then the previous one while it is rotated), iss, token_use and aud the
// rules' exactly, and the token must be in its time.
export function verifyJwt(
  token: string | undefined,
  secrets: readonly string[],
  rules: JwtRules,
  nowSeconds: number
): JwtResult {
  if (!token) return fail("missing");
  if (token.length > MAX_TOKEN_LENGTH) return fail("invalid");

  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => BASE64URL.test(part))) return fail("invalid");
  const [header, payload, signature] = parts;

  // The algorithm is this app's, never the token's choice.
  const head = decodeJson(header);
  if (!head || head.alg !== "HS256" || "crit" in head) return fail("invalid");
  if (head.typ !== undefined && head.typ !== "JWT") return fail("invalid");
  if (!signedWithOneOf(`${header}.${payload}`, signature, secrets)) return fail("invalid");

  const claims = decodeJson(payload);
  if (!claims) return fail("invalid");
  const { iss, token_use: tokenUse, aud, store_id: storeId, iat, exp, nbf, jti } = claims;
  if (iss !== rules.issuer || tokenUse !== rules.tokenUse || aud !== rules.audience) return fail("invalid");
  if (typeof storeId !== "string" || storeId === "") return fail("invalid");
  if (jti !== undefined && typeof jti !== "string") return fail("invalid");
  if (!isTime(iat) || !isTime(exp)) return fail("invalid");
  if (iat > nowSeconds + CLOCK_SKEW_SECONDS) return fail("invalid");
  if (exp <= iat || exp - iat > rules.maxLifetimeSeconds) return fail("invalid");
  if (nbf !== undefined && (!isTime(nbf) || nbf > nowSeconds + CLOCK_SKEW_SECONDS)) return fail("invalid");
  if (exp + CLOCK_SKEW_SECONDS <= nowSeconds) return fail("expired");

  return { ok: true, token: { store_id: storeId, iat, exp } };
}

// The token of an "Authorization: Bearer <token>" header.
export function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer +(\S+) *$/i.exec(header ?? "")?.[1];
}

// Whether signature is the HMAC-SHA256 of signingInput with one of secrets.
// An empty secret signs nothing. Compared as text in constant time: the
// expected signature in its one base64url form, so no other spelling of the
// same bytes passes.
function signedWithOneOf(signingInput: string, signature: string, secrets: readonly string[]): boolean {
  const given = Buffer.from(signature);
  return secrets.some((secret) => {
    if (secret === "") return false;
    const expected = Buffer.from(createHmac("sha256", secret).update(signingInput).digest("base64url"));
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
}

function fail(problem: TokenProblem): JwtResult {
  return { ok: false, problem };
}

// A part of the token as a JSON object, or undefined.
function decodeJson(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf-8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
