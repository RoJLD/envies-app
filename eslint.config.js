import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The globals each runtime gives (named here rather than through another dependency).
const node = Object.fromEntries(["process", "Buffer", "console", "URL"].map((g) => [g, "readonly"]));
const browser = Object.fromEntries(
  ["window", "document", "navigator", "location", "localStorage", "sessionStorage", "fetch", "Response", "Request", "URL", "crypto",
    "AbortController", "atob", "btoa", "setTimeout", "clearTimeout", "console", "Intl", "TextEncoder",
    "Node", "confirm", "prompt", "addEventListener", "structuredClone", "indexedDB"].map((g) => [g, "readonly"]),
);
const serviceWorker = { ...browser, self: "readonly", caches: "readonly", clients: "readonly" };

export default tseslint.config(
  // The kit's pieces (devkit/, bus/, vendor/) are linted in the hub, not here.
  { ignores: ["node_modules/", "dist/", "coverage/", "reports/", "plugins/", ".claude-plugin/", "devkit/", "bus/", "vendor/", "data/", "docs/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // the page's plain JS is out of tsc's checkJs (@ts-nocheck): eslint and its tests check it
  { files: ["web/**/*.js"], languageOptions: { globals: browser }, rules: { "@typescript-eslint/ban-ts-comment": ["error", { "ts-nocheck": false }] } },
  { files: ["web/sw.js"], languageOptions: { globals: serviceWorker } },
  { files: ["tools/**/*.mjs", "*.config.*"], languageOptions: { globals: node } },
);
