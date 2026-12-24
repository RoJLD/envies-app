import { describe, expect, it } from "vitest";
import { d1Db } from "@hub/web-kit/store";
import { fakeD1, memoryDb } from "@hub/web-kit/testing";
import { parseNewEntry } from "../src/core/model.ts";
import { Conflict, reorder, Store, type Change } from "../src/store/store.ts";
import { ALICE, BOB, MIGRATIONS, memoryStore, NOW } from "./helpers.ts";

const entry = (titre: string, extra: Record<string, unknown> = {}, kind: Parameters<typeof parseNewEntry>[0] = "courses") => parseNewEntry(kind, { titre, ...extra });

describe("the store's lists", () => {
  it("creates lists in order, each the user's own", async () => {
    const s = await memoryStore();
    const a = await s.createList(ALICE, { kind: "courses", name: "Marché" });
    const b = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    await s.createList(BOB, { kind: "achats", name: "Envies de Bob" });
    expect(a).toEqual({ id: "id-00001", kind: "courses", name: "Marché", position: 0, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() });
    expect(b.position).toBe(1);
    expect((await s.listLists(ALICE)).map((l) => [l.name, l.open, l.total])).toEqual([
      ["Marché", 0, 0],
      ["Jeux", 0, 0],
    ]);
    expect(await s.getList(BOB, a.id)).toBeNull();
  });

  it("takes a client id once", async () => {
    const s = await memoryStore();
    await s.createList(ALICE, { id: "client-list-1", kind: "jeux", name: "Jeux" });
    await expect(s.createList(BOB, { id: "client-list-1", kind: "jeux", name: "Jeux" })).rejects.toBeInstanceOf(Conflict);
  });

  it("renames and reorders a list, and only the user's", async () => {
    const s = await memoryStore();
    const [a, b, c] = [await s.createList(ALICE, { kind: "courses", name: "A" }), await s.createList(ALICE, { kind: "jeux", name: "B" }), await s.createList(ALICE, { kind: "achats", name: "C" })];
    expect((await s.updateList(ALICE, c!.id, { position: 0, name: "C2" }))?.name).toBe("C2");
    expect((await s.listLists(ALICE)).map((l) => l.name)).toEqual(["C2", "A", "B"]);
    await s.updateList(ALICE, a!.id, { position: 99 });
    expect((await s.listLists(ALICE)).map((l) => [l.name, l.position])).toEqual([
      ["C2", 0],
      ["B", 1],
      ["A", 2],
    ]);
    expect(await s.updateList(BOB, b!.id, { name: "x" })).toBeNull();
  });

  it("deletes a list with its entries", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "courses", name: "A" });
    const e = await s.createEntry(ALICE, l.id, entry("Lait"));
    expect(await s.deleteList(BOB, l.id)).toBe(false);
    expect(await s.deleteList(ALICE, l.id)).toBe(true);
    expect(await s.getEntry(ALICE, e!.id)).toBeNull();
    expect(await s.deleteList(ALICE, l.id)).toBe(false);
  });

  it("clears a shopping list: checked entries leave, recurring ones come back unchecked", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "courses", name: "Marché" });
    await s.createEntry(ALICE, l.id, entry("Lait", { fields: { coche: true, recurrent: true }, statut: "fait" }));
    await s.createEntry(ALICE, l.id, entry("Piles", { fields: { coche: true } }));
    await s.createEntry(ALICE, l.id, entry("Pain"));
    expect(await s.clearList(ALICE, l.id)).toEqual({ removed: 1, unchecked: 1 });
    const left = await s.listEntries(ALICE, l.id);
    expect(left.map((e) => [e.titre, (e.fields as { coche: boolean }).coche, e.statut])).toEqual([
      ["Lait", false, "ouvert"],
      ["Pain", false, "ouvert"],
    ]);
    expect(await s.clearList(BOB, l.id)).toBeNull();
    const jeux = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    await expect(s.clearList(ALICE, jeux.id)).rejects.toThrow("only a courses list is cleared");
  });
});

describe("the store's entries", () => {
  it("adds entries at the end of their list, with the kind's fields", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    const a = await s.createEntry(ALICE, l.id, entry("Un jeu", { tags: ["coop"], recompense: true, duree: 45, fields: { plateforme: "PC" } }, "jeux"));
    const b = await s.createEntry(ALICE, l.id, entry("Un autre", {}, "jeux"));
    expect(a).toMatchObject({ listId: l.id, kind: "jeux", titre: "Un jeu", tags: ["coop"], recompense: true, duree: 45, position: 0 });
    expect(a!.fields).toEqual({ plateforme: "PC", statut: "a-jouer", dureeEstimee: null });
    expect(b!.position).toBe(1);
    expect(await s.createEntry(BOB, l.id, entry("x"))).toBeNull();
    await expect(s.createEntry(ALICE, l.id, { ...entry("y"), id: a!.id })).rejects.toBeInstanceOf(Conflict);
  });

  it("patches an entry: common fields, merged kind fields, position", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "courses", name: "Marché" });
    const a = await s.createEntry(ALICE, l.id, entry("Lait", { fields: { quantite: "2" } }));
    const b = await s.createEntry(ALICE, l.id, entry("Pain"));
    const p = await s.updateEntry(ALICE, a!.id, {
      titre: "Lait entier",
      note: "bio",
      lien: null,
      tags: ["frais"],
      priorite: "haute",
      statut: "fait",
      recompense: false,
      duree: null,
      fields: { coche: true },
    });
    expect(p).toMatchObject({ titre: "Lait entier", note: "bio", tags: ["frais"], priorite: "haute", statut: "fait" });
    expect(p!.fields).toMatchObject({ quantite: "2", coche: true });
    await s.updateEntry(ALICE, b!.id, { position: 0 });
    expect((await s.listEntries(ALICE, l.id)).map((e) => e.titre)).toEqual(["Pain", "Lait entier"]);
    expect(await s.updateEntry(BOB, a!.id, { titre: "x" })).toBeNull();
  });

  it("moves a goal on its stored fields: two « +1 » add up, a step is ticked", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "objectifs", name: "Objectifs" });
    const g = await s.createEntry(ALICE, l.id, entry("Lire", { fields: { cible: 10, etapes: ["Choisir", "Lire"] } }, "objectifs"));
    await s.updateEntry(ALICE, g!.id, { progress: { add: 1 } });
    await s.updateEntry(ALICE, g!.id, { progress: { add: 1 } });
    expect((await s.getEntry(ALICE, g!.id))!.fields).toMatchObject({ actuel: 2 });
    await s.updateEntry(ALICE, g!.id, { progress: { set: 7.5 } });
    const p = await s.updateEntry(ALICE, g!.id, { progress: { step: 1, fait: true } });
    expect(p!.fields).toMatchObject({ cible: 10, actuel: 7.5, etapes: [{ texte: "Choisir", fait: false }, { texte: "Lire", fait: true }] });
    expect(p!.statut).toBe("ouvert");
    const jeux = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    const j = await s.createEntry(ALICE, jeux.id, entry("x", {}, "jeux"));
    await expect(s.updateEntry(ALICE, j!.id, { progress: { add: 1 } })).rejects.toThrow("only a goal (objectifs) has progress");
  });

  it("deletes an entry once, only the user's", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "courses", name: "Marché" });
    const a = await s.createEntry(ALICE, l.id, entry("Lait"));
    expect(await s.deleteEntry(BOB, a!.id)).toBe(false);
    expect(await s.deleteEntry(ALICE, a!.id)).toBe(true);
    expect(await s.deleteEntry(ALICE, a!.id)).toBe(false);
  });

  it("counts a list's open entries", async () => {
    const s = await memoryStore();
    const l = await s.createList(ALICE, { kind: "courses", name: "Marché" });
    await s.createEntry(ALICE, l.id, entry("Lait"));
    await s.createEntry(ALICE, l.id, entry("Pain", { statut: "fait" }));
    await s.createEntry(ALICE, l.id, entry("Piles", { fields: { coche: true } }));
    expect((await s.listLists(ALICE))[0]).toMatchObject({ open: 1, total: 3 });
  });
});

describe("the reward pool and the picks (SPEC §4)", () => {
  it("holds the user's open entries marked recompense, in the lists' order", async () => {
    const s = await memoryStore();
    const jeux = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    const sorties = await s.createList(ALICE, { kind: "experiences", name: "Sorties" });
    await s.createEntry(ALICE, sorties.id, entry("Concert", { recompense: true, duree: 120 }, "experiences"));
    await s.createEntry(ALICE, jeux.id, entry("Une partie", { recompense: true }, "jeux"));
    await s.createEntry(ALICE, jeux.id, entry("Pas une récompense", {}, "jeux"));
    await s.createEntry(ALICE, jeux.id, entry("Déjà fait", { recompense: true, statut: "fait" }, "jeux"));
    const bobs = await s.createList(BOB, { kind: "jeux", name: "Jeux" });
    await s.createEntry(BOB, bobs.id, entry("De Bob", { recompense: true }, "jeux"));
    expect(await s.rewardPool(ALICE)).toEqual([
      { entryId: "id-00004", titre: "Une partie", liste: "Jeux", kind: "jeux" },
      { entryId: "id-00003", titre: "Concert", liste: "Sorties", kind: "experiences", duree: 120 },
    ]);
    expect(await s.listPicks(ALICE)).toEqual([]);
  });

  it("tells its listeners about each write, and survives a failing one", async () => {
    const s = await memoryStore();
    const seen: Change[] = [];
    s.onChange(() => {
      throw new Error("a broken listener");
    });
    const off = s.onChange((c) => seen.push(c));
    const l = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    const e = await s.createEntry(ALICE, l.id, entry("x", {}, "jeux"));
    await s.updateEntry(ALICE, e!.id, { recompense: true });
    await s.deleteEntry(ALICE, e!.id);
    await s.deleteList(ALICE, l.id);
    off();
    await s.createList(ALICE, { kind: "jeux", name: "Après" });
    expect(seen.map((c) => c.what)).toEqual(["list", "entry", "entry", "entry", "list"]);
  });
});

describe("the outbox's event ids", () => {
  it("takes an id once per user, refuses or releases it", async () => {
    const s = await memoryStore();
    expect(await s.takeEvent(ALICE, "ev-1", "list.create")).toBe(true);
    expect(await s.takeEvent(ALICE, "ev-1", "list.create")).toBe(false);
    expect(await s.takeEvent(BOB, "ev-1", "list.create")).toBe(true);
    await s.refuseEvent(ALICE, "ev-1");
    expect(await s.takeEvent(ALICE, "ev-1", "list.create")).toBe(false);
    await s.releaseEvent(ALICE, "ev-1");
    expect(await s.takeEvent(ALICE, "ev-1", "list.create")).toBe(true);
  });
});

describe("users", () => {
  it("names a user, and erases one with everything of theirs", async () => {
    const s = await memoryStore();
    expect(await s.displayName(ALICE)).toBe("Alice");
    expect(await s.displayName("nobody")).toBeNull();
    const l = await s.createList(ALICE, { kind: "jeux", name: "Jeux" });
    await s.deleteUser(ALICE);
    expect(await s.getList(ALICE, l.id)).toBeNull();
  });
});

describe("reorder", () => {
  it("moves an id to a position, the end when beyond", () => {
    expect(reorder(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(reorder(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(reorder(["a", "b", "c"], "a", 9)).toEqual(["b", "c", "a"]);
  });
});

describe("the store over D1", () => {
  it("runs the same over the kit's D1 adapter", async () => {
    const s = new Store(d1Db(fakeD1(memoryDb(MIGRATIONS))));
    await s.ensureUser(ALICE, "Alice");
    const l = await s.createList(ALICE, { kind: "courses", name: "Marché" });
    await s.createEntry(ALICE, l.id, entry("Lait", { fields: { coche: true } }));
    expect(await s.clearList(ALICE, l.id)).toEqual({ removed: 1, unchecked: 0 });
    await s.updateList(ALICE, l.id, { position: 0 });
    expect((await s.listLists(ALICE))[0]).toMatchObject({ name: "Marché", total: 0 });
  });
});
