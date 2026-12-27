import type { Config } from "./config.js";
import { installFromTokens, InstallStore, type Install } from "./installs.js";
import { OAuthError, refreshTokens, type Tokens } from "./oauth.js";

// Calls to the Admin API, each on one store with that store's access token.
// See https://developers-docs.easyorders.ai/api-reference

export class NotInstalledError extends Error {
  constructor(storeId: string) {
    super(`The app is not installed on store ${storeId}: send the merchant through the consent page again.`);
  }
}

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown
  ) {
    super(`The Admin API answered ${status}`);
  }
}

// The answer of GET /store.
export interface StoreResponse {
  store: { name: string };
}

// Refresh this long before the access token expires.
const REFRESH_EARLY_MS = 60_000;

export class AdminApi {
  // One refresh at a time per store: a refresh token works once, and using
  // a spent one again revokes the whole install.
  private readonly refreshing = new Map<string, Promise<string>>();

  constructor(
    private readonly config: Config,
    private readonly installs: InstallStore,
    private readonly refresh = refreshTokens
  ) {}

  get<T>(storeId: string, path: string): Promise<T> {
    return this.request<T>(storeId, "GET", path);
  }

  // path is an Admin API path such as "/orders". Encode any value you put in
  // it with encodeURIComponent: "/orders/" + encodeURIComponent(orderId).
  async request<T>(storeId: string, method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.accessToken(storeId);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const response = await fetch(this.config.apiUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const answer = (await response.json().catch(() => undefined)) as unknown;
    if (!response.ok) throw new AdminApiError(response.status, answer);
    return answer as T;
  }

  async accessToken(storeId: string, now = Date.now()): Promise<string> {
    const install = this.installs.get(storeId);
    if (!install) throw new NotInstalledError(storeId);
    if (install.access_token_expires_at - REFRESH_EARLY_MS > now) return install.access_token;

    let running = this.refreshing.get(storeId);
    if (!running) {
      const refresh: Promise<string> = this.refreshInstall(install).finally(() => {
        if (this.refreshing.get(storeId) === refresh) this.refreshing.delete(storeId);
      });
      running = refresh;
      this.refreshing.set(storeId, running);
    }
    return running;
  }

  private async refreshInstall(install: Install): Promise<string> {
    let tokens: Tokens;
    try {
      tokens = await this.refresh(this.config, install.refresh_token);
    } catch (err) {
      // The refresh token is spent, expired or revoked: the install is over,
      // unless the merchant installed the app again meanwhile. Then the new
      // install's token is the one to use.
      if (err instanceof OAuthError && err.code === "invalid_grant") {
        if (!this.isCurrent(install)) return this.tokenOfNewerInstall(install.store_id);
        this.installs.remove(install.store_id);
        throw new NotInstalledError(install.store_id);
      }
      throw err;
    }
    if (this.isCurrent(install)) {
      this.installs.save(
        installFromTokens({ ...tokens, store_id: install.store_id }, Date.now(), install.installed_at)
      );
    }
    return tokens.access_token;
  }

  private tokenOfNewerInstall(storeId: string): Promise<string> {
    this.refreshing.delete(storeId);
    return this.accessToken(storeId);
  }

  // The install is still the one saved for its store: no new install
  // replaced it while its refresh was on the way.
  private isCurrent(install: Install): boolean {
    return this.installs.get(install.store_id)?.refresh_token === install.refresh_token;
  }
}
