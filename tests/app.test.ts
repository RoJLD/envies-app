import { describe, expect, it } from "vitest";
import { BOB, testApp } from "./helpers.ts";

describe("the API (SPEC §3)", () => {
  it("answers the hub's health check on /api/health, signed out too", async () => {
    const { call } = await testApp();
    const res = await call("GET", "/api/health", undefined, null);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, app: "envies" });
  });

  it("asks a signed-out caller to sign in, and answers 404 on an unknown route", async () => {
    const { call } = await testApp();
    expect((await call("GET", "/api/lists", undefined, null)).status).toBe(401);
    expect((await call("GET", "/api/nothing")).status).toBe(404);
  });

  it("creates, lists, renames, reorders and deletes lists", async () => {
    const { call } = await testApp();
    const created = await call("POST", "/api/lists", { kind: "courses", name: "Marché" });
    expect(created.status).toBe(201);
    const list = await created.json();
    await call("POST", "/api/lists", { kind: "jeux", name: "Jeux" });
    expect((await (await call("PATCH", `/api/lists/${list.id}`, { name: "Marché du samedi", position: 1 })).json()).name).toBe("Marché du samedi");
    expect((await (await call("GET", "/api/lists")).json()).map((l: { name: string }) => l.name)).toEqual(["Jeux", "Marché du samedi"]);
    expect((await call("PATCH", `/api/lists/${list.id}`, { name: "x" }, BOB)).status).toBe(404);
    expect((await call("DELETE", `/api/lists/${list.id}`, undefined, BOB)).status).toBe(404);
    expect((await call("DELETE", `/api/lists/${list.id}`)).status).toBe(204);
    expect(await (await call("GET", "/api/lists")).json()).toHaveLength(1);
  });

  it("refuses a bad body with the field at fault", async () => {
    const { call } = await testApp();
    const res = await call("POST", "/api/lists", { kind: "films", name: "x" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining("kind must be one of"), field: "kind" });
    expect((await call("POST", "/api/lists", "{not json")).status).toBe(400);
  });

  it("answers 409 for a client id already taken", async () => {
    const { call } = await testApp();
    expect((await call("POST", "/api/lists", { id: "client-list-1", kind: "jeux", name: "A" })).status).toBe(201);
    expect((await call("POST", "/api/lists", { id: "client-list-1", kind: "jeux", name: "B" })).status).toBe(409);
  });

  it("adds, reads, patches and deletes a list's entries", async () => {
    const { call } = await testApp();
    const list = await (await call("POST", "/api/lists", { kind: "achats", name: "Envies d'achat" })).json();
    const res = await call("POST", `/api/lists/${list.id}/entries`, { titre: "Une lampe", fields: { prix: 39.5, pourQuand: "printemps" }, recompense: true });
    expect(res.status).toBe(201);
    const e = await res.json();
    expect(e).toMatchObject({ kind: "achats", titre: "Une lampe", recompense: true, fields: { prix: 39.5, pourQuand: "printemps" } });
    expect((await call("GET", `/api/entries/${e.id}`)).status).toBe(200);
    const patched = await (await call("PATCH", `/api/entries/${e.id}`, { statut: "fait", fields: { prix: 35 } })).json();
    expect(patched).toMatchObject({ statut: "fait", fields: { prix: 35, pourQuand: "printemps" } });
    expect(await (await call("GET", `/api/lists/${list.id}/entries`)).json()).toHaveLength(1);
    expect((await call("GET", `/api/lists/${list.id}/entries`, undefined, BOB)).status).toBe(404);
    expect((await call("POST", `/api/lists/${list.id}/entries`, { titre: "x" }, BOB)).status).toBe(404);
    expect((await call("PATCH", `/api/entries/${e.id}`, { statut: "fait" }, BOB)).status).toBe(404);
    expect((await call("GET", `/api/entries/${e.id}`, undefined, BOB)).status).toBe(404);
    expect((await call("PATCH", `/api/entries/${e.id}`, { fields: { prix: "cher" } })).status).toBe(400);
    expect((await call("DELETE", `/api/entries/${e.id}`, undefined, BOB)).status).toBe(404);
    expect((await call("DELETE", `/api/entries/${e.id}`)).status).toBe(204);
  });

  it("clears a shopping list", async () => {
    const { call } = await testApp();
    const list = await (await call("POST", "/api/lists", { kind: "courses", name: "Marché" })).json();
    await call("POST", `/api/lists/${list.id}/entries`, { titre: "Lait", fields: { coche: true, recurrent: true } });
    await call("POST", `/api/lists/${list.id}/entries`, { titre: "Piles", fields: { coche: true } });
    expect(await (await call("POST", `/api/lists/${list.id}/clear`)).json()).toEqual({ removed: 1, unchecked: 1 });
    expect((await call("POST", `/api/lists/${list.id}/clear`, undefined, BOB)).status).toBe(404);
    const jeux = await (await call("POST", "/api/lists", { kind: "jeux", name: "Jeux" })).json();
    expect((await call("POST", `/api/lists/${jeux.id}/clear`)).status).toBe(400);
  });

  it("answers the reward pool, the last picks and the bus's state", async () => {
    const { call } = await testApp();
    const list = await (await call("POST", "/api/lists", { kind: "jeux", name: "Jeux" })).json();
    await call("POST", `/api/lists/${list.id}/entries`, { titre: "Une partie", recompense: true, duree: 30 });
    expect(await (await call("GET", "/api/rewards")).json()).toEqual({
      pool: [{ entryId: expect.any(String), titre: "Une partie", liste: "Jeux", kind: "jeux", duree: 30 }],
      locked: [],
      picks: [],
      bus: { available: false, connected: false, why: "no bus on this host" },
    });
    const withBus = await testApp(() => ({ available: true, connected: true, why: "" }));
    expect((await (await withBus.call("GET", "/api/rewards")).json()).bus).toEqual({ available: true, connected: true, why: "" });
  });

  it("answers 500 without details when the store fails", async () => {
    const { call, store } = await testApp();
    store.listLists = async () => {
      throw new Error("disk gone");
    };
    const quiet = console.error;
    console.error = () => {};
    try {
      const res = await call("GET", "/api/lists");
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "internal error" });
    } finally {
      console.error = quiet;
    }
  });
});
