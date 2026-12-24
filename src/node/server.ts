// Envies on this PC: the kit's Node server (@hub/web-kit, ADR-017) on 127.0.0.1, its routes over a local SQLite store,
// then web/, the devkit and the kit's page modules under /kit (the offline outbox, hub-apps ADR-028). The hub starts
// its bundle (`pnpm build` writes dist/server.js; `hub.ps1 launch envies`, its manifest's launcher) with --port;
// `pnpm start` runs these sources alone, through tsx.
//
//   ENVIES_DB      the SQLite file (default data/envies.db in the app's folder; data/ is out of git)
//   ENVIES_PORT    the port when --port is not given (default 8820)
//   ENVIES_AUTH    local (default): one local user, no sign-in, the PC's own app;
//                  passkey: accounts by passkey (WebAuthn needs a domain: open http://localhost:<port>/)
//   ENVIES_ORIGIN  the page's origin in passkey mode (default http://localhost:<port>; behind an HTTPS proxy, its own)
//
// The hub's bus (SPEC §4, the reward pool for App Focus): off without HUB_BUS_URL.
//   HUB_BUS_URL, HUB_BUS_PASSWORD_ENVIES, else HUB_BUS_PASSWORD (the owner's, set by him; HUB_BUS_USER defaults to envies)
//   ENVIES_BUS_ACCOUNT  in passkey mode, the account whose pool is offered (the local user in local mode)
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { devRoutes } from "@hub/web-kit/dev/node";
import { hostOf } from "@hub/web-kit/server";
import { buildServer, portFrom, startServer } from "@hub/web-kit/server/node";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";
import { Hono } from "hono";
import { ExternalAgenda } from "../bus/agenda.ts";
import { connectRewards } from "../bus/rewards.ts";
import { authFrom, createEnvies } from "../envies.ts";
import { Store } from "../store/store.ts";

// The app's folder: the nearest one up with a package.json, from src/node/ (the sources) or dist/ (the bundle).
function appRoot(from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dirname(dir) === dir) return from;
  }
}

const REPO = appRoot(dirname(fileURLToPath(import.meta.url)));
const port = portFrom(process.argv.slice(2), process.env, { envVar: "ENVIES_PORT", fallback: 8820, name: "envies" });
const auth = authFrom(process.env, port);
const dbPath = resolve(REPO, process.env.ENVIES_DB ?? join("data", "envies.db"));
mkdirSync(dirname(dbPath), { recursive: true });
const sqlite = openSqlite(dbPath);
const applied = migrate(sqlite, join(REPO, "migrations"));
const db = sqliteDb(sqlite);
const store = new Store(db);
if (auth.mode === "local") await store.ensureUser(auth.userId, auth.displayName ?? "Local");

// The devkit's Backlog panel (hub-apps ADR-032) first: GET /api/hub/dev, the brain's reads for this app's project, on
// 127.0.0.1 only, never a write (its project is the manifest's dev.project); then the app's API.
const routes = new Hono();
routes.route("/", devRoutes({ project: "envies", root: REPO }));
// The reward pool on the hub's bus (SPEC §4): the local user's, or ENVIES_BUS_ACCOUNT's in passkey mode; off
// without HUB_BUS_URL. The calendar's external events (SPEC §4.1) come on the same connection.
const agenda = new ExternalAgenda();
const rewards = await connectRewards({
  agenda,
  env: process.env,
  log: console.log,
  store,
  userId: auth.mode === "local" ? auth.userId : (process.env.ENVIES_BUS_ACCOUNT ?? null),
  kitBus: pathToFileURL(join(REPO, "bus", "node.js")).href,
});
routes.route("/", createEnvies({ db, auth, store, bus: rewards.status, agenda: () => agenda.list() }));
const server = buildServer({
  routes,
  port,
  webRoot: join(REPO, "web"),
  mounts: [
    { prefix: "/devkit", dir: join(REPO, "devkit") },
    { prefix: "/kit", dir: join(REPO, "vendor", "hub-web-kit", "src", "client") },
  ],
  allowedHosts: auth.mode === "passkey" ? [hostOf(auth.origin)] : [],
});
startServer({ fetch: server.fetch, port }, () => {
  console.log(`envies: ${dbPath} (${applied.length ? `migrated ${applied.join(", ")}` : "schema current"})`);
  console.log(auth.mode === "local" ? `envies: http://127.0.0.1:${port}/  (one local user)` : `envies: ${auth.origin}/  (passkey accounts)`);
  const b = rewards.status();
  console.log(`envies: the reward pool on the bus ${b.available ? `on (${process.env.HUB_BUS_URL})` : `off (${b.why})`}`);
});
