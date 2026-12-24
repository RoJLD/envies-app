// Routines (SPEC §4.1, wi-envies-routines): the kind's fields, the check-ins (one a day, today or yesterday, undone
// today only), the streaks by rhythm (every day, given weekdays, N times an ISO week), and the reward a goal or a
// routine holds out of the pool until it is earned. Today is Tuesday 2026-12-08 (tests/helpers.ts NOW).
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrate, openSqlite } from "@hub/web-kit/store/sqlite";
import {
  addDays,
  applyProgress,
  checkFields,
  InputError,
  isoWeekday,
  localDay,
  moveFields,
  parseNewEntry,
  parseProgress,
  rewardEarned,
  settleReward,
  streaks,
  weekStart,
  type RoutinesFields,
} from "../src/core/model.ts";
import { ALICE, BOB, MIGRATIONS, memoryStore, testApp } from "./helpers.ts";

const TODAY = "2026-12-08"; // a Tuesday

function refused(fn: () => unknown, field: string, message?: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InputError);
    expect((e as InputError).field).toBe(field);
    if (message) expect((e as InputError).message).toContain(message);
    return;
  }
  throw new Error(`not refused: ${field}`);
}

const routine = (f: Partial<RoutinesFields> = {}): RoutinesFields => checkFields("routines", f);
/** The days from `from` to `to`, both included. */
function span(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

describe("a routine's fields", () => {
  it("takes a rhythm: every day by default, N times a week, or given weekdays", () => {
    expect(routine({ rythme: "hebdo", fois: 3 })).toMatchObject({ rythme: "hebdo", fois: 3 });
    expect(routine({ rythme: "jours", jours: [5, 1, 3, 1] })).toMatchObject({ rythme: "jours", jours: [1, 3, 5] });
    refused(() => routine({ rythme: "hebdo" }), "fields.fois", "weekly rhythm");
    refused(() => routine({ rythme: "hebdo", fois: 8 }), "fields.fois");
    refused(() => routine({ rythme: "hebdo", fois: 2.5 }), "fields.fois");
    refused(() => routine({ rythme: "jours" }), "fields.jours", "at least one day");
    refused(() => routine({ rythme: "jours", jours: [0] }), "fields.jours");
    refused(() => checkFields("routines", { jours: "lundi" }), "fields.jours");
    refused(() => checkFields("routines", { rythme: "mensuel" }), "fields.rythme");
  });

  it("keeps its check-ins sorted, each day once", () => {
    expect(routine({ checkins: ["2026-12-08", "2026-12-01", "2026-12-08"] }).checkins).toEqual(["2026-12-01", "2026-12-08"]);
    refused(() => checkFields("routines", { checkins: ["2026-02-30"] }), "fields.checkins[0]");
    refused(() => checkFields("routines", { checkins: [null] }), "fields.checkins[0]");
    refused(() => checkFields("routines", { checkins: "2026-12-08" }), "fields.checkins");
    refused(() => checkFields("routines", { checkins: Array.from({ length: 4001 }, () => TODAY) }), "fields.checkins");
  });

  it("names a streak reward with its palier", () => {
    expect(routine({ recompenseId: "entry-reward", palier: 7 })).toMatchObject({ recompenseId: "entry-reward", palier: 7, debloque: null });
    refused(() => routine({ recompenseId: "entry-reward" }), "fields.palier", "needs its streak");
    refused(() => routine({ recompenseId: "entry-reward", palier: 0 }), "fields.palier");
    refused(() => routine({ recompenseId: "x" }), "fields.recompenseId");
    expect(checkFields("objectifs", { recompenseId: "entry-reward" })).toMatchObject({ recompenseId: "entry-reward", debloque: null });
  });
});

describe("the days", () => {
  it("counts days in UTC, across the change of the clocks", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(isoWeekday("2026-12-07")).toBe(1);
    expect(isoWeekday("2026-12-13")).toBe(7);
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2027-01-01")).toBe("2026-12-28");
    expect(localDay(new Date(2026, 11, 8, 23, 59))).toBe("2026-12-08");
  });
});

describe("a check-in (one a day; undone that day only)", () => {
  it("is parsed as a move", () => {
    expect(parseProgress({ checkin: TODAY })).toEqual({ checkin: TODAY, fait: true });
    expect(parseProgress({ checkin: TODAY, fait: false })).toEqual({ checkin: TODAY, fait: false });
    refused(() => parseProgress({ checkin: "demain" }), "progress.checkin");
    refused(() => parseProgress({ checkin: null }), "progress.checkin");
    refused(() => parseProgress({ checkin: TODAY, add: 1 }), "progress", "add, set, step or checkin");
  });

  it("checks in today or yesterday, once", () => {
    const r = routine({ checkins: ["2026-12-01"] });
    const today = moveFields("routines", r, { checkin: TODAY, fait: true }, TODAY) as RoutinesFields;
    expect(today.checkins).toEqual(["2026-12-01", TODAY]);
    expect(moveFields("routines", today, { checkin: TODAY, fait: true }, TODAY)).toEqual(today);
    expect((moveFields("routines", today, { checkin: "2026-12-07", fait: true }, TODAY) as RoutinesFields).checkins).toEqual(["2026-12-01", "2026-12-07", TODAY]);
    refused(() => moveFields("routines", r, { checkin: "2026-12-09", fait: true }, TODAY), "progress.checkin", "a day to come");
    refused(() => moveFields("routines", r, { checkin: "2026-12-06", fait: true }, TODAY), "progress.checkin", "today or yesterday");
  });

  it("is undone today only", () => {
    const r = routine({ checkins: ["2026-12-07", TODAY] });
    expect((moveFields("routines", r, { checkin: TODAY, fait: false }, TODAY) as RoutinesFields).checkins).toEqual(["2026-12-07"]);
    refused(() => moveFields("routines", r, { checkin: "2026-12-07", fait: false }, TODAY), "progress.checkin", "only today's");
    // the day after, yesterday's check-in stays
    refused(() => moveFields("routines", r, { checkin: TODAY, fait: false }, "2026-12-09"), "progress.checkin");
    const none = routine();
    expect(moveFields("routines", none, { checkin: TODAY, fait: false }, TODAY)).toEqual(none);
  });

  it("is a routine's only: a goal refuses it, a routine refuses a goal's move", () => {
    refused(() => moveFields("objectifs", checkFields("objectifs", {}), { checkin: TODAY, fait: true }, TODAY), "progress", "only a routine");
    refused(() => applyProgress("routines", routine(), { checkin: TODAY, fait: true }), "progress", "only a routine");
    refused(() => moveFields("routines", routine(), { add: 1 }, TODAY), "progress", "only a goal");
  });
});

describe("the streaks, by rhythm", () => {
  it("every day: the days in a row; today still open does not break it", () => {
    expect(streaks(routine(), TODAY)).toEqual({ current: 0, best: 0, unit: "jour", today: false, week: null });
    const upToYesterday = routine({ checkins: span("2026-12-03", "2026-12-07") });
    expect(streaks(upToYesterday, TODAY)).toMatchObject({ current: 5, best: 5, today: false });
    expect(streaks({ ...upToYesterday, checkins: [...upToYesterday.checkins, TODAY] }, TODAY)).toMatchObject({ current: 6, best: 6, today: true });
    // a day missed (Monday): the streak starts again today
    const missed = routine({ checkins: [...span("2026-12-01", "2026-12-06"), TODAY] });
    expect(streaks(missed, TODAY)).toMatchObject({ current: 1, best: 6 });
    // yesterday missed and today not done yet: broken
    expect(streaks(routine({ checkins: span("2026-12-01", "2026-12-06") }), TODAY)).toMatchObject({ current: 0, best: 6 });
  });

  it("on given weekdays (Monday, Wednesday, Friday): those days in a row, the others count for nothing", () => {
    const mwf = (checkins: string[]) => routine({ rythme: "jours", jours: [1, 3, 5], checkins });
    // Mon 30 Nov, Wed 2, Fri 4, Mon 7: four in a row; Tuesday today is not a slot
    const four = mwf(["2026-11-30", "2026-12-02", "2026-12-04", "2026-12-07"]);
    expect(streaks(four, TODAY)).toMatchObject({ current: 4, best: 4, unit: "fois" });
    // a check-in on Tuesday (not a slot) neither adds nor breaks
    expect(streaks({ ...four, checkins: [...four.checkins, TODAY] }, TODAY)).toMatchObject({ current: 4, today: true });
    // Friday missed: the streak is Monday's alone
    expect(streaks(mwf(["2026-11-30", "2026-12-02", "2026-12-07"]), TODAY)).toMatchObject({ current: 1, best: 2 });
    // on Wednesday 9th, not done yet, the slot is open: still 4; on Thursday 10th, Wednesday missed: 0
    expect(streaks(four, "2026-12-09")).toMatchObject({ current: 4 });
    expect(streaks(four, "2026-12-10")).toMatchObject({ current: 0, best: 4 });
    // Monday missed and today Tuesday: broken, no grace for a past slot
    expect(streaks(mwf(["2026-12-02", "2026-12-04"]), TODAY)).toMatchObject({ current: 0, best: 2 });
  });

  it("N times a week: an ISO week (Monday to Sunday) counts once it holds N check-ins", () => {
    const thrice = (checkins: string[]) => routine({ rythme: "hebdo", fois: 3, checkins });
    // week of 23 Nov: 3; week of 30 Nov: 3 (its Sunday 6 Dec counts for it); this week (7 Dec): 1 so far, still open
    const r = thrice(["2026-11-23", "2026-11-25", "2026-11-29", "2026-11-30", "2026-12-02", "2026-12-06", "2026-12-07"]);
    expect(streaks(r, TODAY)).toEqual({ current: 2, best: 2, unit: "semaine", today: false, week: 1 });
    // two more this week: three weeks in a row
    expect(streaks({ ...r, checkins: [...r.checkins, TODAY, "2026-12-09"].sort() }, "2026-12-09")).toMatchObject({ current: 3, best: 3, week: 3 });
    // the week boundary: Sunday 6 Dec belongs to the week of 30 Nov, not to this one
    const boundary = thrice(["2026-11-30", "2026-12-01", "2026-12-06", "2026-12-07"]);
    expect(streaks(boundary, TODAY)).toMatchObject({ current: 1, week: 1 });
    // a week short of N breaks it: the week of 30 Nov had 2
    expect(streaks(thrice(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-30", "2026-12-01"]), TODAY)).toMatchObject({ current: 0, best: 1 });
    // next Monday, this week ended short: broken
    expect(streaks(r, "2026-12-14")).toMatchObject({ current: 0, best: 2, week: 0 });
  });
});

describe("a reward a goal or a routine holds (settleReward)", () => {
  const withReward = (checkins: string[]) => routine({ recompenseId: "entry-reward", palier: 3, checkins });

  it("unlocks a routine's reward at its palier, and keeps it unlocked", () => {
    const two = withReward(["2026-12-06", "2026-12-07"]);
    expect(rewardEarned("routines", two, TODAY)).toBe(false);
    expect(settleReward("routines", null, two, TODAY).debloque).toBeNull();
    const three = { ...two, checkins: [...two.checkins, TODAY] };
    const unlocked = settleReward("routines", two, three, TODAY);
    expect(unlocked.debloque).toBe(TODAY);
    // the next day without a check-in, and later broken: earned stays earned
    expect(settleReward("routines", unlocked, unlocked, "2026-12-12").debloque).toBe(TODAY);
  });

  it("takes it back the same day when the check-in that earned it is undone", () => {
    const unlocked = settleReward("routines", null, withReward(["2026-12-06", "2026-12-07", TODAY]), TODAY);
    const undone = moveFields("routines", unlocked, { checkin: TODAY, fait: false }, TODAY) as RoutinesFields;
    expect(settleReward("routines", unlocked, undone, TODAY).debloque).toBeNull();
  });

  it("locks again when the link changes, and ignores the client's debloque", () => {
    const unlocked = settleReward("routines", null, withReward(["2026-12-06", "2026-12-07", TODAY]), TODAY);
    expect(settleReward("routines", unlocked, { ...unlocked, palier: 10 }, TODAY).debloque).toBeNull();
    expect(settleReward("routines", unlocked, { ...unlocked, recompenseId: null, palier: null }, TODAY).debloque).toBeNull();
    expect(settleReward("routines", null, { ...withReward([]), debloque: "2026-01-01" }, TODAY).debloque).toBeNull();
  });

  it("unlocks a goal's reward once reached", () => {
    const goal = checkFields("objectifs", { cible: 2, actuel: 1, recompenseId: "entry-reward" });
    expect(settleReward("objectifs", null, goal, TODAY).debloque).toBeNull();
    expect(settleReward("objectifs", goal, applyProgress("objectifs", goal, { add: 1 }), TODAY).debloque).toBe(TODAY);
    expect(rewardEarned("jeux", checkFields("jeux", {}), TODAY)).toBe(false);
    const jeu = checkFields("jeux", {});
    expect(settleReward("jeux", null, jeu, TODAY)).toBe(jeu);
  });
});

describe("routines in the store", () => {
  async function setup() {
    const s = await memoryStore();
    const sorties = await s.createList(ALICE, { kind: "experiences", name: "Sorties" });
    const reward = (await s.createEntry(ALICE, sorties.id, parseNewEntry("experiences", { titre: "Cinéma", recompense: true, duree: 150 })))!;
    const list = await s.createList(ALICE, { kind: "routines", name: "Routines" });
    return { s, list, reward };
  }

  it("checks in a routine on the server's day, and refuses what the rules refuse", async () => {
    const { s, list } = await setup();
    const r = (await s.createEntry(ALICE, list.id, parseNewEntry("routines", { titre: "Marcher 30 minutes" })))!;
    expect(r.kind).toBe("routines");
    const done = await s.updateEntry(ALICE, r.id, { progress: { checkin: TODAY, fait: true } });
    expect((done!.fields as RoutinesFields).checkins).toEqual([TODAY]);
    await expect(s.updateEntry(ALICE, r.id, { progress: { checkin: "2026-12-07", fait: false } })).rejects.toThrow("only today's check-in can be undone");
    const undone = await s.updateEntry(ALICE, r.id, { progress: { checkin: TODAY, fait: false } });
    expect((undone!.fields as RoutinesFields).checkins).toEqual([]);
  });

  it("holds a streak reward out of the pool until the streak reaches its palier", async () => {
    const { s, list, reward } = await setup();
    const r = (await s.createEntry(ALICE, list.id, parseNewEntry("routines", { titre: "Méditer", fields: { recompenseId: reward.id, palier: 2, checkins: ["2026-12-06"] } })))!;
    expect(await s.rewardPool(ALICE)).toEqual([]);
    expect(await s.lockedRewards(ALICE)).toEqual([{ entryId: reward.id, titre: "Cinéma", liste: "Sorties", by: { entryId: r.id, titre: "Méditer", kind: "routines" } }]);
    // yesterday forgotten, then checked: two in a row with today still open
    const unlocked = await s.updateEntry(ALICE, r.id, { progress: { checkin: "2026-12-07", fait: true } });
    expect((unlocked!.fields as RoutinesFields).debloque).toBe(TODAY);
    expect((await s.rewardPool(ALICE)).map((p) => p.titre)).toEqual(["Cinéma"]);
    expect(await s.lockedRewards(ALICE)).toEqual([]);
    // a debloque sent by the page is not taken
    await s.updateEntry(ALICE, r.id, { fields: { debloque: null } });
    expect(((await s.getEntry(ALICE, r.id))!.fields as RoutinesFields).debloque).toBe(TODAY);
  });

  it("holds a goal's reward until the goal is reached", async () => {
    const { s, reward } = await setup();
    const goals = await s.createList(ALICE, { kind: "objectifs", name: "Objectifs" });
    const g = (await s.createEntry(ALICE, goals.id, parseNewEntry("objectifs", { titre: "Lire 2 livres", fields: { cible: 2, recompenseId: reward.id } })))!;
    expect(await s.rewardPool(ALICE)).toEqual([]);
    await s.updateEntry(ALICE, g.id, { progress: { add: 2 } });
    expect((await s.rewardPool(ALICE)).map((p) => p.entryId)).toEqual([reward.id]);
    // deleting the goal would free it too; unlinking a locked one frees it
    const g2 = (await s.createEntry(ALICE, goals.id, parseNewEntry("objectifs", { titre: "Courir", fields: { cible: 5, recompenseId: reward.id } })))!;
    expect(await s.rewardPool(ALICE)).toEqual([]);
    await s.updateEntry(ALICE, g2.id, { fields: { recompenseId: null } });
    expect(await s.rewardPool(ALICE)).toHaveLength(1);
  });

  it("takes as a reward only another entry of the user's", async () => {
    const { s, list, reward } = await setup();
    const bobs = await s.createList(BOB, { kind: "jeux", name: "Jeux" });
    const bobEntry = (await s.createEntry(BOB, bobs.id, parseNewEntry("jeux", { titre: "De Bob", recompense: true })))!;
    await expect(s.createEntry(ALICE, list.id, parseNewEntry("routines", { titre: "x", fields: { recompenseId: bobEntry.id, palier: 3 } }))).rejects.toThrow("another entry of yours");
    await expect(s.createEntry(ALICE, list.id, parseNewEntry("routines", { titre: "x", fields: { recompenseId: "entry-nowhere", palier: 3 } }))).rejects.toThrow("another entry of yours");
    const r = (await s.createEntry(ALICE, list.id, parseNewEntry("routines", { titre: "x" })))!;
    await expect(s.updateEntry(ALICE, r.id, { fields: { recompenseId: r.id, palier: 3 } })).rejects.toThrow("another entry of yours");
    expect((await s.updateEntry(ALICE, r.id, { fields: { recompenseId: reward.id, palier: 3 } }))!.fields).toMatchObject({ recompenseId: reward.id });
  });
});

describe("routines through the API and the outbox", () => {
  it("checks in by PATCH and by an event; an undo of another day is refused", async () => {
    const { call } = await testApp();
    const list = await (await call("POST", "/api/lists", { kind: "routines", name: "Routines" })).json();
    expect(list.kind).toBe("routines");
    const r = await (await call("POST", `/api/lists/${list.id}/entries`, { titre: "Étirements", fields: { rythme: "jours", jours: [2, 4] } })).json();
    const res = await call("PATCH", `/api/entries/${r.id}`, { progress: { checkin: TODAY } });
    expect((await res.json()).fields.checkins).toEqual([TODAY]);
    const bad = await call("PATCH", `/api/entries/${r.id}`, { fields: { rythme: "hebdo" } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "a weekly rhythm needs fields.fois, 1 to 7 times", field: "fields.fois" });
    const events = [
      { id: "ev-yesterday", type: "entry.update", entryId: r.id, patch: { progress: { checkin: "2026-12-07" } } },
      { id: "ev-undo-yesterday", type: "entry.update", entryId: r.id, patch: { progress: { checkin: "2026-12-07", fait: false } } },
    ];
    const { results } = await (await call("POST", "/api/events", { events })).json();
    expect(results).toEqual([
      { id: "ev-yesterday", status: "applied" },
      { id: "ev-undo-yesterday", status: "refused", error: "only today's check-in can be undone" },
    ]);
    expect((await (await call("GET", `/api/entries/${r.id}`)).json()).fields.checkins).toEqual(["2026-12-07", TODAY]);
  });
});

describe("the migration 0003 (the routines kind)", () => {
  it("keeps every list, entry and pick of a store made before it, and takes the new kind", () => {
    const dir = mkdtempSync(join(tmpdir(), "envies-mig-"));
    try {
      for (const f of ["0001_init.sql", "0002_accounts.sql"]) copyFileSync(join(MIGRATIONS, f), join(dir, f));
      const db = openSqlite(":memory:");
      expect(migrate(db, dir)).toEqual(["0001_init.sql", "0002_accounts.sql"]);
      db.exec(`INSERT INTO users (id, display_name, created_at) VALUES ('user-alice', 'Alice', 'x');
        INSERT INTO lists (id, user_id, kind, name, position, created_at, updated_at) VALUES ('list-1', 'user-alice', 'jeux', 'Jeux', 0, 'x', 'x');
        INSERT INTO entries (id, list_id, user_id, titre, fields, created_at, updated_at) VALUES ('entry-1', 'list-1', 'user-alice', 'Une partie', '{}', 'x', 'x');
        INSERT INTO picks (event_id, entry_id, user_id, picked_at) VALUES ('pick-1', 'entry-1', 'user-alice', 'x');`);
      expect(() => db.exec("INSERT INTO lists (id, user_id, kind, name, created_at, updated_at) VALUES ('list-r', 'user-alice', 'routines', 'R', 'x', 'x')")).toThrow();
      expect(migrate(db, MIGRATIONS)).toEqual(["0003_routines.sql"]);
      expect(db.prepare("SELECT id FROM entries").all()).toEqual([{ id: "entry-1" }]);
      expect(db.prepare("SELECT event_id FROM picks").all()).toEqual([{ event_id: "pick-1" }]);
      db.exec("INSERT INTO lists (id, user_id, kind, name, created_at, updated_at) VALUES ('list-r', 'user-alice', 'routines', 'R', 'x', 'x')");
      // the references follow the new tables: a list's deletion still takes its entries and their picks
      expect(() => db.exec("INSERT INTO entries (id, list_id, user_id, titre, created_at, updated_at) VALUES ('entry-x', 'list-nowhere', 'user-alice', 'x', 'x', 'x')")).toThrow(/FOREIGN KEY/);
      db.exec("DELETE FROM lists WHERE id = 'list-1'");
      expect(db.prepare("SELECT COUNT(*) AS n FROM picks").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => (r as { name: string }).name)).toEqual(
        expect.arrayContaining(["entries_list", "entries_reward", "lists_user", "picks_user"]),
      );
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
