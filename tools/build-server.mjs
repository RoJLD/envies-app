// Envies's server bundle: esbuild bundles the Node entry (src/node/server.ts, its routes and the kit's server code)
// into dist/server.js, so the hub's launch starts plain JavaScript (node dist/server.js) with no TypeScript loader to
// boot (hub-apps ADR-029). `pnpm build` runs it, install.ps1 too, and the hub's launch again when a source is newer
// than the bundle (the manifest's launcher.build). `pnpm start` keeps running the sources through tsx.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
await build({
  absWorkingDir: ROOT,
  entryPoints: ["src/node/server.ts"],
  outfile: "dist/server.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // A CommonJS dependency bundled into an ES module still finds require().
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "warning",
});
