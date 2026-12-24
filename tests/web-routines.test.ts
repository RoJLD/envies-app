// Routines on the page (web/logic.js, SPEC §4.1): the page's streaks, check-ins and reward unlock are the server's
// (src/core/model.ts), so what the page shows at once is what the server then stores; and what a routine's row says.
import { describe, expect, it } from "vitest";
import {
  applyLocal,
  applyProgress as pageProgress,
  fieldsOf,
  KIND_FIELDS,
  lockedRewards,
  newEntryEvent,
  newListEvent,
  progressEvent,
  rewardChoices,
  rewardCondition,
  rhythmLabel,
  routineProblem,
  rowChecked,
  settleReward as pageSettle,
  streakCount,
  streaks as pageStreaks,
  summary,
  togglePatch,
  updateEntryEvent,
} from "../web/logic.js";
import { checkFields, InputError, moveFields, settleReward, streaks, type RoutinesFields } from "../src/core/model.ts";
import { ALICE, testApp } from "./helpers.ts";

const TODAY = "2026-12-08";
const T = "2026-12-08T10:00:00.000Z";
type State = { lists: { id: string; kind: string }[]; entries: Record<string, { id: string; kind: string; titre: string; statut: string; recompense: boolean; fields: Record<string, unknown> }[]> };
const local = applyLocal as unknown as (s: State, e: object, now?: string) => State;
let n = 0;
const newId = () => `page-${String(++n).padStart(4, "0")}`;

const CASES: Partial<RoutinesFields>[] = [
  {},
  { checkins: ["2026-12-05", "2026-12-06", "2026-12-07"] },
  { checkins: ["2026-12-01", "2026-12-02", "2026-12-04", "2026-12-07", "2026-12-08"] },
  { rythme: "jours", jours: [1, 3, 5], checkins: ["2026-11-30", "2026-12-02", "2026-12-04", "2026-12-07", "2026-12-08"] },
  { rythme: "jours", jours: [2], checkins: ["2026-11-24", "2026-12-01"] },
  { rythme: "hebdo", fois: 2, checkins: ["2026-11-23", "2026-11-29", "2026-11-30", "2026-12-06", "2026-12-07"] },
  { rythme: "hebdo", fois: 7, checkins: ["2026-12-07"] },
];
const DAYS = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-14", "2027-01-04"];

describe("the page's routines are the server's", () => {
  it("counts the same streaks, whatever the rhythm and the day", () => {
    for (const c of CASES) {
      const f = checkFields("routines", c);
      for (const day of DAYS) expect(pageStreaks(f, day), `${JSON.stringify(c)} on ${day}`).toEqual(streaks(f, day));
    }
  });

  it("checks in and undoes as the server does, null where it refuses", () => {
    const r = checkFields("routines", { checkins: ["2026-12-07"] });
    const moves = [
      { checkin: TODAY, fait: true },
      { checkin: "2026-12-07", fait: true },
      { checkin: "2026-12-06", fait: true },
      { checkin: "2026-12-09", fait: true },
      { checkin: "2026-12-07", fait: false },
      { checkin: TODAY, fait: false },
    ];
    for (const p of moves) {
      let server: unknown;
      try {
        server = moveFields("routines", r, p, TODAY);
      } catch (e) {
        expect(e).toBeInstanceOf(InputError);
        server = null;
      }
      expect(pageProgress({ kind: "routines", fields: r }, p, TODAY), JSON.stringify(p)).toEqual(server);
    }
    expect(pageProgress({ kind: "objectifs", fields: fieldsOf("objectifs") }, { checkin: TODAY, fait: true }, TODAY)).toBeNull();
  });

  it("settles a reward's unlock as the server does", () => {
    const before = checkFields("routines", { recompenseId: "entry-reward", palier: 2, checkins: ["2026-12-07"] });
    const after = { ...before, checkins: ["2026-12-07", TODAY] };
    expect(pageSettle("routines", before, after, TODAY)).toEqual(settleReward("routines", before, after, TODAY));
    const unlocked = settleReward("routines", before, after, TODAY);
    expect(pageSettle("routines", unlocked, before, TODAY)).toEqual(settleReward("routines", unlocked, before, TODAY));
    expect(pageSettle("routines", unlocked, { ...unlocked, palier: 5 }, TODAY)).toEqual(settleReward("routines", unlocked, { ...unlocked, palier: 5 }, TODAY));
    const goal = checkFields("objectifs", { cible: 1, recompenseId: "entry-reward" });
    expect(pageSettle("objectifs", goal, { ...goal, actuel: 1 }, TODAY)).toEqual(settleReward("objectifs", goal, { ...goal, actuel: 1 }, TODAY));
    const jeu = checkFields("jeux", {});
    expect(pageSettle("jeux", null, jeu, TODAY)).toBe(jeu);
  });

  it("makes events the server applies the same way: check-ins, and the reward unlocked at once", async () => {
    const { call, store } = await testApp();
    const sorties = newListEvent("experiences", "Sorties", newId);
    const reward = newEntryEvent(sorties.list.id, { titre: "Cinéma", recompense: true }, newId);
    const routines = newListEvent("routines", "Routines", newId);
    const r = newEntryEvent(routines.list.id, { titre: "Marcher", fields: { recompenseId: reward.entry.id, palier: 2 } }, newId);
    const events = [
      sorties,
      reward,
      routines,
      r,
      progressEvent(r.entry.id, { checkin: "2026-12-07", fait: true }),
      progressEvent(r.entry.id, { checkin: TODAY, fait: true }),
      updateEntryEvent(r.entry.id, { titre: "Marcher 30 min" }),
    ].map((e, i) => ({ ...e, id: `ev-${i}`, at: T }));
    let s: State = { lists: [], entries: {} };
    for (const e of events) s = local(s, e, T);
    const page = s.entries[routines.list.id]![0]!;
    expect(page.fields).toMatchObject({ checkins: ["2026-12-07", TODAY], debloque: TODAY });
    const { results } = await (await call("POST", "/api/events", { events })).json();
    expect(results.every((x: { status: string }) => x.status === "applied")).toBe(true);
    expect((await store.getEntry(ALICE, r.entry.id))!.fields).toEqual(page.fields);
    expect(lockedRewards(s)).toEqual([]);
  });
});

describe("what a routine's row says", () => {
  const entry = (fields: Partial<RoutinesFields> = {}, extra: Record<string, unknown> = {}) => ({ id: "r", kind: "routines", titre: "Marcher", statut: "ouvert", recompense: false, duree: null, fields: fieldsOf("routines", fields), ...extra });

  it("ticks its box for today's check-in, and the box checks in or undoes today", () => {
    expect(rowChecked(entry(), TODAY)).toBe(false);
    expect(rowChecked(entry({ checkins: [TODAY] }), TODAY)).toBe(true);
    expect(rowChecked(entry({}, { statut: "fait" }), TODAY)).toBe(true);
    expect(rowChecked({ kind: "jeux", statut: "ouvert", fields: {} }, TODAY)).toBe(false);
    expect(togglePatch(entry() as never, TODAY)).toEqual({ progress: { checkin: TODAY, fait: true } });
    expect(togglePatch(entry({ checkins: [TODAY] }) as never, TODAY)).toEqual({ progress: { checkin: TODAY, fait: false } });
  });

  it("says its rhythm and counts its streak in French", () => {
    expect(rhythmLabel({})).toBe("chaque jour");
    expect(rhythmLabel({ rythme: "hebdo", fois: 3 })).toBe("3 fois par semaine");
    expect(rhythmLabel({ rythme: "jours", jours: [1, 3, 5] })).toBe("lun, mer, ven");
    expect(rhythmLabel({ rythme: "jours", jours: [] })).toBe("aucun jour");
    expect(summary(entry({ rythme: "hebdo", fois: 2 }))).toBe("2 fois par semaine");
    expect(streakCount(1, "jour")).toBe("1 jour");
    expect(streakCount(3, "semaine")).toBe("3 semaines");
    expect(streakCount(4, "fois")).toBe("4 fois");
    expect(streakCount(0, "jour")).toBe("0 jour");
  });

  it("says in French what the server would refuse in its rhythm", () => {
    expect(routineProblem({})).toBeNull();
    expect(routineProblem({ rythme: "hebdo", fois: null })).toContain("Combien de fois");
    expect(routineProblem({ rythme: "hebdo", fois: 9 })).toContain("Combien de fois");
    expect(routineProblem({ rythme: "jours", jours: [] })).toContain("au moins un jour");
    expect(routineProblem({ palier: 0 })).toContain("série");
    expect(routineProblem({ recompenseId: "entry-reward", palier: null })).toContain("d'affilée");
    for (const bad of [{ rythme: "hebdo" }, { rythme: "jours" }, { recompenseId: "entry-reward" }]) {
      expect(routineProblem(bad)).not.toBeNull();
      expect(() => checkFields("routines", bad)).toThrow(InputError);
    }
  });

  it("lists the rewards still locked with their condition, and the entries a reward can be", () => {
    const reward = { id: "entry-cinema", kind: "experiences", titre: "Cinéma", statut: "ouvert", recompense: true, fields: {} };
    const routine = { ...entry({ recompenseId: "entry-cinema", palier: 5, checkins: ["2026-12-07"] }), titre: "Méditer" };
    const goal = { id: "g", kind: "objectifs", titre: "Lire 4 livres", statut: "ouvert", recompense: false, fields: fieldsOf("objectifs", { cible: 4, actuel: 1, recompenseId: "entry-gone" }) };
    const done = { ...entry({ recompenseId: "entry-cinema", palier: 1, debloque: TODAY }), id: "r2" };
    const state = { lists: [], entries: { a: [reward], b: [routine, done], c: [goal] } };
    const locked = lockedRewards(state);
    expect(locked.map((l: { holder: { id: string }; reward: { id: string } | null }) => [l.holder.id, l.reward?.id ?? null])).toEqual([
      ["r", "entry-cinema"],
      ["g", null],
    ]);
    expect(rewardCondition(routine, TODAY)).toBe("à 5 jours d'affilée de « Méditer » (série : 1 jour)");
    expect(rewardCondition(goal, TODAY)).toBe("quand « Lire 4 livres » sera atteint (25 %)");
    expect(rewardCondition({ ...goal, fields: fieldsOf("objectifs") }, TODAY)).toBe("quand « Lire 4 livres » sera atteint");
    expect(rewardChoices(state, "r").map((e: { id: string }) => e.id)).toEqual(["entry-cinema"]);
    expect(rewardChoices(state, "entry-cinema")).toEqual([]);
  });

  it("edits the rhythm, the days and the reward of a routine, and a goal's reward", () => {
    expect(KIND_FIELDS.routines.map((d: { key: string; type: string }) => [d.key, d.type])).toEqual([
      ["rythme", "select"],
      ["fois", "number"],
      ["jours", "weekdays"],
      ["recompenseId", "reward"],
      ["palier", "number"],
    ]);
    expect(KIND_FIELDS.objectifs.at(-1)).toMatchObject({ key: "recompenseId", type: "reward" });
  });
});
