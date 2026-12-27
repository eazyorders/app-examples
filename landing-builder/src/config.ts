import fs from "node:fs";

// The app's settings: its credentials and addresses from the environment
// (.env), and its scopes and paths from eo.app.json.

export interface Config {
  clientId: string;
  clientSecret: string;
  // The client secret before its last rotation, for about 10 minutes after
  // it, while what was signed with it may still come
  // (EASYORDERS_PREVIOUS_CLIENT_SECRET, optional).
  previousClientSecret?: string;
  authorizeUrl: string;
  apiUrl: string;
  oauthUrl: string;
  appUrl: string;
  port: number;
  scopes: string[];
  callbackPath: string;
  webhookPath: string;
  embeddedPath: string;
  // True when NODE_ENV is "production": then the dashboard run on your
  // computer may not show the settings page in its frame.
  production: boolean;
}

interface AppFile {
  scopes?: unknown;
  dev?: {
    port?: unknown;
    callback_path?: unknown;
    webhook_path?: unknown;
    embedded_path?: unknown;
  };
}

export function loadConfig(
  env: Record<string, string | undefined>,
  appFile: AppFile
): Config {
  const missing = [
    "EASYORDERS_CLIENT_ID",
    "EASYORDERS_CLIENT_SECRET",
    "EASYORDERS_AUTHORIZE_URL",
  ].filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Set ${missing.join(", ")} in .env (see .env.example).`);
  }

  const scopes = appFile.scopes;
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every((s) => typeof s === "string")) {
    throw new Error('eo.app.json: "scopes" must list at least one scope.');
  }

  const port = Number(env.PORT ?? appFile.dev?.port ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a port number.");
  }

  const apiHost = trimSlash(env.EASYORDERS_API_HOST || "https://api.easy-orders.net");

  return {
    clientId: env.EASYORDERS_CLIENT_ID!,
    clientSecret: env.EASYORDERS_CLIENT_SECRET!,
    previousClientSecret: env.EASYORDERS_PREVIOUS_CLIENT_SECRET || undefined,
    authorizeUrl: httpUrl("EASYORDERS_AUTHORIZE_URL", env.EASYORDERS_AUTHORIZE_URL!),
    apiUrl: httpUrl("EASYORDERS_API_HOST", apiHost) + (env.EASYORDERS_API_PREFIX ?? "/api/partners-apps/v1"),
    oauthUrl: apiHost + (env.EASYORDERS_OAUTH_PREFIX ?? "/oauth"),
    appUrl: httpUrl("APP_URL", trimSlash(env.APP_URL || `http://localhost:${port}`)),
    port,
    scopes,
    callbackPath: routePath("dev.callback_path", appFile.dev?.callback_path ?? "/auth/callback"),
    webhookPath: routePath("dev.webhook_path", appFile.dev?.webhook_path ?? "/webhooks"),
    embeddedPath: routePath("dev.embedded_path", appFile.dev?.embedded_path ?? "/settings"),
    production: env.NODE_ENV === "production",
  };
}

// The secrets anything from EasyOrders may be signed with (session and
// storefront tokens, App Store links, webhooks): the client secret, then the
// previous one when it is set.
export function tokenSecrets(config: Config): string[] {
  return config.previousClientSecret ? [config.clientSecret, config.previousClientSecret] : [config.clientSecret];
}

export function readAppFile(file = "eo.app.json"): AppFile {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as AppFile;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function httpUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${name} must start with https:// or http://.`);
  }
  return value;
}

function routePath(name: string, value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) {
    throw new Error(`eo.app.json: "${name}" must be a path starting with /.`);
  }
  return value;
}
