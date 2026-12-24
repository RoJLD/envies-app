// The artifact face's seed (kit.json artifact, hub-apps ADR-059): the invented lists and entries `hub.ps1 artifact
// envies` posts to a throwaway server before recording the face's fixture. Each event must still be one the API
// applies, and the reads the face records must answer, or the face would show less than the seed says.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testApp } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const kit = JSON.parse(readFileSync(join(ROOT, "kit.json"), "utf8"));
const seed = JSON.parse(readFileSync(join(ROOT, "fixtures", "face-seed.json"), "utf8"));

describe("the artifact face's seed", () => {
  it("is the sandbox record's seed, posted to the outbox's route", () => {
    expect(kit.artifact.record.source).toBe("sandbox");
    expect(kit.artifact.record.seed).toEqual([{ post: "/api/events", file: "fixtures/face-seed.json" }]);
    expect(kit.artifact.record.env.ENVIES_DB).toContain("{tmp}");
  });

  it("is applied whole, every kind of list with entries, rewards among them", async () => {
    const { call } = await testApp();
    const res = await call("POST", "/api/events", seed);
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { id: string; status: string; error?: string }[] };
    expect(results.filter((r) => r.status !== "applied")).toEqual([]);
    const lists = (await (await call("GET", "/api/lists")).json()) as { id: string; kind: string; total: number }[];
    expect(new Set(lists.map((l) => l.kind))).toEqual(new Set(["courses", "achats", "jeux", "experiences", "voyages", "objectifs", "routines"]));
    for (const l of lists) expect(l.total).toBeGreaterThan(0);
    for (const p of kit.artifact.record.paths as (string | { each: string })[]) {
      // the app's own reads (the sign-in routes and the devkit's backlog are mounted by src/envies.ts and the server)
      if (typeof p !== "string" || !p.startsWith("/api/") || p === "/api/hub/dev") continue;
      expect((await call("GET", p)).status, p).toBe(200);
    }
    const rewards = (await (await call("GET", "/api/rewards")).json()) as { pool: unknown[]; locked: unknown[] };
    expect(rewards.pool.length).toBeGreaterThan(0);
    expect(rewards.locked.length).toBeGreaterThan(0);
  });
});
