// Envies' user API (SPEC §3), Hono, on any host (the Node server here, a Workers entry later). Who the caller is comes
// from `auth` (the local user on the PC; passkey sessions, src/node/server.ts). The hub's health check reads
// GET /api/health (the manifest's server.health, hub-apps ADR-022).
import { Hono, type Context } from "hono";
import type { ExternalSource } from "./bus/agenda.ts";
import { applyEvents, parseBatch } from "./core/events.ts";
import { InputError, parseEntryPatch, parseListPatch, parseNewEntry, parseNewList } from "./core/model.ts";
import { health } from "./health.ts";
import { Conflict, type Store } from "./store/store.ts";

/** Resolves the caller's user id, or null when nobody is signed in. */
export type Auth = (c: Context) => Promise<string | null>;

/** The reward pool's link with the hub's bus (src/bus/rewards.ts on Node); none elsewhere. */
export interface BusStatus {
  available: boolean;
  connected: boolean;
  why: string;
}

export interface AppDeps {
  store: Store;
  auth: Auth;
  bus?: () => BusStatus;
  /** The calendar's external events, as last received from the bus (src/bus/agenda.ts). */
  agenda?: () => ExternalSource[];
}

type Env = { Variables: { userId: string } };

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new InputError("body", "the body must be JSON");
  }
}

export function createApp({ store, auth, bus, agenda }: AppDeps): Hono<Env> {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof InputError) return c.json({ error: err.message, field: err.field }, 400);
    if (err instanceof Conflict) return c.json({ error: err.message }, 409);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/api/health", (c) => c.json(health()));

  app.use("/api/*", async (c, next) => {
    const userId = await auth(c);
    if (!userId) return c.json({ error: "sign in first" }, 401);
    c.set("userId", userId);
    return next();
  });

  // --- lists ---

  app.get("/api/lists", async (c) => c.json(await store.listLists(c.get("userId"))));

  app.post("/api/lists", async (c) => c.json(await store.createList(c.get("userId"), parseNewList(await jsonBody(c))), 201));

  app.patch("/api/lists/:id", async (c) => {
    const list = await store.updateList(c.get("userId"), c.req.param("id"), parseListPatch(await jsonBody(c)));
    return list ? c.json(list) : c.json({ error: "no such list" }, 404);
  });

  app.delete("/api/lists/:id", async (c) =>
    (await store.deleteList(c.get("userId"), c.req.param("id"))) ? c.body(null, 204) : c.json({ error: "no such list" }, 404),
  );

  // a shopping list's clearing: the checked entries leave, the recurring ones come back unchecked (SPEC §2)
  app.post("/api/lists/:id/clear", async (c) => {
    const done = await store.clearList(c.get("userId"), c.req.param("id"));
    return done ? c.json(done) : c.json({ error: "no such list" }, 404);
  });

  // --- entries ---

  app.get("/api/lists/:id/entries", async (c) => {
    const userId = c.get("userId");
    if (!(await store.getList(userId, c.req.param("id")))) return c.json({ error: "no such list" }, 404);
    return c.json(await store.listEntries(userId, c.req.param("id")));
  });

  app.post("/api/lists/:id/entries", async (c) => {
    const userId = c.get("userId");
    const list = await store.getList(userId, c.req.param("id"));
    if (!list) return c.json({ error: "no such list" }, 404);
    return c.json(await store.createEntry(userId, list.id, parseNewEntry(list.kind, await jsonBody(c))), 201);
  });

  app.get("/api/entries/:id", async (c) => {
    const entry = await store.getEntry(c.get("userId"), c.req.param("id"));
    return entry ? c.json(entry) : c.json({ error: "no such entry" }, 404);
  });

  app.patch("/api/entries/:id", async (c) => {
    const entry = await store.updateEntry(c.get("userId"), c.req.param("id"), parseEntryPatch(await jsonBody(c)));
    return entry ? c.json(entry) : c.json({ error: "no such entry" }, 404);
  });

  app.delete("/api/entries/:id", async (c) =>
    (await store.deleteEntry(c.get("userId"), c.req.param("id"))) ? c.body(null, 204) : c.json({ error: "no such entry" }, 404),
  );

  // --- the offline outbox's batch (the kit's /kit/outbox.js): each client id applied once ---

  app.post("/api/events", async (c) => c.json({ results: await applyEvents(store, c.get("userId"), parseBatch(await jsonBody(c))) }));

  // --- the reward pool, the rewards still locked (SPEC §4.1) and the last picks (SPEC §4) ---

  app.get("/api/rewards", async (c) => {
    const userId = c.get("userId");
    return c.json({
      pool: await store.rewardPool(userId),
      locked: await store.lockedRewards(userId),
      picks: await store.listPicks(userId),
      bus: bus?.() ?? { available: false, connected: false, why: "no bus on this host" },
    });
  });

  // --- the calendar's external events (SPEC §4.1): what other apps publish on the bus, the same for every user ---

  app.get("/api/agenda/externes", (c) =>
    c.json({ sources: agenda?.() ?? [], bus: bus?.() ?? { available: false, connected: false, why: "no bus on this host" } }),
  );

  app.all("/api/*", (c) => c.json({ error: "no such route" }, 404));

  return app;
}
