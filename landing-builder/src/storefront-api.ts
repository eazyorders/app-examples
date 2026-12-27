import express, { type NextFunction, type Request, type Response } from "express";
import { tokenSecrets, type Config } from "./config.js";
import type { InstallStore } from "./installs.js";
import { bearerToken, type TokenProblem } from "./jwt.js";
import { verifyStorefrontToken } from "./storefront-token.js";

// The routes the script of the app's blocks calls from the store's pages,
// at the app's api_url (eo.app.json, urls.api_url) plus /storefront. Each
// call carries a storefront token (storefront-token.ts), which proves only
// that the store is real and has the app live now: nothing of the visitor.
// So treat the rest of the call as untrusted, and before production limit
// how often each store and each address may call.

export const STOREFRONT_PATH = "/storefront";

const PROBLEMS: Record<TokenProblem, string> = {
  missing: "Send a storefront token in Authorization: Bearer <token>.",
  invalid: "The storefront token is not valid.",
  expired: "The storefront token has expired: get a new one.",
};

// Stores have their own domains, so any page may call. The token goes in a
// header, never in a cookie, so no credentials are allowed. A browser asks
// first (OPTIONS) before a call with an Authorization header: that answer
// needs no token.
export function storefrontCors(req: Request, res: Response, next: NextFunction): void {
  res.set({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
  });
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
}

// Put this before each of your storefront routes: it lets a call through
// only with a valid storefront token in "Authorization: Bearer <token>",
// and then storefrontStore(res) is the token's store. It is kept apart from
// callerStore (session.ts): a store's visitor is never its owner.
export function requireStorefrontToken(config: Config) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.set("Cache-Control", "no-store");
    const result = verifyStorefrontToken(bearerToken(req.get("Authorization")), config.clientId, tokenSecrets(config));
    if (!result.ok) {
      res.set("WWW-Authenticate", 'Bearer error="invalid_token"');
      res.status(401).json({ error: `storefront_token_${result.problem}`, message: PROBLEMS[result.problem] });
      return;
    }
    res.locals.storefrontStoreId = result.token.store_id;
    next();
  };
}

// The store of a call requireStorefrontToken let through.
export function storefrontStore(res: Response): string {
  const storeId: unknown = res.locals.storefrontStoreId;
  if (typeof storeId !== "string") throw new Error("storefrontStore: the route has no requireStorefrontToken before it");
  return storeId;
}

export interface StorefrontServices {
  config: Config;
  // The stores' tokens, for your routes that call the Admin API:
  // installs.get(storefrontStore(res)).
  installs: InstallStore;
}

// The storefront routes, mounted at STOREFRONT_PATH. Add yours here.
export function storefrontRoutes(services: StorefrontServices): express.Router {
  const { config } = services;
  const router = express.Router();
  router.use(storefrontCors);

  // An example: the token's store, and nothing of this server's state, as
  // anyone can call it. It does not refuse a store this server holds no
  // tokens for: a store installed from the App Store has none until its
  // owner opens the app's settings once, and its pages still call.
  router.post("/hello", requireStorefrontToken(config), (_req, res) => {
    res.json({ ok: true, store_id: storefrontStore(res) });
  });

  return router;
}
