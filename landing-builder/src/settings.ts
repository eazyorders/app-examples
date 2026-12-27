import path from "node:path";
import { JsonRecords } from "./json-records.js";

// Each store's settings, which the merchant changes on the app's embedded
// settings page. Put your app's own settings here.

export interface StoreSettings {
  enabled: boolean;
  welcome_message: string;
}

export const DEFAULT_SETTINGS: StoreSettings = {
  enabled: false,
  welcome_message: "",
};

export const MAX_WELCOME_MESSAGE_LENGTH = 200;

export class SettingsStore {
  private readonly records: JsonRecords<StoreSettings>;

  constructor(file = path.join(".data", "settings.json")) {
    this.records = new JsonRecords(file);
  }

  // A store's settings, or the defaults when it has saved none.
  get(storeId: string): StoreSettings {
    return { ...DEFAULT_SETTINGS, ...this.records.get(storeId) };
  }

  save(storeId: string, settings: StoreSettings): void {
    this.records.set(storeId, settings);
  }

  remove(storeId: string): boolean {
    return this.records.remove(storeId);
  }
}

// The settings in a request's body, or what is wrong with them. Only the
// known fields are kept.
export function parseSettings(body: unknown): StoreSettings | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "Send the settings as a JSON object.";
  }
  const { enabled, welcome_message: message } = body as Record<string, unknown>;
  if (typeof enabled !== "boolean") return '"enabled" must be true or false.';
  if (typeof message !== "string") return '"welcome_message" must be text.';
  const welcome = message.trim();
  if (welcome.length > MAX_WELCOME_MESSAGE_LENGTH) {
    return `"welcome_message" must be at most ${MAX_WELCOME_MESSAGE_LENGTH} characters.`;
  }
  return { enabled, welcome_message: welcome };
}
