// Envies' whole HTTP app: who the caller is (the PC's local user, or passkey accounts like Radar's), the account's
// routes, then the user API (src/app.ts). The same on Node and, one day, on Workers.
import type { SqlDb } from "@hub/web-kit/store";
import { Hono } from "hono";
import { createApp, type Auth, type BusStatus } from "./app.ts";
import type { ExternalSource } from "./bus/agenda.ts";
import { Accounts } from "./auth/accounts.ts";
import { passkeyAuth, type PasskeyConfig } from "./auth/passkeys.ts";
import { InputError } from "./core/model.ts";
import { Store } from "./store/store.ts";

export type AuthMode = { mode: "local"; userId: string; displayName?: string } | ({ mode: "passkey" } & PasskeyConfig);

export interface EnviesDeps {
  db: SqlDb;
  auth: AuthMode;
  store?: Store;
  accounts?: Accounts;
  bus?: () => BusStatus;
  agenda?: () => ExternalSource[];
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function createEnvies({ db, auth, store = new Store(db), accounts = new Accounts(db), bus, agenda }: EnviesDeps): Hono {
  const app = new Hono();
  let who: Auth;
  // the account's routes refuse a bad body as the API does: 400 with the field
  app.onError((err, c) => {
    if (err instanceof InputError) return c.json({ error: err.message, field: err.field }, 400);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  if (auth.mode === "passkey") {
    const pk = passkeyAuth(accounts, auth);
    // A write must come from the page's own origin (with the Lax session cookie, no other site can act for the user).
    app.use("*", async (c, next) => {
      if (MUTATING.has(c.req.method) && c.req.header("origin") !== pk.origin) return c.json({ error: "foreign origin" }, 403);
      return next();
    });
    app.route("/", pk.routes);
    who = pk.currentUser;
  } else {
    who = async () => auth.userId;
    app.get("/auth/me", async (c) =>
      c.json({ mode: "local", user: { id: auth.userId, displayName: (await accounts.displayName(auth.userId)) ?? auth.displayName ?? "Local" }, passkeys: [] }),
    );
  }

  app.route("/", createApp({ store, auth: who, ...(bus && { bus }), ...(agenda && { agenda }) }));
  return app;
}

/** The auth mode from the environment: local by default (the PC's own app); passkey with its origin. */
export function authFrom(env: Record<string, string | undefined>, port: number, localUser = "local"): AuthMode {
  const mode = env.ENVIES_AUTH ?? "local";
  if (mode === "local") return { mode: "local", userId: localUser, displayName: "Local" };
  if (mode === "passkey") return { mode: "passkey", origin: env.ENVIES_ORIGIN ?? `http://localhost:${port}` };
  throw new Error(`envies: ENVIES_AUTH must be local or passkey, not ${mode}`);
}
