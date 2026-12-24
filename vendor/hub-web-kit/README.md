# @hub/web-kit

The hub kit's shared web code (ADR-017): the store and the server that Radar built and Plantes copied, written once
here and copied into each web app, since 0.2.0 the server side of the AI entry (ADR-027), and since 0.3.0 the page's
offline outbox (ADR-028), and since 0.4.0 the devkit's backlog route (ADR-032). Private; TypeScript sources, compiled by the app's own tools (tsx, vitest, tsc, wrangler),
and the page's modules in plain JavaScript (`src/client`).

**Do not edit a copy.** An app's `vendor/hub-web-kit/` is written by `hub.ps1 kit-update` from hub-apps `kit/web`,
read-only, with its stamp `hub-web-kit.stamp.json`. A change goes into hub-apps `kit/web` (tests, a version bump),
then `kit-update` takes it to the apps. `hub.ps1 status` shows a copy edited by hand.

## Taking it in an app

```powershell
# in hub-apps
.\hub.ps1 kit-update <app>          # the plan
.\hub.ps1 kit-update <app> -Apply   # writes vendor\hub-web-kit and its stamp, nothing else
```

Then in the app: `"@hub/web-kit": "file:vendor/hub-web-kit"` in `dependencies` (once), `pnpm install`, and commit
`vendor/hub-web-kit` with the code that uses it. `hono` (and `@hono/node-server` for the Node server) are peer
dependencies: the app's own.

## What it holds

| Import | What |
|---|---|
| `@hub/web-kit/store` | `SqlDb` (`all`, `first`, `run`, `batch`), `Statement`, `d1Db(d1)`: one store over D1 and SQLite; `batch` applies its writes all or none. No Node import (Workers) |
| `@hub/web-kit/store/sqlite` | `openSqlite(path)` (foreign keys, WAL), `migrate(db, dir)` (the app's `migrations/*.sql` in name order, each in a transaction, recorded in `_migrations`; the same files as `wrangler d1 migrations apply`), `sqliteDb(db)` |
| `@hub/web-kit/server` | the page's guards on any host: `DEFAULT_CSP`, `cspWith({ "img-src": ["blob:"] })`, `setSecurityHeaders`, `API_PREFIXES`, `originFrom(raw, name)` (an origin, nothing after it), `hostOf(origin)` |
| `@hub/web-kit/server/node` | `buildServer({ routes, port, webRoot, mounts, allowedHosts, csp, apiPrefixes, spaFallback })`, `startServer({ fetch, port })` (127.0.0.1 only), `portFrom(argv, env, { envVar, fallback, name })`, `hostAllowed` |
| `@hub/web-kit/server/worker` | `workerEntry({ originVar, binding, create, scheduled })`: the Cloudflare Workers module over D1 |
| `@hub/web-kit/ai` | the AI entry's server (ADR-027): `createAi({ runner, cap, guard, userOf })` (`fetch(request)` for `/api/ai/sample`, `sample`, `json`), `apiRunner({ apiKey, models })`, `memoryCap(n)`, `storeCap(db, n)`, `checkShape`, `parseJsonReply`, `AiError`. No Node import (Workers) |
| `@hub/web-kit/ai/node` | `cliRunner({ readOnlyTools, cwd, models })` (`claude -p`), `brainUsageGuard()` (`brain usage guard`), `execFile` |
| `@hub/web-kit/dev/node` | the devkit's backlog route (0.4.0, hub-apps ADR-032): `devRoutes({ project, items, root, docs, command, timeoutMs, cacheMs })` answers `GET /api/hub/dev`; `devRequestAllowed(request)`, `itemsOf`, `waitingOf`, `docsOf`, `DEV_PATH`. Node only (it spawns the brain) |
| `@hub/web-kit/testing` | `memoryDb(migrationsDir)`, `fakeD1(db)` (D1 played by node:sqlite) for the app's tests |
| `@hub/web-kit/client/outbox` | the page's offline outbox (0.3.0, hub-apps ADR-028), a browser module in plain JavaScript (types in JSDoc), served as it is: the web template mounts `src/client` at `/kit`. `createOutbox({ send, store, newId, now })` gives `add(event)`, `pending()`, `flush()`, `watch(target, onError)`; `indexedDbStore(name)`, `memoryStore()`, `jsonSender(url)`, `OutboxSendError` |

## The offline outbox (the page)

What the user does offline is queued in IndexedDB, each event with its own client id (`crypto.randomUUID()`) and
time, and replayed once the network is back:

```js
import { createOutbox, indexedDbStore, jsonSender } from "/kit/outbox.js";

const outbox = createOutbox({ send: jsonSender("/api/events"), store: indexedDbStore("garden-outbox") });
outbox.watch(); // flush when the browser is back online
await outbox.add({ type: "water", plantId: "p1" }); // queued at once, kept across a closed tab
await outbox.flush().catch(() => {}); // try now; offline, the queue waits
```

- `flush` sends the whole queue in one `POST { events }` and removes each event the server answered (`applied`,
  `duplicate` or `refused`: a refused event would be refused again); an event it did not answer stays for the next
  flush. A failed send (`OutboxSendError`, status 0 offline, else the server's) keeps the queue.
- One flush at a time: a call while one runs answers the same promise, so a reconnection and a click never send the
  queue twice.
- The server's part (the app's route): apply each id once, an id seen before is a `duplicate` (an answer lost on the
  way makes the outbox send it again), and answer `{ results: [{ id, status }] }`. Plantes' `POST /api/events` does
  this with its events table.
- The service worker never caches `/api/`: the outbox, not the cache, carries the writes.

The store's adapters: D1 (`d1Db`) and SQLite (`sqliteDb`), the defaults (KF-3: local, offline, no Docker). A third
slot is named, not built: `@hub/web-kit/store/postgres`, for the server profile on a server node, over its live
Supabase with one schema and one role per app (brain wi-brain-hub-kit-store-postgres). It keeps the same
`SqlDb` (its `?` rewritten as `$n`, `batch` in one transaction), so an app's store code does not change.

The Node server, as both apps had it, the stricter where they differed:

- it listens on 127.0.0.1 only, and answers only the Host `127.0.0.1:<port>` or `localhost:<port>` (DNS
  rebinding): another host only when the app names it in `allowedHosts`, e.g. `[hostOf(origin)]` behind an HTTPS
  proxy;
- every answer gets `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`, the 403 too; the page
  gets the CSP, the API (`/api/`, `/auth/`) none;
- `/sw.js` is served `Cache-Control: no-cache`, `/manifest.webmanifest` as `application/manifest+json`;
- the app's routes first, then its mounts (`/devkit`, `/core`), then `webRoot`; an unknown path is a 404 unless
  `spaFallback: true` answers `index.html`.

```ts
import { buildServer, portFrom, startServer } from "@hub/web-kit/server/node";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";

const port = portFrom(process.argv.slice(2), process.env, { envVar: "PLANTES_PORT", fallback: 8800, name: "plantes" });
const sqlite = openSqlite(dbPath);
migrate(sqlite, join(REPO, "migrations"));
const server = buildServer({
  routes: createPlantes({ db: sqliteDb(sqlite), auth }),
  port,
  webRoot: join(REPO, "web"),
  mounts: [{ prefix: "/core", dir: join(REPO, "src", "core") }, { prefix: "/devkit", dir: join(REPO, "devkit") }],
  allowedHosts: auth.mode === "passkey" ? [hostOf(auth.origin)] : [],
  csp: cspWith({ "img-src": ["blob:"] }),
});
startServer({ fetch: server.fetch, port }, () => console.log(`plantes: http://127.0.0.1:${port}/`));
```

```ts
// src/worker.ts
import { workerEntry } from "@hub/web-kit/server/worker";
export default workerEntry({
  originVar: "PLANTES_ORIGIN",
  create: ({ db, origin }) => createPlantes({ db, auth: { mode: "passkey", origin } }),
});
```

## The AI entry (`@hub/web-kit/ai`, ADR-027)

The server side of the page's `rt.use('sample')` (kit `devkit/runtime.js`): the Claude artifact runtime's `sample`
contract over `GET` (what it offers) and `POST /api/ai/sample` (one sample). Before the runner it checks the request
as the artifact does (turns starting and ending on a user turn, 256 KiB), the images against the runner's limits,
the user (`userOf`; null is `not_granted`), the per-user daily cap and the usage guard (`rate_limited`, `reason`
`daily_cap` or `usage_guard`); a json call's reply is parsed and checked against its `shape` (`invalid_json` with
the text).

```ts
import { apiRunner, createAi, storeCap } from "@hub/web-kit/ai";
import { brainUsageGuard, cliRunner } from "@hub/web-kit/ai/node";

// the runner by host: the API with the host's key when it has one, else the CLI on the owner's PC, else none
const key = process.env.ANTHROPIC_API_KEY;
const ai = createAi({
  runner: key ? apiRunner({ apiKey: key, models: settings.ai?.models }) : profile === "local" ? cliRunner() : null,
  cap: storeCap(db, 50),                     // 50 calls a user a day, in the app's store
  guard: key ? undefined : brainUsageGuard(), // the subscription: the brain's usage guard first
  userOf: (req) => sessionUser(req),         // the app's session; the owner alone locally: () => "owner"
});
app.all("/api/ai/sample", (c) => ai.fetch(c.req.raw));
// an app route of its own (Plantes' identify): the same checks, a shape the server holds
const plant = await ai.json(prompt, { shape: IDENTIFY, images: [{ mediaType: "image/jpeg", data }] }, user);
```

- **The key is the host's secret.** `apiRunner` takes it from the app, which reads `ANTHROPIC_API_KEY` from the
  host's secrets (the vault, `.dev.vars`, `wrangler secret`); the kit never stores, logs or asks for it, and a page
  never sees it. the owner adds it himself. Without it, leave the runner out: `GET` says `ok: false` and the page hides
  the feature.
- **The CLI runner** runs `claude -p --output-format json --strict-mcp-config` with every tool refused (or `Read`,
  `Glob`, `Grep` in `cwd` with `readOnlyTools`), the prompt on stdin, no shell, a timeout (2 min). Text only (no
  images). It spends the owner's subscription: for his own use on his PC, with `brainUsageGuard()`. An npm-installed CLI
  is run as `cliRunner({ command: "node", prefix: [<cli.js>] })`.
- The tiers map onto models: `quick`, `default`, `complex` onto the latest Haiku, Sonnet and Opus for the API, the
  CLI's aliases for the CLI; `models` overrides them (the app's setting). A page's named model is used only when the
  app lists it in `allowModels`.
- The cap counts a call when it is taken, before it runs. `storeCap` creates its table (`_ai_usage`) when missing.

## The devkit's backlog (`@hub/web-kit/dev/node`, ADR-032)

The devkit's Backlog panel, on the dev face of an app's page, reads `GET /api/hub/dev` on the app's own server. The
route runs the brain's own reads, with fixed arguments and no shell: `brain --project <project> items --json` (or
`brain items --json --prop <p>` / `--text <t>` when the app's items live in another store, the manifest's
`dev.items_prop` or `dev.items_prefix`) and `brain --project <project> decision pending --json`, and answers
`{ ok, project, at, items, waiting, docs, hub }`, or `{ ok: false, why, docs, hub }` with the reason (no brain on the
PATH, a project not in the registry yet, a deadline). The web template mounts it beside the app's routes:

```ts
import { devRoutes } from "@hub/web-kit/dev/node";
const routes = createApp();
routes.route("/", devRoutes({ project: "garden", root: REPO }));   // items: { prop: "module=A7" } for another store
```

- Read only: `GET` and nothing else; no value of the request reaches the brain but `?refresh=1`, which skips the
  answer kept for `cacheMs` (30 s). Callers at once share one read.
- On this PC only: a loopback Host (`127.0.0.1`, `localhost`, `[::1]` with a port), never a cross-site request
  (`Sec-Fetch-Site`, `Origin`), so an app published behind a proxy under its own host answers 403. The kit's server
  keeps its own Host check around it.
- The docs: `README.md`, `CHANGELOG.md` and `docs/` when they exist, or the list given (paths in the app's folder,
  missing ones marked; links in https only).

## Changing it (in hub-apps)

```powershell
cd kit\web
pnpm install
pnpm test          # vitest
pnpm coverage      # @vitest/coverage-v8, thresholds in vitest.config.ts
pnpm typecheck
```

A change raises `version` in `package.json` (a fix: patch; a new export: minor; a changed signature: major), gets a
CHANGELOG line in the hub, and reaches the apps by `hub.ps1 kit-update -All -Apply`.
