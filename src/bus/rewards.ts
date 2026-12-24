// Envies on the hub's bus (hub-apps docs/bus.md, ADR-015; SPEC §4) through the kit's client (bus/node.js), as the
// identity « envies »:
//   - it publishes the reward pool, the retained state hub/envies/etat/recompenses, version 1,
//     data { entries: [{ entryId, titre, liste, kind, duree? }], updatedAt }: the owner's open entries marked
//     « récompense possible », at start and again after each change of the owner's lists (debounced);
//   - it reads App Focus's hub/focus/recompense_choisie, version 1, data { entryId, sessionId, eventId }, and records
//     the pick once per eventId (QoS 1 may deliver twice).
// Without HUB_BUS_URL (or the mqtt package, or the owner's account in passkey mode) it is off and says why; Envies
// works the same, the pool is simply not offered.
import type { BusStatus } from "../app.ts";
import type { Store } from "../store/store.ts";
import type { ExternalAgenda } from "./agenda.ts";

export const POOL_STATE = "recompenses";
export const PICK_TOPIC = "hub/focus/recompense_choisie";

/** The kit's client as Envies uses it (bus/node.js), typed here: the kit's files are the kit's, untouched. */
interface KitBus {
  enabled: boolean;
  why: string;
  connected?: boolean;
  setState(sujet: string, data: Record<string, unknown>): Promise<boolean>;
  subscribe(filter: string, fn: (m: { topic: string; msg: { version?: unknown; data?: unknown } | null; ok: boolean; errors: string[]; retained: boolean }) => void): () => void;
  close(): Promise<void>;
}
type ConnectBus = (opts: Record<string, unknown>) => Promise<KitBus>;

/** The kit's client from the sources (src/bus/ → bus/); the bundled server names its own (dist/ → bus/). */
export const KIT_BUS = new URL("../../bus/node.js", import.meta.url).href;

/** Loaded by its URL, so the type check does not walk the kit's plain JS. */
async function kitConnect(url: string): Promise<ConnectBus> {
  return ((await import(url)) as { connectBus: ConnectBus }).connectBus;
}

/** A pick as App Focus sends it (version 1), or null with what is wrong. */
export function pickOf(msg: { version?: unknown; data?: unknown } | null): { entryId: string; sessionId: string | null; eventId: string } | string {
  if (!msg || msg.version !== 1) return "not version 1";
  const d = msg.data as Record<string, unknown> | undefined;
  const id = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200;
  if (!d || !id(d.entryId)) return "data.entryId missing";
  if (!id(d.eventId)) return "data.eventId missing";
  if (d.sessionId !== undefined && d.sessionId !== null && !id(d.sessionId)) return "data.sessionId not a string";
  return { entryId: d.entryId as string, eventId: d.eventId as string, sessionId: (d.sessionId as string | undefined) ?? null };
}

export interface RewardsLink {
  status(): BusStatus;
  /** Publishes the pool now (the debounced publication's own step). */
  publish(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * Envies' broker password: its own HUB_BUS_PASSWORD_ENVIES (hub-apps kit 0.20.0, one password per app), else
 * HUB_BUS_PASSWORD, kept for a machine that has not set the app's own yet.
 */
export function busPassword(env: Record<string, string | undefined>): string | undefined {
  return env.HUB_BUS_PASSWORD_ENVIES || env.HUB_BUS_PASSWORD || undefined;
}

/**
 * Connects Envies' reward pool to the bus for one owner (`userId`: the local user, or ENVIES_BUS_ACCOUNT in passkey
 * mode; null leaves the bus off). HUB_BUS_URL, HUB_BUS_USER (default envies) and busPassword's from `env`; `mqtt`
 * is the module, for the tests. `debounceMs` gathers a burst of changes into one publication. `agenda`, when given,
 * reads the calendar's external events on the same connection (src/bus/agenda.ts).
 */
export async function connectRewards({ env = process.env, mqtt, log = () => {}, store, userId, now = () => new Date(), debounceMs = 500, kitBus = KIT_BUS, agenda }: {
  env?: Record<string, string | undefined>;
  kitBus?: string;
  mqtt?: { connect: (...args: unknown[]) => unknown };
  log?: (line: string) => void;
  store: Store;
  userId: string | null;
  now?: () => Date;
  debounceMs?: number;
  agenda?: ExternalAgenda;
}): Promise<RewardsLink> {
  if (!userId) {
    const why = "ENVIES_BUS_ACCOUNT is not set (passkey mode: whose pool to offer)";
    return { status: () => ({ available: false, connected: false, why }), publish: async () => false, close: async () => {} };
  }
  const bus = await (await kitConnect(kitBus))({
    app: "envies",
    ...(env.HUB_BUS_URL && { url: env.HUB_BUS_URL }),
    ...(env.HUB_BUS_USER && { username: env.HUB_BUS_USER }),
    ...(busPassword(env) && { password: busPassword(env) }),
    ...(mqtt && { mqtt }),
    log,
  });

  const publish = async () => {
    if (!bus.enabled) return false;
    const entries = await store.rewardPool(userId);
    try {
      return await bus.setState(POOL_STATE, { entries, updatedAt: now().toISOString() });
    } catch (e) {
      log(`envies bus: the pool not published: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  let unlisten = () => {};
  let unsubscribe = () => {};
  let unsubscribeAgenda = () => {};
  if (bus.enabled) {
    if (agenda) unsubscribeAgenda = agenda.attach(bus, { log, now });
    unlisten = store.onChange((c) => {
      if (c.userId !== userId) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void publish();
      }, debounceMs);
    });
    unsubscribe = bus.subscribe(PICK_TOPIC, ({ msg, ok, errors }) => {
      const pick = ok ? pickOf(msg) : errors.join("; ") || "not a message";
      if (typeof pick === "string") {
        log(`envies bus: a recompense_choisie set aside (${pick})`);
        return;
      }
      Promise.resolve()
        .then(() => store.recordPick(userId, { ...pick, at: now().toISOString() }))
        .then((r) => log(`envies bus: pick ${pick.eventId} of ${pick.entryId}: ${r}`))
        .catch((e: unknown) => log(`envies bus: pick ${pick.eventId} not stored: ${e instanceof Error ? e.message : String(e)}`));
    });
    // not awaited: while the broker is away, mqtt.js holds a QoS 1 publication until it reconnects, and Envies'
    // start must not wait for the broker
    void publish();
  }

  return {
    status: () => ({ available: bus.enabled, connected: bus.enabled && Boolean(bus.connected), why: bus.why }),
    publish,
    close: async () => {
      if (timer) clearTimeout(timer);
      unlisten();
      unsubscribe();
      unsubscribeAgenda();
      await bus.close();
    },
  };
}
