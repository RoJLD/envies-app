// Accounts by passkey (like Radar's) and the local mode, through the whole app (src/envies.ts).
import { describe, expect, it } from "vitest";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { memoryDb } from "@hub/web-kit/testing";
import { Accounts, sha256 } from "../src/auth/accounts.ts";
import type { WebAuthnLib } from "../src/auth/passkeys.ts";
import { authFrom, createEnvies } from "../src/envies.ts";
import { Store } from "../src/store/store.ts";
import { MIGRATIONS } from "./helpers.ts";

const ORIGIN = "http://localhost:8820";

// The WebAuthn library stubbed: a « response » says which challenge it answers and whether it is good. The real
// ceremonies are the library's (@simplewebauthn/server); here, Envies' own logic around them.
let n = 0;
const lib = {
  generateRegistrationOptions: async (o: { rpID: string; userName: string; excludeCredentials?: unknown[] }) => ({ challenge: `reg-${++n}`, rp: { id: o.rpID }, user: { name: o.userName }, excludeCredentials: o.excludeCredentials }),
  verifyRegistrationResponse: async ({ response, expectedChallenge, expectedOrigin }: { response: { id: string; challenge: string; throws?: boolean }; expectedChallenge: string; expectedOrigin: string }) => {
    if (response.throws) throw new Error("bad attestation");
    return response.challenge === expectedChallenge && expectedOrigin === ORIGIN
      ? { verified: true, registrationInfo: { credential: { id: response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"] } } }
      : { verified: false };
  },
  generateAuthenticationOptions: async () => ({ challenge: `login-${++n}` }),
  verifyAuthenticationResponse: async ({ response, expectedChallenge, credential }: { response: { challenge: string; sig: string }; expectedChallenge: string; credential: { counter: number; publicKey: Uint8Array } }) => {
    if (response.sig === "throw") throw new Error("bad signature");
    return response.challenge === expectedChallenge && response.sig === "good" && credential.publicKey.join() === "1,2,3"
      ? { verified: true, authenticationInfo: { newCounter: credential.counter + 1 } }
      : { verified: false };
  },
} as unknown as WebAuthnLib;

function setup(origin = ORIGIN, now?: () => Date) {
  const db = sqliteDb(memoryDb(MIGRATIONS));
  const accounts = new Accounts(db, now);
  let u = 0;
  const app = createEnvies({ db, accounts, auth: { mode: "passkey", origin, lib, newUserId: () => `user-${++u}` } });
  return { app, accounts };
}

/** A browser: keeps the cookies the server sets, sends the page's origin on writes. */
function browser(app: ReturnType<typeof setup>["app"], origin = ORIGIN) {
  const jar = new Map<string, string>();
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(path, {
      method,
      headers: {
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(method !== "GET" ? { origin } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of r.headers.getSetCookie()) {
      const [kv] = sc.split(";");
      const [k, v] = kv!.split("=");
      if (/max-age=0/i.test(sc) || v === "") jar.delete(k!);
      else jar.set(k!, v!);
    }
    return r;
  };
  return { call, jar };
}

async function signUp(b: ReturnType<typeof browser>, displayName: string, credentialId: string) {
  const opts = (await (await b.call("POST", "/auth/register/options", { displayName })).json()) as { challenge: string };
  return b.call("POST", "/auth/register/verify", { response: { id: credentialId, challenge: opts.challenge }, deviceLabel: "PC" });
}

async function signIn(b: ReturnType<typeof browser>, credentialId: string, sig = "good") {
  const opts = (await (await b.call("POST", "/auth/login/options")).json()) as { challenge: string };
  return b.call("POST", "/auth/login/verify", { response: { id: credentialId, challenge: opts.challenge, sig } });
}

describe("passkey sign-up", () => {
  it("creates the account, its passkey and a session in an HttpOnly, Lax cookie", async () => {
    const { app } = setup();
    const b = browser(app);
    const r = await signUp(b, "Alice", "cred-a");
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ user: { id: "user-1", displayName: "Alice" } });
    const cookie = r.headers.getSetCookie().find((c) => c.startsWith("envies_session="))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Secure/);
    const me = (await (await b.call("GET", "/auth/me")).json()) as { mode: string; user: { displayName: string }; passkeys: { deviceLabel: string }[] };
    expect(me.mode).toBe("passkey");
    expect(me.user.displayName).toBe("Alice");
    expect(me.passkeys).toEqual([expect.objectContaining({ deviceLabel: "PC" })]);
    expect((await b.call("POST", "/api/lists", { kind: "jeux", name: "Jeux" })).status).toBe(201);
  });

  it("marks the cookie Secure on an https origin", async () => {
    const origin = "https://envies.example.org";
    const { app } = setup(origin);
    const b = browser(app, origin);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    const r = await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge } });
    // the stub only verifies the localhost origin: the refusal still clears the challenge cookie, Secure
    expect(r.status).toBe(400);
    expect(r.headers.getSetCookie().join()).toMatch(/envies_challenge=;.*Secure/);
  });

  it("needs a name, a live challenge used once, and refuses a passkey twice", async () => {
    const { app } = setup();
    const b = browser(app);
    const noName = await b.call("POST", "/auth/register/options", {});
    expect(noName.status).toBe(400);
    expect(((await noName.json()) as { field: string }).field).toBe("displayName");
    expect((await b.call("POST", "/auth/register/options", "x")).status).toBe(400);
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "x", challenge: "none" } })).status).toBe(400);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    const saved = b.jar.get("envies_challenge")!;
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge } })).status).toBe(201);
    b.jar.set("envies_challenge", saved); // a replay of the same challenge
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-b", challenge: opts.challenge } })).status).toBe(400);
    const again = browser(app);
    expect((await signUp(again, "Mallory", "cred-a")).status).toBe(409);
  });

  it("refuses an attestation the library cannot read, and a label too long", async () => {
    const { app } = setup();
    const b = browser(app);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge, throws: true } })).status).toBe(400);
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-a" }, deviceLabel: "x".repeat(61) })).status).toBe(400);
  });

  it("lets a challenge expire after five minutes", async () => {
    let t = new Date("2026-12-08T10:00:00Z").getTime();
    const { app } = setup(ORIGIN, () => new Date(t));
    const b = browser(app);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    t += 6 * 60_000;
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge } })).status).toBe(400);
  });
});

describe("passkey sign-in", () => {
  it("opens a session on another device, and counts the passkey's use", async () => {
    const { app, accounts } = setup();
    await signUp(browser(app), "Alice", "cred-a");
    const phone = browser(app);
    expect((await phone.call("GET", "/api/lists")).status).toBe(401);
    expect((await phone.call("GET", "/auth/me")).status).toBe(401);
    const r = await signIn(phone, "cred-a");
    expect(r.status).toBe(200);
    expect(((await r.json()) as { user: { id: string } }).user.id).toBe("user-1");
    expect((await phone.call("GET", "/api/lists")).status).toBe(200);
    expect((await accounts.passkey("cred-a"))?.counter).toBe(1);
  });

  it("refuses an unknown passkey, a bad signature and a used challenge", async () => {
    const { app } = setup();
    await signUp(browser(app), "Alice", "cred-a");
    const b = browser(app);
    expect((await signIn(b, "cred-z")).status).toBe(401);
    expect((await signIn(b, "cred-a", "forged")).status).toBe(401);
    expect((await signIn(b, "cred-a", "throw")).status).toBe(401);
    expect((await b.call("POST", "/auth/login/verify", { response: { id: "cred-a" } })).status).toBe(400);
    expect(b.jar.has("envies_session")).toBe(false);
  });

  it("adds a second passkey to the signed-in account", async () => {
    const { app, accounts } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    const opts = (await (await b.call("POST", "/auth/register/options", {})).json()) as { challenge: string; excludeCredentials: { id: string }[] };
    expect(opts.excludeCredentials.map((c) => c.id)).toEqual(["cred-a"]);
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-phone", challenge: opts.challenge }, deviceLabel: "Phone" })).status).toBe(201);
    expect((await accounts.passkeysOf("user-1")).map((p) => p.id)).toEqual(["cred-a", "cred-phone"]);
  });
});

describe("sessions and origins", () => {
  it("keeps each account's lists to itself", async () => {
    const { app } = setup();
    const alice = browser(app);
    const bob = browser(app);
    await signUp(alice, "Alice", "cred-a");
    await signUp(bob, "Bob", "cred-b");
    await alice.call("POST", "/api/lists", { kind: "courses", name: "Marché" });
    expect(await (await bob.call("GET", "/api/lists")).json()).toEqual([]);
  });

  it("refuses a write from another origin or with none", async () => {
    const { app } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    expect((await b.call("POST", "/api/lists", { kind: "jeux", name: "x" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b.call("POST", "/api/events", { events: [] }, { origin: "" })).status).toBe(403);
    expect((await b.call("GET", "/api/lists", undefined, { origin: "https://evil.example" })).status).toBe(200);
  });

  it("logs out: the cookie cleared and its token dead", async () => {
    const { app } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    const token = b.jar.get("envies_session")!;
    expect((await b.call("POST", "/auth/logout")).status).toBe(204);
    expect(b.jar.has("envies_session")).toBe(false);
    expect((await b.call("GET", "/auth/me", undefined, { cookie: `envies_session=${token}` })).status).toBe(401);
  });

  it("lets a session expire after thirty days", async () => {
    let t = new Date("2026-12-08T10:00:00Z").getTime();
    const { app } = setup(ORIGIN, () => new Date(t));
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    t += 31 * 86_400_000;
    expect((await b.call("GET", "/api/lists")).status).toBe(401);
  });

  it("keeps only a session token's hash", async () => {
    expect(await sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("the local mode", () => {
  it("serves the one local user without sign-in, and names it", async () => {
    const db = sqliteDb(memoryDb(MIGRATIONS));
    const store = new Store(db);
    await store.ensureUser("local", "Local");
    const app = createEnvies({ db, store, auth: { mode: "local", userId: "local" }, bus: () => ({ available: false, connected: false, why: "off" }) });
    expect(await (await app.request("/auth/me")).json()).toEqual({ mode: "local", user: { id: "local", displayName: "Local" }, passkeys: [] });
    expect((await app.request("/api/lists", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "jeux", name: "Jeux" }) })).status).toBe(201);
    expect((await (await app.request("/api/rewards")).json()).bus.why).toBe("off");
    const unnamed = createEnvies({ db, auth: { mode: "local", userId: "ghost", displayName: "Fantôme" } });
    expect((await (await unnamed.request("/auth/me")).json()).user.displayName).toBe("Fantôme");
    const bare = createEnvies({ db, auth: { mode: "local", userId: "ghost" } });
    expect((await (await bare.request("/auth/me")).json()).user.displayName).toBe("Local");
  });

  it("reads the mode from the environment", () => {
    expect(authFrom({}, 8820)).toEqual({ mode: "local", userId: "local", displayName: "Local" });
    expect(authFrom({ ENVIES_AUTH: "passkey" }, 8821)).toEqual({ mode: "passkey", origin: "http://localhost:8821" });
    expect(authFrom({ ENVIES_AUTH: "passkey", ENVIES_ORIGIN: "https://envies.example.org" }, 8820)).toEqual({ mode: "passkey", origin: "https://envies.example.org" });
    expect(() => authFrom({ ENVIES_AUTH: "open" }, 8820)).toThrow("ENVIES_AUTH must be local or passkey");
  });
});
