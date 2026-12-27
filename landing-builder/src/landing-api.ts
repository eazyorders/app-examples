import express, { type NextFunction, type Request, type Response } from "express";
import { AdminApiError, NotInstalledError, type AdminApi } from "./admin-api.js";
import type { Config } from "./config.js";
import { checkLanding, isObject, MAX_LANDING_BYTES, productBytes, type Section } from "./landing.js";
import type { ManagedInstaller } from "./managed-install.js";
import { callerStore, requireSessionToken } from "./session.js";

// The JSON routes of the landing builder page (public/builder.js). Each
// one needs a session token, and works on the token's store only.

interface ProductItem {
  id: string;
  name: string;
  thumb: string;
}

export interface LandingApiServices {
  config: Config;
  installer: ManagedInstaller;
  adminApi: AdminApi;
  log: (message: string) => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// What the page shows for the Admin API's refusals, by their error code.
const TOO_LARGE = { status: 422, message: "The landing is larger than 50 KB. Shorten its text, or remove sections." };
const NOT_FOUND = { status: 404, message: "This product no longer exists. Pick another one." };
const REFUSALS: Record<string, { status: number; message: string }> = {
  features_too_large: TOO_LARGE,
  body_too_large: TOO_LARGE,
  product_with_features_too_large: {
    status: 422,
    message: "The product and its landing together are larger than 100 KB. Shorten the landing, or the product's description.",
  },
  not_found: NOT_FOUND,
  insufficient_scope: {
    status: 403,
    message: "The app cannot change this store's products yet. Approve its new access from the install link, then try again.",
  },
  too_many_requests: {
    status: 429,
    message: "Too many changes at once. Try again in a moment.",
  },
};

export function landingApi(services: LandingApiServices): express.Router {
  const { config, installer, adminApi, log } = services;
  const router = express.Router();

  router.use("/api/products", requireSessionToken(config, installer));

  // Only a product ID goes into an Admin API path.
  router.param("id", (req, res, next, id: string) => {
    if (!UUID.test(id)) {
      res.status(404).json({ error: "not_found", message: NOT_FOUND.message });
      return;
    }
    next();
  });

  // The product picker: the products whose name has the text typed, newest
  // first.
  router.get("/api/products", async (req, res) => {
    const search = typeof req.query.search === "string" ? req.query.search : "";
    const query = new URLSearchParams({ limit: "20", sort: "created_at,DESC" });
    // "||" separates a filter's parts: keep pipes out of the text.
    const name = search.replaceAll("|", " ").trim().slice(0, 100);
    if (name !== "") query.append("filter", `name||$cont||${name}`);

    const page = await adminApi.get<{ data: ProductItem[] }>(callerStore(res), "/products?" + query);
    res.json({ products: page.data.map(({ id, name, thumb }) => ({ id, name, thumb })) });
  });

  // A product's landing, and the product's size for the page's size check.
  router.get("/api/products/:id/landing", async (req, res) => {
    const storeId = callerStore(res);
    const path = "/products/" + req.params.id;
    const [{ product }, { features }] = await Promise.all([
      adminApi.get<{ product: Section & ProductItem }>(storeId, path + "?join=options,variants,categories"),
      adminApi.get<{ features: Section[] }>(storeId, path + "/features"),
    ]);
    res.json({
      product: { id: product.id, name: product.name, thumb: product.thumb },
      product_bytes: productBytes(product),
      features,
    });
  });

  // Saves the landing the page built: it replaces the product's whole
  // landing. The answer is the landing as saved, with new section IDs.
  router.put("/api/products/:id/landing", express.json({ limit: "256kb" }), async (req, res) => {
    const storeId = callerStore(res);
    const path = "/products/" + req.params.id + "/features";

    // The landing as it is now: what the page read, and the sections it keeps.
    const { features: current } = await adminApi.get<{ features: Section[] }>(storeId, path);
    const checked = checkLanding(req.body, current);
    if (!checked.ok) {
      const error = checked.changed ? "landing_changed" : "invalid_landing";
      res.status(checked.changed ? 409 : 422).json({ error, message: checked.message });
      return;
    }

    // The API takes a body of at most 50 KB as sent, always.
    const body = { features: checked.features };
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_LANDING_BYTES) {
      res.status(TOO_LARGE.status).json({ error: "features_too_large", message: TOO_LARGE.message });
      return;
    }

    const saved = await adminApi.request<{ features: Section[] }>(storeId, "PUT", path, body);
    res.json({ features: saved.features });
  });

  // The Admin API's refusals, as the page shows them. A body that is not
  // JSON is the page's mistake. Anything else is the server's: logged, and
  // a 500 without its details.
  router.use("/api/products", (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof NotInstalledError) {
      res.status(403).json({ error: "not_installed", message: "The app is not installed on this store. Install it again, then open it." });
      return;
    }
    if (err instanceof AdminApiError) {
      const code = errorCode(err.body);
      const position = notHttpsSection(err.body);
      if (position !== undefined) {
        res.status(422).json({
          error: "image_not_https",
          message: `Section ${position} has an image link that is not an https link EasyOrders accepts. Fix it in the dashboard's landing builder, or remove the section.`,
        });
        return;
      }
      const refusal = code === undefined ? undefined : REFUSALS[code];
      if (refusal) {
        res.status(refusal.status).json({ error: code, message: refusal.message });
        return;
      }
      log(`The Admin API refused a landing call: ${err.status} ${JSON.stringify(err.body)}`);
      res.status(502).json({ error: "admin_api_failed", message: "EasyOrders refused the change. Try again in a moment." });
      return;
    }
    const status = isObject(err) ? err.status : undefined;
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(status).json({ error: "bad_request", message: "The page sent a landing that is not JSON. Reload the page, then try again." });
      return;
    }
    log(`A landing call failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ error: "server_error", message: "Something went wrong. Try again in a moment." });
  });

  return router;
}

// The position (from 1) of the first section a validation_failed refusal
// names for an image link the API does not accept (rule url, or max for one
// too long), such as an http link the dashboard took.
function notHttpsSection(body: unknown): number | undefined {
  if (errorCode(body) !== "validation_failed" || !isObject(body) || !isObject(body.error)) return undefined;
  const details = body.error.details;
  const fields = isObject(details) && Array.isArray(details.fields) ? details.fields : [];
  for (const problem of fields) {
    if (!isObject(problem) || typeof problem.field !== "string") continue;
    const index = /^features\[(\d+)\]/.exec(problem.field);
    const imageLink = /\.(bg_image|image\.url|author_image)$/.test(problem.field);
    if (problem.rule !== "url" && !(problem.rule === "max" && imageLink)) continue;
    if (index) return Number(index[1]) + 1;
  }
  return undefined;
}

// The code of an Admin API error's body: {"error": {"code": ...}}.
function errorCode(body: unknown): string | undefined {
  const error = isObject(body) ? body.error : undefined;
  return isObject(error) && typeof error.code === "string" ? error.code : undefined;
}
