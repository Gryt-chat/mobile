import AsyncStorage from "@react-native-async-storage/async-storage";
import { useColorScheme } from "react-native";
import type { GrytTheme } from "@gryt/theme";
import { grytThemeToOptions } from "@gryt/theme";
import type { GrytAppearance, NativeThemeOptions } from "@gryt/ui-native";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  DEFAULT_APPEARANCE,
  isAppearance,
  resolveAppearance,
  type AppearancePreference,
} from "./appearanceChoice";
import { customThemeId, resolveActiveTheme, type SavedTheme } from "./appearanceTheme";

/**
 * How messages are drawn. An enum rather than a boolean: "Compact" reads like the off
 * position of a switch and is not. The desktop offers the same three (GRYT-1723).
 */
export type MessageLayout = "cozy" | "compact" | "bubbles";

/** Which side your own messages sit on. Everyone else's stay on the left. */
export type OwnMessageSide = "left" | "right";

export const OWN_MESSAGE_SIDES: { value: OwnMessageSide; label: string; hint: string }[] = [
  { value: "left", label: "On the left", hint: "With everyone else's." },
  { value: "right", label: "On the right", hint: "Easier to spot what you said." },
];

export const MESSAGE_LAYOUTS: { value: MessageLayout; label: string; hint: string }[] = [
  {
    value: "cozy",
    label: "Cozy",
    hint: "Avatars, and a run of messages from one person grouped under one name.",
  },
  {
    value: "compact",
    label: "Compact",
    hint: "No avatars. More room for the words, and more of them on screen.",
  },
  {
    value: "bubbles",
    label: "Bubbles",
    hint: "Each message in its own bubble.",
  },
];

const STORAGE_KEY = "appearance";
// Bubbles, yours on the right: what a phone chat app looks like (desktop defaults to Cozy).
const DEFAULT: MessageLayout = "bubbles";
const DEFAULT_SIDE: OwnMessageSide = "right";

interface Stored {
  messageLayout?: MessageLayout;
  ownMessageSide?: OwnMessageSide;
  sounds?: boolean;
  messageSound?: string | null;
  ringtone?: string | null;
  appearance?: AppearancePreference;
  activeThemeId?: string | null;
  customThemes?: SavedTheme[];
  showDmThemes?: boolean;
}

export interface Appearance {
  messageLayout: MessageLayout;
  setMessageLayout: (layout: MessageLayout) => void;
  ownMessageSide: OwnMessageSide;
  setOwnMessageSide: (side: OwnMessageSide) => void;
  /**
   * Whether a message or a call makes a sound. On by default, as on the desktop: an
   * app that arrives silent is one where the first message is missed.
   */
  sounds: boolean;
  setSounds: (on: boolean) => void;
  /** Preset ids, the desktop's own; null is the first in the list. */
  messageSound: string | null;
  setMessageSound: (id: string | null) => void;
  ringtone: string | null;
  setRingtone: (id: string | null) => void;
  /** What was chosen, including "system". This is what the picker draws. */
  appearance: AppearancePreference;
  setAppearance: (next: AppearancePreference) => void;
  /** The one to paint with: "system" resolved against the OS. See the resolver. */
  resolvedAppearance: GrytAppearance;
  /** False until storage has answered, so nothing draws the wrong one first. */
  ready: boolean;

  /** The palette in use: a preset id, an imported theme's id, or null for Gryt's own. */
  activeThemeId: string | null;
  setActiveThemeId: (id: string | null) => void;
  /** Themes imported on this phone. The library's own presets are not stored here. */
  customThemes: SavedTheme[];
  /** Saves and selects it in one step, returning the id it was given. */
  saveTheme: (name: string, theme: GrytTheme) => string;
  /** Overwrites a theme already on this phone — the colour editor's write. */
  updateTheme: (id: string, theme: GrytTheme) => void;
  deleteTheme: (id: string) => void;
  /** `color`/`radius` for `GrytThemeProvider`, or null to leave the library's own. */
  themeOptions: Pick<NativeThemeOptions, "color" | "radius"> | null;
  /** Whether an open conversation's theme is drawn. Off, every conversation wears yours. */
  showDmThemes: boolean;
  setShowDmThemes: (on: boolean) => void;
  /** The open conversation's colours, laid over the app theme until it closes. */
  dmTokens: NativeThemeOptions["color"] | null;
  setDmTokens: (tokens: NativeThemeOptions["color"] | null) => void;
}

const AppearanceContext = createContext<Appearance | null>(null);

export function useAppearance(): Appearance {
  const value = useContext(AppearanceContext);
  if (!value) throw new Error("useAppearance must be used inside AppearanceProvider.");
  return value;
}

/**
 * Read once at start, written on every change. No Save button, because nothing here
 * has one. The write is not awaited, so the list redraws under the finger.
 */
export function AppearanceProvider({ children }: { children?: ReactNode }) {
  const [messageLayout, setLayout] = useState<MessageLayout>(DEFAULT);
  const [ownMessageSide, setOwnSide] = useState<OwnMessageSide>(DEFAULT_SIDE);
  const [sounds, setSoundsState] = useState(true);
  const [messageSound, setMessageSoundState] = useState<string | null>(null);
  const [ringtone, setRingtoneState] = useState<string | null>(null);
  const [appearance, setAppearanceState] =
    useState<AppearancePreference>(DEFAULT_APPEARANCE);
  const [activeThemeId, setActiveThemeIdState] = useState<string | null>(null);
  const [customThemes, setCustomThemes] = useState<SavedTheme[]>([]);
  const [showDmThemes, setShowDmThemesState] = useState(true);
  const [dmTokens, setDmTokens] = useState<NativeThemeOptions["color"] | null>(null);
  const [ready, setReady] = useState(false);

  const system = useColorScheme();
  const resolvedAppearance = resolveAppearance(appearance, system);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        const stored = raw ? (JSON.parse(raw) as Stored) : null;
        /* Checked against the list rather than trusted: a value written by a later
         * version has to fall back to something drawable, not a blank channel. */
        if (!cancelled && stored?.messageLayout && isLayout(stored.messageLayout)) {
          setLayout(stored.messageLayout);
        }
        if (!cancelled && (stored?.ownMessageSide === "left" || stored?.ownMessageSide === "right")) {
          setOwnSide(stored.ownMessageSide);
        }
        if (!cancelled && typeof stored?.sounds === "boolean") {
          setSoundsState(stored.sounds);
        }
        if (!cancelled && typeof stored?.messageSound === "string") setMessageSoundState(stored.messageSound);
        if (!cancelled && typeof stored?.ringtone === "string") setRingtoneState(stored.ringtone);
        /* Checked against the list for the same reason: an unreadable value paints
           the app in a theme that does not exist. */
        if (!cancelled && stored?.appearance && isAppearance(stored.appearance)) {
          setAppearanceState(stored.appearance);
        }
        if (!cancelled && typeof stored?.showDmThemes === "boolean") setShowDmThemesState(stored.showDmThemes);
        if (!cancelled && Array.isArray(stored?.customThemes)) {
          setCustomThemes(stored.customThemes);
        }
        /* Read after the themes it points into, but the order does not matter here:
           both land before `ready`, and nothing draws with only one of them. */
        if (!cancelled && typeof stored?.activeThemeId === "string") {
          setActiveThemeIdState(stored.activeThemeId);
        }
      } catch {
        /* Unreadable or unparseable is the same as unset. */
      } finally {
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Every field, every time. One key holds the whole object, so a setter writing only
   * its own field would silently turn the sounds back on.
   */
  const persist = useCallback((next: Stored) => {
    void AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        messageLayout,
        ownMessageSide,
        sounds,
        messageSound,
        ringtone,
        appearance,
        activeThemeId,
        customThemes,
        showDmThemes,
        ...next,
      } satisfies Stored),
    );
  }, [messageLayout, ownMessageSide, sounds, messageSound, ringtone, appearance, activeThemeId, customThemes, showDmThemes]);

  const setMessageLayout = useCallback((layout: MessageLayout) => {
    setLayout(layout);
    persist({ messageLayout: layout });
  }, [persist]);

  const setOwnMessageSide = useCallback((side: OwnMessageSide) => {
    setOwnSide(side);
    persist({ ownMessageSide: side });
  }, [persist]);

  const setSounds = useCallback((on: boolean) => {
    setSoundsState(on);
    persist({ sounds: on });
  }, [persist]);

  const setMessageSound = useCallback((id: string | null) => {
    setMessageSoundState(id);
    persist({ messageSound: id });
  }, [persist]);

  const setRingtone = useCallback((id: string | null) => {
    setRingtoneState(id);
    persist({ ringtone: id });
  }, [persist]);

  const setAppearance = useCallback((next: AppearancePreference) => {
    setAppearanceState(next);
    persist({ appearance: next });
  }, [persist]);

  const setShowDmThemes = useCallback((on: boolean) => {
    setShowDmThemesState(on);
    persist({ showDmThemes: on });
  }, [persist]);

  const setActiveThemeId = useCallback((id: string | null) => {
    setActiveThemeIdState(id);
    persist({ activeThemeId: id });
  }, [persist]);

  const saveTheme = useCallback((name: string, theme: GrytTheme) => {
    const id = customThemeId();
    const entry: SavedTheme = { id, name, theme };
    setCustomThemes((current) => {
      const next = [...current, entry];
      persist({ customThemes: next, activeThemeId: id });
      return next;
    });
    setActiveThemeIdState(id);
    return id;
  }, [persist]);

  /** A no-op for an id that is not on this phone — the row that opened the
   * editor may already have been deleted from another screen. */
  const updateTheme = useCallback((id: string, theme: GrytTheme) => {
    setCustomThemes((current) => {
      if (!current.some((entry) => entry.id === id)) return current;
      const next = current.map((entry) => (entry.id === id ? { ...entry, theme } : entry));
      persist({ customThemes: next });
      return next;
    });
  }, [persist]);

  /** Falls back to Gryt's own when the theme deleted was the one in use — there is
   * nothing left to paint the app with otherwise. */
  const deleteTheme = useCallback((id: string) => {
    setCustomThemes((current) => {
      const next = current.filter((entry) => entry.id !== id);
      persist({
        customThemes: next,
        activeThemeId: activeThemeId === id ? null : activeThemeId,
      });
      return next;
    });
    if (activeThemeId === id) setActiveThemeIdState(null);
  }, [persist, activeThemeId]);

  const activeTheme = useMemo(
    () => resolveActiveTheme(activeThemeId, customThemes),
    [activeThemeId, customThemes],
  );

  const themeOptions = useMemo(() => {
    if (activeTheme === null) return null;
    const options = grytThemeToOptions(activeTheme, resolvedAppearance);
    return { color: options.color, radius: options.radius };
  }, [activeTheme, resolvedAppearance]);

  const value = useMemo<Appearance>(
    () => ({
      messageLayout,
      setMessageLayout,
      ownMessageSide,
      setOwnMessageSide,
      sounds,
      setSounds,
      messageSound,
      setMessageSound,
      ringtone,
      setRingtone,
      appearance,
      setAppearance,
      resolvedAppearance,
      ready,
      activeThemeId,
      setActiveThemeId,
      customThemes,
      saveTheme,
      updateTheme,
      deleteTheme,
      themeOptions,
      showDmThemes,
      setShowDmThemes,
      dmTokens,
      setDmTokens,
    }),
    [
      messageLayout,
      setMessageLayout,
      ownMessageSide,
      setOwnMessageSide,
      sounds,
      setSounds,
      messageSound,
      setMessageSound,
      ringtone,
      setRingtone,
      appearance,
      setAppearance,
      resolvedAppearance,
      ready,
      activeThemeId,
      setActiveThemeId,
      customThemes,
      saveTheme,
      updateTheme,
      deleteTheme,
      themeOptions,
      showDmThemes,
      setShowDmThemes,
      dmTokens,
    ],
  );

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

function isLayout(value: string): value is MessageLayout {
  return MESSAGE_LAYOUTS.some((l) => l.value === value);
}

