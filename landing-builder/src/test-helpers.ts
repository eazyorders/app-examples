import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "./config.js";

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    clientId: "eo_cid_test",
    clientSecret: "eo_sec_current",
    authorizeUrl: "https://dashboard.example.com/oauth/authorize",
    apiUrl: "https://api.example.com/api/partners-apps/v1",
    oauthUrl: "https://api.example.com/oauth",
    appUrl: "http://localhost:3000",
    port: 3000,
    scopes: ["read_store", "read_orders"],
    callbackPath: "/auth/callback",
    webhookPath: "/webhooks",
    embeddedPath: "/settings",
    production: false,
    ...overrides,
  };
}

export function tempFile(name: string): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "eo-app-")), name);
}

export interface TokenOptions {
  secret?: string;
  header?: Record<string, unknown>;
}

// A session token as the merchant dashboard gives one: HS256 with the
// client secret, for the test app's client id, valid for 60 seconds.
export function sessionToken(claims: Record<string, unknown> = {}, options: TokenOptions = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return signedToken(
    {
      iss: "easyorders",
      token_use: "embedded",
      aud: "eo_cid_test",
      store_id: "store-1",
      iat: now,
      exp: now + 60,
      jti: "jti-1",
      ...claims,
    },
    options
  );
}

// A storefront token as a store's page gets one: HS256 with the client
// secret, for the test app's client id plus ":storefront", valid for 5
// minutes.
export function storefrontToken(claims: Record<string, unknown> = {}, options: TokenOptions = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return signedToken(
    {
      iss: "easyorders:storefront",
      token_use: "storefront",
      aud: "eo_cid_test:storefront",
      store_id: "store-1",
      iat: now,
      exp: now + 300,
      jti: "jti-1",
      ...claims,
    },
    options
  );
}

// A JWT of payload, signed with HS256 (by default with the test app's
// client secret).
export function signedToken(payload: Record<string, unknown>, options: TokenOptions = {}): string {
  const { secret = "eo_sec_current", header = { alg: "HS256", typ: "JWT" } } = options;
  const head = base64url(JSON.stringify(header));
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${signature}`;
}

export function base64url(text: string): string {
  return Buffer.from(text).toString("base64url");
}
