// Envies' model (SPEC §2): seven kinds of lists, entries with common fields, and each kind's own fields in a versioned
// JSON object the core checks here, so a new kind needs no migration (ADR « Envies' data model »). Pure functions:
// no store, no host; the store and the routes call them on every write.

export const KINDS = ["courses", "achats", "jeux", "experiences", "voyages", "objectifs", "routines"] as const;
export type Kind = (typeof KINDS)[number];

export const PRIORITIES = ["haute", "normale", "basse"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATUSES = ["ouvert", "fait", "abandonne"] as const;
export type Status = (typeof STATUSES)[number];

export const GAME_STATUSES = ["a-jouer", "en-cours", "fini", "abandonne"] as const;
export type GameStatus = (typeof GAME_STATUSES)[number];

/** A routine's rhythm (SPEC §4.1): every day, N times a week, or on given weekdays. */
export const RHYTHMS = ["quotidien", "hebdo", "jours"] as const;
export type Rhythm = (typeof RHYTHMS)[number];

/** The version of each kind's fields written today; an older row is upgraded on read (`readFields`). */
export const FIELDS_VERSION = 1;

/** A checklist's line: a trip's ideas, a goal's steps; a step may be dated (YYYY-MM-DD), a milestone in the agenda. */
export interface Step {
  texte: string;
  fait: boolean;
  date?: string;
}

export interface CoursesFields {
  quantite: string | null;
  rayon: string | null;
  magasin: string | null;
  coche: boolean;
  /** Comes back unchecked when the list is cleared, instead of leaving it. */
  recurrent: boolean;
}
export interface AchatsFields {
  /** Indicative price, in euros. */
  prix: number | null;
  pourQuand: string | null;
}
export interface JeuxFields {
  plateforme: string | null;
  statut: GameStatus;
  /** Estimated length, in hours. */
  dureeEstimee: number | null;
}
export interface ExperiencesFields {
  ou: string | null;
  avecQui: string | null;
  saison: string | null;
}
export interface VoyagesFields {
  destination: string | null;
  periode: string | null;
  idees: Step[];
}
export interface ObjectifsFields {
  cible: number | null;
  actuel: number;
  unite: string | null;
  /** YYYY-MM-DD. */
  echeance: string | null;
  etapes: Step[];
  /** The reward the goal unlocks once reached: another entry of the user's, held out of the pool until then. */
  recompenseId: string | null;
  /** The day the reward unlocked (YYYY-MM-DD), set by the store (`settleReward`), never by the client. */
  debloque: string | null;
}
export interface RoutinesFields {
  rythme: Rhythm;
  /** `hebdo`: the check-ins a week needs, 1 to 7. */
  fois: number | null;
  /** `jours`: the ISO weekdays, 1 (Monday) to 7 (Sunday), sorted. */
  jours: number[];
  /** The days checked in (YYYY-MM-DD), sorted, each once. */
  checkins: string[];
  /** The streak reward: the entry unlocked at `palier` slots in a row (days, weeks or given days). */
  recompenseId: string | null;
  palier: number | null;
  /** The day the reward unlocked, set by the store. */
  debloque: string | null;
}

export interface FieldsOf {
  courses: CoursesFields;
  achats: AchatsFields;
  jeux: JeuxFields;
  experiences: ExperiencesFields;
  voyages: VoyagesFields;
  objectifs: ObjectifsFields;
  routines: RoutinesFields;
}
export type AnyFields = FieldsOf[Kind];

export interface List {
  id: string;
  kind: Kind;
  name: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Entry {
  id: string;
  listId: string;
  kind: Kind;
  titre: string;
  note: string | null;
  lien: string | null;
  tags: string[];
  priorite: Priority;
  statut: Status;
  recompense: boolean;
  /** How long the reward takes, in minutes. */
  duree: number | null;
  position: number;
  fields: AnyFields;
  createdAt: string;
  updatedAt: string;
}

/** A refused input: the field it is about and why, answered as a 400. */
export class InputError extends Error {
  constructor(
    public readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "InputError";
  }
}

export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

/** The body as an object, or an InputError. */
export function objectOf(v: unknown, field = "body"): Obj {
  if (!isObj(v)) throw new InputError(field, `${field} must be a JSON object`);
  return v;
}

const has = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** A required text, trimmed, 1 to max characters. */
export function text(v: unknown, field: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new InputError(field, `${field} is required`);
  if (v.trim().length > max) throw new InputError(field, `${field} must be at most ${max} characters`);
  return v.trim();
}

/** An optional text: null when absent or empty, trimmed, at most max characters. */
export function optText(v: unknown, field: string, max: number): string | null {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) return null;
  if (typeof v !== "string") throw new InputError(field, `${field} must be a string`);
  if (v.trim().length > max) throw new InputError(field, `${field} must be at most ${max} characters`);
  return v.trim();
}

function bool(v: unknown, field: string, fallback: boolean): boolean {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") throw new InputError(field, `${field} must be true or false`);
  return v;
}

function optNumber(v: unknown, field: string, { min = 0, max = 1e9 }: { min?: number; max?: number } = {}): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new InputError(field, `${field} must be a number from ${min} to ${max}`);
  return v;
}

function oneOf<T extends string>(v: unknown, field: string, values: readonly T[], fallback: T): T {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "string" || !values.includes(v as T)) throw new InputError(field, `${field} must be one of ${values.join(", ")}`);
  return v as T;
}

/** A link: http or https only (what the page opens), at most 2000 characters. */
export function optLink(v: unknown, field: string): string | null {
  const s = optText(v, field, 2000);
  if (s === null) return null;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new InputError(field, `${field} must be an http(s) link`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new InputError(field, `${field} must be an http(s) link`);
  return url.href;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function optDate(v: unknown, field: string): string | null {
  const s = optText(v, field, 10);
  if (s === null) return null;
  if (!DATE.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) || new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) {
    throw new InputError(field, `${field} must be a date YYYY-MM-DD`);
  }
  return s;
}

/** The weekdays of a rhythm: whole numbers 1 (Monday) to 7 (Sunday), sorted, each once. */
function weekdays(v: unknown, field: string): number[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((d) => typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new InputError(field, `${field} must be weekdays, 1 (Monday) to 7 (Sunday)`);
  }
  return [...new Set(v as number[])].sort((a, b) => a - b);
}

export const MAX_CHECKINS = 4000;

/** Days (YYYY-MM-DD), sorted, each once. */
function days(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new InputError(field, `${field} must be a list of days`);
  if (v.length > MAX_CHECKINS) throw new InputError(field, `${field} holds at most ${MAX_CHECKINS} days`);
  const out = v.map((d, i) => {
    const day = optDate(d, `${field}[${i}]`);
    if (day === null) throw new InputError(`${field}[${i}]`, `${field}[${i}] must be a date YYYY-MM-DD`);
    return day;
  });
  return [...new Set(out)].sort();
}

function wholeOrNull(v: unknown, field: string, min: number, max: number): number | null {
  const n = optNumber(v, field, { min, max });
  if (n !== null && !Number.isInteger(n)) throw new InputError(field, `${field} must be a whole number from ${min} to ${max}`);
  return n;
}

export const MAX_STEPS = 100;

function steps(v: unknown, field: string): Step[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new InputError(field, `${field} must be a list`);
  if (v.length > MAX_STEPS) throw new InputError(field, `${field} holds at most ${MAX_STEPS} lines`);
  return v.map((s, i) => {
    const o = typeof s === "string" ? { texte: s } : objectOf(s, `${field}[${i}]`);
    const date = optDate(o.date, `${field}[${i}].date`);
    return { texte: text(o.texte, `${field}[${i}].texte`, 200), fait: bool(o.fait, `${field}[${i}].fait`, false), ...(date && { date }) };
  });
}

export const MAX_TAGS = 20;

/** Tags: short words, trimmed, lower case, without duplicates. */
export function tags(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new InputError("tags", "tags must be a list of words");
  if (v.length > MAX_TAGS) throw new InputError("tags", `tags holds at most ${MAX_TAGS} words`);
  const out: string[] = [];
  for (const t of v) {
    const s = text(t, "tags", 40).toLowerCase();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

export function kindOf(v: unknown): Kind {
  if (typeof v !== "string" || !KINDS.includes(v as Kind)) throw new InputError("kind", `kind must be one of ${KINDS.join(", ")}`);
  return v as Kind;
}

// --- each kind's fields ---

type Checker<K extends Kind> = (o: Obj) => FieldsOf[K];

const CHECKS: { [K in Kind]: Checker<K> } = {
  courses: (o) => ({
    quantite: optText(o.quantite, "fields.quantite", 40),
    rayon: optText(o.rayon, "fields.rayon", 60),
    magasin: optText(o.magasin, "fields.magasin", 60),
    coche: bool(o.coche, "fields.coche", false),
    recurrent: bool(o.recurrent, "fields.recurrent", false),
  }),
  achats: (o) => ({
    prix: optNumber(o.prix, "fields.prix", { max: 1e7 }),
    pourQuand: optText(o.pourQuand, "fields.pourQuand", 60),
  }),
  jeux: (o) => ({
    plateforme: optText(o.plateforme, "fields.plateforme", 60),
    statut: oneOf(o.statut, "fields.statut", GAME_STATUSES, "a-jouer"),
    dureeEstimee: optNumber(o.dureeEstimee, "fields.dureeEstimee", { max: 10_000 }),
  }),
  experiences: (o) => ({
    ou: optText(o.ou, "fields.ou", 120),
    avecQui: optText(o.avecQui, "fields.avecQui", 120),
    saison: optText(o.saison, "fields.saison", 40),
  }),
  voyages: (o) => ({
    destination: optText(o.destination, "fields.destination", 120),
    periode: optText(o.periode, "fields.periode", 60),
    idees: steps(o.idees, "fields.idees"),
  }),
  objectifs: (o) => {
    const cible = optNumber(o.cible, "fields.cible", { max: 1e9 });
    if (cible === 0) throw new InputError("fields.cible", "fields.cible must be above 0");
    return {
      cible,
      actuel: optNumber(o.actuel, "fields.actuel", { max: 1e9 }) ?? 0,
      unite: optText(o.unite, "fields.unite", 30),
      echeance: optDate(o.echeance, "fields.echeance"),
      etapes: steps(o.etapes, "fields.etapes"),
      recompenseId: optId(o.recompenseId, "fields.recompenseId") ?? null,
      debloque: optDate(o.debloque, "fields.debloque"),
    };
  },
  routines: (o) => {
    const rythme = oneOf(o.rythme, "fields.rythme", RHYTHMS, "quotidien");
    const fois = wholeOrNull(o.fois, "fields.fois", 1, 7);
    if (rythme === "hebdo" && fois === null) throw new InputError("fields.fois", "a weekly rhythm needs fields.fois, 1 to 7 times");
    const jours = weekdays(o.jours, "fields.jours");
    if (rythme === "jours" && !jours.length) throw new InputError("fields.jours", "a rhythm of given days needs at least one day");
    const recompenseId = optId(o.recompenseId, "fields.recompenseId") ?? null;
    const palier = wholeOrNull(o.palier, "fields.palier", 1, 1000);
    if (recompenseId !== null && palier === null) throw new InputError("fields.palier", "a streak reward needs its streak, fields.palier");
    return { rythme, fois, jours, checkins: days(o.checkins, "fields.checkins"), recompenseId, palier, debloque: optDate(o.debloque, "fields.debloque") };
  },
};

/** The kind's fields, checked and complete (defaults filled in): what the store writes at FIELDS_VERSION. */
export function checkFields<K extends Kind>(kind: K, raw: unknown): FieldsOf[K] {
  const o = raw === undefined || raw === null ? {} : objectOf(raw, "fields");
  return (CHECKS[kind] as Checker<K>)(o);
}

/**
 * The fields of a stored row, upgraded from its version to FIELDS_VERSION. Version 1 is the first: nothing to upgrade
 * yet; a later version adds its step here. A row from a newer version than this code knows is refused.
 */
export function readFields<K extends Kind>(kind: K, version: number, json: string): FieldsOf[K] {
  if (!Number.isInteger(version) || version < 1 || version > FIELDS_VERSION) throw new Error(`envies: fields version ${version} unknown`);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    raw = {};
  }
  // Read leniently: a stored row that no longer passes today's checks keeps what passes.
  try {
    return checkFields(kind, raw);
  } catch {
    return checkFields(kind, {});
  }
}

// --- lists ---

export interface NewList {
  id?: string;
  kind: Kind;
  name: string;
}
export interface ListPatch {
  name?: string;
  position?: number;
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;

/** A client's own id (the page makes one offline, crypto.randomUUID()), or none. */
export function optId(v: unknown, field = "id"): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !ID.test(v)) throw new InputError(field, `${field} must be 8 to 64 letters, digits, - or _`);
  return v;
}

function position(v: unknown): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new InputError("position", "position must be an integer from 0");
  return v;
}

export function parseNewList(raw: unknown): NewList {
  const o = objectOf(raw);
  const id = optId(o.id);
  return { ...(id && { id }), kind: kindOf(o.kind), name: text(o.name, "name", 80) };
}

export function parseListPatch(raw: unknown): ListPatch {
  const o = objectOf(raw);
  if (has(o, "kind")) throw new InputError("kind", "a list's kind cannot change");
  const p: ListPatch = {};
  if (has(o, "name")) p.name = text(o.name, "name", 80);
  if (has(o, "position")) p.position = position(o.position);
  if (!Object.keys(p).length) throw new InputError("body", "nothing to change: name or position");
  return p;
}

// --- entries ---

export interface NewEntry {
  id?: string;
  titre: string;
  note: string | null;
  lien: string | null;
  tags: string[];
  priorite: Priority;
  statut: Status;
  recompense: boolean;
  duree: number | null;
  fields: AnyFields;
}

export interface EntryPatch {
  titre?: string;
  note?: string | null;
  lien?: string | null;
  tags?: string[];
  priorite?: Priority;
  statut?: Status;
  recompense?: boolean;
  duree?: number | null;
  position?: number;
  /** Merged into the stored fields, then checked whole. */
  fields?: Obj;
  /** A goal's move or a routine's check-in, applied after the fields. */
  progress?: Progress;
}

function duree(v: unknown): number | null {
  const n = optNumber(v, "duree", { min: 1, max: 100_000 });
  if (n !== null && !Number.isInteger(n)) throw new InputError("duree", "duree must be whole minutes");
  return n;
}

export function parseNewEntry(kind: Kind, raw: unknown): NewEntry {
  const o = objectOf(raw);
  const id = optId(o.id);
  return {
    ...(id && { id }),
    titre: text(o.titre, "titre", 200),
    note: optText(o.note, "note", 4000),
    lien: optLink(o.lien, "lien"),
    tags: tags(o.tags),
    priorite: oneOf(o.priorite, "priorite", PRIORITIES, "normale"),
    statut: oneOf(o.statut, "statut", STATUSES, "ouvert"),
    recompense: bool(o.recompense, "recompense", false),
    duree: duree(o.duree),
    fields: checkFields(kind, o.fields),
  };
}

export function parseEntryPatch(raw: unknown): EntryPatch {
  const o = objectOf(raw);
  const p: EntryPatch = {};
  if (has(o, "titre")) p.titre = text(o.titre, "titre", 200);
  if (has(o, "note")) p.note = optText(o.note, "note", 4000);
  if (has(o, "lien")) p.lien = optLink(o.lien, "lien");
  if (has(o, "tags")) p.tags = tags(o.tags);
  if (has(o, "priorite")) p.priorite = oneOf(o.priorite, "priorite", PRIORITIES, "normale");
  if (has(o, "statut")) {
    if (o.statut === undefined || o.statut === null) throw new InputError("statut", `statut must be one of ${STATUSES.join(", ")}`);
    p.statut = oneOf(o.statut, "statut", STATUSES, "ouvert");
  }
  if (has(o, "recompense")) p.recompense = bool(o.recompense, "recompense", false);
  if (has(o, "duree")) p.duree = duree(o.duree);
  if (has(o, "position")) p.position = position(o.position);
  if (has(o, "fields")) p.fields = objectOf(o.fields, "fields");
  if (has(o, "progress")) p.progress = parseProgress(o.progress);
  if (!Object.keys(p).length) throw new InputError("body", "nothing to change");
  return p;
}

/** The entry's fields after a patch: the stored ones, the patch's keys over them, checked whole. */
export function mergeFields<K extends Kind>(kind: K, stored: FieldsOf[K], patch: Obj | undefined): FieldsOf[K] {
  if (!patch) return stored;
  return checkFields(kind, { ...(stored as unknown as Obj), ...patch });
}

// --- goals' progress (SPEC §2: « +1 », « Où j'en suis », a step ticked) ---

/**
 * One move of a goal, applied to its stored fields by the store (so two « +1 » made offline add up instead of the
 * second overwriting the first): `add` to actuel (« +1 »), `set` actuel (« Où j'en suis »), or tick a `step`; or a
 * routine's `checkin` of a day (`fait: false` undoes it).
 */
export type Progress = { add: number } | { set: number } | { step: number; fait: boolean } | { checkin: string; fait: boolean };

export function parseProgress(raw: unknown): Progress {
  const o = objectOf(raw, "progress");
  const keys = ["add", "set", "step", "checkin"].filter((k) => has(o, k));
  if (keys.length !== 1) throw new InputError("progress", "progress takes one of add, set, step or checkin");
  if (has(o, "checkin")) {
    const day = optDate(o.checkin, "progress.checkin");
    if (day === null) throw new InputError("progress.checkin", "progress.checkin must be a date YYYY-MM-DD");
    return { checkin: day, fait: bool(o.fait, "progress.fait", true) };
  }
  if (has(o, "add")) {
    if (typeof o.add !== "number" || !Number.isFinite(o.add) || o.add === 0 || Math.abs(o.add) > 1e6) throw new InputError("progress.add", "progress.add must be a number, not 0");
    return { add: o.add };
  }
  if (has(o, "set")) return { set: optNumber(o.set, "progress.set", { max: 1e9 }) ?? 0 };
  if (typeof o.step !== "number" || !Number.isInteger(o.step) || o.step < 0) throw new InputError("progress.step", "progress.step must be a step's index");
  return { step: o.step, fait: bool(o.fait, "progress.fait", true) };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** A goal's fields after a move; actuel never goes below 0. Refused on another kind or a step that is not there. */
export function applyProgress(kind: Kind, f: AnyFields, p: Progress): ObjectifsFields {
  if ("checkin" in p) throw new InputError("progress", "only a routine (routines) has check-ins");
  if (kind !== "objectifs") throw new InputError("progress", "only a goal (objectifs) has progress");
  const g = f as ObjectifsFields;
  if ("add" in p) return { ...g, actuel: Math.max(0, round(g.actuel + p.add)) };
  if ("set" in p) return { ...g, actuel: round(p.set) };
  if (p.step >= g.etapes.length) throw new InputError("progress.step", "no such step");
  return { ...g, etapes: g.etapes.map((s, i) => (i === p.step ? { ...s, fait: p.fait } : s)) };
}

/**
 * Where a goal stands: its ratio (actuel over cible, else the steps ticked, else none) and whether it is reached
 * (actuel at the target, or every step ticked). Reached is shown, never acted on: the owner closes the goal himself.
 */
export function goalState(f: ObjectifsFields): { ratio: number | null; reached: boolean } {
  const ticked = f.etapes.filter((s) => s.fait).length;
  const stepsDone = f.etapes.length > 0 && ticked === f.etapes.length;
  if (f.cible !== null) return { ratio: Math.min(1, f.actuel / f.cible), reached: f.actuel >= f.cible || stepsDone };
  if (f.etapes.length) return { ratio: ticked / f.etapes.length, reached: stepsDone };
  return { ratio: null, reached: false };
}

// --- routines (SPEC §4.1): check-ins, streaks, and a reward a goal or a routine unlocks ---

const DAY_MS = 86_400_000;

/** The day `n` days after `day` (both YYYY-MM-DD), in UTC so a change of the clocks moves nothing. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The ISO weekday of a day: 1 (Monday) to 7 (Sunday). */
export const isoWeekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

/** The Monday of a day's ISO week. */
export const weekStart = (day: string): string => addDays(day, 1 - isoWeekday(day));

/** An instant's calendar day in the server's own time zone (the PC's): what « today » is for a check-in. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The move of a routine's check-in: `fait` adds the day (today or yesterday, once), else removes today's only. */
export function moveFields(kind: Kind, f: AnyFields, p: Progress, today: string): AnyFields {
  if (!("checkin" in p)) return applyProgress(kind, f, p);
  if (kind !== "routines") throw new InputError("progress", "only a routine (routines) has check-ins");
  const r = f as RoutinesFields;
  const there = r.checkins.includes(p.checkin);
  if (p.fait) {
    if (p.checkin > today) throw new InputError("progress.checkin", "a check-in cannot be for a day to come");
    if (p.checkin < addDays(today, -1)) throw new InputError("progress.checkin", "a check-in is for today or yesterday");
    return there ? r : { ...r, checkins: [...r.checkins, p.checkin].sort() };
  }
  if (p.checkin !== today) throw new InputError("progress.checkin", "only today's check-in can be undone");
  return there ? { ...r, checkins: r.checkins.filter((d) => d !== p.checkin) } : r;
}

/** What a streak counts: days (every day), weeks (N times a week) or the given days (« fois »). */
export type StreakUnit = "jour" | "semaine" | "fois";

export interface Streak {
  /** The slots in a row up to today; the slot still open today (today, this week) does not break it yet. */
  current: number;
  best: number;
  unit: StreakUnit;
  /** Whether today is checked in. */
  today: boolean;
  /** `hebdo`: this week's check-ins (else null). */
  week: number | null;
}

/** A rhythm's slots: the slot a day falls in, the one before, whether it is done, and whether today's is still open. */
interface Slots {
  at(day: string): string;
  prev(slot: string): string;
  done(slot: string): boolean;
  open(today: string): boolean;
}

function slotsOf(r: RoutinesFields): Slots | null {
  const checked = new Set(r.checkins);
  if (r.rythme === "hebdo") {
    const need = r.fois ?? 1;
    const count = new Map<string, number>();
    for (const d of r.checkins) count.set(weekStart(d), (count.get(weekStart(d)) ?? 0) + 1);
    return { at: weekStart, prev: (s) => addDays(s, -7), done: (s) => (count.get(s) ?? 0) >= need, open: () => true };
  }
  if (r.rythme === "jours") {
    if (!r.jours.length) return null;
    const at = (day: string) => {
      let s = day;
      while (!r.jours.includes(isoWeekday(s))) s = addDays(s, -1);
      return s;
    };
    return { at, prev: (s) => at(addDays(s, -1)), done: (s) => checked.has(s), open: (today) => r.jours.includes(isoWeekday(today)) };
  }
  return { at: (d) => d, prev: (s) => addDays(s, -1), done: (s) => checked.has(s), open: () => true };
}

export const streakUnit = (r: RoutinesFields): StreakUnit => (r.rythme === "quotidien" ? "jour" : r.rythme === "hebdo" ? "semaine" : "fois");

/**
 * A routine's streaks as of `today`, by its rhythm: every day, the days in a row; on given weekdays, those days in a
 * row (a check-in on another day counts for nothing); N times a week, the ISO weeks (Monday to Sunday) in a row that
 * reached N check-ins. Today's slot (today, or this week) is still open: not done yet, it does not break the streak.
 */
export function streaks(r: RoutinesFields, today: string): Streak {
  const unit = streakUnit(r);
  const week = r.rythme === "hebdo" ? r.checkins.filter((d) => weekStart(d) === weekStart(today)).length : null;
  const base = { unit, today: r.checkins.includes(today), week };
  const slots = slotsOf(r);
  if (!slots || !r.checkins.length) return { current: 0, best: 0, ...base };
  let s = slots.at(today);
  if (!slots.done(s) && slots.open(today)) s = slots.prev(s);
  let current = 0;
  while (slots.done(s)) {
    current++;
    s = slots.prev(s);
  }
  const lastDay = r.checkins[r.checkins.length - 1]!;
  const first = slots.at(r.checkins[0]!);
  let best = 0;
  let run = 0;
  for (let t = slots.at(lastDay > today ? lastDay : today); t >= first; t = slots.prev(t)) {
    run = slots.done(t) ? run + 1 : 0;
    if (run > best) best = run;
  }
  return { current, best: Math.max(best, current), ...base };
}

/** Whether a goal's or a routine's reward is earned: the goal reached, or the routine's streak at its palier. */
export function rewardEarned(kind: Kind, f: AnyFields, today: string): boolean {
  if (kind === "objectifs") return goalState(f as ObjectifsFields).reached;
  if (kind !== "routines") return false;
  const r = f as RoutinesFields;
  return r.palier !== null && streaks(r, today).current >= r.palier;
}

type Holder = ObjectifsFields | RoutinesFields;
const palierOf = (f: Holder): number | null => ("palier" in f ? f.palier : null);

/**
 * The reward's unlock day (`debloque`), kept by the store whatever the client sends: set to today when the reward is
 * first earned (a goal reached, a routine's streak at its palier), kept after (an earned reward stays earned), taken
 * back the same day if what earned it is undone (a check-in undone, a « +1 » corrected), and cleared when the link
 * changes (another reward, another palier, none): the next one is earned anew. A reward not yet unlocked is held out
 * of the pool (Store.rewardPool).
 */
export function settleReward<K extends Kind>(kind: K, before: FieldsOf[K] | null, after: FieldsOf[K], today: string): FieldsOf[K] {
  if (kind !== "objectifs" && kind !== "routines") return after;
  const a = after as Holder;
  const b = before as Holder | null;
  let debloque = b ? b.debloque : null;
  if (a.recompenseId === null || (b && (b.recompenseId !== a.recompenseId || palierOf(b) !== palierOf(a)))) debloque = null;
  const earned = a.recompenseId !== null && rewardEarned(kind, a, today);
  if (debloque === null && earned) debloque = today;
  else if (debloque === today && !earned) debloque = null;
  return { ...a, debloque } as FieldsOf[K];
}

// --- the shopping list's clearing (SPEC §2) ---

/**
 * What clearing a shopping list does to one entry: a checked one leaves (`remove`), unless it is recurring, then it
 * comes back unchecked (`uncheck`); an unchecked one stays (`keep`).
 */
export function clearAction(f: CoursesFields): "remove" | "uncheck" | "keep" {
  if (!f.coche) return "keep";
  return f.recurrent ? "uncheck" : "remove";
}
