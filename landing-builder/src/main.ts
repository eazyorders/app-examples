import fs from "node:fs";
import { loadConfig, readAppFile, type Config } from "./config.js";
import { InstallStore } from "./installs.js";
import { createServer } from "./server.js";
import { SettingsStore } from "./settings.js";

if (fs.existsSync(".env")) process.loadEnvFile(".env");

let config: Config;
try {
  config = loadConfig(process.env, readAppFile());
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const app = createServer({ config, installs: new InstallStore(), settings: new SettingsStore() });

app.listen(config.port, () => {
  console.log(`Your app is running on ${config.appUrl}`);
  console.log(`Install it on a store: ${config.appUrl}/install`);
  console.log(`Its redirect URL must be: ${config.appUrl}${config.callbackPath}`);
});
