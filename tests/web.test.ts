// The page's logic (web/logic.js), its API client (web/api.js) and its passkey helpers (web/passkey.js), under Node.
// The page's own events go through the server's model too: what the page makes, the server takes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError, createApi } from "../web/api.js";
import {
  applyLocal,
  applyProgress as pageProgress,
  clearListEvent,
  daysLeft,
  deleteEntryEvent,
  goalState as pageGoal,
  parseAmount,
  progressEvent,
  deleteListEvent,
  dropTarget,
  fieldsOf,
  groupLists,
  isDone,
  KIND_FIELDS,
  KIND_IDS,
  moveTarget,
  newEntryEvent,
  newListEvent,
  parseQuickAdd,
  present,
  summary,
  syncLabel,
  togglePatch,
  updateEntryEvent,
  updateListEvent,
  visibleEntries,
} from "../web/logic.js";
import { authenticationJSON, b64urlToBuf, bufToB64url, creationOptions, deviceLabel, registrationJSON, requestOptions } from "../web/passkey.js";
import { applyProgress, checkFields, goalState, KINDS } from "../src/core/model.ts";
import { testApp } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..");
let n = 0;
const newId = () => `client-${String(++n).padStart(4, "0")}`;
const T = "2026-12-08T10:00:00.000Z";

type State = { lists: { id: string; kind: string; name: string; position: number; open: number; total: number }[]; entries: Record<string, Record<string, unknown>[]> };
const empty = (): State => ({ lists: [], entries: {} });
/** The page's applyLocal, typed for the tests (web/logic.js is plain JS). */
const local = applyLocal as unknown as (s: State, e: object, now?: string) => State;

describe("the kinds as the page shows them", () => {
  it("knows the server's seven kinds and their fields' defaults", () => {
    expect(KIND_IDS).toEqual([...KINDS]);
    for (const k of KINDS) {
      expect(fieldsOf(k)).toEqual(checkFields(k, {}));
      for (const def of KIND_FIELDS[k]) expect(Object.keys(checkFields(k, {}))).toContain(def.key);
    }
    expect(fieldsOf("nothing")).toEqual({});
  });
});

describe("the quick add", () => {
  it("takes the title and the #tags", () => {
    expect(parseQuickAdd("jeux", "Un jeu #coop #Coop #solo")).toEqual({ titre: "Un jeu", tags: ["coop", "solo"], fields: {} });
    expect(parseQuickAdd("jeux", "  ")).toBeNull();
    expect(parseQuickAdd("jeux", "#seul")).toBeNull();
  });

  it("reads a shopping item's leading quantity", () => {
    expect(parseQuickAdd("courses", "2 kg farine")).toEqual({ titre: "farine", tags: [], fields: { quantite: "2 kg" } });
    expect(parseQuickAdd("courses", "6 oeufs #frais")).toEqual({ titre: "oeufs", tags: ["frais"], fields: { quantite: "6" } });
    expect(parseQuickAdd("courses", "lait")).toEqual({ titre: "lait", tags: [], fields: {} });
    expect(parseQuickAdd("jeux", "2 joueurs")).toEqual({ titre: "2 joueurs", tags: [], fields: {} });
  });
});

describe("the page's state, changed before the server has it", () => {
  it("creates a list and its entries, counts the open ones", () => {
    const ev = newListEvent("courses", " Marché ", newId);
    let s = local(empty(), ev, T);
    expect(s.lists).toEqual([{ id: ev.list.id, kind: "courses", name: "Marché", position: 0, createdAt: T, updatedAt: T, open: 0, total: 0 }]);
    s = local(s, ev, T);
    expect(s.lists).toHaveLength(1);
    const add = newEntryEvent(ev.list.id, { titre: "Lait", tags: ["frais"], fields: { quantite: "1 l" } }, newId);
    s = local(s, add, T);
    s = local(s, add, T);
    s = local(s, newEntryEvent(ev.list.id, { titre: "Pain", fields: {} }, newId), T);
    const [lait, pain] = s.entries[ev.list.id]!;
    expect(lait).toMatchObject({ titre: "Lait", kind: "courses", position: 0, statut: "ouvert", recompense: false, fields: { quantite: "1 l", coche: false } });
    expect(pain!.position).toBe(1);
    expect(s.lists[0]).toMatchObject({ open: 2, total: 2 });
    expect(local(s, newEntryEvent("list-gone", { titre: "x" }, newId), T)).toEqual(s);
  });

  it("checks, edits, moves and deletes entries, the old state untouched", () => {
    const l = newListEvent("courses", "Marché", newId);
    let s = local(empty(), l, T);
    for (const titre of ["A", "B", "C"]) s = local(s, newEntryEvent(l.list.id, { titre }, newId), T);
    const [a, b, c] = s.entries[l.list.id]! as { id: string; fields: { coche: boolean }; kind: string; statut: string }[];
    const before = s;
    s = local(s, updateEntryEvent(a!.id, togglePatch(a as never)), T);
    expect((s.entries[l.list.id]![0] as { fields: { coche: boolean } }).fields.coche).toBe(true);
    expect((before.entries[l.list.id]![0] as { fields: { coche: boolean } }).fields.coche).toBe(false);
    s = local(s, updateEntryEvent(c!.id, { position: 0, titre: "C2" }), T);
    expect(s.entries[l.list.id]!.slice().sort((x, y) => (x.position as number) - (y.position as number)).map((e) => e.titre)).toEqual(["C2", "A", "B"]);
    s = local(s, deleteEntryEvent(b!.id), T);
    expect(s.entries[l.list.id]).toHaveLength(2);
    expect(local(s, updateEntryEvent("gone", { titre: "x" }), T)).toEqual(s);
    expect(local(s, deleteEntryEvent("gone"), T)).toEqual(s);
  });

  it("clears a shopping list as the server does", () => {
    const l = newListEvent("courses", "Marché", newId);
    let s = local(empty(), l, T);
    s = local(s, newEntryEvent(l.list.id, { titre: "Lait", fields: { coche: true, recurrent: true } }, newId), T);
    s = local(s, newEntryEvent(l.list.id, { titre: "Piles", fields: { coche: true } }, newId), T);
    s = local(s, newEntryEvent(l.list.id, { titre: "Pain" }, newId), T);
    s = local(s, clearListEvent(l.list.id), T);
    expect(s.entries[l.list.id]!.map((e) => [e.titre, (e.fields as { coche: boolean }).coche])).toEqual([
      ["Lait", false],
      ["Pain", false],
    ]);
    expect(local(s, clearListEvent("gone"), T)).toEqual(s);
  });

  it("renames, reorders and deletes lists", () => {
    const a = newListEvent("courses", "A", newId);
    const b = newListEvent("jeux", "B", newId);
    let s = local(local(empty(), a, T), b, T);
    s = local(s, updateListEvent(b.list.id, { position: 0, name: "B2" }), T);
    expect(s.lists.map((l) => [l.name, l.position])).toEqual([
      ["B2", 0],
      ["A", 1],
    ]);
    expect(local(s, updateListEvent("gone", { name: "x" }), T)).toEqual(s);
    s = local(s, deleteListEvent(a.list.id), T);
    expect(s.lists.map((l) => l.name)).toEqual(["B2"]);
    expect(s.entries[a.list.id]).toBeUndefined();
    expect(local(s, { type: "unknown" }, T)).toEqual(s);
  });

  it("makes events the server applies the same way", async () => {
    const { call, store } = await testApp();
    let s: State = empty();
    const l = newListEvent("courses", "Marché", () => "list-from-page");
    const events: Record<string, unknown>[] = [
      l,
      newEntryEvent(l.list.id, { ...parseQuickAdd("courses", "2 kg farine #vrac")!, recompense: false }, () => "entry-from-page"),
      updateEntryEvent("entry-from-page", { fields: { coche: true, recurrent: true } }),
      clearListEvent(l.list.id),
      updateListEvent(l.list.id, { name: "Marché du samedi" }),
    ].map((e, i) => ({ ...e, id: `ev-${i}`, at: T }));
    for (const e of events) s = local(s, e, T);
    const { results } = await (await call("POST", "/api/events", { events })).json();
    expect(results.every((r: { status: string }) => r.status === "applied")).toBe(true);
    const server = await store.listEntries("user-alice", "list-from-page");
    const page = s.entries["list-from-page"]!;
    expect(server.map((e) => [e.id, e.titre, e.tags, e.fields])).toEqual(page.map((e) => [e.id, e.titre, e.tags, e.fields]));
    expect((await store.getList("user-alice", "list-from-page"))?.name).toBe(s.lists[0]!.name);
  });
});

describe("goals on the page (SPEC §2)", () => {
  const goal = (f: Record<string, unknown>) => ({ id: "g", kind: "objectifs", fields: fieldsOf("objectifs", f) });

  it("moves a goal as the server does, and shows where it stands as the server would", () => {
    const g = goal({ cible: 3, actuel: 1, etapes: [{ texte: "a", fait: false }, { texte: "b", fait: true }] });
    const server = checkFields("objectifs", g.fields);
    for (const p of [{ add: 1 }, { add: -4 }, { add: 0.1 }, { set: 3 }, { step: 0, fait: true }] as const) {
      expect(pageProgress(g, p)).toEqual(applyProgress("objectifs", server, p));
      const moved = pageProgress(g, p)!;
      expect(pageGoal(moved)).toEqual(goalState(applyProgress("objectifs", server, p)));
    }
    expect(pageProgress(g, { step: 5, fait: true })).toBeNull();
    expect(pageProgress({ ...g, kind: "jeux" }, { add: 1 })).toBeNull();
    expect(pageGoal({ cible: null, etapes: [] })).toEqual({ ratio: null, reached: false });
    expect(pageGoal({ etapes: [{ texte: "a", fait: true }] })).toEqual({ ratio: 1, reached: true });
  });

  it("applies a move to the page's state, and leaves what the server would refuse", () => {
    const l = newListEvent("objectifs", "Objectifs", newId);
    let s = local(empty(), l, T);
    const add = newEntryEvent(l.list.id, { titre: "Lire 12 livres", fields: { cible: 12 } }, newId);
    s = local(s, add, T);
    s = local(s, progressEvent(add.entry.id, { add: 1 }), T);
    s = local(s, progressEvent(add.entry.id, { add: 1 }), T);
    expect((s.entries[l.list.id]![0]!.fields as { actuel: number }).actuel).toBe(2);
    expect(local(s, progressEvent(add.entry.id, { step: 0, fait: true }), T)).toEqual(s);
    expect(s.entries[l.list.id]![0]!.statut).toBe("ouvert");
  });

  it("reads « Où j'en suis » and counts the days left", () => {
    expect(parseAmount("3")).toBe(3);
    expect(parseAmount(" 2,5 ")).toBe(2.5);
    expect(parseAmount("-1")).toBeNull();
    expect(parseAmount("beaucoup")).toBeNull();
    expect(parseAmount(undefined)).toBeNull();
    expect(daysLeft("2026-12-18", "2026-12-08")).toBe(10);
    expect(daysLeft("2026-12-01", "2026-12-08")).toBe(-7);
    expect(daysLeft(null, "2026-12-08")).toBeNull();
  });

  it("sends moves the server applies on its stored fields, the goal never closed for the owner", async () => {
    const { call } = await testApp();
    const list = await (await call("POST", "/api/lists", { kind: "objectifs", name: "Objectifs" })).json();
    const g = await (await call("POST", `/api/lists/${list.id}/entries`, { titre: "Courir", fields: { cible: 2, unite: "km", etapes: ["Chaussures"] } })).json();
    const events = [progressEvent(g.id, { add: 1 }), progressEvent(g.id, { add: 1 }), progressEvent(g.id, { step: 0, fait: true })].map((e, i) => ({ ...e, id: `ev-${i}`, at: T }));
    const { results } = await (await call("POST", "/api/events", { events })).json();
    expect(results.map((r: { status: string }) => r.status)).toEqual(["applied", "applied", "applied"]);
    const after = await (await call("GET", `/api/entries/${g.id}`)).json();
    expect(after.fields).toMatchObject({ actuel: 2, etapes: [{ texte: "Chaussures", fait: true }] });
    expect(goalState(after.fields).reached).toBe(true);
    expect(after.statut).toBe("ouvert");
    expect((await call("PATCH", `/api/entries/${g.id}`, { progress: { set: 1 } })).status).toBe(200);
    expect((await call("PATCH", `/api/entries/${g.id}`, { progress: { step: 3 } })).status).toBe(400);
    const jeux = await (await call("POST", "/api/lists", { kind: "jeux", name: "Jeux" })).json();
    const j = await (await call("POST", `/api/lists/${jeux.id}/entries`, { titre: "x" })).json();
    expect(await (await call("PATCH", `/api/entries/${j.id}`, { progress: { add: 1 } })).json()).toEqual({ error: "only a goal (objectifs) has progress", field: "progress" });
  });
});

describe("what a list shows", () => {
  const entry = (kind: string, extra: Record<string, unknown> = {}) => ({ id: "e", kind, statut: "ouvert", position: 0, duree: null, fields: fieldsOf(kind), ...extra });

  it("tells done from open, and what the check box does", () => {
    expect(isDone(entry("courses", { fields: { coche: true } }))).toBe(true);
    expect(isDone(entry("courses"))).toBe(false);
    expect(isDone(entry("jeux", { statut: "abandonne" }))).toBe(true);
    expect(togglePatch(entry("courses") as never)).toEqual({ fields: { coche: true } });
    expect(togglePatch(entry("jeux") as never)).toEqual({ statut: "fait" });
    expect(togglePatch(entry("jeux", { statut: "fait" }) as never)).toEqual({ statut: "ouvert" });
  });

  it("puts the done ones last, or hides them", () => {
    const es = [entry("jeux", { id: "a", position: 0, statut: "fait" }), entry("jeux", { id: "b", position: 1 }), entry("jeux", { id: "c", position: 2 })];
    expect(visibleEntries(es).map((e: { id: string }) => e.id)).toEqual(["b", "c", "a"]);
    expect(visibleEntries(es, { showDone: false }).map((e: { id: string }) => e.id)).toEqual(["b", "c"]);
  });

  it("moves by index, whatever gaps the positions have", () => {
    const es = [entry("jeux", { id: "a", position: 0 }), entry("jeux", { id: "b", position: 4 }), entry("jeux", { id: "c", position: 9 })];
    expect(moveTarget(es, "b", -1)).toBe(0);
    expect(moveTarget(es, "b", +1)).toBe(2);
    expect(moveTarget(es, "a", -1)).toBeNull();
    expect(moveTarget(es, "c", +1)).toBeNull();
    expect(moveTarget(es, "zz", +1)).toBeNull();
    expect(dropTarget(es, "c")).toBe(2);
    expect(dropTarget(es, "zz")).toBeNull();
  });

  it("moves among the entries as shown, the done ones last", () => {
    const es = [entry("jeux", { id: "a", position: 0, statut: "fait" }), entry("jeux", { id: "b", position: 1 }), entry("jeux", { id: "c", position: 2 })];
    const shown = visibleEntries(es);
    // c, shown last of the open ones, goes up past b: b's place in the whole list
    expect(moveTarget(shown, "c", -1, es)).toBe(1);
    // b, shown first, has nothing above it
    expect(moveTarget(shown, "b", -1, es)).toBeNull();
    // a, shown last (done), goes up past c
    expect(moveTarget(shown, "a", -1, es)).toBe(2);
  });

  it("sums up each kind's fields under the title", () => {
    expect(summary(entry("courses", { fields: { quantite: "2", rayon: "Frais", magasin: "Marché", recurrent: true } }))).toBe("2 · Frais · Marché · récurrent");
    expect(summary(entry("achats", { fields: { prix: 39.5, pourQuand: "Noël" } }))).toMatch(/^39,50\s€ · pour Noël$/);
    expect(summary(entry("jeux", { fields: { statut: "en-cours", plateforme: "PC", dureeEstimee: 30 } }))).toBe("En cours · PC · 30 h");
    expect(summary(entry("experiences", { fields: { ou: "Lyon", avecQui: "des amis", saison: "été" }, duree: 120 }))).toBe("Lyon · avec des amis · été · 120 min");
    expect(summary(entry("voyages", { fields: { destination: "Porto", periode: "mai", idees: [{ texte: "x", fait: true }, { texte: "y", fait: false }] } }))).toBe("Porto · mai · idées 1/2");
    expect(summary(entry("objectifs", { fields: { cible: 12, actuel: 3, unite: "livres", echeance: "2027-06-30", etapes: [{ texte: "x", fait: false }] } }))).toMatch(/^3\/12 livres · étapes 0\/1 · avant le 30 juin 2027$/);
    expect(summary(entry("objectifs", { fields: { cible: 5, actuel: 1 } }))).toBe("1/5");
    expect(summary(entry("objectifs", { fields: { cible: 12, actuel: 5.5 } }))).toBe("5,5/12");
    expect(summary(entry("jeux", { fields: { statut: "perdu" } }))).toBe("perdu");
    expect(summary(entry("experiences"))).toBe("");
  });

  it("groups the lists by kind, in the kinds' order", () => {
    const lists = [
      { id: "1", kind: "jeux", name: "Jeux", position: 1 },
      { id: "2", kind: "courses", name: "Marché", position: 2 },
      { id: "3", kind: "courses", name: "Supermarché", position: 0 },
    ];
    expect(groupLists(lists).map((g: { kind: string; lists: { name: string }[] }) => [g.kind, g.lists.map((l) => l.name)])).toEqual([
      ["courses", ["Supermarché", "Marché"]],
      ["jeux", ["Jeux"]],
    ]);
  });

  it("says where the sync stands", () => {
    expect(syncLabel({ online: true, pending: 0 })).toBe("À jour");
    expect(syncLabel({ online: false, pending: 0 })).toBe("Hors ligne");
    expect(syncLabel({ online: false, pending: 2 })).toBe("Hors ligne · 2 en attente");
    expect(syncLabel({ online: true, pending: 1 })).toBe("Envoi · 1 en attente");
  });
});

describe("the API client", () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as unknown as Storage;
  };
  const answer = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("loads the lists and their entries, and keeps a snapshot for offline", async () => {
    const storage = memory();
    const routes: Record<string, unknown> = { "/api/lists": [{ id: "l1", kind: "jeux", name: "Jeux" }], "/api/lists/l1/entries": [{ id: "e1" }] };
    const api = createApi({ storage, fetch: (async (url: string) => answer(200, routes[url])) as never });
    const loaded = await api.load();
    expect(loaded).toEqual({ lists: routes["/api/lists"], entries: { l1: [{ id: "e1" }] }, offline: false });
    api.saveSnapshot(loaded);
    const offline = createApi({ storage, fetch: (async () => { throw new TypeError("network"); }) as never });
    expect(await offline.load()).toEqual({ lists: routes["/api/lists"], entries: { l1: [{ id: "e1" }] }, offline: true });
    const down = createApi({ storage, fetch: (async () => answer(503, { error: "down" })) as never });
    expect((await down.load()).offline).toBe(true);
    api.clearSnapshot();
    expect(api.readSnapshot()).toBeNull();
    await expect(offline.load()).rejects.toMatchObject({ status: 0 });
  });

  it("throws the server's refusal with its field, a 401 included", async () => {
    const api = createApi({ storage: memory(), fetch: (async (url: string) => (url === "/auth/me" ? answer(401, { error: "sign in first" }) : answer(400, { error: "bad", field: "kind" }))) as never });
    await expect(api.post("/api/lists", {})).rejects.toMatchObject({ status: 400, message: "bad", field: "kind" });
    await expect(api.me()).rejects.toBeInstanceOf(ApiError);
    await expect(api.load()).rejects.toMatchObject({ status: 400 });
    const noJson = createApi({ storage: memory(), fetch: (async () => new Response("oops", { status: 502 })) as never });
    await expect(noJson.get("/api/rewards")).rejects.toMatchObject({ status: 502, message: "erreur 502" });
  });

  it("posts JSON to /auth/, and reads a 204 as nothing", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const api = createApi({ storage: memory(), fetch: (async (url: string, init: { body?: string }) => { seen.push({ url, body: init.body && JSON.parse(init.body) }); return new Response(null, { status: 204 }); }) as never });
    expect(await api.authPost("logout")).toBeNull();
    expect(seen).toEqual([{ url: "/auth/logout", body: {} }]);
  });

  it("survives a storage that refuses, and a snapshot that is not one", async () => {
    const broken = { getItem: () => "{not json", setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("no"); } } as unknown as Storage;
    const api = createApi({ storage: broken, fetch: (async () => answer(200, [])) as never });
    expect(api.readSnapshot()).toBeNull();
    api.saveSnapshot({ lists: [], entries: {} });
    api.clearSnapshot();
  });
});

describe("the passkey helpers", () => {
  it("turns base64url into buffers and back", () => {
    const buf = b64urlToBuf("AQID_w");
    expect([...new Uint8Array(buf)]).toEqual([1, 2, 3, 255]);
    expect(bufToB64url(buf)).toBe("AQID_w");
  });

  it("shapes the options for the browser and the credentials for the server", () => {
    const c = creationOptions({ challenge: "AQ", user: { id: "Ag", name: "a" }, excludeCredentials: [{ id: "Aw", type: "public-key" }] });
    expect([...new Uint8Array(c.challenge)]).toEqual([1]);
    expect([...new Uint8Array(c.excludeCredentials[0].id)]).toEqual([3]);
    expect(requestOptions({ challenge: "AQ" }).allowCredentials).toEqual([]);
    const raw = new Uint8Array([1]).buffer;
    const reg = registrationJSON({ id: "id", rawId: raw, type: "public-key", response: { clientDataJSON: raw, attestationObject: raw } });
    expect(reg.response).toEqual({ clientDataJSON: "AQ", attestationObject: "AQ", transports: [] });
    const auth = authenticationJSON({ id: "id", rawId: raw, type: "public-key", response: { clientDataJSON: raw, authenticatorData: raw, signature: raw, userHandle: null } });
    expect(auth.response.userHandle).toBeUndefined();
  });

  it("names the device a passkey is made on", () => {
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("PC Windows");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 15)")).toBe("Android");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone / iPad");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe("Mac");
    expect(deviceLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux");
    expect(deviceLabel("curl")).toBe("Appareil");
  });
});

describe("the page", () => {
  const page = readFileSync(join(REPO, "web", "index.html"), "utf8");
  const app = readFileSync(join(REPO, "web", "app.js"), "utf8");

  it("writes through the kit's outbox to POST /api/events", () => {
    expect(app).toContain("from '/kit/outbox.js'");
    expect(app).toContain("jsonSender('/api/events')");
    expect(app).toContain("indexedDbStore('envies-outbox')");
  });

  // wi-envies-list-note-undefined: a list of a kind without a note showed « undefined » under the quick add (the
  // condition KINDS[kind].note && h(...) went to replaceChildren as it was). Children go through present().
  it("drops what a condition left from a node's children, never writing « undefined » or « false »", () => {
    const note = { courses: undefined, objectifs: "La santé reste hors d'Envies" };
    expect(present(["quick", note.courses && "a note", [false, null, ["row"]], 0, ""])).toEqual(["quick", "row", 0, ""]);
    expect(present([note.objectifs && "a note"])).toEqual(["a note"]);
    expect(app.match(/\.replaceChildren\(/g)).toHaveLength(1);
    expect(app).toContain("const fill = (el, ...children) => el.replaceChildren(...present(children));");
  });

  // A change made while the outbox was sending waited until the next change: found in the year's batch (wi-envies-new-year).
  it("sends again when a change came during a sending, and queues a batch before one sending", () => {
    expect(app).toMatch(/if \(flushing\) \{\s*flushAgain = true;/);
    expect(app).toMatch(/if \(flushAgain\) \{\s*flushAgain = false;\s*if \(ui\.online\) flush\(\);/);
    expect(app).toContain("await actAll([event]);");
    expect(app).toContain("await actAll(all);");
  });

  it("offers « Mon année » and opens the agenda after it", () => {
    expect(app).toContain("yearOffer(today)");
    expect(page).toContain('<div id="year-offer"></div>');
    expect(page).toContain('id="go-agenda"');
  });

  it("never builds the DOM from an HTML string", () => {
    expect(app).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("has no inline script (the CSP allows the page's own files only)", () => {
    expect(page).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(page).toContain('<link rel="stylesheet" href="/styles.css">');
  });
});
