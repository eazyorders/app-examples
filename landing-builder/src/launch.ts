import { createHmac, timingSafeEqual } from "node:crypto";

// The install an app starts: an app without an embedded settings page is
// installed from its own site. The merchant presses "Install" in the App
// Store, and the dashboard sends them to the app's app_url with store_id,
// timestamp (Unix seconds) and hmac added. hmac is signed with the client
// secret, so only EasyOrders can make it:
//
//   message = every query parameter but hmac, the app_url's own too, as
//             name=value (decoded), sorted by name, a name's values in
//             their order, joined with &:
//             "store_id=<id>&timestamp=<seconds>"
//   hmac    = HMAC-SHA256(client secret, message), as lowercase hex
//
// Check it, and refuse an old timestamp, before sending the merchant on to
// the consent page.
//
// A link that passes only proves EasyOrders made it for this store in the
// last 5 minutes. It does not say who opened it, and it can be opened again
// meanwhile: never sign the visitor in or show the store's data from it.
// Trust a store only once you hold its tokens.

// Why a link failed: "missing" (none of store_id, timestamp and hmac: a
// plain visit, not an install from the App Store), "expired" (signed, but
// too old), "early" (signed, but dated ahead of this server's clock: the
// clock is behind) or "invalid" (anything else).
export type LaunchProblem = "missing" | "invalid" | "expired" | "early";

export type LaunchResult =
  | { ok: true; storeId: string }
  | { ok: false; problem: LaunchProblem };

// How long a link works after the dashboard made it.
export const LAUNCH_MAX_AGE_SECONDS = 5 * 60;
// How far ahead of this server's clock its timestamp may be: the same room
// as for session and storefront tokens (jwt.ts).
const CLOCK_SKEW_SECONDS = 10;
const HEX_SHA256 = /^[0-9a-f]{64}$/i;

// The signed message of a link's query.
export function launchMessage(query: URLSearchParams): string {
  const names = [...new Set(query.keys())].filter((name) => name !== "hmac");
  // Sorted by their bytes, as EasyOrders sorts them.
  names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return names.flatMap((name) => query.getAll(name).map((value) => `${name}=${value}`)).join("&");
}

export function signLaunch(query: URLSearchParams, secret: string): string {
  return createHmac("sha256", secret).update(launchMessage(query)).digest("hex");
}

// Checks the query the dashboard sent to app_url, signed with one of
// secrets (the client secret, then the previous one while it is rotated).
// The signature is checked before anything in it is trusted.
export function verifyLaunch(
  query: URLSearchParams,
  secrets: readonly string[],
  nowSeconds = Date.now() / 1000
): LaunchResult {
  if (!query.has("hmac") && !query.has("store_id") && !query.has("timestamp")) return fail("missing");
  const hmac = single(query, "hmac");
  const storeId = single(query, "store_id");
  const timestamp = single(query, "timestamp");
  if (!hmac || !HEX_SHA256.test(hmac) || !storeId || !timestamp) return fail("invalid");
  if (!/^\d{1,12}$/.test(timestamp)) return fail("invalid");

  const given = Buffer.from(hmac.toLowerCase());
  // An empty secret signs nothing.
  const signed = secrets.some((secret) => {
    if (secret === "") return false;
    const expected = Buffer.from(signLaunch(query, secret));
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
  if (!signed) return fail("invalid");

  const seconds = Number(timestamp);
  if (seconds > nowSeconds + CLOCK_SKEW_SECONDS) return fail("early");
  if (nowSeconds - seconds > LAUNCH_MAX_AGE_SECONDS) return fail("expired");
  return { ok: true, storeId };
}

// The one value of a parameter: undefined when it is missing, empty or
// sent more than once.
function single(query: URLSearchParams, name: string): string | undefined {
  const values = query.getAll(name);
  return values.length === 1 && values[0] !== "" ? values[0] : undefined;
}

function fail(problem: LaunchProblem): LaunchResult {
  return { ok: false, problem };
}
