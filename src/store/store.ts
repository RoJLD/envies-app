// Envies' store over the kit's SqlDb (@hub/web-kit/store: SQLite on the PC, D1 if it is ever hosted). Every read and
// write is the user's own: a list or an entry of another user is "not found". The kind's fields are checked by the
// core (src/core/model.ts) before they are written, and read back through `readFields` (their version upgraded).
import type { SqlDb, Statement } from "@hub/web-kit/store";
import {
  clearAction,
  FIELDS_VERSION,
  InputError,
  localDay,
  mergeFields,
  moveFields,
  readFields,
  settleReward,
  type AnyFields,
  type CoursesFields,
  type Entry,
  type EntryPatch,
  type Kind,
  type List,
  type ListPatch,
  type NewEntry,
  type NewList,
  type Priority,
  type Status,
} from "../core/model.ts";

interface ListRow {
  id: string;
  kind: Kind;
  name: string;
  position: number;
  created_at: string;
  updated_at: string;
}

interface EntryRow {
  id: string;
  list_id: string;
  kind: Kind;
  titre: string;
  note: string | null;
  lien: string | null;
  tags: string;
  priorite: Priority;
  statut: Status;
  recompense: number;
  duree: number | null;
  position: number;
  fields: string;
  fields_version: number;
  created_at: string;
  updated_at: string;
}

const toList = (r: ListRow): List => ({ id: r.id, kind: r.kind, name: r.name, position: r.position, createdAt: r.created_at, updatedAt: r.updated_at });

function parseTags(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

const toEntry = (r: EntryRow): Entry => ({
  id: r.id,
  listId: r.list_id,
  kind: r.kind,
  titre: r.titre,
  note: r.note,
  lien: r.lien,
  tags: parseTags(r.tags),
  priorite: r.priorite,
  statut: r.statut,
  recompense: r.recompense === 1,
  duree: r.duree,
  position: r.position,
  fields: readFields(r.kind, r.fields_version, r.fields),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const ENTRY_SELECT = "SELECT e.*, l.kind AS kind FROM entries e JOIN lists l ON l.id = e.list_id";

/** One entry of the reward pool (SPEC §4): what App Focus offers. */
export interface PoolEntry {
  entryId: string;
  titre: string;
  liste: string;
  kind: Kind;
  duree?: number;
}

/** A reward held out of the pool until a goal is reached or a routine's streak reaches its palier (SPEC §4.1). */
export interface LockedReward {
  entryId: string;
  titre: string;
  liste: string;
  /** The goal or the routine that unlocks it. */
  by: { entryId: string; titre: string; kind: Kind };
}

/** A reward picked in App Focus. */
export interface Pick {
  eventId: string;
  entryId: string;
  titre: string;
  sessionId: string | null;
  pickedAt: string;
}

/** A write of the store, for who listens (the reward pool's publisher on the bus). */
export type Change = { userId: string; what: "list" | "entry" };

export class Store {
  private readonly listeners = new Set<(c: Change) => void>();

  constructor(
    private readonly db: SqlDb,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {}

  private iso(): string {
    return this.now().toISOString();
  }

  /** Today on the server's clock, in its time zone (the PC's): a check-in's day. */
  private today(): string {
    return localDay(this.now());
  }

  /** A goal's or a routine's reward must be another entry of the user's. */
  private async checkRewardLink(userId: string, selfId: string, f: AnyFields): Promise<void> {
    const id = (f as { recompenseId?: string | null }).recompenseId;
    if (!id) return;
    if (id === selfId || !(await this.db.first("SELECT id FROM entries WHERE id = ? AND user_id = ?", [id, userId]))) {
      throw new InputError("fields.recompenseId", "the reward must be another entry of yours");
    }
  }

  /** Calls fn after each write that may change a user's lists or entries; answers the unsubscribe. */
  onChange(fn: (c: Change) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(userId: string, what: Change["what"]): void {
    for (const fn of this.listeners) {
      try {
        fn({ userId, what });
      } catch {
        /* a listener's failure is its own */
      }
    }
  }

  // --- users ---

  async ensureUser(id: string, displayName: string): Promise<void> {
    await this.db.run("INSERT OR IGNORE INTO users (id, display_name, created_at) VALUES (?, ?, ?)", [id, displayName, this.iso()]);
  }

  async displayName(userId: string): Promise<string | null> {
    return (await this.db.first<{ display_name: string }>("SELECT display_name FROM users WHERE id = ?", [userId]))?.display_name ?? null;
  }

  async deleteUser(userId: string): Promise<void> {
    await this.db.run("DELETE FROM users WHERE id = ?", [userId]);
  }

  // --- lists ---

  async listLists(userId: string): Promise<(List & { open: number; total: number })[]> {
    const rows = await this.db.all<ListRow & { open: number; total: number }>(
      `SELECT l.*, COUNT(e.id) AS total, COALESCE(SUM(CASE WHEN e.statut = 'ouvert' AND COALESCE(json_extract(e.fields, '$.coche'), 0) = 0 THEN 1 ELSE 0 END), 0) AS open
       FROM lists l LEFT JOIN entries e ON e.list_id = l.id
       WHERE l.user_id = ? GROUP BY l.id ORDER BY l.position, l.created_at`,
      [userId],
    );
    return rows.map((r) => ({ ...toList(r), open: Number(r.open), total: Number(r.total) }));
  }

  async getList(userId: string, id: string): Promise<List | null> {
    const r = await this.db.first<ListRow>("SELECT * FROM lists WHERE id = ? AND user_id = ?", [id, userId]);
    return r ? toList(r) : null;
  }

  async createList(userId: string, l: NewList): Promise<List> {
    const id = l.id ?? this.newId();
    if (await this.db.first("SELECT id FROM lists WHERE id = ?", [id])) throw new Conflict("a list with this id exists");
    const at = this.iso();
    const next = await this.db.first<{ n: number | null }>("SELECT MAX(position) AS n FROM lists WHERE user_id = ?", [userId]);
    await this.db.run("INSERT INTO lists (id, user_id, kind, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      id,
      userId,
      l.kind,
      l.name,
      (next?.n ?? -1) + 1,
      at,
      at,
    ]);
    this.changed(userId, "list");
    return (await this.getList(userId, id))!;
  }

  async updateList(userId: string, id: string, p: ListPatch): Promise<List | null> {
    const list = await this.getList(userId, id);
    if (!list) return null;
    const at = this.iso();
    const writes: Statement[] = [];
    if (p.name !== undefined) writes.push({ sql: "UPDATE lists SET name = ?, updated_at = ? WHERE id = ?", params: [p.name, at, id] });
    if (p.position !== undefined) {
      const ids = (await this.db.all<{ id: string }>("SELECT id FROM lists WHERE user_id = ? ORDER BY position, created_at", [userId])).map((r) => r.id);
      writes.push(...reorder(ids, id, p.position).map((rid, i) => ({ sql: "UPDATE lists SET position = ? WHERE id = ?", params: [i, rid] })));
      writes.push({ sql: "UPDATE lists SET updated_at = ? WHERE id = ?", params: [at, id] });
    }
    await this.db.batch(writes);
    this.changed(userId, "list");
    return this.getList(userId, id);
  }

  async deleteList(userId: string, id: string): Promise<boolean> {
    const { changes } = await this.db.run("DELETE FROM lists WHERE id = ? AND user_id = ?", [id, userId]);
    if (changes) this.changed(userId, "list");
    return changes > 0;
  }

  /**
   * Clears a shopping list (SPEC §2): its checked entries leave, the recurring ones come back unchecked. Only a
   * `courses` list is cleared. Answers what moved, or null when the list is not the user's.
   */
  async clearList(userId: string, id: string): Promise<{ removed: number; unchecked: number } | null> {
    const list = await this.getList(userId, id);
    if (!list) return null;
    if (list.kind !== "courses") throw new InputError("kind", "only a courses list is cleared");
    const at = this.iso();
    const writes: Statement[] = [];
    let removed = 0;
    let unchecked = 0;
    for (const e of await this.listEntries(userId, id)) {
      const f = e.fields as CoursesFields;
      const action = clearAction(f);
      if (action === "remove") {
        removed++;
        writes.push({ sql: "DELETE FROM entries WHERE id = ?", params: [e.id] });
      } else if (action === "uncheck") {
        unchecked++;
        writes.push({
          sql: "UPDATE entries SET fields = ?, fields_version = ?, statut = 'ouvert', updated_at = ? WHERE id = ?",
          params: [JSON.stringify({ ...f, coche: false }), FIELDS_VERSION, at, e.id],
        });
      }
    }
    await this.db.batch(writes);
    if (writes.length) this.changed(userId, "entry");
    return { removed, unchecked };
  }

  // --- entries ---

  async listEntries(userId: string, listId: string): Promise<Entry[]> {
    const rows = await this.db.all<EntryRow>(`${ENTRY_SELECT} WHERE e.list_id = ? AND e.user_id = ? ORDER BY e.position, e.created_at`, [listId, userId]);
    return rows.map(toEntry);
  }

  async getEntry(userId: string, id: string): Promise<Entry | null> {
    const r = await this.db.first<EntryRow>(`${ENTRY_SELECT} WHERE e.id = ? AND e.user_id = ?`, [id, userId]);
    return r ? toEntry(r) : null;
  }

  /** Adds an entry at the end of its list; null when the list is not the user's. */
  async createEntry(userId: string, listId: string, e: NewEntry): Promise<Entry | null> {
    const list = await this.getList(userId, listId);
    if (!list) return null;
    const id = e.id ?? this.newId();
    if (await this.db.first("SELECT id FROM entries WHERE id = ?", [id])) throw new Conflict("an entry with this id exists");
    const fields = settleReward(list.kind, null, e.fields, this.today());
    await this.checkRewardLink(userId, id, fields);
    const at = this.iso();
    const next = await this.db.first<{ n: number | null }>("SELECT MAX(position) AS n FROM entries WHERE list_id = ?", [listId]);
    await this.db.run(
      `INSERT INTO entries (id, list_id, user_id, titre, note, lien, tags, priorite, statut, recompense, duree, position, fields, fields_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        listId,
        userId,
        e.titre,
        e.note,
        e.lien,
        JSON.stringify(e.tags),
        e.priorite,
        e.statut,
        e.recompense ? 1 : 0,
        e.duree,
        (next?.n ?? -1) + 1,
        JSON.stringify(fields),
        FIELDS_VERSION,
        at,
        at,
      ],
    );
    this.changed(userId, "entry");
    return this.getEntry(userId, id);
  }

  /**
   * Applies a patch; the fields are merged into the stored ones and checked whole, then a goal's move or a routine's
   * check-in (`progress`) is applied to them, then the reward's unlock is settled (`settleReward`). Null when not the
   * user's.
   */
  async updateEntry(userId: string, id: string, p: EntryPatch): Promise<Entry | null> {
    const e = await this.getEntry(userId, id);
    if (!e) return null;
    const today = this.today();
    let nextFields: AnyFields = mergeFields(e.kind, e.fields, p.fields);
    if (p.progress) nextFields = moveFields(e.kind, nextFields, p.progress, today);
    nextFields = settleReward(e.kind, e.fields, nextFields, today);
    if (p.fields !== undefined) await this.checkRewardLink(userId, id, nextFields);
    const at = this.iso();
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const set = (col: string, v: string | number | null) => {
      sets.push(`${col} = ?`);
      params.push(v);
    };
    if (p.titre !== undefined) set("titre", p.titre);
    if (p.note !== undefined) set("note", p.note);
    if (p.lien !== undefined) set("lien", p.lien);
    if (p.tags !== undefined) set("tags", JSON.stringify(p.tags));
    if (p.priorite !== undefined) set("priorite", p.priorite);
    if (p.statut !== undefined) set("statut", p.statut);
    if (p.recompense !== undefined) set("recompense", p.recompense ? 1 : 0);
    if (p.duree !== undefined) set("duree", p.duree);
    if (p.fields !== undefined || p.progress) {
      set("fields", JSON.stringify(nextFields));
      set("fields_version", FIELDS_VERSION);
    }
    set("updated_at", at);
    const writes: Statement[] = [{ sql: `UPDATE entries SET ${sets.join(", ")} WHERE id = ?`, params: [...params, id] }];
    if (p.position !== undefined) {
      const ids = (await this.db.all<{ id: string }>("SELECT id FROM entries WHERE list_id = ? ORDER BY position, created_at", [e.listId])).map((r) => r.id);
      writes.push(...reorder(ids, id, p.position).map((rid, i) => ({ sql: "UPDATE entries SET position = ? WHERE id = ?", params: [i, rid] })));
    }
    await this.db.batch(writes);
    this.changed(userId, "entry");
    return this.getEntry(userId, id);
  }

  async deleteEntry(userId: string, id: string): Promise<boolean> {
    const { changes } = await this.db.run("DELETE FROM entries WHERE id = ? AND user_id = ?", [id, userId]);
    if (changes) this.changed(userId, "entry");
    return changes > 0;
  }

  // --- the reward pool (SPEC §4) ---

  /**
   * The user's open entries marked « récompense possible », in the lists' order then the entries', but those a goal or
   * a routine still holds (its reward, not unlocked yet: SPEC §4.1).
   */
  async rewardPool(userId: string): Promise<PoolEntry[]> {
    const rows = await this.db.all<{ id: string; titre: string; name: string; kind: Kind; duree: number | null }>(
      `SELECT e.id, e.titre, l.name, l.kind, e.duree FROM entries e JOIN lists l ON l.id = e.list_id
       WHERE e.user_id = ? AND e.recompense = 1 AND e.statut = 'ouvert'
         AND NOT EXISTS (SELECT 1 FROM entries h WHERE h.user_id = e.user_id AND json_extract(h.fields, '$.recompenseId') = e.id
                         AND json_extract(h.fields, '$.debloque') IS NULL)
       ORDER BY l.position, l.created_at, e.position, e.created_at`,
      [userId],
    );
    return rows.map((r) => ({ entryId: r.id, titre: r.titre, liste: r.name, kind: r.kind, ...(r.duree !== null && { duree: r.duree }) }));
  }

  /** The rewards a goal or a routine holds until it is reached (its unlock still to come), in the holders' order. */
  async lockedRewards(userId: string): Promise<LockedReward[]> {
    const rows = await this.db.all<{ id: string; titre: string; name: string; by_id: string; by_titre: string; by_kind: Kind }>(
      `SELECT r.id, r.titre, rl.name, h.id AS by_id, h.titre AS by_titre, hl.kind AS by_kind
       FROM entries h JOIN lists hl ON hl.id = h.list_id
       JOIN entries r ON r.id = json_extract(h.fields, '$.recompenseId') AND r.user_id = h.user_id
       JOIN lists rl ON rl.id = r.list_id
       WHERE h.user_id = ? AND json_extract(h.fields, '$.debloque') IS NULL
       ORDER BY hl.position, hl.created_at, h.position, h.created_at`,
      [userId],
    );
    return rows.map((r) => ({ entryId: r.id, titre: r.titre, liste: r.name, by: { entryId: r.by_id, titre: r.by_titre, kind: r.by_kind } }));
  }

  /**
   * Records a reward picked in App Focus, once per event id (QoS 1 may deliver twice): `recorded`, `duplicate`, or
   * `unknown` when the entry is not the user's (deleted since the pool was published). The entry's status is left as
   * it is: an entry that can come back stays open, a one-off is marked done by the owner.
   */
  async recordPick(userId: string, p: { eventId: string; entryId: string; sessionId: string | null; at?: string }): Promise<"recorded" | "duplicate" | "unknown"> {
    if (await this.db.first("SELECT event_id FROM picks WHERE event_id = ?", [p.eventId])) return "duplicate";
    if (!(await this.db.first("SELECT id FROM entries WHERE id = ? AND user_id = ?", [p.entryId, userId]))) return "unknown";
    const { changes } = await this.db.run("INSERT OR IGNORE INTO picks (event_id, entry_id, user_id, session_id, picked_at) VALUES (?, ?, ?, ?, ?)", [
      p.eventId,
      p.entryId,
      userId,
      p.sessionId,
      p.at ?? this.iso(),
    ]);
    return changes ? "recorded" : "duplicate";
  }

  /** The user's last picks, the newest first. */
  async listPicks(userId: string, limit = 20): Promise<Pick[]> {
    const rows = await this.db.all<{ event_id: string; entry_id: string; titre: string; session_id: string | null; picked_at: string }>(
      `SELECT p.event_id, p.entry_id, e.titre, p.session_id, p.picked_at FROM picks p JOIN entries e ON e.id = p.entry_id
       WHERE p.user_id = ? ORDER BY p.picked_at DESC LIMIT ?`,
      [userId, limit],
    );
    return rows.map((r) => ({ eventId: r.event_id, entryId: r.entry_id, titre: r.titre, sessionId: r.session_id, pickedAt: r.picked_at }));
  }

  // --- the outbox's events (POST /api/events) ---

  /** Notes an event id as taken; false when it was seen before (a duplicate). */
  async takeEvent(userId: string, id: string, type: string): Promise<boolean> {
    const { changes } = await this.db.run("INSERT OR IGNORE INTO events (user_id, id, type, status, applied_at) VALUES (?, ?, ?, 'applied', ?)", [
      userId,
      id,
      type,
      this.iso(),
    ]);
    return changes > 0;
  }

  async refuseEvent(userId: string, id: string): Promise<void> {
    await this.db.run("UPDATE events SET status = 'refused' WHERE user_id = ? AND id = ?", [userId, id]);
  }

  /** Forgets an event id, so that its next sending is tried again (a failure of the server, not of the event). */
  async releaseEvent(userId: string, id: string): Promise<void> {
    await this.db.run("DELETE FROM events WHERE user_id = ? AND id = ?", [userId, id]);
  }
}

/** A client id already taken: answered as a 409. */
export class Conflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Conflict";
  }
}

/** The ids in their new order: `id` moved to `position` (the end when beyond it). */
export function reorder(ids: string[], id: string, position: number): string[] {
  const rest = ids.filter((x) => x !== id);
  const at = Math.min(position, rest.length);
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
