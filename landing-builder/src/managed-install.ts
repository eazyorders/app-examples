import type { Config } from "./config.js";
import { installFromTokens, type Install, type InstallStore } from "./installs.js";
import { exchangeSessionToken, OAuthError, type Tokens } from "./oauth.js";

// The managed install: an app with an embedded settings page, installed
// from the App Store. The merchant approves it inside the dashboard: no
// consent page, no code, and no app/installed webhook. The dashboard then
// opens the settings page with a session token, and the app exchanges that
// token for the store's tokens. A store the app has no tokens for, with a
// valid session token, is one just installed this way: the first page or
// call that sees it gets its tokens. If the merchant closed the page before
// it loaded, that is the next time they open it.
//
// Every install, this one and the consent page's, saves its tokens through
// saveInstall, which runs the app's install-time setup.

export type ExchangeSessionToken = (config: Config, sessionToken: string) => Promise<Tokens>;

// The app's install-time setup, run once a store's tokens are saved.
export type SetUpStore = (install: Install) => Promise<void>;

export type InstallResult =
  // exchanged: this call exchanged its session token for the store's
  // tokens, so that token is spent. False when the tokens were kept, or
  // when it waited for another call's exchange: its own token is unused.
  | { ok: true; exchanged: boolean }
  // refused: EasyOrders refused the exchange, so the app is not installed
  // on the store (invalid_grant). Otherwise it could not be done now.
  | { ok: false; refused: boolean };

// The app keeps the store's tokens: no exchange.
const KEPT: InstallResult = Object.freeze({ ok: true, exchanged: false });

export interface ManagedInstallerOptions {
  config: Config;
  installs: InstallStore;
  setUpStore: SetUpStore;
  log: (message: string) => void;
  // The token endpoint's session token exchange; tests replace it.
  exchange?: ExchangeSessionToken;
}

export class ManagedInstaller {
  private readonly config: Config;
  private readonly installs: InstallStore;
  private readonly setUpStore: SetUpStore;
  private readonly log: (message: string) => void;
  private readonly exchange: ExchangeSessionToken;
  // One exchange at a time per store, until its setup is done: each
  // exchange ends the refresh tokens of the ones before it, so two at once
  // would leave the store with dead tokens.
  private readonly running = new Map<string, Promise<Install>>();

  constructor(options: ManagedInstallerOptions) {
    this.config = options.config;
    this.installs = options.installs;
    this.setUpStore = options.setUpStore;
    this.log = options.log;
    this.exchange = options.exchange ?? exchangeSessionToken;
  }

  // Saves a store's new tokens, then runs the app's setup. A failed setup is
  // logged and the install stays.
  async saveInstall(tokens: Tokens): Promise<Install> {
    const install = installFromTokens(tokens);
    this.installs.save(install);
    try {
      await this.setUpStore(install);
    } catch (err) {
      this.log(`Setting up store ${install.store_id} failed: ${(err as Error).message}`);
    }
    return install;
  }

  // sessionToken must already have passed verifySessionToken, and storeId
  // is its store. If the app has no tokens for the store, exchange the
  // session token for them. A call while an exchange of the store runs
  // waits for it, setup included.
  ensureInstalled(storeId: string, sessionToken: string): Promise<InstallResult> {
    if (!this.running.has(storeId) && this.installs.get(storeId)) return Promise.resolve(KEPT);
    return this.install(storeId, sessionToken);
  }

  // The kept tokens of storeId stopped working (the Admin API refused them,
  // or their refresh was refused): drop them and exchange sessionToken, as
  // in ensureInstalled, for new ones. stale is the install whose tokens
  // failed: if another call saved newer tokens since, keep those.
  reinstall(storeId: string, sessionToken: string, stale: Install | undefined): Promise<InstallResult> {
    if (!this.running.has(storeId)) {
      const kept = this.installs.get(storeId);
      if (kept && kept.refresh_token !== stale?.refresh_token) return Promise.resolve(KEPT);
      if (kept) this.installs.remove(storeId);
    }
    return this.install(storeId, sessionToken);
  }

  private async install(storeId: string, sessionToken: string): Promise<InstallResult> {
    // A run already going is joined: this call's session token stays unused.
    let run = this.running.get(storeId);
    const starts = !run;
    if (!run) {
      const started: Promise<Install> = this.exchangeFor(storeId, sessionToken).finally(() => {
        if (this.running.get(storeId) === started) this.running.delete(storeId);
      });
      run = started;
      this.running.set(storeId, run);
    }
    try {
      await run;
      return { ok: true, exchanged: starts };
    } catch (err) {
      this.log(`Exchanging a session token of store ${storeId} failed: ${(err as Error).message}`);
      return { ok: false, refused: err instanceof OAuthError && err.code === "invalid_grant" };
    }
  }

  private async exchangeFor(storeId: string, sessionToken: string): Promise<Install> {
    const tokens = await this.exchange(this.config, sessionToken);
    if (tokens.store_id !== storeId) {
      const mismatch = `the exchange returned tokens for store ${tokens.store_id}, not ${storeId}`;
      throw new OAuthError("server_error", mismatch, 502);
    }
    this.log(`Installed on store ${storeId} from the App Store with: ${tokens.scope}`);
    return this.saveInstall(tokens);
  }
}
