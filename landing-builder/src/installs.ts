import path from "node:path";
import { JsonRecords } from "./json-records.js";

// The stores the app is installed on, and their tokens.
//
// This starter keeps them in a JSON file, readable by your user only. In
// production, keep them in your database, with the tokens encrypted.

export interface Install {
  store_id: string;
  access_token: string;
  refresh_token: string;
  // When the access token stops working, in milliseconds since 1970.
  access_token_expires_at: number;
  scope: string;
  installed_at: string;
}

export class InstallStore {
  private readonly records: JsonRecords<Install>;

  constructor(file = path.join(".data", "installs.json")) {
    this.records = new JsonRecords(file);
  }

  get(storeId: string): Install | undefined {
    return this.records.get(storeId);
  }

  save(install: Install): void {
    this.records.set(install.store_id, install);
  }

  remove(storeId: string): boolean {
    return this.records.remove(storeId);
  }
}

export function installFromTokens(
  tokens: { store_id: string; access_token: string; refresh_token: string; expires_in: number; scope: string },
  now = Date.now(),
  installedAt = new Date(now).toISOString()
): Install {
  return {
    store_id: tokens.store_id,
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    access_token_expires_at: now + tokens.expires_in * 1000,
    scope: tokens.scope,
    installed_at: installedAt,
  };
}
