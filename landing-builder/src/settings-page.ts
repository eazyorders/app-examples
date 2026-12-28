import express, { type NextFunction, type Request, type Response } from "express";
import { AdminApiError, NotInstalledError, type AdminApi, type StoreResponse } from "./admin-api.js";
import type { Config } from "./config.js";
import { escape, page } from "./html.js";
import type { InstallStore } from "./installs.js";
import { landingApi } from "./landing-api.js";
import type { ManagedInstaller } from "./managed-install.js";
import { SECTIONS } from "./sections.js";
import {
  callerStore,
  checkCaller,
  exchangeProblem,
  NOT_INSTALLED,
  requireSessionToken,
  type Refusal,
} from "./session.js";
import { parseSettings, type SettingsStore } from "./settings.js";

// The app's embedded settings page: the merchant dashboard shows it in a
// frame, at the app's embedded settings URL (eo.app.json, dev.embedded_path,
// "/settings"), with a session token in ?session_token=. Right after a
// managed install from the App Store, the app has no tokens for the store
// yet: the page's session token is exchanged for them first
// (managed-install.ts). The page's script
// (public/settings.js) reads and saves the store's settings through
// /api/settings, with a session token in each call. No cookie: a browser
// may block them in the dashboard's frame.
// The page is now the landing builder (public/builder.js); /api/settings
// and public/settings.js are the starter's, unused.

// The UI kit, the components that look like the dashboard. @1 is always
// the newest 1.x. To pin one version with its integrity hash, see the
// kit's README, and change this URL: the page and its policy both use it.
export const UI_KIT_URL = "https://cdn.jsdelivr.net/npm/@easyorders/ui@1/dist/cdn-release/ui-1.js";
// The kit reads its fonts and icons from its version's folder, under the
// @easyorders packages on jsDelivr.
const UI_KIT_FILES = "https://cdn.jsdelivr.net/npm/@easyorders/";

// The merchant dashboards that may show the page in their frame:
// - app.easy-orders.net and app.easyorders.ai: production's.
// - app.easyorders.dev: testing's, where you may try the app too.
// - seller.easyorders.localhost: the dashboard run on your computer, only
//   while NODE_ENV is not "production".
const DASHBOARD_ORIGINS = [
  "https://app.easy-orders.net",
  "https://app.easyorders.ai",
  "https://app.easyorders.dev",
];
const LOCAL_DASHBOARD_ORIGIN = "https://seller.easyorders.localhost";

function dashboardOrigins(production: boolean): string[] {
  return production ? DASHBOARD_ORIGINS : [...DASHBOARD_ORIGINS, LOCAL_DASHBOARD_ORIGIN];
}

// The page runs the kit's file and its own scripts only: no inline script,
// and no other file from the CDN.
function pagePolicy(origins: string[]): string {
  return [
    "default-src 'none'",
    `script-src 'self' ${UI_KIT_URL}`,
    `connect-src 'self' ${UI_KIT_FILES}`,
    // The builder's own stylesheet, public/builder.css.
    "style-src 'self'",
    `font-src ${UI_KIT_FILES}`,
    "base-uri 'none'",
    "form-action 'self'",
    `frame-ancestors ${origins.join(" ")}`,
  ].join("; ");
}

// The page that says why the settings page cannot open: no script at all.
function problemPolicy(origins: string[]): string {
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origins.join(" ")}`,
  ].join("; ");
}

// The store's name for its page, or why the page cannot open.
type NameFound = { ok: true; name: string };
type StoreName = NameFound | Refusal;

// One read of the store's name.
type NameRead = NameFound | { ok: false; message: string; stale: boolean };

export interface SettingsPageServices {
  config: Config;
  installs: InstallStore;
  installer: ManagedInstaller;
  settings: SettingsStore;
  adminApi: AdminApi;
  log: (message: string) => void;
}

export function settingsPage(services: SettingsPageServices): express.Router {
  const { config, installs, installer, settings, adminApi, log } = services;
  const origins = dashboardOrigins(config.production);
  const policies = { page: pagePolicy(origins), problem: problemPolicy(origins) };
  const router = express.Router();

  router.get(config.embeddedPath, async (req, res) => {
    const token = typeof req.query.session_token === "string" ? req.query.session_token : undefined;
    const caller = await checkCaller(config, installer, token);
    if (!caller.ok) return problemPage(res, policies.problem, caller.status, caller.message);

    const store = await storeName(caller.storeId, token!, caller.exchanged);
    if (!store.ok) return problemPage(res, policies.problem, store.status, store.message);

    pageHeaders(res, policies.page);
    res.status(200).type("html").send(settingsHtml(store.name));
  });

  // The store's name, from the Admin API: the app's first call with the
  // store's tokens, or its id when the name cannot be read. Kept tokens that
  // stopped working (the app was installed again, say) are dropped, and
  // this page's session token is exchanged for new ones, once. Not when
  // justExchanged: the token is spent, and the new tokens failing means the
  // app is not installed.
  async function storeName(storeId: string, sessionToken: string, justExchanged: boolean): Promise<StoreName> {
    // The install whose tokens this read uses: reinstall keeps newer ones
    // another call saves meanwhile.
    const used = installs.get(storeId);
    const first = await readName(storeId);
    if (first.ok || !first.stale) return nameOf(storeId, first);
    if (justExchanged) return notInstalled(storeId, first.message);

    const again = await installer.reinstall(storeId, sessionToken, used);
    if (!again.ok) return exchangeProblem(again);

    const second = await readName(storeId);
    if (!second.ok && second.stale) return notInstalled(storeId, second.message); // new tokens refused at once
    return nameOf(storeId, second);
  }

  // One read of the store's name: its error, and whether it says the
  // tokens are stale.
  async function readName(storeId: string): Promise<NameRead> {
    try {
      const answer = await adminApi.get<StoreResponse>(storeId, "/store");
      return { ok: true, name: answer.store.name };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, message, stale: staleTokens(err) };
    }
  }

  // The name read, or the store's id when the read failed (logged).
  function nameOf(storeId: string, read: NameRead): StoreName {
    if (read.ok) return read;
    logReadFailed(storeId, read.message);
    return { ok: true, name: storeId };
  }

  // Fresh tokens refused at once: the app is not installed (logged).
  function notInstalled(storeId: string, message: string): StoreName {
    logReadFailed(storeId, message);
    return NOT_INSTALLED;
  }

  function logReadFailed(storeId: string, message: string): void {
    log(`Reading store ${storeId} for its settings page failed: ${message}`);
  }

  // An error of the page is the server's: logged, and shown without its
  // details.
  router.use(config.embeddedPath, (err: Error, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    log(`The settings page failed: ${err.message}`);
    problemPage(res, policies.problem, 500, "Something went wrong. Open the app's settings again in a moment.");
  });

  // The settings, for the page's script.
  router.use("/api/settings", requireSessionToken(config, installer));

  router.get("/api/settings", (_req, res) => {
    res.json({ settings: settings.get(callerStore(res)) });
  });

  router.post("/api/settings", express.json({ limit: "16kb" }), (req, res) => {
    const parsed = parseSettings(req.body);
    if (typeof parsed === "string") return res.status(422).json({ error: "validation_failed", message: parsed });
    settings.save(callerStore(res), parsed);
    res.json({ settings: parsed });
  });

  // A body that is not JSON or is too big is the caller's mistake (4xx).
  // Anything else is the server's: logged, and a 500 without its details.
  router.use("/api/settings", (err: { status?: unknown; message?: unknown }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return res.status(status).json({ error: "bad_request", message: "Send the settings as JSON, up to 16 KB." });
    }
    log(`/api/settings failed: ${String(err.message)}`);
    res.status(500).json({ error: "server_error", message: "Something went wrong. Try again in a moment." });
  });

  // The landing builder's routes (landing-api.ts).
  router.use(landingApi({ config, installer, adminApi, log }));

  return router;
}

// The Admin API refused the store's tokens, or their refresh was refused.
function staleTokens(err: unknown): boolean {
  return err instanceof NotInstalledError || (err instanceof AdminApiError && err.status === 401);
}

function pageHeaders(res: Response, policy: string): void {
  res.set({
    "Content-Security-Policy": policy,
    // The address carries the session token: never send it on.
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
}

function problemPage(res: Response, policy: string, status: number, message: string): void {
  pageHeaders(res, policy);
  page(res, status, "Cannot open the settings", `<p>${escape(message)}</p>`);
}

// The landing builder page. public/builder.js fills it in, and
// public/builder.css lays out its two columns: the sections, and the size
// and the preview beside them. The bar at the top has Save, Reload, and
// where the store shows the landing (the product's page settings). The
// body stays left to right: the app bridge sets the dashboard's language and
// direction on <html>, and the page's text is English.
function settingsHtml(storeName: string): string {
  return `<!doctype html>
<html lang="en" dir="ltr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Landing builder</title>
    <link rel="stylesheet" href="/static/builder.css">
    <script src="${UI_KIT_URL}"></script>
    <script src="/static/builder.js" defer></script>
    <script type="application/json" id="sections">${sectionsJson()}</script>
  </head>
  <body dir="ltr">
    <eo-page heading="Landing builder" inlineSize="large">
      <eo-box padding="small base" background="base" border="base" borderRadius="base">
        <eo-stack direction="inline" gap="base" justifyContent="space-between" alignItems="center">
          <eo-stack gap="small-300">
            <eo-text id="changes" type="strong">Pick a product to build its landing.</eo-text>
            <eo-text id="size-alert" tone="critical" hidden></eo-text>
            <eo-text id="place-warning" tone="warning" hidden>Your store does not show this landing until you pick where it shows, next to Save.</eo-text>
            <eo-text id="place-tip" color="subdued" hidden>As the product page, it sells best with Skip Cart and Purchase the product from the same page on, in the product's settings in the dashboard.</eo-text>
            <eo-text id="status" color="subdued" role="status"></eo-text>
          </eo-stack>
          <eo-stack direction="inline" gap="small" alignItems="center">
            <eo-select id="place" label="Where the store shows the landing" labelAccessibilityVisibility="exclusive" placeholder="Where it shows" disabled>
              <eo-option value="under">Under the product page</eo-option>
              <eo-option value="single">As the product page</eo-option>
            </eo-select>
            <eo-button id="reload" disabled>Reload</eo-button>
            <eo-button id="save" variant="primary" disabled>Save</eo-button>
          </eo-stack>
        </eo-stack>
      </eo-box>
      <div class="columns">
        <eo-stack class="main" gap="base">
          <eo-section heading="Product">
            <eo-stack gap="small">
              <eo-paragraph>Build the landing of a product of <strong>${escape(storeName)}</strong>.</eo-paragraph>
              <eo-combobox id="product" label="Product" placeholder="Search your products" icon="search-01"></eo-combobox>
              <eo-link href="eo://products">Open your products in the dashboard</eo-link>
            </eo-stack>
          </eo-section>
          <eo-section heading="Sections">
            <eo-stack gap="base">
              <eo-stack id="rows" gap="small" hidden></eo-stack>
              <eo-stack id="add" direction="inline" gap="small">
${Object.entries(SECTIONS)
  .map(([key, { name }]) => `                <eo-button data-section="${escape(key)}" icon="plus-sign" disabled>${escape(name)}</eo-button>`)
  .join("\n")}
              </eo-stack>
            </eo-stack>
          </eo-section>
        </eo-stack>
        <eo-stack class="side" gap="base">
          <eo-section heading="Size">
            <eo-stack gap="small">
              <eo-progress id="size-bar" value="0" accessibilityLabel="Landing size"></eo-progress>
              <eo-stack direction="inline" gap="small" alignItems="center">
                <eo-badge id="size-badge" tone="critical" hidden>Too large</eo-badge>
                <eo-text id="size-text" color="subdued">Up to 50 KB for the landing, and 100 KB for the product and its landing together.</eo-text>
              </eo-stack>
            </eo-stack>
          </eo-section>
          <eo-section heading="Preview">
            <eo-stack id="preview" gap="base">
              <eo-paragraph color="subdued">Pick a product to see its landing.</eo-paragraph>
            </eo-stack>
          </eo-section>
        </eo-stack>
      </div>
    </eo-page>
  </body>
</html>
`;
}

// The catalog, for the page's script: the forms of its settings, a new
// section's values, and the templates, to count the landing's size. A data
// block, not a script: the page's policy runs no inline script. "<" is
// written as \u003c, so no text in it can end the block.
function sectionsJson(): string {
  return JSON.stringify(SECTIONS).replaceAll("<", "\\u003c");
}
