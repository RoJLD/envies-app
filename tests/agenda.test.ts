// The calendar (SPEC §4.1, wi-envies-calendar): goals' dated steps, the external events other apps publish on the
// hub's bus (hub/<app>/etat/agenda, version 1; Radar's side is radar wi-radar-calendar-events), and the page's agenda:
// its lines (what, when, under what condition, for which reward and why), its sections and its filters. Today is
// Tuesday 2026-12-08.
import { describe, expect, it } from "vitest";
import { agendaOf, agendaTopic, AGENDA_SOURCES, ExternalAgenda, externalItemOf } from "../src/bus/agenda.ts";
import { connectRewards } from "../src/bus/rewards.ts";
import { checkFields, InputError } from "../src/core/model.ts";
import {
  agenda,
  AGENDA_KINDS,
  agendaSections,
  fieldsOf,
  KIND_FIELDS,
  monthEnd,
  nextSlot,
  readHidden,
  unlockDate,
  whenLabel,
} from "../web/logic.js";
import { FakeBroker } from "./fake-mqtt.ts";
import { ALICE, memoryStore, NOW, testApp } from "./helpers.ts";

const TODAY = "2026-12-08";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("a goal's dated steps", () => {
  it("takes an optional date on a step, kept only when set", () => {
    const f = checkFields("objectifs", { etapes: [{ texte: "Choisir", date: "2026-12-20" }, "Lire", { texte: "Finir", date: "" }] });
    expect(f.etapes).toEqual([{ texte: "Choisir", fait: false, date: "2026-12-20" }, { texte: "Lire", fait: false }, { texte: "Finir", fait: false }]);
    expect(() => checkFields("objectifs", { etapes: [{ texte: "x", date: "2026-13-01" }] })).toThrow(InputError);
    expect(KIND_FIELDS.objectifs.find((d: { key: string }) => d.key === "etapes")).toMatchObject({ type: "steps", dated: true });
  });

  it("keeps a step's date through the API", async () => {
    const { call } = await testApp();
    const list = await (await call("POST", "/api/lists", { kind: "objectifs", name: "Objectifs" })).json();
    const g = await (await call("POST", `/api/lists/${list.id}/entries`, { titre: "Guitare", fields: { etapes: [{ texte: "Un morceau", date: "2027-01-15" }] } })).json();
    const ticked = await (await call("PATCH", `/api/entries/${g.id}`, { progress: { step: 0, fait: true } })).json();
    expect(ticked.fields.etapes).toEqual([{ texte: "Un morceau", fait: true, date: "2027-01-15" }]);
  });
});

describe("the external events (hub/<app>/etat/agenda, version 1)", () => {
  const msg = (items: unknown[], extra: Record<string, unknown> = {}) => ({ version: 1, data: { items, updatedAt: "2026-12-08T09:00:00Z", ...extra } });

  it("takes a well-formed item, and sets aside the rest", () => {
    expect(externalItemOf({ id: "ep-1", date: "2026-12-10", heure: "21:00", titre: "Une série, S2E5", genre: "épisode", lien: "https://example.org/x" })).toEqual({
      id: "ep-1",
      date: "2026-12-10",
      heure: "21:00",
      titre: "Une série, S2E5",
      genre: "épisode",
      detail: null,
      lien: "https://example.org/x",
    });
    expect(externalItemOf({ id: "x", date: "2026-12-10", titre: "t", heure: "25:00", lien: "javascript:alert(1)" })).toMatchObject({ heure: null, lien: null });
    expect(externalItemOf({ id: "x", date: "2026-12-10", titre: "t", lien: "pas un lien" })).toMatchObject({ lien: null });
    for (const bad of [null, [], "x", { date: "2026-12-10", titre: "t" }, { id: "x", date: "2026-02-30", titre: "t" }, { id: "x", date: "2026-12-10" }, { id: "x", date: "2026-12-10", titre: "t".repeat(201) }]) {
      expect(externalItemOf(bad)).toBeNull();
    }
  });

  it("reads a version 1 message: its items in date order, duplicates and bad ones set aside", () => {
    const got = agendaOf(msg([{ id: "b", date: "2026-12-12", titre: "B" }, { id: "a", date: "2026-12-10", heure: "20:00", titre: "A" }, { id: "a", date: "2026-12-11", titre: "A2" }, { titre: "no id" }]));
    expect(got).toEqual({ items: [expect.objectContaining({ id: "a" }), expect.objectContaining({ id: "b" })], updatedAt: "2026-12-08T09:00:00Z", setAside: 2 });
    expect(agendaOf({ version: 2, data: { items: [] } })).toBe("not version 1");
    expect(agendaOf(null)).toBe("not version 1");
    expect(agendaOf({ version: 1, data: {} })).toBe("data.items missing");
    const many = agendaOf(msg(Array.from({ length: 502 }, (_, i) => ({ id: `e-${i}`, date: "2026-12-10", titre: "x" }))));
    expect(typeof many !== "string" && [many.items.length, many.setAside]).toEqual([500, 2]);
  });

  it("keeps each source's last good state", () => {
    const a = new ExternalAgenda();
    expect(a.receive("zeta", msg([{ id: "z", date: "2026-12-09", titre: "Z" }]), "t1")).toBeNull();
    expect(a.receive("radar", msg([{ id: "r", date: "2026-12-09", titre: "R" }]), "t2")).toBeNull();
    expect(a.receive("radar", { version: 3 }, "t3")).toBe("not version 1");
    expect(a.list().map((s) => [s.app, s.receivedAt, s.items.length])).toEqual([
      ["radar", "t2", 1],
      ["zeta", "t1", 1],
    ]);
    expect(AGENDA_SOURCES).toEqual(["radar"]);
    // attached with its defaults: each source's topic, unsubscribed together
    const subscribed: string[] = [];
    const off = a.attach({
      subscribe: (filter, fn) => {
        subscribed.push(filter);
        fn({ topic: filter, msg: null, ok: false, errors: [] });
        return () => subscribed.splice(subscribed.indexOf(filter), 1);
      },
    });
    expect(subscribed).toEqual(["hub/radar/etat/agenda"]);
    off();
    expect(subscribed).toEqual([]);
    expect(agendaTopic("radar")).toBe("hub/radar/etat/agenda");
  });

  it("is read from the bus on the reward pool's connection, and answered at GET /api/agenda/externes", async () => {
    const store = await memoryStore();
    const broker = new FakeBroker();
    const agendaCache = new ExternalAgenda();
    const lines: string[] = [];
    // Radar's retained state, there before Envies connects
    broker.route("hub/radar/etat/agenda", JSON.stringify({ type: "etat/agenda", source: "radar", ts: NOW.toISOString(), version: 1, data: { items: [{ id: "ch-1", date: "2026-12-11", titre: "Un manga, chapitre 120", genre: "chapitre" }], updatedAt: NOW.toISOString() } }), true);
    const link = await connectRewards({ env: { HUB_BUS_URL: "mqtt://127.0.0.1:1883", HUB_BUS_PASSWORD: ["fake", "value"].join("-") }, mqtt: broker.mqtt, store, userId: ALICE, log: (l) => lines.push(l), now: () => NOW, debounceMs: 5, agenda: agendaCache });
    await tick(5);
    expect(agendaCache.list()).toEqual([{ app: "radar", updatedAt: NOW.toISOString(), receivedAt: NOW.toISOString(), setAside: 0, items: [expect.objectContaining({ id: "ch-1", genre: "chapitre" })] }]);
    broker.send("hub/radar/etat/agenda", { type: "etat/agenda", source: "radar", ts: NOW.toISOString(), version: 9, data: {} });
    broker.send("hub/radar/etat/agenda", "{not json");
    expect(lines.filter((l) => l.includes("agenda set aside"))).toHaveLength(2);
    expect(agendaCache.list()[0]!.items).toHaveLength(1);
    await link.close();
    expect([...broker.clients]).toHaveLength(0);

    const { call } = await testApp();
    expect(await (await call("GET", "/api/agenda/externes")).json()).toEqual({ sources: [], bus: { available: false, connected: false, why: "no bus on this host" } });
    expect((await call("GET", "/api/agenda/externes", undefined, null)).status).toBe(401);
  });
});

// --- the page's agenda (web/logic.js) ---

type E = { id: string; listId: string; kind: string; titre: string; statut: string; recompense: boolean; fields: Record<string, unknown> };
const e = (id: string, kind: string, titre: string, fields: Record<string, unknown> = {}, extra: Partial<E> = {}): E => ({
  id,
  listId: `list-${kind}`,
  kind,
  titre,
  statut: "ouvert",
  recompense: false,
  fields: fieldsOf(kind, fields),
  ...extra,
});
const stateOf = (...entries: E[]) => ({ lists: [], entries: { all: entries } });

describe("the agenda's words and days", () => {
  it("says when", () => {
    expect(whenLabel(TODAY, TODAY)).toBe("aujourd'hui");
    expect(whenLabel("2026-12-09", TODAY, "21:30")).toBe("demain à 21 h 30");
    expect(whenLabel("2026-12-05", TODAY)).toBe("en retard de 3 j");
    expect(whenLabel("2026-12-16", TODAY)).toBe("mer. 16 déc.");
    expect(whenLabel("2027-01-03", TODAY)).toBe("dim. 3 janv. 2027");
    expect(whenLabel(TODAY, TODAY, "08:00")).toBe("aujourd'hui à 08 h 00");
    expect(whenLabel(null, TODAY)).toBe("sans date");
    expect(monthEnd(TODAY)).toBe("2026-12-31");
    expect(monthEnd("2028-02-10")).toBe("2028-02-29");
  });

  it("finds a routine's next slot and the earliest day its reward unlocks", () => {
    expect(nextSlot(fieldsOf("routines"), TODAY)).toEqual({ date: TODAY, condition: "chaque jour" });
    expect(nextSlot(fieldsOf("routines", { checkins: [TODAY] }), TODAY).date).toBe("2026-12-09");
    // Monday, Wednesday, Friday on a Tuesday: Wednesday
    expect(nextSlot(fieldsOf("routines", { rythme: "jours", jours: [1, 3, 5] }), TODAY)).toEqual({ date: "2026-12-09", condition: "lun, mer, ven" });
    expect(nextSlot(fieldsOf("routines", { rythme: "hebdo", fois: 3, checkins: ["2026-12-07"] }), TODAY)).toEqual({ date: "2026-12-13", condition: "encore 2 fois d'ici dimanche (1/3 cette semaine)" });
    expect(nextSlot(fieldsOf("routines", { rythme: "hebdo", fois: 1, checkins: ["2026-12-07"] }), TODAY).date).toBe("2026-12-20");
    // three days in a row so far (5, 6, 7), palier 5, today not done: today and tomorrow make five
    expect(unlockDate(fieldsOf("routines", { palier: 5, checkins: ["2026-12-05", "2026-12-06", "2026-12-07"] }), TODAY)).toBe("2026-12-09");
    expect(unlockDate(fieldsOf("routines", { palier: 2, checkins: ["2026-12-07", TODAY] }), TODAY)).toBe(TODAY);
    // two given days a week (Tuesday, Thursday), palier 3, nothing yet: Tue 8, Thu 10, Tue 15
    expect(unlockDate(fieldsOf("routines", { rythme: "jours", jours: [2, 4], palier: 3 }), TODAY)).toBe("2026-12-15");
    // twice a week, palier 2 weeks, this week has one: the second this week (Wed 9), then two next week (Tue 15)
    expect(unlockDate(fieldsOf("routines", { rythme: "hebdo", fois: 2, palier: 2, checkins: ["2026-12-07"] }), TODAY)).toBe("2026-12-15");
    expect(unlockDate(fieldsOf("routines"), TODAY)).toBeNull();
  });

  it("reads the hidden kinds kept on the device", () => {
    expect(readHidden('["routine","externe","nope"]')).toEqual(["routine", "externe"]);
    expect(readHidden("{bad")).toEqual([]);
    expect(readHidden(null)).toEqual([]);
    expect(readHidden('"routine"')).toEqual([]);
  });
});

describe("the agenda's lines", () => {
  const cinema = e("entry-cinema", "experiences", "Cinéma", {}, { recompense: true });
  const casque = e("entry-casque", "achats", "Casque", {}, { recompense: true });
  const lire = e("goal-lire", "objectifs", "Lire 12 livres", { cible: 12, actuel: 5, unite: "livres", echeance: "2026-12-31", recompenseId: "entry-casque", etapes: [{ texte: "Choisir", fait: false, date: "2026-12-05" }, { texte: "Le premier", fait: true, date: "2026-12-06" }, { texte: "Le dernier", fait: false, date: "2027-02-01" }] });
  const late = e("goal-late", "objectifs", "Ranger la cave", { etapes: [{ texte: "Trier", fait: false }], echeance: "2026-12-01" });
  const doneLate = e("goal-reached", "objectifs", "Courir 10 km", { cible: 10, actuel: 10, echeance: "2026-12-01" });
  const closed = e("goal-closed", "objectifs", "Fini", { echeance: "2026-12-20" }, { statut: "fait" });
  const marcher = e("routine-marcher", "routines", "Marcher", { palier: 5, recompenseId: "entry-cinema", checkins: ["2026-12-06", "2026-12-07"] });
  const radar = [{ app: "radar", updatedAt: null, receivedAt: "t", setAside: 0, items: [{ id: "ep", date: "2026-12-10", heure: "21:00", titre: "Une série, S2E5", genre: "épisode", detail: null, lien: "https://example.org/ep" }, { id: "old", date: "2026-12-01", heure: null, titre: "Passé", genre: null, detail: null, lien: null }] }];
  const lines = agenda(stateOf(cinema, casque, lire, late, doneLate, closed, marcher), TODAY, radar);
  const byKey = (k: string) => lines.find((l: { key: string }) => l.key === k);

  it("says what, when, under what condition, and for which reward", () => {
    expect(byKey("echeance:goal-lire")).toMatchObject({ kind: "echeance", date: "2026-12-31", quand: "jeu. 31 déc.", titre: "Lire 12 livres", condition: "échéance · 5/12 livres", recompense: "« Casque » une fois atteint", late: false, listId: "list-objectifs", entryId: "goal-lire" });
    expect(byKey("etape:goal-lire:0")).toMatchObject({ kind: "etape", titre: "Choisir", condition: "étape de « Lire 12 livres »", recompense: "« Casque » au bout de l'objectif", late: true, quand: "en retard de 3 j" });
    expect(byKey("etape:goal-lire:1")).toBeUndefined();
    expect(byKey("etape:goal-lire:2")).toMatchObject({ date: "2027-02-01", late: false });
    expect(byKey("routine:routine-marcher")).toMatchObject({ kind: "routine", date: TODAY, condition: "chaque jour · série : 2 jours (record 2 jours)", recompense: "« Cinéma » à 5 jours d'affilée, encore 3 jours" });
    expect(byKey("recompense:routine-marcher")).toMatchObject({ kind: "recompense", titre: "Cinéma", date: "2026-12-10", quand: "au plus tôt jeu. 10 déc.", condition: "à 5 jours d'affilée de « Marcher » (série : 2 jours)", recompense: "pour la série de « Marcher »" });
    expect(byKey("recompense:goal-lire")).toMatchObject({ titre: "Casque", quand: "avant jeu. 31 déc.", condition: "quand « Lire 12 livres » sera atteint (42 %)", recompense: "pour l'objectif « Lire 12 livres »", late: false });
    expect(byKey("externe:radar:ep")).toMatchObject({ kind: "externe", titre: "Une série, S2E5", quand: "jeu. 10 déc. à 21 h 00", condition: "épisode", source: "Radar", lien: "https://example.org/ep", listId: null });
  });

  it("keeps a past line only when it is late, and leaves out what is closed", () => {
    expect(byKey("echeance:goal-late")).toMatchObject({ late: true, condition: "échéance · étapes 0/1" });
    expect(byKey("echeance:goal-reached")).toBeUndefined();
    expect(byKey("echeance:goal-closed")).toBeUndefined();
    expect(byKey("externe:radar:old")).toBeUndefined();
  });

  it("lays the lines in sections: late first, then today, this week, this month, later", () => {
    const sections = agendaSections(lines, TODAY) as { id: string; lines: { key: string }[] }[];
    expect(sections.map((s) => [s.id, s.lines.map((l) => l.key)])).toEqual([
      ["retard", ["echeance:goal-late", "etape:goal-lire:0"]],
      ["aujourdhui", ["routine:routine-marcher"]],
      ["semaine", ["recompense:routine-marcher", "externe:radar:ep"]],
      ["mois", ["echeance:goal-lire", "recompense:goal-lire"]],
      ["plus-tard", ["etape:goal-lire:2"]],
    ]);
    expect(agendaSections(lines, TODAY, ["routine", "recompense", "externe", "etape", "echeance"])).toEqual([]);
    expect(agendaSections(lines, TODAY, ["etape"]).flatMap((s: { lines: { kind: string }[] }) => s.lines.map((l) => l.kind))).not.toContain("etape");
    expect(Object.keys(AGENDA_KINDS)).toEqual(["echeance", "etape", "routine", "recompense", "externe"]);
  });

  it("puts a goal's reward without a deadline later, undated, and a past deadline's reward late", () => {
    const g = e("goal-nodate", "objectifs", "Apprendre", { cible: 3, recompenseId: "entry-casque" });
    const old = e("goal-old", "objectifs", "Vieux", { cible: 3, echeance: "2026-11-01", recompenseId: "entry-cinema" });
    const gone = e("goal-gone", "objectifs", "Sans récompense", { cible: 3, recompenseId: "entry-deleted" });
    const ls = agenda(stateOf(casque, cinema, g, old, gone), TODAY);
    expect(ls.find((l: { key: string }) => l.key === "recompense:goal-nodate")).toMatchObject({ date: null, quand: "sans date" });
    expect(ls.find((l: { key: string }) => l.key === "recompense:goal-old")).toMatchObject({ late: true });
    expect(ls.find((l: { key: string }) => l.key === "recompense:goal-gone")).toBeUndefined();
    const sections = agendaSections(ls, TODAY) as { id: string; lines: { key: string }[] }[];
    expect(sections.at(-1)).toMatchObject({ id: "plus-tard" });
    expect(sections.at(-1)!.lines.at(-1)).toMatchObject({ key: "recompense:goal-nodate" });
  });

  it("names an unlocked reward as such", () => {
    const unlocked = e("routine-u", "routines", "Lire", { palier: 1, recompenseId: "entry-cinema", debloque: "2026-12-07", checkins: ["2026-12-07"] });
    const ls = agenda(stateOf(cinema, unlocked), TODAY);
    expect(ls.find((l: { key: string }) => l.key === "routine:routine-u")).toMatchObject({ recompense: "« Cinéma » débloquée" });
    expect(ls.find((l: { key: string }) => l.key === "recompense:routine-u")).toBeUndefined();
  });
});
