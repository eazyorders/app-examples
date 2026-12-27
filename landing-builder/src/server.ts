import express, { type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { AdminApi, type StoreResponse } from "./admin-api.js";
import { tokenSecrets, type Config } from "./config.js";
import { escape, page } from "./html.js";
import type { Install, InstallStore } from "./installs.js";
import { verifyLaunch, type LaunchProblem } from "./launch.js";
import { ManagedInstaller, type ExchangeSessionToken } from "./managed-install.js";
import { authorizeUrl, exchangeCode, OAuthError, randomToken, type Tokens } from "./oauth.js";
import type { SettingsStore } from "./settings.js";
import { settingsPage } from "./settings-page.js";
import { STOREFRONT_PATH, storefrontRoutes } from "./storefront-api.js";
import { parseEvent, SeenEvents, verifyWebhook, type WebhookEvent } from "./webhooks.js";

// Holds "<state>.<PKCE verifier>" while the merchant is on the consent page.
const INSTALL_COOKIE = "eo_install";
const INSTALL_TTL_MS = 10 * 60_000;

// What the merchant reads when an install link from the App Store fails.
const LAUNCH_PROBLEMS: Record<Exclude<LaunchProblem, "missing">, string> = {
  expired: "This install link has expired. Press Install in the App Store again.",
  // The app's server clock is behind EasyOrders'.
  early: "This install link is dated ahead of this app's clock. Press Install in the App Store again in a moment.",
  invalid: "This install link is not signed by EasyOrders. Press Install in the App Store again.",
};

// The files of public/, served at /static: the settings page's script.
// Ship public/ next to dist/.
const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));

export interface Services {
  config: Config;
  installs: InstallStore;
  settings: SettingsStore;
  exchange?: (config: Config, code: string, verifier: string) => Promise<Tokens>;
  exchangeSessionToken?: ExchangeSessionToken;
  adminApi?: AdminApi;
  log?: (message: string) => void;
}

export function createServer(services: Services): express.Express {
  const { config, installs, settings } = services;
  const exchange = services.exchange ?? exchangeCode;
  const adminApi = services.adminApi ?? new AdminApi(config, installs);
  const log = services.log ?? ((message: string) => console.log(message));
  const seen = new SeenEvents();
  const appHost = new URL(config.appUrl).host;

  // Your app's install-time setup goes here: it runs once the app has a
  // store's tokens, after either install, the consent page's or the managed
  // one. There is no app/installed webhook: this is where the app learns of
  // a new install. A failure is logged and the install stays, so make it
  // safe to run again, and retry what must succeed.
  async function setUpStore(install: Install): Promise<void> {
    // For example: create the store's records in your database, or read
    // what the app needs with adminApi.get(install.store_id, ...).
  }

  const installer = new ManagedInstaller({
    config,
    installs,
    setUpStore,
    log,
    exchange: services.exchangeSessionToken,
  });

  const app = express();
  app.disable("x-powered-by");

  // The app's address (urls.app_url, APP_URL). An app with no embedded
  // settings page is installed from here: the App Store sends the merchant
  // with a signed link (launch.ts), checked before the consent page.
  app.get("/", (req, res) => {
    const launch = checkLaunch(req, res);
    if (launch === "refused") return;
    if (launch !== "none") return startInstall(req, res, launch.storeId);
    page(res, 200, "Your EasyOrders app is running", `<p><a href="/install">Install it on a store</a></p>`);
  });

  // 1. The install link: straight to the consent page. A signed link from
  //    the App Store is checked here too, for an app_url that ends in
  //    /install.
  app.get("/install", (req, res) => {
    const launch = checkLaunch(req, res);
    if (launch === "refused") return;
    startInstall(req, res, launch === "none" ? undefined : launch.storeId);
  });

  // A link from the App Store (its store, checked), one that fails its
  // check ("refused", answered here), or a plain visit ("none").
  function checkLaunch(req: Request, res: Response): { storeId: string } | "refused" | "none" {
    // The raw query, not req.query: Express's parsed query loses repeated
    // names and their order, which the signature covers.
    const launch = verifyLaunch(new URL(req.originalUrl, "http://app").searchParams, tokenSecrets(config));
    if (launch.ok) {
      log(`An install of store ${launch.storeId} started from the App Store`);
      return { storeId: launch.storeId };
    }
    if (launch.problem === "missing") return "none";
    log(`Refused an install link from the App Store: ${launch.problem}`);
    page(res, 401, "Install failed", `<p>${escape(LAUNCH_PROBLEMS[launch.problem])}</p>`);
    return "refused";
  }

  // Sends the merchant to the consent page, with a state and a PKCE
  // challenge. Both stay in a cookie of this browser, so the callback knows
  // the install started here. storeId is the store of a checked App Store
  // link: the consent page picks it.
  function startInstall(req: Request, res: Response, storeId?: string): void {
    // The consent page sends the merchant back to APP_URL, so the cookie
    // must be set there too. A link, not a redirect: a proxy that changes
    // the Host header would make a redirect loop.
    if (req.get("host")?.toLowerCase() !== appHost) {
      const url = escape(`${config.appUrl}/install`);
      return page(res, 400, "Open the app at its address", `<p>Start the install at <a href="${url}">${url}</a>.</p>`);
    }

    const state = randomToken();
    const verifier = randomToken();
    res.cookie(INSTALL_COOKIE, `${state}.${verifier}`, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.appUrl.startsWith("https://"),
      maxAge: INSTALL_TTL_MS,
      path: config.callbackPath,
    });
    res.redirect(authorizeUrl(config, state, verifier, storeId));
  }

  // 2. The merchant comes back with a code. Exchange it for the store's tokens.
  app.get(config.callbackPath, async (req, res) => {
    const [cookieState, verifier] = (readCookie(req, INSTALL_COOKIE) ?? "").split(".");
    res.clearCookie(INSTALL_COOKIE, { path: config.callbackPath });

    const state = query(req, "state");
    if (!state || !cookieState || !verifier || !sameText(state, cookieState)) {
      return page(res, 400, "Install failed", "<p>This link has expired. Start the install again.</p>");
    }

    const error = query(req, "error");
    if (error) {
      const message = error === "access_denied" ? "The merchant declined the install." : `The consent page answered ${error}.`;
      return page(res, 400, "Install failed", `<p>${escape(message)}</p>`);
    }

    const code = query(req, "code");
    if (!code) return page(res, 400, "Install failed", "<p>The consent page sent no code.</p>");

    let tokens: Tokens;
    try {
      tokens = await exchange(config, code, verifier);
    } catch (err) {
      log(`Install failed: ${(err as Error).message}`);
      const message = err instanceof OAuthError ? err.message : "The token endpoint could not be reached.";
      return page(res, 502, "Install failed", `<p>${escape(message)}</p>`);
    }

    await installer.saveInstall(tokens);

    // 3. Your first Admin API call: the store's name.
    let name = tokens.store_id;
    try {
      name = (await adminApi.get<StoreResponse>(tokens.store_id, "/store")).store.name;
    } catch (err) {
      log(`Installed on store ${tokens.store_id}, but reading it failed: ${(err as Error).message}`);
    }
    log(`Installed on ${name} (${tokens.store_id}) with: ${tokens.scope}`);
    return page(res, 200, "Installed", `<p>Your app is installed on <strong>${escape(name)}</strong>.</p>`);
  });

  // 4. The settings page the merchant dashboard shows in its frame, and the
  //    JSON routes its script calls (settings-page.ts).
  app.use(settingsPage({ config, installs, installer, settings, adminApi, log }));
  app.use(
    "/static",
    express.static(PUBLIC_DIR, {
      index: false,
      redirect: false,
      setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
    })
  );

  // 5. Store events. The body is read raw: the signature is over the bytes
  //    as sent, before any JSON parsing.
  app.post(config.webhookPath, express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
    const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const ok = verifyWebhook(body, req.get("X-EO-Timestamp"), req.get("X-EO-Signature"), tokenSecrets(config));
    if (!ok) return res.sendStatus(401);

    const event = parseEvent(body);
    if (!event) return res.sendStatus(400);

    // Answer within 10 seconds, then do the work.
    res.sendStatus(200);
    if (!seen.add(event.event_id)) return;
    handleEvent(event).catch((err: Error) => log(`Handling ${event.topic} ${event.event_id} failed: ${err.message}`));
  });

  // 6. The store's pages: the routes the script of the app's blocks calls,
  //    with a storefront token (storefront-api.ts).
  app.use(STOREFRONT_PATH, storefrontRoutes({ config, installs }));

  // Your app's work on each event goes here. An event names what changed:
  // read it with the Admin API, e.g. adminApi.get(event.store_id, ...).
  async function handleEvent(event: WebhookEvent): Promise<void> {
    switch (event.topic) {
      case "app/uninstalled": {
        // A late try of an old uninstall must not end a newer install.
        // occurred_at is the platform's clock and installed_at this app's,
        // so keep the app's clock in time.
        const install = installs.get(event.store_id);
        if (!install) {
          // Its tokens are gone already (a refresh found them revoked).
          settings.remove(event.store_id);
          break;
        }
        if (Date.parse(event.occurred_at) < Date.parse(install.installed_at)) {
          log(`Ignored app/uninstalled for store ${event.store_id}: it happened before the current install`);
          break;
        }
        installs.remove(event.store_id);
        settings.remove(event.store_id);
        log(`Uninstalled from store ${event.store_id}`);
        break;
      }
      default:
        log(`${event.topic} on store ${event.store_id}: ${event.resource_id ?? "-"}`);
    }
  }

  return app;
}

function query(req: Request, name: string): string | undefined {
  const value = req.query[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.get("Cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
