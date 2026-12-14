import { useMemo } from "react";
import { Image, Linking, View, type TextStyle } from "react-native";
import { Text, useTheme } from "@gryt/ui-native";
import * as WebBrowser from "expo-web-browser";

import { GRYT_ITALICS } from "../ui/fonts";
import { useCustomEmojis, useEmojiPolicy } from "./CustomEmojiProvider";
import { useNameTags } from "../connection/MembersProvider";
import { emojiSource, imageVerdict } from "./messageImages";
import { NameTag } from "./NameTag";
import { resolveEmoji } from "./emoji";
import { applyMentions, blockGaps, flattenInline, parseMarkdown, type Block, type Inline } from "./markdown";
import { tokenHits, useMentionReader } from "./mentionReader";
import { PRIVATE_CHANNEL } from "./mentionTokens";

const HEADING_SCALE: Partial<Record<number, number>> = { 1: 1.35, 2: 1.2 };

/**
 * A message, drawn from its markdown. A `View` cannot go inside a `Text`, **a face
 * does not inherit**, and **there is no synthetic italic**. See `GRYT_ITALICS`.
 */
export function MessageMarkdown({
  text,
  style,
  mentionable,
}: {
  text: string;
  /** The row's own type ramp. Colour, size and line height come from there. */
  style: TextStyle;
  /**
   * Nicknames that should light up when written with an `@`. Passed in, because the
   * member list is not reachable everywhere a message is drawn.
   */
  mentionable?: string[];
}) {
  const blocks = useMemo(() => {
    const parsed = parseMarkdown(text);
    if (!mentionable?.length) return parsed;
    return parsed.map((block) => withMentions(block, mentionable));
  }, [text, mentionable]);

  /* More room above a heading than below it, so a nine-item list of them does
     not read as one wall (GRYT-1392). */
  const gaps = useMemo(() => blockGaps(blocks, style.fontSize ?? 16), [blocks, style.fontSize]);

  return (
    <View>
      {blocks.map((block, i) => (
        <View key={i} style={{ marginTop: gaps[i] }}>
          <BlockView block={block} style={style} />
        </View>
      ))}
    </View>
  );
}

/** `applyMentions` reaches inlines; a block holds them in four different shapes. */
function withMentions(block: Block, nicknames: string[]): Block {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return { ...block, children: applyMentions(block.children, nicknames) };
    case "quote":
      return { ...block, children: block.children.map((child) => withMentions(child, nicknames)) };
    case "list":
      return {
        ...block,
        items: block.items.map((item) => applyMentions(item, nicknames)),
        ...(block.nested && {
          nested: Object.fromEntries(
            Object.entries(block.nested).map(([n, children]) => [n, children.map((child) => withMentions(child, nicknames))]),
          ),
        }),
      };
    /* Not a fence. A name in a code block is code. */
    case "code":
      return block;
  }
}

function BlockView({ block, style }: { block: Block; style: TextStyle }) {
  const theme = useTheme();
  /* Quote rules and list markers are furniture rather than words, and stay in
   * the muted colour whatever the row's own is. */
  const dim = theme.color.muted;

  switch (block.type) {
    case "paragraph":
      return <Runs nodes={block.children} style={style} />;

    case "heading":
      /* Three sizes off the row's own: emphasis, not document structure. Still
       * a real `header` role, so a screen reader can jump between them. */
      return (
        <Runs
          nodes={block.children}
          header
          style={{
            ...style,
            fontSize:
              (style.fontSize ?? 16) *
              (HEADING_SCALE[block.level] ?? 1.08),
            lineHeight: (style.lineHeight ?? 22) * (block.level === 1 ? 1.3 : 1.18),
            fontWeight: "700",
          }}
        />
      );

    case "code":
      /**
       * Long lines wrap rather than scroll. A horizontal `ScrollView` inside the row
       * would claim the long-press that opens the actions sheet.
       */
      return (
        <View
          style={{
            backgroundColor: theme.color.surface,
            borderRadius: theme.radius.md,
            borderWidth: 1,
            borderColor: theme.color.border,
            paddingHorizontal: theme.space(3),
            paddingVertical: theme.space(2),
          }}
        >
          <Text
            mono
            style={{
              color: style.color,
              fontSize: (style.fontSize ?? 16) - 2,
              lineHeight: (style.fontSize ?? 16) * 1.4,
            }}
          >
            {block.value}
          </Text>
        </View>
      );

    case "quote":
      return (
        <View style={{ flexDirection: "row", gap: theme.space(2) }}>
          {/* A rule beside the block rather than a border on it, so it keeps
              its full height when what it holds is a fence with a background
              of its own. */}
          <View style={{ width: 3, borderRadius: 2, backgroundColor: dim }} />
          <View style={{ flexShrink: 1, gap: theme.space(2) }}>
            {block.children.map((child, i) => (
              <BlockView key={i} block={child} style={{ ...style, color: dim }} />
            ))}
          </View>
        </View>
      );

    case "list":
      return (
        <View style={{ gap: theme.space(1) }}>
          {block.items.map((item, i) => (
            <View key={i} style={{ gap: theme.space(1) }}>
              <View style={{ flexDirection: "row", gap: theme.space(2) }}>
                {/* A fixed width so the words line up under each other rather
                    than stepping right when the count reaches ten. */}
                <Text style={{ ...style, color: dim, minWidth: block.ordered ? 22 : 12 }}>
                  {block.ordered ? `${block.start + i}.` : "•"}
                </Text>
                <Runs nodes={item} style={{ ...style, flexShrink: 1 }} />
              </View>
              {block.nested?.[i]?.map((child, n) => (
                <View key={n} style={{ paddingLeft: theme.space(4) }}>
                  <BlockView block={child} style={style} />
                </View>
              ))}
            </View>
          ))}
        </View>
      );
  }
}

function Runs({
  nodes,
  style,
  header = false,
}: {
  nodes: Inline[];
  style: TextStyle;
  /** A markdown heading, read out as one rather than as styled body text. */
  header?: boolean;
}) {
  const theme = useTheme();
  const custom = useCustomEmojis();
  const policy = useEmojiPolicy();
  const reader = useMentionReader();
  const nameTags = useNameTags();
  const runs = useMemo(() => flattenInline(nodes), [nodes]);

  return (
    <Text style={style} accessibilityRole={header ? "header" : undefined}>
      {runs.map((run, i) => {
        const href = run.marks.href;
        const linked = href !== null && openable(href);

        if (run.image) {
          const verdict = imageVerdict(run.image, run.value, policy.host, policy.externalAllowed);
          if (verdict === "emoji") {
            const size = (style.fontSize ?? 16) * 1.35;
            return (
              <Image
                key={i}
                source={{ uri: policy.host ? emojiSource(run.image, policy.host) : run.image }}
                accessibilityLabel={run.value}
                style={{ width: size, height: size }}
                resizeMode="contain"
              />
            );
          }
          if (verdict === "link" && openable(run.image)) {
            const image = run.image;
            return (
              <Text
                key={i}
                accessibilityRole="link"
                onPress={() => void open(image)}
                style={{ color: theme.color.accent, textDecorationLine: "underline" }}
              >
                {run.value || image}
              </Text>
            );
          }
          return <Text key={i}>{run.value}</Text>;
        }

        if (run.shortcode) {
          const emoji = resolveEmoji(run.shortcode, custom);
          /* Nothing answers to the name, so it was never a shortcode: `9:30`, or
             the middle of `a:b:c`. The literal text goes back. */
          if (emoji?.kind === "unicode") {
            return (
              <Text key={i} style={{ fontSize: (style.fontSize ?? 16) * 1.15 }}>
                {emoji.character}
              </Text>
            );
          }
          if (emoji?.kind === "custom") {
            /* An `Image` inside a `Text` needs an explicit size on both platforms — a
               zero-height line that grows afterwards reflows the whole list. */
            const size = (style.fontSize ?? 16) * 1.35;
            return (
              <Image
                key={i}
                source={{ uri: emoji.url }}
                accessibilityLabel={`:${run.shortcode}:`}
                style={{ width: size, height: size }}
                resizeMode="contain"
              />
            );
          }
        }

        if (run.token?.kind === "channel") {
          const { id, host } = run.token;
          const name = reader?.channelName(id, host) ?? null;
          if (!name) {
            return (
              <Text key={i} style={{ color: theme.color.muted, fontWeight: "600" }}>
                {PRIVATE_CHANNEL}
              </Text>
            );
          }
          return (
            <Text
              key={i}
              accessibilityRole="link"
              onPress={() => reader?.openChannel(id, host)}
              style={{ color: theme.color.accent, fontWeight: "600" }}
            >
              #{name}
            </Text>
          );
        }

        if (run.token) {
          const hit = tokenHits(run.token, reader);
          const role = run.token.kind === "role" ? reader?.roles.get(run.token.id) : undefined;
          const tag = run.token.kind === "user" ? nameTags.get(run.token.id) : undefined;
          return (
            <Text
              key={i}
              style={{
                color: role?.color ?? theme.color.accent,
                fontWeight: hit ? "800" : "600",
                ...(hit ? { backgroundColor: theme.color.surfaceHover } : null),
              }}
            >
              {role ? `@${role.name}` : run.value}
              {tag ? <NameTag tag={tag} /> : null}
            </Text>
          );
        }

        if (run.mention) {
          /* A tint behind the run rather than a padded chip: a nested `Text` takes no
             padding or radius, and a mention is usually mid-sentence (C16). */
          return (
            <Text
              key={i}
              style={{ color: theme.color.accent, fontWeight: "600", backgroundColor: theme.alpha.accent[2] }}
            >
              {run.value}
            </Text>
          );
        }

        return (
          <Text
            key={i}
            mono={run.marks.code}
            accessibilityRole={linked ? "link" : undefined}
            onPress={linked ? () => void open(href) : undefined}
            style={{
              /* The weight is set as well as the face, so a theme with no fonts
                 loaded still draws bold as bold. */
              fontWeight: run.marks.strong ? "700" : style.fontWeight,
              ...(run.marks.em && !run.marks.code
                ? { fontFamily: run.marks.strong ? GRYT_ITALICS.bold : GRYT_ITALICS.regular }
                : null),
              ...(run.marks.strike ? { textDecorationLine: "line-through" as const } : null),
              /* No padding on a code run: a nested `Text` ignores it on Android and
                 shifts the line box on iOS. */
              ...(run.marks.code
                ? { backgroundColor: theme.color.surface, color: theme.color.text }
                : null),
              // Underlined as well as coloured: there's no hover on a phone to give a link away (GRYT-1280).
              ...(linked
                ? {
                    color: theme.color.accent,
                    textDecorationLine: run.marks.strike ? ("underline line-through" as const) : ("underline" as const),
                  }
                : null),
            }}
          >
            {run.value}
          </Text>
        );
      })}
    </Text>
  );
}

/**
 * Which schemes are worth a tap. An allow-list, because `Linking.openURL` opens whatever
 * scheme some other installed app registered. `mention:` fails it, which is right for now.
 */
function openable(href: string): boolean {
  return /^(https?|mailto|tel|gryt):/i.test(href);
}

/** A link from outside the markdown, a webhook card's title say, down the same path a tapped link takes. */
export function openMessageLink(href: string): void {
  if (openable(href)) void open(href);
}

async function open(href: string) {
  try {
    if (/^https?:/i.test(href)) {
      /* In-app rather than out to Safari: a link in a message is usually something
       * to glance at, and coming back should not mean finding the app again. */
      await WebBrowser.openBrowserAsync(href);
      return;
    }
    if (await Linking.canOpenURL(href)) await Linking.openURL(href);
  } catch {
    /* Nothing to say. The platform refusing to open a link is not something
     * this app can fix, and a toast for it would be noise on a stray tap. */
  }
}
