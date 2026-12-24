// The offline outbox's batch (POST /api/events): the kit's outbox (vendor/hub-web-kit/src/client/outbox.js) against
// the app's route, each client id applied once.
import { describe, expect, it } from "vitest";
import { createOutbox, memoryStore as outboxMemory } from "../vendor/hub-web-kit/src/client/outbox.js";
import { BOB, testApp } from "./helpers.ts";

describe("POST /api/events", () => {
  it("applies each kind of event in order, each id once", async () => {
    const { call, store } = await testApp();
    const events = [
      { id: "ev-1", type: "list.create", list: { id: "list-0001", kind: "courses", name: "Marché" } },
      { id: "ev-2", type: "entry.create", listId: "list-0001", entry: { id: "entry-0001", titre: "Lait", fields: { coche: true, recurrent: true } } },
      { id: "ev-3", type: "entry.create", listId: "list-0001", entry: { id: "entry-0002", titre: "Piles" } },
      { id: "ev-4", type: "entry.update", entryId: "entry-0002", patch: { fields: { coche: true } } },
      { id: "ev-5", type: "list.clear", listId: "list-0001" },
      { id: "ev-6", type: "list.update", listId: "list-0001", patch: { name: "Marché du samedi" } },
      { id: "ev-7", type: "entry.delete", entryId: "entry-0001" },
    ];
    const res = await call("POST", "/api/events", { events });
    expect(res.status).toBe(200);
    expect((await res.json()).results).toEqual(events.map((e) => ({ id: e.id, status: "applied" })));
    expect((await store.getList("user-alice", "list-0001"))?.name).toBe("Marché du samedi");
    expect(await store.listEntries("user-alice", "list-0001")).toEqual([]);

    const again = await (await call("POST", "/api/events", { events: [events[0], { id: "ev-8", type: "list.delete", listId: "list-0001" }] })).json();
    expect(again.results).toEqual([
      { id: "ev-1", status: "duplicate" },
      { id: "ev-8", status: "applied" },
    ]);
    expect(await store.getList("user-alice", "list-0001")).toBeNull();
  });

  it("refuses an event the model refuses, never to try it again", async () => {
    const { call } = await testApp();
    await call("POST", "/api/events", { events: [{ id: "ev-0", type: "list.create", list: { id: "list-0001", kind: "jeux", name: "Jeux" } }] });
    const { results } = await (
      await call("POST", "/api/events", {
        events: [
          { id: "ev-1", type: "list.create", list: { kind: "films", name: "x" } },
          { id: "ev-2", type: "entry.create", listId: "list-none", entry: { titre: "x" } },
          { id: "ev-3", type: "entry.update", entryId: "entry-none", patch: { titre: "x" } },
          { id: "ev-4", type: "list.update", listId: "list-none", patch: { name: "x" } },
          { id: "ev-5", type: "list.clear", listId: "list-none" },
          { id: "ev-6", type: "list.create", list: { id: "list-0001", kind: "jeux", name: "Encore" } },
          { id: "ev-7", type: "explode" },
          { id: "ev-8", type: "entry.delete" },
        ],
      })
    ).json();
    expect(results.map((r: { status: string }) => r.status)).toEqual(Array(8).fill("refused"));
    expect(results[0].error).toContain("kind must be one of");
    expect(results[1].error).toBe("no such list");
    expect(results[5].error).toBe("a list with this id exists");
    const replay = await (await call("POST", "/api/events", { events: [{ id: "ev-1", type: "list.create", list: { kind: "jeux", name: "ok now" } }] })).json();
    expect(replay.results).toEqual([{ id: "ev-1", status: "duplicate" }]);
  });

  it("keeps each user's events apart", async () => {
    const { call } = await testApp();
    const ev = { id: "ev-1", type: "list.create", list: { kind: "jeux", name: "Jeux" } };
    expect((await (await call("POST", "/api/events", { events: [ev] })).json()).results[0].status).toBe("applied");
    expect((await (await call("POST", "/api/events", { events: [ev] }, BOB)).json()).results[0].status).toBe("applied");
  });

  it("refuses a batch that is not one", async () => {
    const { call } = await testApp();
    expect((await call("POST", "/api/events", { events: "x" })).status).toBe(400);
    expect((await call("POST", "/api/events", { events: [{ type: "list.create" }] })).status).toBe(400);
    expect((await call("POST", "/api/events", { events: Array.from({ length: 501 }, (_, i) => ({ id: `e${i}` })) })).status).toBe(400);
  });

  it("releases an event whose apply failed on the server, so it is sent again", async () => {
    const { call, store } = await testApp();
    const create = store.createList.bind(store);
    store.createList = async () => {
      throw new Error("disk gone");
    };
    const quiet = console.error;
    console.error = () => {};
    const ev = { id: "ev-1", type: "list.create", list: { kind: "jeux", name: "Jeux" } };
    try {
      expect((await call("POST", "/api/events", { events: [ev] })).status).toBe(500);
    } finally {
      console.error = quiet;
    }
    store.createList = create;
    expect((await (await call("POST", "/api/events", { events: [ev] })).json()).results[0].status).toBe("applied");
  });

  it("is what the kit's outbox flushes to: an answer lost on the way is a duplicate", async () => {
    const { app } = await testApp();
    let lose = true;
    const send = async (events: unknown[]) => {
      const res = await app.request("/api/events", {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "user-alice" },
        body: JSON.stringify({ events }),
      });
      const body = await res.json();
      if (lose) {
        lose = false;
        throw new Error("the answer was lost");
      }
      return body;
    };
    const outbox = createOutbox({ send, store: outboxMemory() });
    await outbox.add({ type: "list.create", list: { kind: "jeux", name: "Jeux" } });
    await expect(outbox.flush()).rejects.toThrow("the answer was lost");
    expect(await outbox.pending()).toHaveLength(1);
    const done = await outbox.flush();
    expect(done.sent.map((r: { status: string }) => r.status)).toEqual(["duplicate"]);
    expect(await outbox.pending()).toHaveLength(0);
  });
});
