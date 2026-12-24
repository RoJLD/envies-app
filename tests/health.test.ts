import { describe, expect, it } from "vitest";
import { health } from "../src/health.ts";

describe("health", () => {
  it("answers ok with the app's id", () => {
    expect(health()).toEqual({ ok: true, app: "envies" });
  });
});
