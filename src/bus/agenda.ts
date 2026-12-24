// The calendar's external events (SPEC §4.1, wi-envies-calendar): dated events other apps publish on the hub's bus for
// Envies' agenda, Radar's coming episodes and chapters first (radar wi-radar-calendar-events, not built yet). Each
// source publishes one retained state, hub/<app>/etat/agenda, version 1:
//   data { items: [{ id, date (YYYY-MM-DD), heure? (HH:MM), titre, genre?, detail?, lien? }], updatedAt }
// Envies keeps the last one of each source in memory (retained: the broker hands it again on each connection) and
// answers it at GET /api/agenda/externes; the page lays it in the agenda. An item that is not well formed is set
// aside, the rest kept; a message that is not version 1 is set aside whole and the source's last good state kept.

/** The apps whose agenda Envies reads: hub/<app>/etat/agenda. Reading one needs Envies as its consumer in the hub's registry. */
export const AGENDA_SOURCES = ["radar"] as const;
export const AGENDA_STATE = "agenda";
export const agendaTopic = (app: string) => `hub/${app}/etat/${AGENDA_STATE}`;

/** At most this many items of one source are kept. */
export const MAX_EXTERNAL_ITEMS = 500;

export interface ExternalItem {
  id: string;
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM, or null. */
  heure: string | null;
  titre: string;
  /** What it is (« épisode », « chapitre »…), or null. */
  genre: string | null;
  detail: string | null;
  /** An http(s) link, or null. */
  lien: string | null;
}

export interface ExternalSource {
  app: string;
  /** The source's own updatedAt, or null. */
  updatedAt: string | null;
  /** When Envies received it. */
  receivedAt: string;
  items: ExternalItem[];
  /** The items set aside as not well formed. */
  setAside: number;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);

function day(v: unknown): string | null {
  if (typeof v !== "string" || !DAY.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

function link(v: unknown): string | null {
  const s = str(v, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** One item as a source sends it, or null when it is not well formed (an id, a date and a title are required). */
export function externalItemOf(raw: unknown): ExternalItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = str(o.id, 200);
  const date = day(o.date);
  const titre = str(o.titre, 200);
  if (!id || !date || !titre) return null;
  const heure = typeof o.heure === "string" && HOUR.test(o.heure) ? o.heure : null;
  return { id, date, heure, titre, genre: str(o.genre, 40), detail: str(o.detail, 200), lien: link(o.lien) };
}

/** A source's agenda message (version 1): its items, well formed, in date order; or why it is set aside. */
export function agendaOf(msg: { version?: unknown; data?: unknown } | null): { items: ExternalItem[]; updatedAt: string | null; setAside: number } | string {
  if (!msg || msg.version !== 1) return "not version 1";
  const d = msg.data as Record<string, unknown> | undefined;
  if (!d || !Array.isArray(d.items)) return "data.items missing";
  const items: ExternalItem[] = [];
  let setAside = 0;
  const seen = new Set<string>();
  for (const raw of d.items) {
    const item = externalItemOf(raw);
    if (!item || seen.has(item.id) || items.length >= MAX_EXTERNAL_ITEMS) {
      setAside++;
      continue;
    }
    seen.add(item.id);
    items.push(item);
  }
  items.sort((a, b) => (a.date + (a.heure ?? "")).localeCompare(b.date + (b.heure ?? "")));
  return { items, updatedAt: str(d.updatedAt, 40), setAside };
}

/** The last agenda of each source, as received from the bus. */
export class ExternalAgenda {
  private readonly sources = new Map<string, ExternalSource>();

  /** Takes a source's message; answers why it was set aside, or null when kept. */
  receive(app: string, msg: { version?: unknown; data?: unknown } | null, at: string): string | null {
    const got = agendaOf(msg);
    if (typeof got === "string") return got;
    this.sources.set(app, { app, receivedAt: at, ...got });
    return null;
  }

  /** The sources in the order of AGENDA_SOURCES (then any other), each with its items. */
  list(): ExternalSource[] {
    const order = (app: string) => {
      const i = (AGENDA_SOURCES as readonly string[]).indexOf(app);
      return i < 0 ? AGENDA_SOURCES.length : i;
    };
    return [...this.sources.values()].sort((a, b) => order(a.app) - order(b.app) || a.app.localeCompare(b.app));
  }

  /** Subscribes to each source's topic on the bus; answers the unsubscribe. */
  attach(
    bus: { subscribe(filter: string, fn: (m: { topic: string; msg: { version?: unknown; data?: unknown } | null; ok: boolean; errors: string[] }) => void): () => void },
    { log = () => {}, now = () => new Date(), sources = AGENDA_SOURCES as readonly string[] }: { log?: (line: string) => void; now?: () => Date; sources?: readonly string[] } = {},
  ): () => void {
    const offs = sources.map((app) =>
      bus.subscribe(agendaTopic(app), ({ msg, ok, errors }) => {
        const why = ok ? this.receive(app, msg, now().toISOString()) : errors.join("; ") || "not a message";
        if (why) log(`envies bus: ${app}'s agenda set aside (${why})`);
      }),
    );
    return () => offs.forEach((off) => off());
  }
}
