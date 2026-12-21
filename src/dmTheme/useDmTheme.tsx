import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";
import { dmThemeLook, dmThemeText, dmThemeTokens, type DmTheme, type DmThemePattern } from "@gryt/core";
import { useTheme } from "@gryt/ui-native";
import type { CardStyle } from "@gryt/ui/card-core";

import { usePatternParts } from "../card/usePatternParts";
import { useAppearance } from "../preferences/appearance";
import { backdropOf, paint, patternXml } from "./dmTheme";

/** While a themed conversation is open the whole app wears its colours. Leaving takes them off. */
export function useDmThemeOverride(theme: DmTheme | null, open: boolean): void {
  const { resolvedAppearance, showDmThemes, setDmTokens } = useAppearance();
  const key = open && showDmThemes && theme ? JSON.stringify(dmThemeTokens(theme, resolvedAppearance)) : null;
  useEffect(() => {
    if (!key) return;
    setDmTokens(JSON.parse(key));
    return () => setDmTokens(null);
  }, [key, setDmTokens]);
}

export interface DmBubbles {
  sent: { backgroundColor?: string; backgroundImage?: string };
  sentInk: string;
  received: string;
  receivedInk: string;
}

/** The bubbles' fills and inks, or null when the conversation draws in your own colours. */
export function useDmBubbles(theme: DmTheme | null): DmBubbles | null {
  const { resolvedAppearance, showDmThemes } = useAppearance();
  const key = theme && showDmThemes ? JSON.stringify(dmThemeLook(theme, resolvedAppearance)) : null;
  // Memoised on the look, since every message row compares it by reference.
  return useMemo(() => {
    if (!key) return null;
    const look = JSON.parse(key) as ReturnType<typeof dmThemeLook>;
    return {
      sent: paint(look.sent),
      sentInk: dmThemeText(look.sent),
      received: look.received,
      receivedInk: dmThemeText({ kind: "solid", color: look.received }),
    };
  }, [key]);
}

/** The pill behind bare text on the chat background, only while a pattern is drawn there. */
export const DmBackdrop = createContext<string | null>(null);
export const useDmBackdrop = () => useContext(DmBackdrop);

/** A pattern's tile or mark, loaded the way a card's is. */
export function usePatternOf(pattern: DmThemePattern | null | undefined, host: string | null) {
  const style = { pattern: pattern?.id ?? "none", pIcon: pattern?.icon, pEmoji: pattern?.emoji ? `unicode:${pattern.emoji}` : undefined } as CardStyle;
  return usePatternParts(style, { nickname: "" }, NO_EMOJIS, host);
}
const NO_EMOJIS = new Map<string, string>();

/** The conversation's background and pattern behind the message list, and the pill for bare text over it. */
export function ChatBackdrop({ theme, host, children }: { theme: DmTheme | null; host: string | null; children: ReactNode }) {
  const native = useTheme();
  const { resolvedAppearance, showDmThemes } = useAppearance();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const on = showDmThemes ? theme : null;
  const parts = usePatternOf(on?.pattern, host);
  const bg = on ? dmThemeLook(on, resolvedAppearance).background : null;
  const xml = on?.pattern ? patternXml(on.pattern, resolvedAppearance, native.color, parts) : null;
  const pill = on?.pattern ? backdropOf(native.color.surface, resolvedAppearance) : null;
  return (
    <View
      style={{ flex: 1, ...(bg?.kind === "gradient" ? { backgroundImage: `linear-gradient(180deg, ${bg.from}, ${bg.to})` } : null) }}
      onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
    >
      {xml && size.width > 0 ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0 }}>
          <SvgXml xml={xml} width={size.width} height={size.height} />
        </View>
      ) : null}
      <DmBackdrop.Provider value={pill}>{children}</DmBackdrop.Provider>
    </View>
  );
}
