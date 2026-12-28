# Product landing builder

An example EasyOrders app: an embedded app that lets the merchant pick a
product, build its landing from the app's own sections (hero, features,
image and text, testimonials, questions, call to action), change each
section's settings, see the size left, and save it to the product with the
Admin API. Each section is a Liquid section (`custom-landing-section`): a
template from `sections/`, the merchant's values, and the settings the
merchant can also change in the dashboard's landing builder. The sections'
CSS is in `assets/app.css`, which the store loads once for all of them.
Next to Save, the merchant picks where the store shows the landing: under
the product page, or as the product page (the product's page settings
`show_landing_in_same_page` and `is_single_page`). Sections the app did not
make stay as they are.

The guide that builds it, step by step:
https://developers-docs.easyorders.ai/guides/product-landing-builder

It is the starter of `easyorders app create` with the guide applied, and
nothing else: the code under `src/`, `public/`, `sections/` and `assets/` is
the code the guide shows.

## Run it

You need Node 22 or later, the EasyOrders CLI (`npm install -g easyorders`),
a developer account on testing, and a dev store there.

1. Register your own app in the developer dashboard on testing, with the
   scopes in `eo.app.json` (`read_store`, `write_storefront`,
   `write_products`), and set its listing slug in its listing: the push
   stores `assets/app.css` under it.
2. In `eo.app.json`, put your app's id in `app_id` (the one here is our
   deployed app's), and change every address in `urls` and `webhooks` to
   your own host. A push replaces your app's settings with the file's.
3. Fill in `.env`:

   ```bash
   cp .env.example .env
   ```

   Set your app's client ID and secret, and, for testing,
   `EASYORDERS_AUTHORIZE_URL=https://app.easyorders.dev/oauth/authorize` and
   `EASYORDERS_API_HOST=https://api.easyorders.dev`.
4. Install, push the app's settings, and start it on your dev store:

   ```bash
   npm install
   eo login --testing
   eo app push --testing
   eo app dev --testing
   ```

   `eo app dev` opens a tunnel, gives your dev install its address, and
   prints the install link. Open it signed in to your dev store's dashboard,
   approve the app, then open the app under **Installed apps**. Since the
   app has `assets/`, it also opens a second tunnel to `assets/`, asks once
   for the store owner's approval of the preview, and prints a preview link
   that shows your local `assets/app.css` on your dev store.

For production, drop `--testing`, and in `.env` set production's consent
page address (from the docs: Authentication, step 1) and leave
`EASYORDERS_API_HOST` out.

Other commands:

```bash
npm test           # the tests
npm run typecheck
npm run build      # dist/, started with npm start
```

## What the guide adds and changes

| File | What it does |
|---|---|
| `sections/*.liquid` | Added. The sections' templates: hero, features, image and text, testimonials, questions, call to action. Each holds its key, its HTML and the merchant's colors as CSS variables, and no CSS. |
| `assets/app.css` | Added. The sections' CSS, once for all of them: the store loads it on every page and in the dashboard's builders, and `eo app push` sends it. Without it (the app uninstalled, or the store's request for its apps' files slow or failed, on any page the store builds on its server), the sections show as plain HTML. |
| `src/sections.ts` | Added. The catalog: each section's name, template (read from `sections/`, without the spaces that start its lines, nor its blank lines), settings (`section_schema`) and a new section's values (`section_data`). |
| `src/landing.ts` | Added. The check of what the page sends (the sections, their values, and where the landing shows), the sections built from the catalog, and the size as the API counts it. |
| `src/landing-api.ts` | Added. The JSON routes the page calls (search products, read and save a landing and where it shows), and the Admin API's refusals as the page shows them. |
| `src/settings-page.ts` | Changed. The starter's embedded page, now the builder, with the catalog in a data block; it mounts the routes of `landing-api.ts`. |
| `public/builder.js` | Added. The builder: the product picker, the rows and their settings' forms, the preview, the size, where the landing shows, and the save. Served at `/static/builder.js`. |
| `public/builder.css` | Added. The page's layout: the sections, and a side column with the size and the preview. Served at `/static/builder.css`. |
| `src/landing.test.ts` | Added. Tests of the check, and of the templates: each parses and prints escaped. |
| `src/landing-api.test.ts` | Added. Tests of the save: a section built from the catalog, and the place set only when the page sends one, with both page settings. |
| `src/builder.test.ts` | Added. Tests of the page's rows, the dashboard's values read back, image links, loads, the checks before a save, and where the landing shows. |
| `src/settings-page.test.ts` | Changed. Checks the builder's script and the products link. |
| `eo.app.json` | Changed. `write_products` added to `scopes`, and the deployed app's id and addresses. |
| `package.json` | Changed. `liquidjs`, to check that each template parses before a save, as the storefront parses it. |
| `Dockerfile` | Changed. Copies `sections/` into the image. |

`/api/settings`, `src/settings.ts` and `public/settings.js` are the
starter's, left in place and unused by the page.

## What the starter gives you

The rest is the starter's. It:

- installs itself on a store: it sends the merchant to the consent page, then exchanges the code for the store's tokens (OAuth 2.0 with PKCE);
- works when a merchant installs it from the App Store, both ways (see [Installs from the App Store](#installs-from-the-app-store)): it exchanges the embedded page's session token for the store's tokens, or checks the signed link the App Store sends to its `app_url`;
- calls the Admin API with the store's access token, and refreshes it when it expires;
- receives store events (webhooks) and checks their signature;
- forgets a store's tokens and settings when the merchant uninstalls the app;
- adds an example block to the stores' pages (`blocks/hello-banner`);
- answers the store's pages on `POST /storefront/hello`, an example route that checks the storefront token (see [Call your server from a block](#call-your-server-from-a-block));
- shows its page inside the merchant dashboard (`/settings`, here the builder), and checks the dashboard's session token.

The docs: https://developers-docs.easyorders.ai

### Installs from the App Store

Once the app is published, merchants install it from the App Store in the dashboard. How depends on the published version: with an embedded settings URL (`urls.embedded_settings_url`), it is a managed install; without one, the app starts the install from its own site. The starter handles both.

There is no install webhook: no `app/installed` event reaches the app. It learns of an install when it gets the store's tokens: from the session token exchange (managed install) or from the consent page's code (any other install). Put your install-time setup (the store's records in your database, and so on) in `setUpStore` in `src/server.ts`, which runs right after the tokens are saved, either way. A failure there is logged and the install stays, so make it safe to run again. `app/uninstalled` still comes as a webhook.

#### Managed install (an app with an embedded page)

The merchant approves the app inside the dashboard: no consent page, no code, no redirect to the app. The dashboard then opens the app's embedded page with a session token. The first time the app sees a valid session token of a store it has no tokens for, it exchanges that token for the store's tokens (`src/managed-install.ts`):

```
POST <EASYORDERS_API_HOST>/oauth/token
{
  "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange",
  "subject_token": "<the session token>",
  "subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
  "client_id": "...",
  "client_secret": "..."
}
```

The answer is the same as the code exchange's (access token, refresh token, scopes, store id), and the tokens refresh the same way. The starter saves them, runs `setUpStore`, and serves the page as usual. The page and every route behind `requireSessionToken` do this, so the store's first page or call installs it, even if the merchant closed the page before it loaded.

- A session token works for one exchange only, and only for a store the app is installed on. EasyOrders answers `400 invalid_grant` otherwise: the starter shows its `403` "not installed" page (or `403 not_installed` from the API). Any other failure (the token endpoint unreachable, `invalid_client`) is a `502`: open the page again later.
- Each exchange gives a new pair of tokens and ends the refresh tokens of the store's earlier exchanges. So the starter exchanges once per store at a time, and only when it has no tokens for the store. If the kept tokens stop working (the Admin API answers `401`, or their refresh is refused), the page drops them and exchanges its session token for new ones, once.

#### An install the app starts (an app without an embedded page)

The merchant presses Install, and the dashboard sends them to the app's `app_url` with `store_id`, `timestamp` and `hmac` added, signed with the client secret. The starter checks the signature and that the link is at most 5 minutes old (`src/launch.ts` says how it is signed), then sends the merchant to the consent page with that `store_id`, so it picks that store when the merchant owns it. The rest is the usual install.

A link that passes only proves EasyOrders made it for this store in the last 5 minutes: it does not say who opened it, and it can be opened again meanwhile. Never sign the visitor in or show the store's data from it; trust a store only once you hold its tokens.

The starter checks the link on `/` (its `app_url`; `eo app dev` gives the dev install the tunnel's address) and on `/install`, so set `urls.app_url` to your app's address or to its `/install`. A link that fails the check is a `401` page. Without `store_id`, `timestamp` and `hmac`, both work as before.

### Storefront blocks

Blocks are made like a theme's home sections: the merchant adds them to the store's pages, and sets each one's settings.

```
blocks/
└─ hello-banner/        # the block's key: hello_banner ("-" becomes "_")
   ├─ config.json       # "label", "icon" (https, optional), "section_schema": the settings
   └─ template.liquid   # reads the settings from section_data
assets/                 # optional, not in the starter
├─ app.js               # loaded on every page of the store
└─ app.css              # loaded on every page of the store
```

- A block's folder name is lowercase letters, digits, `-` and `_`, up to 50 characters, and needs both files.
- Up to 20 blocks. `template.liquid` up to 64 KB, `app.js` and `app.css` up to 512 KB each once minified, as UTF-8 text. Images go in as links.
- `easyorders app push` minifies `app.js` and `app.css` before the size check and sends the minified text (`--no-minify` sends them as written). A file can be up to 4 MB before minifying.
- The push also checks each block's `template.liquid` and settings, and stops on a problem, naming the file, with the template's line or the setting.
- A block's `label` is up to 100 characters on one line, its `section_schema` up to 32 KB, and `config.json` up to 64 KB. Everything together is up to 4 MB as sent.
- Links (symlinks) are refused in `blocks/` and `assets/`: copy the files into the project.
- Blocks and files need the `write_storefront` scope (the starter has it); files need the app's listing slug, set in the developer dashboard.
- `app.js` and `app.css` are public. To call an API, call your app's server (`urls.api_url`), which keeps the stores' tokens: see [Call your server from a block](#call-your-server-from-a-block).

To add files, set the app's listing slug in the developer dashboard first (the files are stored under it), then create `assets/app.js` or `assets/app.css`. The starter ships no `assets/`, so its first push needs no listing slug; this app ships `assets/app.css`, so it does.

While you work on them, `eo app dev` shows them on your dev store straight from your computer: it prints a preview link (the store's owner approves the preview once). Edit `blocks/` or `assets/` and reload the page; run `eo app push` when you're done. `eo app push` checks and sends them with the settings, and your dev store gets the draft at once. Other merchants get them once the version is reviewed and published.

#### Call your server from a block

`assets/app.js` runs on the store's pages, where anyone can read it, so it holds no secret. To call your server, it asks the page for a storefront token and sends it in `Authorization: Bearer <token>`:

```js
// assets/app.js
var APP_ID = "your-app-id"; // "app_id" in eo.app.json
var API_URL = "https://api.your-app.example.com"; // "urls.api_url" in eo.app.json

document.addEventListener("click", async function (event) {
  var banner = event.target instanceof Element ? event.target.closest(".hello-banner") : null;
  if (!banner) return;
  try {
    var token = await window.EasyOrders.storefrontToken(APP_ID);
    var res = await fetch(API_URL + "/storefront/hello", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
    });
    console.log(await res.json()); // { "ok": true, "store_id": "..." }
  } catch (err) {
    // No token (the app is not live on this store) or the server is unreachable.
  }
});
```

- Call `storefrontToken` before each call, and do not keep the token yourself: the page keeps it, and gets a new one before it ends.
- The token is a JWT signed with the client secret (HS256), valid for 5 minutes: `{ "iss": "easyorders:storefront", "token_use": "storefront", "aud": "<client id>:storefront", "store_id": "...", "iat": ..., "exp": ..., "jti": "..." }`. `src/storefront-token.ts` checks it. It is never a session token: neither passes the other's check, and it cannot be exchanged for the store's tokens.
- It proves one thing only: the store `store_id` exists and has the app installed and live now. It carries nothing about the visitor, and anyone can get one for such a store. So treat everything else in the call as untrusted, never show or change a store's private data because of it alone, and limit how often each store and each address may call.
- Put `requireStorefrontToken(config)` (`src/storefront-api.ts`) before each of your storefront routes, and read the store with `storefrontStore(res)`. A store installed from the App Store has no tokens on your server until its owner opens the app once, and its pages still call: a route that needs the Admin API reads the store's tokens with `installs.get(storefrontStore(res))`, and answers without them when there are none. Add them in `storefrontRoutes`, under `/storefront`: those answer any store's domain (CORS for any origin, no cookies).
- Set `urls.api_url` in `eo.app.json` to your server's address and run `eo app push`. While you preview with `eo app dev`, use the tunnel's address it prints in `API_URL`.

### The embedded page

The merchant opens the app in the merchant dashboard, which shows the app's embedded settings URL in a frame, with a session token in `?session_token=`. The page is `/settings` (`dev.embedded_path` in `eo.app.json`). Here it is the landing builder, made of the UI kit's components (`@easyorders/ui`, from jsDelivr).

The session token is a JWT the dashboard signs with the client secret (HS256), valid for 60 seconds: `{ "iss": "easyorders", "token_use": "embedded", "aud": "<client id>", "store_id": "...", "iat": ..., "exp": ..., "jti": "..." }`. Trust `store_id` only once the token passes `src/session-token.ts`. Then the store must be one the app is installed on: a store it has no tokens for yet gets them from the token first (see [Managed install](#managed-install-an-app-with-an-embedded-page)).

- `GET /settings?session_token=...` checks the token and serves the page. A missing, invalid or expired token gets a `401` page; a store the app is not installed on (the exchange refused), a `403`. So opening `http://localhost:3000/settings` yourself shows the `401` page: open it from your dev store's dashboard.
- The page's script (`public/builder.js`) calls the app's own `/api/products` routes, sending `Authorization: Bearer <token>`, and the server checks the token on every call (`requireSessionToken(config, installer)` in `src/session.ts`, with the store from `callerStore(res)`). The server then calls the Admin API with the store's tokens.
- No cookie: a browser may block them in the dashboard's frame. Send the token in a header.
- The script asks for the token each time with `await eoUi.sessionToken()`: in the dashboard's frame, a new one from the dashboard. Outside it, it is the page address's token, which ends after 60 seconds. The same token may be sent more than once, so do not refuse a `jti` you have seen.
- With the app bridge, `eo://products` links open that page of the dashboard, and `eoUi.toast(...)` shows the dashboard's toast. Without it, the page shows the message in its status line.

The page's headers:

- `Content-Security-Policy` with `frame-ancestors https://app.easy-orders.net https://app.easyorders.ai https://app.easyorders.dev`: only the merchant dashboards (production's two and testing's) may show it in a frame. While `NODE_ENV` is not `production`, the dashboard run on your computer, `https://seller.easyorders.localhost`, may too.
- The same policy lets the page run its own scripts and the UI kit's one file, read the kit's fonts and icons from jsDelivr, and load its own stylesheet (`style-src 'self'`). It shows no images: the preview draws the sections as cards, without them. No inline script: put yours in `public/`, served at `/static`.
- `Referrer-Policy: no-referrer` and `Cache-Control: no-store`: the address carries the token.

`@1` in the kit's URL is always the newest 1.x. To run one exact version, pin it with its `integrity` hash (the kit's README says how): change `UI_KIT_URL` in `src/settings-page.ts`, which the page and the policy both use, and add the hash to the page's `<script>` with `crossorigin="anonymous"`.

`eo app dev` gives the dev install the tunnel plus `dev.embedded_path` as its embedded settings URL. For merchants, set `urls.embedded_settings_url` in `eo.app.json` to your app's address plus that path, and run `eo app push`. Change the path in `dev.embedded_path` and the URL together.

### Webhooks

EasyOrders sends each store's events to the app's webhook URL, `webhooks.url` in `eo.app.json`, for the topics in `webhooks.topics`. This app subscribes to `app/uninstalled`, so it forgets a store's tokens when the merchant uninstalls it.

- `webhooks.url` is a public `https` address on a host name, ending in `/webhooks` (`dev.webhook_path`), never `localhost` or an IP address.
- Each topic needs its scope in `scopes` (`orders/*` needs `read_orders`), or the push refuses it; `app/uninstalled` needs none.
- Keep them in the file: after the first push, the dashboard shows them read-only, and each push replaces them with the file's.

Merchants' events go to the published version's `webhooks.url`, with its topics. While you develop, `eo app dev` gives your dev install its own webhook URL, the tunnel's address plus `dev.webhook_path`, so your dev store's events reach your computer. Never put the tunnel's address in `webhooks.url`: it changes on each run.

### The starter's files

| File | What it does |
|---|---|
| `eo.app.json` | The app's id, type, scopes, URLs and webhooks, which `eo app push` sends as a new draft version, and what `eo app dev` uses (`dev_store`, and `dev`: the port, the paths the app answers on and the command that starts it). |
| `.env` | The app's credentials and addresses (see `.env.example`). |
| `blocks/` | The storefront blocks, one folder each, which `eo app push` sends. |
| `src/main.ts` | Reads the settings and starts the server. |
| `src/config.ts` | Checks the settings from `.env` and `eo.app.json`. |
| `src/server.ts` | The routes: `/` (`app_url`), `/install`, the callback, the webhooks, the embedded page, `/static` and `/storefront`. Your install-time setup goes in `setUpStore`, and your work on each event in `handleEvent`. |
| `src/session-token.ts` | The session token check. |
| `src/storefront-token.ts` | The storefront token check. |
| `src/jwt.ts` | What both token checks share. |
| `src/storefront-api.ts` | The routes the blocks' script calls (`/storefront`): CORS, `requireStorefrontToken`, and the example `/storefront/hello`. |
| `src/session.ts` | `requireSessionToken`: a valid token of an installed store before a route. |
| `src/managed-install.ts` | The managed install: a session token exchanged for the store's tokens, once per store at a time. |
| `src/launch.ts` | The check of the signed link the App Store sends to `app_url`. |
| `src/oauth.ts` | The consent page's address, PKCE, and the token endpoint: the code, refresh and session token exchanges. |
| `src/admin-api.ts` | Admin API calls, with the access token refreshed once per store at a time. |
| `src/webhooks.ts` | The signature check, and dropping an event seen twice. |
| `src/installs.ts` | Where each store's tokens are kept. |
| `src/html.ts` | The plain pages, and text made safe for HTML. |
| `src/json-records.ts` | The JSON file the starter keeps tokens and settings in. |

### Before production

- Keep the tokens in your database, encrypted, not in `.data/installs.json`.
- If the app runs on more than one server, keep the seen event ids (`SeenEvents`) in a shared store such as Redis, and refresh tokens and exchange session tokens under a lock shared by the servers.
- A refresh token works once: save the new tokens as soon as they arrive. If the answer to a refresh is lost, the next refresh reuses the spent token, the install is revoked, and the merchant has to install the app again.
- Serve the app over `https`, and set `APP_URL` to its address. Behind a proxy, pass the Host header through (nginx: `proxy_set_header Host $host;`): `/install` checks that it was opened at `APP_URL`.
- After you rotate the client secret, put the new one in `.env` at once (`EASYORDERS_CLIENT_SECRET`), and the old one in `EASYORDERS_PREVIOUS_CLIENT_SECRET` for about 10 minutes, so what was signed just before the rotation still passes. If the secret leaked, do not keep the old one at all.
- Limit how often each store and each address may call your `/storefront` routes.
- Ship `public/` and `sections/` next to `dist/`: the builder's script and stylesheet are in `public/`, and the sections' templates in `sections/`.
- Run it with `NODE_ENV=production`: then only the production and testing dashboards may show the page in a frame.
- The page's address carries a session token for 60 seconds: keep query strings out of your proxy's access logs.
