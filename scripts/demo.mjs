// Starts the synthetic storefront and an API that is allowed to load it.
import { PAGES, startDemoStore } from "./demo-store.mjs";

const store = await startDemoStore(4100);
process.env.ALLOWED_HOSTS = store.host;
await import(new URL("../dist/api/server.js", import.meta.url).href);
console.log(`\nDemo storefront pages:\n${PAGES.map((page) => `  ${store.origin}/${page}`).join("\n")}\n`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void store.close());
