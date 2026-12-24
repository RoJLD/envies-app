import { describe, expect, it } from "vitest";
import {
  applyProgress,
  checkFields,
  goalState,
  parseProgress,
  clearAction,
  FIELDS_VERSION,
  InputError,
  KINDS,
  mergeFields,
  optId,
  optLink,
  parseEntryPatch,
  parseListPatch,
  parseNewEntry,
  parseNewList,
  readFields,
  tags,
} from "../src/core/model.ts";

function refused(fn: () => unknown, field: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InputError);
    expect((e as InputError).field).toBe(field);
    return;
  }
  throw new Error(`not refused: ${field}`);
}

describe("each kind's fields (SPEC §2)", () => {
  it("fills every kind's defaults from nothing", () => {
    expect(checkFields("courses", undefined)).toEqual({ quantite: null, rayon: null, magasin: null, coche: false, recurrent: false });
    expect(checkFields("achats", {})).toEqual({ prix: null, pourQuand: null });
    expect(checkFields("jeux", {})).toEqual({ plateforme: null, statut: "a-jouer", dureeEstimee: null });
    expect(checkFields("experiences", {})).toEqual({ ou: null, avecQui: null, saison: null });
    expect(checkFields("voyages", {})).toEqual({ destination: null, periode: null, idees: [] });
    expect(checkFields("objectifs", {})).toEqual({ cible: null, actuel: 0, unite: null, echeance: null, etapes: [], recompenseId: null, debloque: null });
    expect(checkFields("routines", {})).toEqual({ rythme: "quotidien", fois: null, jours: [], checkins: [], recompenseId: null, palier: null, debloque: null });
  });

  it("keeps what each kind holds and drops the rest", () => {
    expect(checkFields("courses", { quantite: " 2 kg ", rayon: "Frais", coche: true, recurrent: true, autre: 1 })).toEqual({
      quantite: "2 kg",
      rayon: "Frais",
      magasin: null,
      coche: true,
      recurrent: true,
    });
    expect(checkFields("achats", { prix: 49.9, pourQuand: "Noël" })).toEqual({ prix: 49.9, pourQuand: "Noël" });
    expect(checkFields("jeux", { plateforme: "PC", statut: "en-cours", dureeEstimee: 40 })).toMatchObject({ statut: "en-cours", dureeEstimee: 40 });
    expect(checkFields("voyages", { idees: ["Le musée", { texte: "La plage", fait: true }] }).idees).toEqual([
      { texte: "Le musée", fait: false },
      { texte: "La plage", fait: true },
    ]);
    expect(checkFields("objectifs", { cible: 12, actuel: 3, unite: "livres", echeance: "2027-06-30", etapes: ["Choisir"] })).toEqual({
      cible: 12,
      actuel: 3,
      unite: "livres",
      echeance: "2027-06-30",
      etapes: [{ texte: "Choisir", fait: false }],
      recompenseId: null,
      debloque: null,
    });
  });

  it("refuses a wrong field with its name", () => {
    refused(() => checkFields("courses", []), "fields");
    refused(() => checkFields("courses", { coche: "oui" }), "fields.coche");
    refused(() => checkFields("achats", { prix: -1 }), "fields.prix");
    refused(() => checkFields("achats", { prix: "12" }), "fields.prix");
    refused(() => checkFields("jeux", { statut: "fini!" }), "fields.statut");
    refused(() => checkFields("voyages", { idees: "plage" }), "fields.idees");
    refused(() => checkFields("voyages", { idees: [{ texte: "" }] }), "fields.idees[0].texte");
    refused(() => checkFields("voyages", { idees: Array.from({ length: 101 }, () => "x") }), "fields.idees");
    refused(() => checkFields("objectifs", { cible: 0 }), "fields.cible");
    refused(() => checkFields("objectifs", { echeance: "2027-02-30" }), "fields.echeance");
    refused(() => checkFields("objectifs", { echeance: "demain" }), "fields.echeance");
    refused(() => checkFields("experiences", { ou: 3 }), "fields.ou");
    refused(() => checkFields("experiences", { ou: "x".repeat(121) }), "fields.ou");
  });

  it("reads a stored row at its version, leniently, and refuses a version it does not know", () => {
    expect(FIELDS_VERSION).toBe(1);
    expect(readFields("jeux", 1, '{"statut":"fini"}').statut).toBe("fini");
    expect(readFields("jeux", 1, "not json").statut).toBe("a-jouer");
    expect(readFields("jeux", 1, '{"statut":"perdu"}').statut).toBe("a-jouer");
    expect(() => readFields("jeux", 2, "{}")).toThrow("fields version 2 unknown");
  });

  it("merges a patch into the stored fields and checks them whole", () => {
    const stored = checkFields("courses", { quantite: "1", coche: false });
    expect(mergeFields("courses", stored, { coche: true })).toEqual({ ...stored, coche: true });
    expect(mergeFields("courses", stored, undefined)).toBe(stored);
    refused(() => mergeFields("courses", stored, { coche: 1 }), "fields.coche");
  });

  it("clears a shopping entry by its check and its recurrence", () => {
    const f = checkFields("courses", {});
    expect(clearAction(f)).toBe("keep");
    expect(clearAction({ ...f, coche: true })).toBe("remove");
    expect(clearAction({ ...f, coche: true, recurrent: true })).toBe("uncheck");
  });
});

describe("goals' progress (SPEC §2)", () => {
  const goal = (f: Record<string, unknown>) => checkFields("objectifs", f);

  it("reads one move: add, set or a step", () => {
    expect(parseProgress({ add: 1 })).toEqual({ add: 1 });
    expect(parseProgress({ add: -0.5 })).toEqual({ add: -0.5 });
    expect(parseProgress({ set: 4 })).toEqual({ set: 4 });
    expect(parseProgress({ set: null })).toEqual({ set: 0 });
    expect(parseProgress({ step: 2 })).toEqual({ step: 2, fait: true });
    expect(parseProgress({ step: 0, fait: false })).toEqual({ step: 0, fait: false });
    refused(() => parseProgress({}), "progress");
    refused(() => parseProgress({ add: 1, set: 2 }), "progress");
    refused(() => parseProgress({ add: 0 }), "progress.add");
    refused(() => parseProgress({ add: "1" }), "progress.add");
    refused(() => parseProgress({ set: -1 }), "progress.set");
    refused(() => parseProgress({ step: 1.5 }), "progress.step");
    refused(() => parseProgress({ step: 0, fait: "oui" }), "progress.fait");
    refused(() => parseProgress([]), "progress");
    expect(parseEntryPatch({ progress: { add: 1 } })).toEqual({ progress: { add: 1 } });
  });

  it("moves actuel, never below 0, and ticks a step that is there", () => {
    const g = goal({ cible: 3, actuel: 1, etapes: ["a", "b"] });
    expect(applyProgress("objectifs", g, { add: 1 }).actuel).toBe(2);
    expect(applyProgress("objectifs", g, { add: 0.1 + 0.2 }).actuel).toBe(1.3);
    expect(applyProgress("objectifs", g, { add: -5 }).actuel).toBe(0);
    expect(applyProgress("objectifs", g, { set: 9 }).actuel).toBe(9);
    expect(applyProgress("objectifs", g, { step: 1, fait: true }).etapes).toEqual([{ texte: "a", fait: false }, { texte: "b", fait: true }]);
    refused(() => applyProgress("objectifs", g, { step: 2, fait: true }), "progress.step");
    refused(() => applyProgress("jeux", checkFields("jeux", {}), { add: 1 }), "progress");
  });

  it("is reached at the target or with every step ticked, shown and never closed for the owner", () => {
    expect(goalState(goal({ cible: 4, actuel: 1 }))).toEqual({ ratio: 0.25, reached: false });
    expect(goalState(goal({ cible: 4, actuel: 6 }))).toEqual({ ratio: 1, reached: true });
    expect(goalState(goal({ cible: 4, actuel: 1, etapes: [{ texte: "a", fait: true }] }))).toEqual({ ratio: 0.25, reached: true });
    expect(goalState(goal({ etapes: [{ texte: "a", fait: true }, "b"] }))).toEqual({ ratio: 0.5, reached: false });
    expect(goalState(goal({ etapes: [{ texte: "a", fait: true }] }))).toEqual({ ratio: 1, reached: true });
    expect(goalState(goal({}))).toEqual({ ratio: null, reached: false });
  });
});

describe("lists and entries' input", () => {
  it("takes a new list of a known kind, with an optional client id", () => {
    expect(parseNewList({ kind: "courses", name: " Supermarché " })).toEqual({ kind: "courses", name: "Supermarché" });
    expect(parseNewList({ id: "0f6c1a52-aaaa", kind: "jeux", name: "Jeux" })).toMatchObject({ id: "0f6c1a52-aaaa" });
    refused(() => parseNewList({ kind: "films", name: "x" }), "kind");
    refused(() => parseNewList({ kind: "jeux" }), "name");
    refused(() => parseNewList({ kind: "jeux", name: "x", id: "a b" }), "id");
    refused(() => parseNewList("x"), "body");
    expect(KINDS).toHaveLength(7);
  });

  it("changes a list's name or position, never its kind", () => {
    expect(parseListPatch({ name: "B", position: 2 })).toEqual({ name: "B", position: 2 });
    refused(() => parseListPatch({ kind: "jeux" }), "kind");
    refused(() => parseListPatch({}), "body");
    refused(() => parseListPatch({ position: -1 }), "position");
    refused(() => parseListPatch({ position: 1.5 }), "position");
  });

  it("takes a new entry with the common fields' defaults and the kind's fields", () => {
    expect(parseNewEntry("courses", { titre: "Lait" })).toEqual({
      titre: "Lait",
      note: null,
      lien: null,
      tags: [],
      priorite: "normale",
      statut: "ouvert",
      recompense: false,
      duree: null,
      fields: checkFields("courses", {}),
    });
    const e = parseNewEntry("jeux", {
      titre: "Un jeu",
      note: "  ",
      lien: "https://example.org/jeu",
      tags: ["Coop", "coop", "solo"],
      priorite: "haute",
      recompense: true,
      duree: 60,
      fields: { statut: "en-cours" },
    });
    expect(e).toMatchObject({ note: null, lien: "https://example.org/jeu", tags: ["coop", "solo"], priorite: "haute", recompense: true, duree: 60 });
    refused(() => parseNewEntry("jeux", { titre: "" }), "titre");
    refused(() => parseNewEntry("jeux", { titre: "x".repeat(201) }), "titre");
    refused(() => parseNewEntry("jeux", { titre: "x", priorite: "urgente" }), "priorite");
    refused(() => parseNewEntry("jeux", { titre: "x", duree: 0 }), "duree");
    refused(() => parseNewEntry("jeux", { titre: "x", duree: 1.5 }), "duree");
    refused(() => parseNewEntry("jeux", { titre: "x", recompense: "oui" }), "recompense");
    refused(() => parseNewEntry("jeux", { titre: "x", note: 3 }), "note");
  });

  it("patches only what it names", () => {
    expect(parseEntryPatch({ statut: "fait" })).toEqual({ statut: "fait" });
    expect(parseEntryPatch({ note: null, lien: "", duree: null, fields: { coche: true }, position: 0 })).toEqual({
      note: null,
      lien: null,
      duree: null,
      fields: { coche: true },
      position: 0,
    });
    expect(parseEntryPatch({ titre: "T", tags: ["a"], priorite: "basse", recompense: false })).toEqual({ titre: "T", tags: ["a"], priorite: "basse", recompense: false });
    refused(() => parseEntryPatch({}), "body");
    refused(() => parseEntryPatch({ statut: null }), "statut");
    refused(() => parseEntryPatch({ statut: "fini" }), "statut");
    refused(() => parseEntryPatch({ fields: [] }), "fields");
  });

  it("takes http(s) links only", () => {
    expect(optLink("https://example.org", "lien")).toBe("https://example.org/");
    expect(optLink(undefined, "lien")).toBeNull();
    refused(() => optLink("javascript:alert(1)", "lien"), "lien");
    refused(() => optLink("pas un lien", "lien"), "lien");
  });

  it("takes tags as distinct short words", () => {
    expect(tags(["A", "a", " b "])).toEqual(["a", "b"]);
    refused(() => tags("a"), "tags");
    refused(() => tags(Array.from({ length: 21 }, (_, i) => `t${i}`)), "tags");
    refused(() => tags([""]), "tags");
  });

  it("takes a client id of 8 to 64 safe characters", () => {
    expect(optId(undefined)).toBeUndefined();
    expect(optId("abcdefgh")).toBe("abcdefgh");
    refused(() => optId("short"), "id");
    refused(() => optId(42, "listId"), "listId");
  });
});
