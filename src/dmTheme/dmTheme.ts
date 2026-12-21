import {
  contrastRatio,
  dmThemeBackdrop,
  dmThemePatternAlpha,
  dmThemePatternInk,
  dmThemePreset,
  parseDmTheme,
  type DmTheme,
  type DmThemeBackground,
  type DmThemeFill,
  type DmThemeMode,
  type DmThemePattern,
  type DmThemePatternFade,
} from "@gryt/core";
import { patternLayers, type PatternMark } from "@gryt/ui/card-core";
import type { Tile } from "@gryt/ui/card-tiles";

import { svgOf } from "../card/cardLook";

/** A fill as a React Native style. Gradients sit at 135°, like desktop's. */
export function paint(fill: DmThemeFill): { backgroundColor?: string; backgroundImage?: string } {
  return fill.kind === "solid" ? { backgroundColor: fill.color } : { backgroundImage: `linear-gradient(135deg, ${fill.from}, ${fill.to})` };
}

/** The theme a conversation from the server carries, checked, or null for the default look. */
export function themeOf(conversation: object | undefined): DmTheme | null {
  return parseDmTheme(conversation && "theme" in conversation ? conversation.theme : null);
}

export function themeName(theme: DmTheme | null): string {
  if (!theme) return "Default";
  return dmThemePreset(theme.id)?.name ?? "Custom";
}

export function sameTheme(a: DmTheme | null, b: DmTheme | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** "You changed the theme to Sunset". A custom one has no name to give. */
export function themeLine(who: string, theme: DmTheme | null): string {
  return theme && !dmThemePreset(theme.id) ? `${who} changed the theme` : `${who} changed the theme to ${themeName(theme)}`;
}

/** What Custom edits. The other mode is derived from it, as core does for any custom theme. */
export interface CustomDraft {
  kind: "solid" | "gradient";
  a: string;
  b: string;
  /** Off keeps your own background. */
  tint: boolean;
  bg: string;
  pattern: DmThemePattern | null;
}

export const DEFAULT_DRAFT: CustomDraft = { kind: "gradient", a: "#0f766e", b: "#1d4ed8", tint: true, bg: "#061213", pattern: null };
export const DEFAULT_PATTERN: DmThemePattern = { id: "waves-1", scale: 120, rotate: 0, opacity: 28, fade: "none" };

function mix(a: string, b: string, t: number): string {
  const ch = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round((ch(a, i) + (ch(b, i) - ch(a, i)) * t) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The stored theme. Received is the background a tenth toward white, or your own received colour without one. */
export function draftTheme(d: CustomDraft, ownReceived: string): DmTheme {
  const sent: DmThemeFill = d.kind === "gradient" ? { kind: "gradient", from: d.a, to: d.b } : { kind: "solid", color: d.a };
  return {
    id: "custom",
    sent,
    received: d.tint ? mix(d.bg, "#ffffff", 0.1) : ownReceived,
    background: d.tint ? { kind: "solid", color: d.bg } : { kind: "none" },
    ...(d.pattern && { pattern: d.pattern }),
  };
}

/** Back from a stored custom theme, so Custom opens on what the conversation wears. */
export function draftOf(theme: DmTheme | null): CustomDraft {
  if (!theme || dmThemePreset(theme.id)) return DEFAULT_DRAFT;
  const s = theme.sent;
  const bg = theme.background;
  return {
    kind: s.kind,
    a: s.kind === "solid" ? s.color : s.from,
    b: s.kind === "solid" ? s.color : s.to,
    tint: bg.kind !== "none",
    bg: stopsOf(bg)[0] ?? DEFAULT_DRAFT.bg,
    pattern: theme.pattern ?? null,
  };
}

function stopsOf(fill: DmThemeBackground): string[] {
  if (fill.kind === "none") return [];
  return fill.kind === "solid" ? [fill.color] : [fill.from, fill.to];
}

/** Whether bubble text reads on the draft's own colours. */
export function readableDraft(d: CustomDraft): boolean {
  return parseDmTheme(draftTheme(d, "#000000")) !== null;
}

/* Desktop's fix buttons: each colour stepped darker until white text reads on it, or lighter
   until black does. */
export function shade(hex: string, toWhite: boolean): string {
  let c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const out = () =>
    `#${c
      .map((v) =>
        Math.round(Math.min(1, Math.max(0, v)) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  for (let i = 0; i < 60 && contrastRatio(out(), toWhite ? "#ffffff" : "#000000") < 4.5; i++) {
    c = c.map((v) => (toWhite ? v * 0.97 : v + (1 - v) * 0.06));
  }
  return out();
}

export const FADES: [DmThemePatternFade, string][] = [
  ["none", "None"],
  ["top", "Top"],
  ["bottom", "Bottom"],
  ["radial", "Edges"],
];

/** The backdrop behind bare text on the chat background while a pattern is on, as rgba. */
export function backdropOf(surface: string, mode: DmThemeMode): string {
  const { color, alpha } = dmThemeBackdrop(surface, mode);
  return `rgba(${[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(",")},${alpha})`;
}

/** The card's pattern drawn for a conversation: its ink per mode, held to the strength bare text allows. */
export function patternXml(
  pattern: DmThemePattern,
  mode: DmThemeMode,
  colours: { surface: string; muted: string },
  parts: { tile?: Tile; mark?: PatternMark },
  /** A swatch shows the pattern bolder and smaller than the chat does. */
  swatch = false,
): string | null {
  const ink = dmThemePatternInk(pattern, mode);
  const wanted = (pattern.opacity ?? 40) / 100;
  const alpha = swatch ? Math.max(0.3, wanted) : dmThemePatternAlpha(colours.surface, ink, colours.muted, mode, wanted);
  const layers = patternLayers(
    pattern.id,
    {
      ink,
      alpha,
      scale: ((pattern.scale ?? 100) / 100) * (swatch ? 0.6 : 1),
      rotate: pattern.rotate ?? 0,
      fade: swatch ? "none" : (pattern.fade ?? "none"),
      seed: pattern.seed ?? 0,
      stroke: pattern.stroke ? pattern.stroke / 100 : undefined,
      ...parts,
    },
    { owl: ink, accent: ink, surface: colours.surface },
  );
  return svgOf(layers.image);
}
