import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Modal, PanResponder, Pressable, ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SvgXml } from "react-native-svg";
import {
  contrastRatio,
  DM_THEME_PATTERN_IDS,
  DM_THEME_PATTERN_RANGES,
  DM_THEME_PRESETS,
  dmThemeLook,
  dmThemeOfPreset,
  dmThemeText,
  dmThemeTokens,
  type DmTheme,
  type DmThemeLook,
  type DmThemeMode,
  type DmThemePattern,
} from "@gryt/core";
import { createNativeTheme, Slider, Text, useTheme, type NativeTheme } from "@gryt/ui-native";
import { CARD_PATTERNS, PATTERN_GROUPS } from "@gryt/ui/card-core";
import { CheckIcon } from "phosphor-react-native/src/icons/Check";
import { DiceFiveIcon } from "phosphor-react-native/src/icons/DiceFive";
import { XIcon } from "phosphor-react-native/src/icons/X";

import { ColourPick } from "../card/EditMyCard";
import { useAppearance } from "../preferences/appearance";
import { useSheetInsets } from "../shell/useFold";
import { backdropOf, DEFAULT_PATTERN, draftOf, draftTheme, FADES, paint, patternXml, readableDraft, sameTheme, shade, type CustomDraft } from "./dmTheme";
import { usePatternOf } from "./useDmTheme";

const SLIDER_DEFAULT = { scale: 100, rotate: 0, opacity: 40 };
const COLLECTIONS = ["Gryt", "Owl", "Midnight", "Winter", "Spring", "Summer", "Autumn", "Nature", "Pastel", "Brands"];
const PATTERNS = [{ id: "none", name: "None", group: "" }, ...CARD_PATTERNS.filter((p) => DM_THEME_PATTERN_IDS.includes(p.id))];

/** The app's own theme in a mode, under whatever the open conversation lays over it. */
function useBase(mode: DmThemeMode): NativeTheme {
  const { resolvedAppearance, themeOptions } = useAppearance();
  const own = mode === resolvedAppearance ? themeOptions?.color : undefined;
  return useMemo(() => createNativeTheme({ appearance: mode, color: own }), [mode, own]);
}

/**
 * The Theme sheet from a conversation's info, and Custom over it. Every pick shows at once
 * through `onLive`; closing the sheet is what sends it.
 */
export function DmThemeSheets({
  open,
  current,
  host,
  onLive,
  onDone,
}: {
  open: boolean;
  /** What the conversation wears now. */
  current: DmTheme | null;
  host: string | null;
  onLive: (theme: DmTheme | null) => void;
  /** On close, with whether it differs from what the sheet opened on. */
  onDone: (theme: DmTheme | null, changed: boolean) => void;
}) {
  const { resolvedAppearance: mode } = useAppearance();
  const base = useBase(mode);
  const [custom, setCustom] = useState(false);
  const [picked, setPicked] = useState<DmTheme | null>(current);
  const [draft, setDraftState] = useState<CustomDraft>(() => draftOf(current));
  const openedWith = useRef<DmTheme | null>(current);
  // Read on opening only: `current` changing under an open sheet is our own pick coming back.
  const latest = useRef(current);
  latest.current = current;

  useEffect(() => {
    if (!open) return;
    const now = latest.current;
    openedWith.current = now;
    setPicked(now);
    setCustom(false);
    if (now?.id === "custom") setDraftState(draftOf(now));
  }, [open]);

  const pick = (theme: DmTheme | null) => {
    setPicked(theme);
    onLive(theme);
  };
  const ownReceived = base.color.surfaceRaised;
  // The last readable draft stays on the conversation while the colours don't read.
  const setDraft = (patch: Partial<CustomDraft>) => {
    const next = { ...draft, ...patch };
    setDraftState(next);
    if (readableDraft(next)) pick(draftTheme(next, ownReceived));
  };
  const close = () => onDone(picked, !sameTheme(picked, openedWith.current));

  // One Modal for both: iOS drops a Modal presented while another is dismissing.
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={custom ? () => setCustom(false) : close} statusBarTranslucent>
      {custom ? (
        <Custom draft={draft} ownReceived={ownReceived} host={host} setDraft={setDraft} onClose={() => setCustom(false)} />
      ) : (
        <Picker
          mode={mode}
          base={base}
          picked={picked}
          customLook={dmThemeLook(draftTheme(draft, ownReceived), mode)}
          host={host}
          onPick={pick}
          onCustom={() => {
            setCustom(true);
            if (readableDraft(draft)) pick(draftTheme(draft, ownReceived));
          }}
          onClose={close}
        />
      )}
    </Modal>
  );
}

function Grabber({ onClose }: { onClose: () => void }) {
  const theme = useTheme();
  const pull = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderRelease: (_e, g) => {
          if (g.dy > 40 || Math.abs(g.dy) < 6) onClose();
        },
      }),
    [onClose],
  );
  return (
    <View {...pull.panHandlers} accessibilityRole="button" accessibilityLabel="Close" style={{ paddingTop: 10, paddingBottom: 4 }}>
      <View style={{ alignSelf: "center", width: 40, height: 5, borderRadius: 3, backgroundColor: theme.color.border }} />
    </View>
  );
}

interface TileItem {
  id: string;
  name: string;
  look: DmThemeLook | null;
  pattern?: DmThemePattern;
  on: boolean;
  onPress: () => void;
}

function Picker({
  mode,
  base,
  picked,
  customLook,
  host,
  onPick,
  onCustom,
  onClose,
}: {
  mode: DmThemeMode;
  base: NativeTheme;
  picked: DmTheme | null;
  customLook: DmThemeLook;
  host: string | null;
  onPick: (theme: DmTheme | null) => void;
  onCustom: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const window = useWindowDimensions();
  const sheet = useSheetInsets();
  const width = window.width - sheet.left - sheet.right;
  const tileWidth = (width - 32 - 30) / 4;
  const preset = (p: (typeof DM_THEME_PRESETS)[number]): TileItem => ({
    id: p.id,
    name: p.name,
    look: p[mode],
    pattern: p.pattern,
    on: picked?.id === p.id,
    onPress: () => onPick(dmThemeOfPreset(p)),
  });
  const sections: { kicker?: string; title?: string; items: TileItem[] }[] = [
    {
      items: [
        { id: "default", name: "Default", look: null, on: !picked, onPress: () => onPick(null) },
        { id: "custom", name: "Custom", look: customLook, on: picked?.id === "custom", onPress: onCustom },
      ],
    },
    { title: "Colours", items: DM_THEME_PRESETS.filter((p) => p.group === "colours").map(preset) },
    { title: "Patterns", items: DM_THEME_PRESETS.filter((p) => p.group === "patterns").map(preset) },
    ...COLLECTIONS.map((col, i) => ({
      kicker: i === 0 ? "App themes" : undefined,
      title: col,
      items: DM_THEME_PRESETS.filter((p) => p.group === "app" && p.collection === col).map(preset),
    })),
  ];

  return (
    <>
      <Pressable accessibilityLabel="Close" onPress={onClose} style={{ position: "absolute", inset: 0 }} />
      <View
        style={{
          position: "absolute",
          left: sheet.left,
          right: sheet.right,
          bottom: 0,
          top: window.height * 0.48,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          backgroundColor: theme.color.surface,
          shadowColor: "#000",
          shadowOpacity: 0.35,
          shadowRadius: 20,
          shadowOffset: { width: 0, height: -12 },
        }}
      >
        <Grabber onClose={onClose} />
        <Text style={{ color: theme.color.text, fontSize: 17, fontWeight: "700", paddingHorizontal: 16, paddingTop: 2, paddingBottom: 8 }}>Theme</Text>
        <ScrollView
          accessibilityRole="radiogroup"
          accessibilityLabel="Theme"
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 34, gap: 14 }}
        >
          {sections.map((sec, i) => (
            <View key={sec.title ?? i} style={{ gap: 8 }}>
              {sec.kicker ? (
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    letterSpacing: 0.4,
                    textTransform: "uppercase",
                    color: theme.color.muted,
                    paddingTop: 8,
                    borderTopWidth: 1,
                    borderTopColor: theme.color.border,
                  }}
                >
                  {sec.kicker}
                </Text>
              ) : null}
              {sec.title ? <Text style={{ fontSize: 13, fontWeight: "700", color: theme.color.muted }}>{sec.title}</Text> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10, rowGap: 12 }}>
                {sec.items.map((t) => (
                  <Tile key={t.id} item={t} width={tileWidth} mode={mode} base={base} host={host} />
                ))}
              </View>
            </View>
          ))}
        </ScrollView>
      </View>
    </>
  );
}

function Tile({ item, width, mode, base, host }: { item: TileItem; width: number; mode: DmThemeMode; base: NativeTheme; host: string | null }) {
  const theme = useTheme();
  const look = item.look;
  const bg = look && look.background.kind !== "none" ? paint(look.background) : { backgroundColor: base.color.bg };
  const parts = usePatternOf(item.pattern, host);
  const xml = item.pattern ? patternXml(item.pattern, mode, base.color, parts, true) : null;
  return (
    <Pressable
      onPress={item.onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: item.on }}
      accessibilityLabel={item.name}
      style={{ width, gap: 5 }}
    >
      <View
        style={{
          height: 64,
          borderRadius: 14,
          borderWidth: item.on ? 2 : 1,
          borderColor: item.on ? base.color.text : base.color.border,
          overflow: "hidden",
          justifyContent: "center",
          gap: 4,
          paddingHorizontal: 8,
          ...bg,
        }}
      >
        {xml ? (
          <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0 }}>
            <SvgXml xml={xml} width={width} height={64} />
          </View>
        ) : null}
        <View
          style={{ alignSelf: "flex-start", width: "50%", height: 12, borderRadius: 6, backgroundColor: look ? look.received : base.color.surfaceRaised }}
        />
        <View
          style={{
            alignSelf: "flex-end",
            width: "60%",
            height: 12,
            borderRadius: 6,
            ...(look ? paint(look.sent) : { backgroundColor: `${base.color.accent}33` }),
          }}
        />
        {item.on ? (
          <View
            style={{
              position: "absolute",
              top: 5,
              right: 5,
              width: 18,
              height: 18,
              borderRadius: 9,
              backgroundColor: base.color.text,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <CheckIcon size={11} color={base.color.bg} weight="bold" />
          </View>
        ) : null}
      </View>
      <Text numberOfLines={1} style={{ color: theme.color.text, fontSize: 12.5, fontWeight: item.on ? "700" : "400", textAlign: "center" }}>
        {item.name}
      </Text>
    </Pressable>
  );
}

/** Two or more choices in a pill, the picked one filled. */
function Segments<T extends string>({
  options,
  value,
  onChange,
  small = false,
}: {
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
  small?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: "row", padding: small ? 2 : 3, borderRadius: 999, backgroundColor: theme.color.surfaceRaised, flex: small ? undefined : 1 }}>
      {options.map(([v, label]) => {
        const on = v === value;
        const pill = small ? { backgroundColor: on ? theme.color.text : "transparent" } : { backgroundColor: on ? theme.color.surface : "transparent" };
        const onInk = small ? theme.color.bg : theme.color.text;
        const ink = on ? onInk : theme.color.muted;
        return (
          <Pressable
            key={v}
            onPress={() => onChange(v)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            style={{
              flex: small ? undefined : 1,
              alignItems: "center",
              borderRadius: 999,
              paddingVertical: small ? 4 : 8,
              paddingHorizontal: small ? 10 : 8,
              ...pill,
            }}
          >
            <Text style={{ color: ink, fontSize: small ? 12.5 : 14, fontWeight: "600" }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

type WellKey = "a" | "b" | "bg";

function Custom({
  draft,
  ownReceived,
  host,
  setDraft,
  onClose,
}: {
  draft: CustomDraft;
  ownReceived: string;
  host: string | null;
  setDraft: (patch: Partial<CustomDraft>) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const sheet = useSheetInsets();
  const { resolvedAppearance } = useAppearance();
  const [tab, setTab] = useState<"colour" | "pattern">("colour");
  const [pvMode, setPvMode] = useState<DmThemeMode>(resolvedAppearance);
  const [editing, setEditing] = useState<WellKey | null>(null);
  const [group, setGroup] = useState("All");
  const pvBase = useBase(pvMode);
  const window = useWindowDimensions();
  const tileWidth = (window.width - sheet.left - sheet.right - 32 - 30) / 4;

  const stops = draft.kind === "gradient" ? [draft.a, draft.b] : [draft.a];
  const ok = readableDraft(draft);
  const ink = dmThemeText(draft.kind === "gradient" ? { kind: "gradient", from: draft.a, to: draft.b } : { kind: "solid", color: draft.a });
  const toWhite = stops.map((s) => shade(s, true));
  const toBlack = stops.map((s) => shade(s, false));
  const asFill = (s: string[]) => paint(s.length > 1 ? { kind: "gradient", from: s[0], to: s[1] } : { kind: "solid", color: s[0] });

  const pvTheme = draftTheme(draft, ownReceived);
  const pv = dmThemeLook(pvTheme, pvMode);
  const pvSurface = dmThemeTokens(pvTheme, pvMode).surface ?? pvBase.color.surface;
  const pvParts = usePatternOf(draft.pattern, host);
  const pvXml = draft.pattern ? patternXml(draft.pattern, pvMode, { surface: pvSurface, muted: dmThemeTokens(pvTheme, pvMode).muted ?? pvBase.color.muted }, pvParts) : null;
  const pvPill = draft.pattern ? backdropOf(pvSurface, pvMode) : "transparent";
  const [pvSize, setPvSize] = useState({ width: 0, height: 0 });

  const surprise = () => {
    const choices = DM_THEME_PRESETS.filter((p) => p.group === "patterns");
    const p = choices[Math.floor(Math.random() * choices.length)];
    const s = p.dark.sent;
    setDraft({
      kind: s.kind,
      a: s.kind === "solid" ? s.color : s.from,
      b: s.kind === "solid" ? s.color : s.to,
      pattern: p.pattern ? { ...p.pattern } : draft.pattern,
    });
  };

  const well = (key: WellKey, label: string, failing: boolean) => (
    <Pressable
      key={key}
      onPress={() => setEditing(editing === key ? null : key)}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: editing === key }}
      style={{
        flex: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: failing ? theme.color.warning : theme.color.border,
        backgroundColor: theme.color.surfaceRaised,
      }}
    >
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: draft[key] }} />
      <Text style={{ color: theme.color.text, fontSize: 14, fontVariant: ["tabular-nums"] }}>{draft[key]}</Text>
    </Pressable>
  );
  const pickerFor = (keys: WellKey[]) =>
    editing && keys.includes(editing) ? (
      <ColourPick
        label={{ a: draft.kind === "gradient" ? "First colour" : "Colour", b: "Second colour", bg: "Background colour" }[editing]}
        value={draft[editing]}
        onPick={(hex) => setDraft({ [editing]: hex })}
      />
    ) : null;

  const pat = draft.pattern ?? DEFAULT_PATTERN;
  const setPat = (patch: Partial<DmThemePattern>) => setDraft({ pattern: { ...pat, ...patch } });
  const shown = group === "All" ? PATTERNS : [PATTERNS[0], ...PATTERNS.filter((p) => p.group === group)];
  const sliders: [string, "scale" | "rotate" | "opacity", string][] = [
    ["Size", "scale", "%"],
    ["Rotation", "rotate", "°"],
    ["Strength", "opacity", "%"],
  ];

  const colourPane = (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 34, gap: 16 }}
    >
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ flex: 1, fontSize: 13, fontWeight: "700", color: theme.color.muted }}>Your bubbles</Text>
          <Segments
            small
            options={[
              ["solid", "Solid"],
              ["gradient", "Gradient"],
            ]}
            value={draft.kind}
            onChange={(kind) => setDraft({ kind })}
          />
        </View>
        <View style={{ flexDirection: "row", gap: 10 }}>
          {(draft.kind === "gradient" ? (["a", "b"] as const) : (["a"] as const)).map((key, i) =>
            well(key, i ? "Second colour" : "First colour", !ok && contrastRatio(draft[key], ink) < 4.5),
          )}
        </View>
        {pickerFor(["a", "b"])}
        {!ok ? (
          <View
            accessibilityRole="alert"
            style={{ gap: 10, padding: 12, borderRadius: 14, backgroundColor: theme.scales.warning[2], borderWidth: 1, borderColor: theme.scales.warning[6] }}
          >
            <Text style={{ fontSize: 14, color: theme.color.text }}>Text is hard to read on this. Pick one to fix it.</Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Pressable
                onPress={() => setDraft({ a: toWhite[0], b: toWhite[1] ?? toWhite[0] })}
                accessibilityRole="button"
                accessibilityLabel="Use darker colours"
                style={{ flex: 1, alignItems: "center", borderRadius: 16, padding: 10, ...asFill(toWhite) }}
              >
                <Text style={{ color: "#ffffff", fontSize: 16, fontWeight: "700" }}>Aa</Text>
              </Pressable>
              <Pressable
                onPress={() => setDraft({ a: toBlack[0], b: toBlack[1] ?? toBlack[0] })}
                accessibilityRole="button"
                accessibilityLabel="Use lighter colours"
                style={{ flex: 1, alignItems: "center", borderRadius: 16, padding: 10, ...asFill(toBlack) }}
              >
                <Text style={{ color: "#000000", fontSize: 16, fontWeight: "700" }}>Aa</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ flex: 1, fontSize: 13, fontWeight: "700", color: theme.color.muted }}>Background</Text>
          <Segments
            small
            options={[
              ["yours", "Yours"],
              ["tint", "Colour"],
            ]}
            value={draft.tint ? "tint" : "yours"}
            onChange={(v) => setDraft({ tint: v === "tint" })}
          />
        </View>
        {draft.tint ? <View style={{ flexDirection: "row" }}>{well("bg", "Background colour", false)}</View> : null}
        {draft.tint ? pickerFor(["bg"]) : null}
      </View>
    </ScrollView>
  );

  const patternPane = (
    <FlatList
      data={shown}
      key="patterns"
      numColumns={4}
      keyExtractor={(p) => p.id}
      columnWrapperStyle={{ gap: 10 }}
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 34, gap: 10 }}
      ListHeaderComponent={
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginHorizontal: -16, marginBottom: 6 }}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 6 }}
        >
          {["All", ...PATTERN_GROUPS].map((g) => (
            <Pressable
              key={g}
              onPress={() => setGroup(g)}
              accessibilityRole="button"
              accessibilityState={{ selected: g === group }}
              style={{
                paddingVertical: 6,
                paddingHorizontal: 12,
                borderRadius: 999,
                backgroundColor: g === group ? theme.color.text : theme.color.surfaceRaised,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: "600", color: g === group ? theme.color.bg : theme.color.muted }}>{g}</Text>
            </Pressable>
          ))}
        </ScrollView>
      }
      renderItem={({ item }) => (
        <PatternTile
          id={item.id}
          name={item.name}
          width={tileWidth}
          on={(draft.pattern?.id ?? "none") === item.id}
          host={host}
          onPress={() => setDraft({ pattern: item.id === "none" ? null : { ...pat, id: item.id } })}
        />
      )}
      ListFooterComponent={
        draft.pattern ? (
          <View style={{ gap: 12, padding: 12, borderRadius: 16, backgroundColor: theme.color.surfaceRaised, marginTop: 6 }}>
            {sliders.map(([label, key, unit]) => (
              <View key={key} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row" }}>
                  <Text style={{ flex: 1, fontSize: 14, color: theme.color.text }}>{label}</Text>
                  <Text style={{ fontSize: 14, color: theme.color.muted }}>{`${pat[key] ?? SLIDER_DEFAULT[key]}${unit}`}</Text>
                </View>
                <Slider
                  min={DM_THEME_PATTERN_RANGES[key][0]}
                  max={DM_THEME_PATTERN_RANGES[key][1]}
                  step={1}
                  value={pat[key] ?? SLIDER_DEFAULT[key]}
                  onValueChange={(v) => setPat({ [key]: Math.round(v) })}
                  accessibilityLabel={label}
                />
              </View>
            ))}
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 14, color: theme.color.text }}>Fade</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {FADES.map(([f, label]) => {
                  const on = (pat.fade ?? "none") === f;
                  return (
                    <Pressable
                      key={f}
                      onPress={() => setPat({ fade: f })}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      style={{ paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999, backgroundColor: on ? theme.color.text : "transparent" }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: "600", color: on ? theme.color.bg : theme.color.muted }}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>
        ) : undefined
      }
    />
  );

  return (
    <>
      <View style={{ position: "absolute", inset: 0, backgroundColor: "rgba(5,6,9,0.55)" }} />
      <View
        style={{
          position: "absolute",
          left: sheet.left,
          right: sheet.right,
          bottom: 0,
          top: insets.top + 8,
          borderTopLeftRadius: 28,
          borderTopRightRadius: 28,
          backgroundColor: theme.color.surface,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 14, paddingHorizontal: 16, paddingBottom: 10 }}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: theme.color.surfaceRaised }}
          >
            <XIcon size={16} color={theme.color.text} weight="bold" />
          </Pressable>
          <Text style={{ flex: 1, color: theme.color.text, fontSize: 17, fontWeight: "700" }}>Custom theme</Text>
          <Pressable
            onPress={surprise}
            accessibilityRole="button"
            style={{
              height: 36,
              borderRadius: 18,
              paddingHorizontal: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              backgroundColor: theme.color.surfaceRaised,
            }}
          >
            <DiceFiveIcon size={16} color={theme.color.text} weight="fill" />
            <Text style={{ color: theme.color.text, fontSize: 14, fontWeight: "600" }}>Surprise me</Text>
          </Pressable>
        </View>

        <View
          onLayout={(e) => setPvSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
          style={{
            marginHorizontal: 16,
            height: 196,
            borderRadius: 20,
            overflow: "hidden",
            borderWidth: 1,
            borderColor: theme.color.border,
            justifyContent: "flex-end",
            gap: 6,
            padding: 12,
            ...(pv.background.kind !== "none" ? paint(pv.background) : { backgroundColor: pvBase.color.bg }),
          }}
        >
          {pvXml && pvSize.width > 0 ? (
            <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0 }}>
              <SvgXml xml={pvXml} width={pvSize.width} height={pvSize.height} />
            </View>
          ) : null}
          <View
            style={{
              position: "absolute",
              top: 10,
              right: 10,
              flexDirection: "row",
              padding: 3,
              borderRadius: 999,
              backgroundColor: pvMode === "dark" ? "rgba(0,0,0,0.6)" : "rgba(255,255,255,0.6)",
            }}
          >
            {(["light", "dark"] as const).map((m) => {
              const on = m === pvMode;
              const fill = m === "light" ? { bg: "#1f2129", ink: "#ffffff" } : { bg: "#e0e0e6", ink: "#111318" };
              return (
                <Pressable
                  key={m}
                  onPress={() => setPvMode(m)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={{ borderRadius: 999, paddingVertical: 4, paddingHorizontal: 10, backgroundColor: on ? fill.bg : "transparent" }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "600", color: on ? fill.ink : pvBase.color.muted }}>{m === "light" ? "Light" : "Dark"}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text
            style={{
              alignSelf: "center",
              fontSize: 11.5,
              color: pvBase.color.muted,
              paddingVertical: 1,
              paddingHorizontal: 9,
              borderRadius: 999,
              overflow: "hidden",
              backgroundColor: pvPill,
            }}
          >
            Today
          </Text>
          <Text
            style={{
              alignSelf: "flex-start",
              paddingVertical: 7,
              paddingHorizontal: 12,
              borderRadius: 18,
              overflow: "hidden",
              backgroundColor: pv.received,
              color: dmThemeText({ kind: "solid", color: pv.received }),
              fontSize: 15,
            }}
          >
            are we still on?
          </Text>
          <View style={{ alignSelf: "flex-end", paddingVertical: 7, paddingHorizontal: 12, borderRadius: 18, ...paint(pv.sent) }}>
            <Text style={{ color: dmThemeText(pv.sent), fontSize: 15 }}>yes! 8 at the usual place</Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", marginTop: 12, marginHorizontal: 16, marginBottom: 4 }}>
          <Segments
            options={[
              ["colour", "Colour"],
              ["pattern", "Pattern"],
            ]}
            value={tab}
            onChange={setTab}
          />
        </View>
        <View style={{ flex: 1 }}>{tab === "colour" ? colourPane : patternPane}</View>
      </View>
    </>
  );
}

function PatternTile({
  id,
  name,
  width,
  on,
  host,
  onPress,
}: {
  id: string;
  name: string;
  width: number;
  on: boolean;
  host: string | null;
  onPress: () => void;
}) {
  const theme = useTheme();
  const { resolvedAppearance } = useAppearance();
  const pattern = useMemo(() => (id === "none" ? null : { id }), [id]);
  const parts = usePatternOf(pattern, host);
  const xml = pattern ? patternXml(pattern, resolvedAppearance, theme.color, parts, true) : null;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={name}
      style={{
        width,
        height: 64,
        borderRadius: 14,
        overflow: "hidden",
        borderWidth: on ? 2 : 1,
        borderColor: on ? theme.color.text : theme.color.border,
        backgroundColor: theme.color.surfaceRaised,
        alignItems: "center",
        justifyContent: "flex-end",
        paddingBottom: 5,
      }}
    >
      {xml ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0 }}>
          <SvgXml xml={xml} width={width} height={64} />
        </View>
      ) : null}
      <Text numberOfLines={1} style={{ color: theme.color.muted, fontSize: 12, fontWeight: "600" }}>
        {name}
      </Text>
    </Pressable>
  );
}
