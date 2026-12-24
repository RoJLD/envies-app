// What the tests share: an in-memory store with the app's migrations, invented users, and the app with a test caller.
import { join } from "node:path";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { memoryDb } from "@hub/web-kit/testing";
import { createApp, type BusStatus } from "../src/app.ts";
import { Store } from "../src/store/store.ts";

export const MIGRATIONS = join(import.meta.dirname, "..", "migrations");

// Invented users for the tests (the repo's code and tests name no one).
export const ALICE = "user-alice";
export const BOB = "user-bob";

export const NOW = new Date("2026-12-08T10:00:00Z");

/** A store over a fresh in-memory SQLite, its clock fixed and its ids counted (id-00001, id-00002, …). */
export async function memoryStore(): Promise<Store> {
  let n = 0;
  const store = new Store(sqliteDb(memoryDb(MIGRATIONS)), () => NOW, () => `id-${String(++n).padStart(5, "0")}`);
  await store.ensureUser(ALICE, "Alice");
  await store.ensureUser(BOB, "Bob");
  return store;
}

/** The app whose caller is the user named by the X-Test-User header (none: signed out). */
export async function testApp(bus?: () => BusStatus) {
  const store = await memoryStore();
  const app = createApp({ store, auth: async (c) => c.req.header("x-test-user") ?? null, ...(bus && { bus }) });
  const call = (method: string, path: string, body?: unknown, user: string | null = ALICE) =>
    app.request(path, {
      method,
      headers: { ...(user ? { "x-test-user": user } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  return { app, store, call };
}
