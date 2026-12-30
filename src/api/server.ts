import { readConfig } from "./config.js";
import { startApi } from "./start.js";

const config = readConfig(process.env);
const app = await startApi(config);
if (config.allowedHosts.size === 0) {
  app.log.warn("ALLOWED_HOSTS is empty, so every page will be refused.");
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}
