import { describe, expect, it } from "vitest";
import { contrastRatio, DM_THEME_PRESETS, dmThemeOfPreset, parseDmTheme } from "@gryt/core";

import { DEFAULT_DRAFT, draftOf, draftTheme, patternXml, readableDraft, shade, themeLine, themeName, themeOf } from "./dmTheme";

describe("a conversation's theme on the phone", () => {
  it("reads the theme off a conversation, and none as Default", () => {
    const tide = dmThemeOfPreset(DM_THEME_PRESETS.find((p) => p.id === "tide")!);
    expect(themeOf({ theme: tide })?.id).toBe("tide");
    expect(themeOf({})).toBeNull();
    expect(themeName(null)).toBe("Default");
    expect(themeLine("You", tide)).toBe("You changed the theme to Tide");
    expect(themeLine("Mira", draftTheme(DEFAULT_DRAFT, "#222222"))).toBe("Mira changed the theme");
  });

  it("stores a custom draft the server and core accept, and opens it again the same", () => {
    const draft = { ...DEFAULT_DRAFT, pattern: { id: "waves-1", scale: 120 } };
    const theme = draftTheme(draft, "#222222");
    expect(parseDmTheme(theme)).toEqual(theme);
    expect(draftOf(theme)).toEqual(draft);
    expect(draftTheme({ ...draft, tint: false }, "#222222")).toMatchObject({ received: "#222222", background: { kind: "none" } });
  });

  it("fixes colours text can't read on, one darker for white and one lighter for black", () => {
    const failing = { ...DEFAULT_DRAFT, a: "#7c3aed", b: "#facc15" };
    expect(readableDraft(failing)).toBe(false);
    const dark = [failing.a, failing.b].map((c) => shade(c, true));
    const light = [failing.a, failing.b].map((c) => shade(c, false));
    expect(dark.every((c) => contrastRatio(c, "#ffffff") >= 4.5)).toBe(true);
    expect(light.every((c) => contrastRatio(c, "#000000") >= 4.5)).toBe(true);
    expect(readableDraft({ ...failing, a: dark[0], b: dark[1] })).toBe(true);
  });

  it("draws a classic pattern as SVG, held under the card's 40%", () => {
    const xml = patternXml({ id: "dots", opacity: 40 }, "dark", { surface: "#111318", muted: "#888888" }, {});
    expect(xml).toMatch(/^<svg/);
    const alpha = Number(/fill-opacity='([\d.]+)'/.exec(xml ?? "")?.[1]);
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThanOrEqual(0.4);
  });
});
