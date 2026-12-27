import { verifyJwt, type JwtResult } from "./jwt.js";

// The session token: the merchant dashboard gives the app's embedded
// settings page one when it opens it (in ?session_token=), and the page
// asks for a new one before each call to the app's server. It is a JWT,
// signed with HS256 with the client secret, valid for 60 seconds:
//
//   { "iss": "easyorders", "token_use": "embedded", "aud": "<client id>",
//     "store_id": "...", "iat": 1761883200, "exp": 1761883260, "jti": "..." }
//
// store_id is the store whose owner opened the page. Trust it only once the
// token passes verifySessionToken. A storefront token (storefront-token.ts)
// never passes here: its iss, token_use and aud are its own.

// The platform's tokens live 60 seconds. One that claims more than five
// minutes is refused, with room for a change on the platform.
const MAX_LIFETIME_SECONDS = 5 * 60;

// Checks a session token for this app (jwt.ts says how): signed with one of
// secrets (the client secret, then the previous one while it is rotated),
// iss "easyorders", token_use "embedded" and aud the client id.
export function verifySessionToken(
  token: string | undefined,
  clientId: string,
  secrets: readonly string[],
  nowSeconds = Date.now() / 1000
): JwtResult {
  const rules = {
    issuer: "easyorders",
    tokenUse: "embedded",
    audience: clientId,
    maxLifetimeSeconds: MAX_LIFETIME_SECONDS,
  };
  return verifyJwt(token, secrets, rules, nowSeconds);
}
