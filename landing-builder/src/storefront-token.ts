import { verifyJwt, type JwtResult } from "./jwt.js";

// The storefront token: the script of the app's blocks (assets/app.js) gets
// one on the store's pages with
//
//   await window.EasyOrders.storefrontToken("<app id>")
//
// and sends it to the app's server in "Authorization: Bearer <token>". It
// is a JWT, signed with HS256 with the client secret, valid for 5 minutes:
//
//   { "iss": "easyorders:storefront", "token_use": "storefront",
//     "aud": "<client id>:storefront", "store_id": "...", "iat": 1761883200,
//     "exp": 1761883500, "jti": "..." }
//
// It proves one thing only: the store store_id exists and has the app
// installed and live now. Anyone can get one for such a store, and it says
// nothing of the visitor, even a signed-in customer. So treat the rest of
// the call as untrusted, and limit how often a store may call. It is never
// a session token (session-token.ts), and it cannot be exchanged for the
// store's tokens.

// The platform's tokens live 5 minutes. One that claims more than ten
// minutes is refused, with room for a change on the platform.
const MAX_LIFETIME_SECONDS = 10 * 60;

// Checks a storefront token for this app (jwt.ts says how): signed with one
// of secrets (the client secret, then the previous one while it is
// rotated), iss "easyorders:storefront", token_use "storefront" and aud the
// client id followed by ":storefront".
export function verifyStorefrontToken(
  token: string | undefined,
  clientId: string,
  secrets: readonly string[],
  nowSeconds = Date.now() / 1000
): JwtResult {
  const rules = {
    issuer: "easyorders:storefront",
    tokenUse: "storefront",
    audience: `${clientId}:storefront`,
    maxLifetimeSeconds: MAX_LIFETIME_SECONDS,
  };
  return verifyJwt(token, secrets, rules, nowSeconds);
}
