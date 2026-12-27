import type { NextFunction, Request, Response } from "express";
import { tokenSecrets, type Config } from "./config.js";
import { bearerToken, type TokenProblem } from "./jwt.js";
import type { InstallResult, ManagedInstaller } from "./managed-install.js";
import { verifySessionToken } from "./session-token.js";

// Who calls from the embedded settings page: the store of a valid session
// token, which the app must be installed on. Never trust a store_id before
// its token passes. A store the app has no tokens for yet is one installed
// from the App Store (the managed install): its session token is exchanged
// for them first (managed-install.ts).

// exchanged: this call exchanged its session token for the store's
// tokens, so that token is spent (see InstallResult).
export type Caller =
  | { ok: true; storeId: string; exchanged: boolean }
  | Refusal;

export type Refusal = Readonly<{ ok: false; status: 401 | 403 | 502; error: string; message: string }>;

const PROBLEMS: Record<TokenProblem, string> = {
  missing: "This page opens from your store's dashboard: open the app's settings there.",
  invalid: "This page's session token is not valid. Open the app's settings again from your store's dashboard.",
  expired: "This page's session token has expired. Open the app's settings again from your store's dashboard.",
};

// The app is not installed on the store: EasyOrders refused its tokens.
export const NOT_INSTALLED: Refusal = Object.freeze({
  ok: false,
  status: 403,
  error: "not_installed",
  message: "The app is not installed on this store. Install it again, then open its settings.",
});

// The app could not get the store's tokens now.
export const INSTALL_FAILED: Refusal = Object.freeze({
  ok: false,
  status: 502,
  error: "install_failed",
  message: "The app could not get its access to this store. Open its settings again in a moment.",
});

export async function checkCaller(
  config: Config,
  installer: ManagedInstaller,
  token: string | undefined
): Promise<Caller> {
  const result = verifySessionToken(token, config.clientId, tokenSecrets(config));
  if (!result.ok) {
    return { ok: false, status: 401, error: `session_token_${result.problem}`, message: PROBLEMS[result.problem] };
  }
  const storeId = result.token.store_id;
  const installed = await installer.ensureInstalled(storeId, token!);
  if (!installed.ok) return exchangeProblem(installed);
  return { ok: true, storeId, exchanged: installed.exchanged };
}

// The answer for a store the app has no tokens for after a failed
// exchange: refused, it is not installed there (403); otherwise try again
// later (502).
export function exchangeProblem(failed: InstallResult & { ok: false }): Refusal {
  return failed.refused ? NOT_INSTALLED : INSTALL_FAILED;
}

// Put this before each of your JSON routes the page calls: it lets a call
// through only with a valid session token in "Authorization: Bearer
// <token>", of a store the app has tokens for (exchanged first when it has
// none), and then callerStore(res) is the caller's store.
export function requireSessionToken(config: Config, installer: ManagedInstaller) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.set("Cache-Control", "no-store");
    const caller = await checkCaller(config, installer, bearerToken(req.get("Authorization")));
    if (!caller.ok) {
      if (caller.status === 401) res.set("WWW-Authenticate", 'Bearer error="invalid_token"');
      res.status(caller.status).json({ error: caller.error, message: caller.message });
      return;
    }
    res.locals.storeId = caller.storeId;
    next();
  };
}

// The store of a call requireSessionToken let through.
export function callerStore(res: Response): string {
  const storeId: unknown = res.locals.storeId;
  if (typeof storeId !== "string") throw new Error("callerStore: the route has no requireSessionToken before it");
  return storeId;
}
