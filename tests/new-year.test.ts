// The year's setting (SPEC §4.1, wi-envies-new-year): « Mon année <year> », offered from 20 December to 31 January
// and usable any time; last year's review (each goal reached, ongoing or dropped, and what carries over), the
// resolutions (dated goals with steps and a reward each), the routines; the draft applied as outbox events the server
// takes whole, and all of it then in the agenda.
import { describe, expect, it } from "vitest";
import {
  agenda,
  applyLocal,
  carryOver,
  draftProblem,
  fieldsOf,
  newYearDraft,
  readDraft,
  reviewState,
  yearDefault,
  yearEvents,
  yearListName,
  yearOffer,
  yearReview,
} from "../web/logic.js";
import { ALICE, testApp } from "./helpers.ts";

const T = "2026-12-28T10:00:00.000Z";
type Entry = { id: string; listId: string; kind: string; titre: string; statut: string; recompense: boolean; tags: string[]; priorite: string; note: string | null; createdAt: string; updatedAt: string; fields: Record<string, unknown> };
type List = { id: string; kind: string; name: string; position: number };
type State = { lists: List[]; entries: Record<string, Entry[]> };
type Draft = { year: number; step: number; review: Record<string, { etat: string; reporter: boolean }>; resolutions: unknown[]; routines: unknown[]; stop: string[] };
type Ev = { type: string; id?: string; entry?: { fields: Record<string, unknown> } };
const local = applyLocal as unknown as (s: State, e: object, now?: string) => State;

const entry = (id: string, listId: string, kind: string, titre: string, fields: Record<string, unknown> = {}, extra: Partial<Entry> = {}): Entry => ({
  id,
  listId,
  kind,
  titre,
  statut: "ouvert",
  recompense: false,
  tags: [],
  priorite: "normale",
  note: null,
  createdAt: "2026-01-10T10:00:00.000Z",
  updatedAt: "2026-06-01T10:00:00.000Z",
  fields: fieldsOf(kind, fields),
  ...extra,
});

describe("when « Mon année » is offered", () => {
  it("from 20 December (the next year) to 31 January (this one)", () => {
    expect(yearOffer("2026-12-19")).toBeNull();
    expect(yearOffer("2026-12-20")).toBe(2027);
    expect(yearOffer("2026-12-31")).toBe(2027);
    expect(yearOffer("2027-01-01")).toBe(2027);
    expect(yearOffer("2027-01-31")).toBe(2027);
    expect(yearOffer("2027-02-01")).toBeNull();
  });

  it("and any time, on the next year from July, else this one", () => {
    expect(yearDefault("2026-12-08")).toBe(2027);
    expect(yearDefault("2027-03-15")).toBe(2027);
    expect(yearDefault("2027-07-01")).toBe(2028);
    expect(yearDefault("2027-01-05")).toBe(2027);
    expect(yearListName(2027)).toBe("Objectifs 2027");
  });
});

describe("last year's review", () => {
  const goals: List = { id: "list-goals-2026", kind: "objectifs", name: "Objectifs 2026", position: 0 };
  const own: List = { id: "list-goals-2027", kind: "objectifs", name: "Objectifs 2027", position: 1 };
  const lire = entry("goal-lire", goals.id, "objectifs", "Lire 12 livres", { cible: 12, actuel: 7, unite: "livres", echeance: "2026-12-31", recompenseId: "entry-casque", etapes: [{ texte: "Choisir", fait: true }, { texte: "Un club", fait: false, date: "2026-10-01" }] });
  const courir = entry("goal-courir", goals.id, "objectifs", "Courir 10 km", { cible: 10, actuel: 10 });
  const cave = entry("goal-cave", goals.id, "objectifs", "Ranger la cave", {}, { statut: "abandonne" });
  const vieux = entry("goal-vieux", goals.id, "objectifs", "Un vieux fini", {}, { statut: "fait", updatedAt: "2025-03-01T10:00:00.000Z" });
  const plusTard = entry("goal-later", goals.id, "objectifs", "Pour 2027", { echeance: "2027-06-30" });
  const deja = entry("goal-own", own.id, "objectifs", "Déjà là", {});
  const casque = entry("entry-casque", "list-achats", "achats", "Casque", {}, { recompense: true });
  const state: State = { lists: [goals, own, { id: "list-achats", kind: "achats", name: "Achats", position: 2 }], entries: { [goals.id]: [lire, courir, cave, vieux, plusTard], [own.id]: [deja], "list-achats": [casque] } };

  it("takes the goals of the year before, open or touched in it, not the new year's own", () => {
    expect(yearReview(state, 2027).map((e: Entry) => e.id)).toEqual(["goal-lire", "goal-courir", "goal-cave"]);
    expect([lire, courir, cave, vieux].map(reviewState)).toEqual(["en-cours", "atteint", "abandonne", "atteint"]);
  });

  it("drafts each: a reached goal proposed done, an ongoing one carried over", () => {
    const d = newYearDraft(state, 2027);
    expect(d).toEqual({
      year: 2027,
      step: 1,
      review: { "goal-lire": { etat: "en-cours", reporter: true }, "goal-courir": { etat: "atteint", reporter: false }, "goal-cave": { etat: "abandonne", reporter: false } },
      resolutions: [],
      routines: [],
      stop: [],
    });
  });

  it("carries a goal over from zero, its steps not done, its deadline at the year's end, its locked reward with it", () => {
    expect(carryOver(lire, 2027)).toEqual({
      titre: "Lire 12 livres",
      note: null,
      tags: ["2027"],
      priorite: "normale",
      fields: { cible: 12, actuel: 0, unite: "livres", echeance: "2027-12-31", etapes: [{ texte: "Un club", fait: false }], recompenseId: "entry-casque" },
    });
    const earned = { ...lire, tags: ["lecture", "2027"], fields: { ...lire.fields, debloque: "2026-11-01" } };
    expect(carryOver(earned, 2027)).toMatchObject({ tags: ["lecture", "2027"], fields: { recompenseId: null } });
  });
});

describe("the draft applied", () => {
  it("says what the server would refuse", () => {
    const d = { year: 2027, review: {}, resolutions: [{ titre: "Lire", cible: null, etapes: [] }], routines: [], stop: [] };
    expect(draftProblem(d)).toBeNull();
    expect(draftProblem({ ...d, resolutions: [{ titre: " ", etapes: [] }] })).toBe("Une résolution sans titre.");
    expect(draftProblem({ ...d, resolutions: [{ titre: "Lire", cible: 0, etapes: [] }] })).toContain("au-dessus de 0");
    expect(draftProblem({ ...d, routines: [{ titre: "", rythme: "quotidien" }] })).toBe("Une routine sans titre.");
    expect(draftProblem({ ...d, routines: [{ titre: "Sport", rythme: "hebdo", fois: null }] })).toContain("« Sport » : Combien de fois");
  });

  it("keeps a draft on the device for its year only", () => {
    const d = { year: 2027, step: 3, review: {}, resolutions: [], routines: [], stop: [] };
    expect(readDraft(JSON.stringify(d), 2027)).toEqual(d);
    expect(readDraft(JSON.stringify(d), 2028)).toBeNull();
    expect(readDraft(JSON.stringify({ year: 2027 }), 2027)).toBeNull();
    expect(readDraft("{bad", 2027)).toBeNull();
    expect(readDraft(null, 2027)).toBeNull();
  });

  it("makes events the server applies whole, the page the same; all of it lands in the agenda", async () => {
    const { call, store } = await testApp();
    // last year, as the server holds it
    const seed = [
      { id: "s1", type: "list.create", list: { id: "list-goals-2026", kind: "objectifs", name: "Objectifs 2026" } },
      { id: "s2", type: "list.create", list: { id: "list-sorties", kind: "experiences", name: "Sorties" } },
      { id: "s3", type: "list.create", list: { id: "list-routines", kind: "routines", name: "Routines" } },
      { id: "s4", type: "entry.create", listId: "list-sorties", entry: { id: "entry-concert", titre: "Un concert", recompense: true } },
      { id: "s5", type: "entry.create", listId: "list-goals-2026", entry: { id: "goal-lire", titre: "Lire 12 livres", fields: { cible: 12, actuel: 7, echeance: "2026-12-31", etapes: [{ texte: "Un club" }] } } },
      { id: "s6", type: "entry.create", listId: "list-goals-2026", entry: { id: "goal-courir", titre: "Courir 10 km", fields: { cible: 10, actuel: 10 } } },
      { id: "s7", type: "entry.create", listId: "list-routines", entry: { id: "routine-old", titre: "Une vieille routine" } },
    ];
    expect((await (await call("POST", "/api/events", { events: seed })).json()).results.every((r: { status: string }) => r.status === "applied")).toBe(true);
    const lists = (await (await call("GET", "/api/lists")).json()) as List[];
    const entries: Record<string, Entry[]> = {};
    for (const l of lists) entries[l.id] = await (await call("GET", `/api/lists/${l.id}/entries`)).json();
    let state: State = { lists, entries };

    const d = newYearDraft(state, 2027) as unknown as Draft;
    expect(Object.keys(d.review)).toEqual(["goal-lire", "goal-courir"]);
    d.resolutions.push({ titre: "Apprendre la guitare", cible: null, unite: null, echeance: "2027-09-30", etapes: [{ texte: "Les accords", fait: false, date: "2027-02-15" }, { texte: " ", fait: false }], recompenseId: "entry-concert" } as never);
    d.routines.push({ titre: "Marcher 30 minutes", rythme: "jours", fois: 3, jours: [1, 3, 5], recompenseId: "entry-concert", palier: 12 } as never);
    d.routines.push({ titre: "Méditer", rythme: "quotidien", fois: null, jours: [2], recompenseId: null, palier: 5 } as never);
    d.stop.push("routine-old");
    expect(draftProblem(d)).toBeNull();

    let n = 0;
    const events = (yearEvents(state, d, () => `year-${String(++n).padStart(4, "0")}`) as Ev[]).map((e, i) => ({ ...e, id: `y-${i}`, at: T }));
    expect(events.map((e) => e.type)).toEqual(["list.create", "entry.create", "entry.update", "entry.create", "entry.create", "entry.create", "entry.update"]);
    for (const e of events) state = local(state, e, T);
    const { results } = await (await call("POST", "/api/events", { events })).json();
    expect(results.filter((r: { status: string }) => r.status !== "applied")).toEqual([]);

    const year = (await store.listLists(ALICE)).find((l) => l.name === "Objectifs 2027")!;
    const goals2027 = await store.listEntries(ALICE, year.id);
    expect(goals2027.map((e) => [e.titre, e.tags])).toEqual([
      ["Lire 12 livres", ["2027"]],
      ["Apprendre la guitare", ["2027"]],
    ]);
    expect(goals2027[0]!.fields).toMatchObject({ actuel: 0, cible: 12, echeance: "2027-12-31", etapes: [{ texte: "Un club", fait: false }] });
    expect(goals2027[1]!.fields).toMatchObject({ echeance: "2027-09-30", etapes: [{ texte: "Les accords", fait: false, date: "2027-02-15" }], recompenseId: "entry-concert" });
    expect((await store.getEntry(ALICE, "goal-courir"))!.statut).toBe("fait");
    expect((await store.getEntry(ALICE, "goal-lire"))!.statut).toBe("ouvert");
    expect((await store.getEntry(ALICE, "routine-old"))!.statut).toBe("fait");
    const routines = await store.listEntries(ALICE, "list-routines");
    expect(routines.map((e) => [e.titre, e.fields])).toEqual([
      ["Une vieille routine", expect.objectContaining({ rythme: "quotidien" })],
      ["Marcher 30 minutes", expect.objectContaining({ rythme: "jours", fois: null, jours: [1, 3, 5], recompenseId: "entry-concert", palier: 12 })],
      ["Méditer", expect.objectContaining({ rythme: "quotidien", jours: [], recompenseId: null, palier: null })],
    ]);
    // the page's state is the server's
    for (const e of [...goals2027, ...routines]) {
      const page = Object.values(state.entries).flat().find((x) => x.id === e.id)!;
      expect([page.titre, page.statut, page.fields]).toEqual([e.titre, e.statut, e.fields]);
    }
    // the agenda shows the year: the deadlines, the dated step, the new routines, their reward to unlock
    const lines = agenda(state, "2026-12-28").map((l: { kind: string; titre: string }) => `${l.kind}:${l.titre}`);
    expect(lines).toEqual(expect.arrayContaining(["echeance:Lire 12 livres", "echeance:Apprendre la guitare", "etape:Les accords", "routine:Marcher 30 minutes", "routine:Méditer", "recompense:Un concert"]));
    expect(lines).not.toContain("routine:Une vieille routine");
  });

  it("makes no list it does not need, and reuses the year's list", () => {
    const own: List = { id: "list-2027", kind: "objectifs", name: "Objectifs 2027", position: 0 };
    const state: State = { lists: [own], entries: { [own.id]: [] } };
    const none = { year: 2027, step: 4, review: {}, resolutions: [], routines: [], stop: [] };
    expect(yearEvents(state, none, () => "x")).toEqual([]);
    const one = { ...none, resolutions: [{ titre: "Lire", cible: 3, unite: "livres", echeance: "", etapes: [], recompenseId: null }] };
    const events = yearEvents(state, one, () => "new-id-001");
    expect(events).toEqual([{ type: "entry.create", listId: "list-2027", entry: { id: "new-id-001", titre: "Lire", tags: ["2027"], fields: { cible: 3, unite: "livres", echeance: "2027-12-31", etapes: [], recompenseId: null } } }]);
    // a carried goal whose reward was deleted carries no link
    const old = entry("goal-old", "list-2026", "objectifs", "Vieux", { cible: 2, echeance: "2026-06-01", recompenseId: "entry-gone" });
    const withOld: State = { lists: [own, { id: "list-2026", kind: "objectifs", name: "Objectifs 2026", position: 1 }], entries: { [own.id]: [], "list-2026": [old] } };
    const carried: Ev[] = yearEvents(withOld, { ...none, review: { "goal-old": { etat: "en-cours", reporter: true }, "goal-gone": { etat: "atteint", reporter: true } } }, () => "new-id-002");
    expect(carried).toHaveLength(1);
    expect(carried[0]!.entry!.fields.recompenseId).toBeNull();
  });
});
