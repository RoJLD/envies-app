// The kit's PWA piece (hub-apps ADR-028): the manifest the browser installs, the service worker the page registers,
// and the icons tools/make-icons.mjs draws from the manifest.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ICON_FILES, icoOf, initialOf, inkOn, makeIcons, pngIcon, rgb, svgIcon } from "../tools/make-icons.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");
const manifest = JSON.parse(read("web/manifest.webmanifest"));

describe("the web manifest", () => {
  it("names the app, opens standalone at its root, with its colours", () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest).toMatchObject({ start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("lists the icons make-icons draws: 192 and 512 px PNGs, a maskable one and the SVG", () => {
    const icons: { src: string; sizes: string; purpose: string }[] = manifest.icons;
    expect(icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512", "any"]));
    expect(icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const i of icons) expect(ICON_FILES).toContain(i.src.replace("/icons/", ""));
  });

  it("is linked from the page, with the theme colour", () => {
    const page = read("web/index.html");
    expect(page).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(page).toContain(`<meta name="theme-color" content="${manifest.theme_color}">`);
  });
});

describe("the service worker", () => {
  const sw = read("web/sw.js");

  it("is registered by the page", () => {
    expect(read("web/app.js")).toMatch(/navigator\.serviceWorker\.register\("\/sw\.js"\)/);
  });

  it("caches the shell with the offline page, never the API", () => {
    const shell = JSON.parse(/const SHELL = (\[[^\]]*\]);/.exec(sw)?.[1]?.replace("OFFLINE", '"/offline.html"') ?? "[]");
    expect(shell).toEqual(expect.arrayContaining(["/", "/index.html", "/app.js", "/offline.html", "/manifest.webmanifest"]));
    expect(sw).toMatch(/const NEVER = \["\/api\/", "\/auth\/"\]/);
    expect(read("web/offline.html")).toContain("Hors ligne");
  });

  it("names its cache after the app, to raise with the shell", () => {
    expect(sw).toMatch(/const VERSION = "[^"]+-shell-v\d+";/);
  });
});

describe("make-icons", () => {
  it("takes the initial of the name, its accents removed", () => {
    expect(initialOf("garden")).toBe("G");
    expect(initialOf("Éphéméride")).toBe("E");
    expect(initialOf("  3 pommes")).toBe("3");
    expect(initialOf("—")).toBeNull();
  });

  it("reads #rrggbb only, and inks white on dark, black on light", () => {
    expect(rgb("#2f5d8a")).toEqual([47, 93, 138]);
    expect(() => rgb("blue")).toThrow("not a #rrggbb");
    expect(inkOn("#2f5d8a")).toBe("#ffffff");
    expect(inkOn("#f5f5f5")).toBe("#14161a");
  });

  it("draws the SVG: the colour and the initial's dots, or the square alone", () => {
    const svg = svgIcon({ letter: "I", color: "#2f5d8a" });
    expect(svg).toContain('fill="#2f5d8a"');
    expect(svg.match(/<circle /g)).toHaveLength(11);
    expect(svgIcon({ letter: null, color: "#2f5d8a" })).not.toContain("<circle");
  });

  it("writes PNGs of the asked size and an ICO holding the 256 px PNG", () => {
    const png = pngIcon({ size: 48, letter: "G", color: "#2f5d8a" });
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe(48);
    expect(png.readUInt32BE(20)).toBe(48);
    const ico = icoOf(png);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt32LE(14)).toBe(png.length);
    expect(ico.subarray(22).equals(png)).toBe(true);
  });

  it("writes the manifest's icons and the shortcut's from the manifest", () => {
    const dir = mkdtempSync(join(tmpdir(), "make-icons-"));
    try {
      const m = join(dir, "manifest.webmanifest");
      writeFileSync(m, JSON.stringify({ short_name: "Zoé", theme_color: "#f5f5f5" }));
      const written = makeIcons({ manifest: m, out: join(dir, "icons") });
      expect(written.map((p) => p.slice(join(dir, "icons").length + 1))).toEqual(ICON_FILES);
      const svg = readFileSync(join(dir, "icons", "icon.svg"), "utf8");
      expect(svg).toContain('fill="#f5f5f5"');
      expect(svg).toContain('fill="#14161a"');
      expect(readFileSync(join(dir, "icons", "icon-512.png")).readUInt32BE(16)).toBe(512);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
