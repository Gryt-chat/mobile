import { useEffect, useState } from "react";
import {
  cardPattern,
  DEFAULT_EMOJI,
  GRYT_MARK,
  owlMark,
  unicodeEmojiMark,
  type CardStyle,
  type PatternMark,
} from "@gryt/ui/card-core";
import type { Tile } from "@gryt/ui/card-tiles";

import { getServerHttpBase } from "../servers/address";

let tiles: Promise<Map<string, Tile>> | null = null;

/** Every tile's paths, parsed the first time a card needs one rather than at launch. */
function loadTiles(): Promise<Map<string, Tile>> {
  tiles ??= import("@gryt/ui/card-tiles").then((m) => new Map(m.TILES.map((t) => [t.id, t])));
  return tiles;
}

/** What the icon pattern strews when a card picks none, as on desktop. */
const DEFAULT_ICON = "star";
const icons = new Map<string, Promise<PatternMark | null>>();

/**
 * A Phosphor icon in its regular weight, by name from the server, since bundling all of them
 * would put about 1,500 icons into the app. The server fetches it, so no CDN sees the reader.
 */
function iconMark(host: string, name: string): Promise<PatternMark | null> {
  const safe = /^[a-z0-9-]{1,48}$/.test(name) ? name : DEFAULT_ICON;
  const key = `${host} ${safe}`;
  let hit = icons.get(key);
  if (!hit) {
    hit = fetch(`${getServerHttpBase(host)}/api/link-preview/card-icon/${safe}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ body?: string }>) : null))
      .then((json) => (typeof json?.body === "string" ? { viewBox: "0 0 256 256", body: json.body, mono: true } : null))
      .catch(() => null);
    icons.set(key, hit);
  }
  return hit;
}

/** A server emoji as a mark: fetched once and inlined, since the pattern is one SVG. */
async function imageMark(url: string): Promise<PatternMark | null> {
  const response = await fetch(url);
  if (!response.ok) return null;
  const blob = await response.blob();
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  if (!data.startsWith("data:image/")) return null;
  return {
    viewBox: "0 0 100 100",
    body: `<image href='${data}' width='100' height='100' preserveAspectRatio='xMidYMid meet'/>`,
    mono: false,
    tint: false,
  };
}

/** What a pattern needs besides the style: a tile's paths or the mark it strews. */
export function usePatternParts(
  style: CardStyle,
  owl: { nickname: string; worn?: string | null },
  /** This server's custom emoji, name to image, for a `server:` emoji. */
  customEmojis: ReadonlyMap<string, string>,
  /** The server the card is on, which fetches icon patterns. */
  host: string | null,
): { tile?: Tile; mark?: PatternMark } {
  const [parts, setParts] = useState<{ tile?: Tile; mark?: PatternMark }>({});
  const pattern = cardPattern(style.pattern);
  const emojiId = style.pEmoji ?? DEFAULT_EMOJI;
  const emojiUrl = emojiId.startsWith("server:") ? customEmojis.get(emojiId.slice(7)) : undefined;

  useEffect(() => {
    let live = true;
    const set = (next: { tile?: Tile; mark?: PatternMark }) => live && setParts(next);
    if (pattern.kind === "tile") void loadTiles().then((all) => set({ tile: all.get(pattern.id) }));
    else if (pattern.id === "gryt-faces") set({ mark: { ...GRYT_MARK, mono: false } });
    else if (pattern.id === "icon" && host) {
      void iconMark(host, style.pIcon ?? DEFAULT_ICON)
        .then((mark) => mark ?? iconMark(host, DEFAULT_ICON))
        .then((mark) => set({ mark: mark ?? undefined }));
    } else if (pattern.id === "my-owl") set({ mark: owlMark(owl.nickname, owl.worn) ?? undefined });
    else if (pattern.id === "emoji" && emojiId.startsWith("unicode:")) set({ mark: unicodeEmojiMark(emojiId.slice(8)) });
    else if (pattern.id === "emoji" && emojiUrl) {
      void imageMark(emojiUrl)
        .then((mark) => set({ mark: mark ?? unicodeEmojiMark(DEFAULT_EMOJI.slice(8)) }))
        .catch(() => set({ mark: unicodeEmojiMark(DEFAULT_EMOJI.slice(8)) }));
    } else if (pattern.id === "emoji") set({ mark: unicodeEmojiMark(DEFAULT_EMOJI.slice(8)) });
    else set({});
    return () => {
      live = false;
    };
  }, [pattern.id, pattern.kind, style.pIcon, emojiId, emojiUrl, owl.nickname, owl.worn, host]);

  return parts;
}
