// The reward pool on the hub's bus (SPEC §4, LG-3) through the kit's client (bus/node.js) over a fake mqtt: the
// retained state hub/envies/etat/recompenses, and App Focus's hub/focus/recompense_choisie read once per eventId.
import { describe, expect, it } from "vitest";
import { busPassword, connectRewards, pickOf, POOL_STATE, PICK_TOPIC } from "../src/bus/rewards.ts";
import { parseNewEntry } from "../src/core/model.ts";
import { FakeBroker } from "./fake-mqtt.ts";
import { ALICE, BOB, memoryStore, NOW, testApp } from "./helpers.ts";

const POOL = `hub/envies/etat/${POOL_STATE}`;
// an invented value for the fake broker, no secret
const FAKE_PASS = ["fake", "broker", "value"].join("-");
const ENV = { HUB_BUS_URL: "mqtt://127.0.0.1:1883", HUB_BUS_PASSWORD: FAKE_PASS };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** App Focus's message (hub-apps docs/bus.md envelope). */
const pickMsg = (data: Record<string, unknown>, version = 1) => ({ type: "recompense_choisie", source: "focus", ts: NOW.toISOString(), version, data });

async function setup() {
  const store = await memoryStore();
  const jeux = await store.createList(ALICE, { kind: "jeux", name: "Jeux" });
  const partie = await store.createEntry(ALICE, jeux.id, parseNewEntry("jeux", { titre: "Une partie", recompense: true, duree: 30 }));
  const broker = new FakeBroker();
  const lines: string[] = [];
  const link = await connectRewards({ env: ENV, mqtt: broker.mqtt, store, userId: ALICE, log: (l) => lines.push(l), now: () => NOW, debounceMs: 5 });
  await tick(5); // the first publication, not awaited by connectRewards
  return { store, jeux, partie: partie!, broker, link, lines };
}

describe("the reward pool on the bus", () => {
  it("connects as envies and publishes the owner's pool, retained, at start", async () => {
    const { broker, link } = await setup();
    const client = [...broker.clients][0]!;
    expect(client.options).toMatchObject({ url: ENV.HUB_BUS_URL, username: "envies", password: FAKE_PASS });
    expect(broker.state(POOL)).toEqual({
      type: "etat/recompenses",
      source: "envies",
      ts: expect.any(String),
      version: 1,
      data: { entries: [{ entryId: expect.any(String), titre: "Une partie", liste: "Jeux", kind: "jeux", duree: 30 }], updatedAt: NOW.toISOString() },
    });
    expect(broker.log.at(-1)!.retain).toBe(true);
    expect(link.status()).toEqual({ available: true, connected: true, why: "" });
    await link.close();
    expect(link.status().connected).toBe(false);
  });

  it("publishes it again after a burst of the owner's changes, once", async () => {
    const { store, jeux, partie, broker, link } = await setup();
    const before = broker.log.length;
    await store.createEntry(ALICE, jeux.id, parseNewEntry("jeux", { titre: "Une autre", recompense: true }));
    await store.updateEntry(ALICE, partie.id, { statut: "fait" });
    await tick(30);
    expect(broker.log.length).toBe(before + 1);
    expect((broker.state(POOL)!.data.entries as { titre: string }[]).map((e) => e.titre)).toEqual(["Une autre"]);
    // another user's change is not the owner's pool
    const bobs = await store.createList(BOB, { kind: "jeux", name: "Jeux" });
    await store.createEntry(BOB, bobs.id, parseNewEntry("jeux", { titre: "De Bob", recompense: true }));
    await tick(30);
    expect(broker.log.length).toBe(before + 1);
    await link.close();
  });

  it("records a pick once per eventId, the entry left open", async () => {
    const { store, partie, broker, link, lines } = await setup();
    const msg = pickMsg({ entryId: partie.id, sessionId: "session-1", eventId: "event-1" });
    broker.send(PICK_TOPIC, msg);
    broker.send(PICK_TOPIC, msg);
    await tick(10);
    expect(await store.listPicks(ALICE)).toEqual([{ eventId: "event-1", entryId: partie.id, titre: "Une partie", sessionId: "session-1", pickedAt: NOW.toISOString() }]);
    expect((await store.getEntry(ALICE, partie.id))!.statut).toBe("ouvert");
    expect(lines).toEqual(expect.arrayContaining([`envies bus: pick event-1 of ${partie.id}: recorded`, `envies bus: pick event-1 of ${partie.id}: duplicate`]));
    await link.close();
  });

  it("sets aside a pick it cannot read, or of an entry that is gone", async () => {
    const { store, broker, link, lines } = await setup();
    broker.send(PICK_TOPIC, pickMsg({ entryId: "gone", eventId: "event-2" }));
    broker.send(PICK_TOPIC, pickMsg({ entryId: "x", eventId: "event-3" }, 2));
    broker.send(PICK_TOPIC, "{not json");
    await tick(10);
    expect(await store.listPicks(ALICE)).toEqual([]);
    expect(lines).toEqual(expect.arrayContaining(["envies bus: pick event-2 of gone: unknown", "envies bus: a recompense_choisie set aside (not version 1)"]));
    expect(lines.some((l) => l.startsWith("envies bus: a recompense_choisie set aside (") && !l.includes("version"))).toBe(true);
    await link.close();
  });

  it("says when the store failed a pick, and when the broker refused the pool", async () => {
    const { store, partie, broker, link, lines } = await setup();
    store.recordPick = async () => {
      throw new Error("disk gone");
    };
    broker.send(PICK_TOPIC, pickMsg({ entryId: partie.id, eventId: "event-4" }));
    await tick(10);
    expect(lines).toContain("envies bus: pick event-4 not stored: disk gone");
    broker.down = true;
    expect(await link.publish()).toBe(false);
    await link.close();
  });

  it("starts without waiting for a broker that does not answer", async () => {
    const store = await memoryStore();
    const silent = new FakeBroker();
    // a client that never confirms a publication (mqtt.js queueing while offline)
    const mqtt = { connect: (url: unknown, o: unknown) => Object.assign(silent.mqtt.connect(url, o), { connected: false, publish: () => undefined }) };
    const link = await connectRewards({ env: ENV, mqtt, store, userId: ALICE });
    expect(link.status()).toEqual({ available: true, connected: false, why: "" });
    await link.close();
  });

  it("is off without HUB_BUS_URL, or without the owner's account, and says why", async () => {
    const store = await memoryStore();
    // the kit's client falls back on the process's HUB_BUS_URL: none here, whatever this machine sets
    const kept = process.env.HUB_BUS_URL;
    delete process.env.HUB_BUS_URL;
    let off;
    try {
      off = await connectRewards({ env: {}, store, userId: ALICE });
    } finally {
      if (kept !== undefined) process.env.HUB_BUS_URL = kept;
    }
    expect(off.status()).toEqual({ available: false, connected: false, why: "HUB_BUS_URL is not set" });
    expect(await off.publish()).toBe(false);
    await off.close();
    const nobody = await connectRewards({ env: ENV, store, userId: null });
    expect(nobody.status()).toMatchObject({ available: false, why: expect.stringContaining("ENVIES_BUS_ACCOUNT") });
    expect(await nobody.publish()).toBe(false);
    await nobody.close();
  });

  it("answers its state on GET /api/rewards with the picks", async () => {
    const { store, partie, broker, link } = await setup();
    broker.send(PICK_TOPIC, pickMsg({ entryId: partie.id, sessionId: "session-9", eventId: "event-9" }));
    await tick(10);
    const { app } = await testApp(link.status);
    const r = await (await app.request("/api/rewards", { headers: { "x-test-user": ALICE } })).json();
    expect(r.bus).toEqual({ available: true, connected: true, why: "" });
    expect(await store.listPicks(ALICE)).toHaveLength(1);
    await link.close();
  });
});

describe("App Focus's pick (version 1)", () => {
  it("takes entryId and eventId, sessionId optional", () => {
    expect(pickOf({ version: 1, data: { entryId: "e", sessionId: "s", eventId: "v" } })).toEqual({ entryId: "e", sessionId: "s", eventId: "v" });
    expect(pickOf({ version: 1, data: { entryId: "e", eventId: "v" } })).toEqual({ entryId: "e", sessionId: null, eventId: "v" });
    expect(pickOf(null)).toBe("not version 1");
    expect(pickOf({ version: 1, data: { eventId: "v" } })).toBe("data.entryId missing");
    expect(pickOf({ version: 1, data: { entryId: "e" } })).toBe("data.eventId missing");
    expect(pickOf({ version: 1, data: { entryId: "e", eventId: "v", sessionId: 3 } })).toBe("data.sessionId not a string");
    expect(pickOf({ version: 1 })).toBe("data.entryId missing");
  });
});

describe("the store's picks", () => {
  it("records once, refuses another user's entry", async () => {
    const store = await memoryStore();
    const l = await store.createList(ALICE, { kind: "jeux", name: "Jeux" });
    const e = await store.createEntry(ALICE, l.id, parseNewEntry("jeux", { titre: "x" }));
    expect(await store.recordPick(ALICE, { eventId: "a", entryId: e!.id, sessionId: null })).toBe("recorded");
    expect(await store.recordPick(ALICE, { eventId: "a", entryId: e!.id, sessionId: null })).toBe("duplicate");
    expect(await store.recordPick(BOB, { eventId: "b", entryId: e!.id, sessionId: null })).toBe("unknown");
    expect((await store.listPicks(ALICE))[0]!.pickedAt).toBe(NOW.toISOString());
  });
});

describe("Envies' broker password", () => {
  // invented values for the fake broker, no secret
  const OWN = ["own", "fake", "value"].join("-");
  const SHARED = ["shared", "fake", "value"].join("-");

  it("is the app's own HUB_BUS_PASSWORD_ENVIES first, else HUB_BUS_PASSWORD, else none", () => {
    expect(busPassword({ HUB_BUS_PASSWORD_ENVIES: OWN, HUB_BUS_PASSWORD: SHARED })).toBe(OWN);
    expect(busPassword({ HUB_BUS_PASSWORD: SHARED })).toBe(SHARED);
    expect(busPassword({ HUB_BUS_PASSWORD_ENVIES: "", HUB_BUS_PASSWORD: SHARED })).toBe(SHARED);
    expect(busPassword({})).toBeUndefined();
  });

  it("connects with the app's own password when it is set", async () => {
    const store = await memoryStore();
    const broker = new FakeBroker();
    const env = { HUB_BUS_URL: "mqtt://127.0.0.1:1883", HUB_BUS_PASSWORD_ENVIES: OWN, HUB_BUS_PASSWORD: SHARED };
    const link = await connectRewards({ env, mqtt: broker.mqtt, store, userId: ALICE, now: () => NOW, debounceMs: 5 });
    expect([...broker.clients][0]!.options).toMatchObject({ username: "envies", password: OWN });
    await link.close();
  });
});
