// The offline outbox's events (SPEC §3, POST /api/events; the kit's /kit/outbox.js, hub-apps ADR-028): what the page
// did without a network, each event one write of the API, with its client id. Applied once per id by the server.
import type { Store } from "../store/store.ts";
import { Conflict } from "../store/store.ts";
import {
  InputError,
  isObj,
  objectOf,
  optId,
  parseEntryPatch,
  parseListPatch,
  parseNewEntry,
  parseNewList,
  type Obj,
} from "./model.ts";

export const EVENT_TYPES = ["list.create", "list.update", "list.delete", "list.clear", "entry.create", "entry.update", "entry.delete"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** At most this many events in one batch (the outbox sends its whole queue). */
export const MAX_EVENTS = 500;

export type EventStatus = "applied" | "duplicate" | "refused";
export interface EventResult {
  id: string;
  status: EventStatus;
  error?: string;
}

/** The batch's events: each an object with a client id; a batch that is not one is refused whole (400). */
export function parseBatch(raw: unknown): Obj[] {
  const o = objectOf(raw);
  if (!Array.isArray(o.events)) throw new InputError("events", "events must be a list");
  if (o.events.length > MAX_EVENTS) throw new InputError("events", `at most ${MAX_EVENTS} events in one batch`);
  return o.events.map((e, i) => {
    if (!isObj(e) || typeof e.id !== "string" || !e.id) throw new InputError(`events[${i}].id`, "each event needs its id");
    return e;
  });
}

const required = (id: string | undefined, field: string): string => {
  if (!id) throw new InputError(field, `${field} is required`);
  return id;
};

/** Thrown when the thing an event names is not (or no longer) there: the event is refused. */
class Missing extends Error {}

async function apply(store: Store, userId: string, e: Obj): Promise<void> {
  const type = e.type as EventType;
  switch (type) {
    case "list.create":
      await store.createList(userId, parseNewList(e.list));
      return;
    case "list.update":
      if (!(await store.updateList(userId, required(optId(e.listId, "listId"), "listId"), parseListPatch(e.patch)))) throw new Missing("no such list");
      return;
    case "list.delete":
      // deleting what is already gone is what the user wanted: applied
      await store.deleteList(userId, required(optId(e.listId, "listId"), "listId"));
      return;
    case "list.clear":
      if (!(await store.clearList(userId, required(optId(e.listId, "listId"), "listId")))) throw new Missing("no such list");
      return;
    case "entry.create": {
      const listId = required(optId(e.listId, "listId"), "listId");
      const list = await store.getList(userId, listId);
      if (!list) throw new Missing("no such list");
      await store.createEntry(userId, listId, parseNewEntry(list.kind, e.entry));
      return;
    }
    case "entry.update":
      if (!(await store.updateEntry(userId, required(optId(e.entryId, "entryId"), "entryId"), parseEntryPatch(e.patch)))) throw new Missing("no such entry");
      return;
    case "entry.delete":
      await store.deleteEntry(userId, required(optId(e.entryId, "entryId"), "entryId"));
      return;
    default:
      throw new InputError("type", `type must be one of ${EVENT_TYPES.join(", ")}`);
  }
}

/**
 * Applies the batch in order, each id once: a seen id is a `duplicate`; an event the model refuses (a bad field, a
 * list gone, an id taken) is `refused` with its reason, and never tried again. A failure of the server itself is
 * thrown: the event's id is released, the outbox keeps the queue and sends it again.
 */
export async function applyEvents(store: Store, userId: string, events: Obj[]): Promise<EventResult[]> {
  const results: EventResult[] = [];
  for (const e of events) {
    const id = e.id as string;
    if (!(await store.takeEvent(userId, id, typeof e.type === "string" ? e.type.slice(0, 40) : "?"))) {
      results.push({ id, status: "duplicate" });
      continue;
    }
    try {
      await apply(store, userId, e);
      results.push({ id, status: "applied" });
    } catch (err) {
      if (err instanceof InputError || err instanceof Missing || err instanceof Conflict) {
        await store.refuseEvent(userId, id);
        results.push({ id, status: "refused", error: err.message });
      } else {
        await store.releaseEvent(userId, id);
        throw err;
      }
    }
  }
  return results;
}
