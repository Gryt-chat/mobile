import { useEffect, useState } from "react";
import { Image, Linking, Pressable, View } from "react-native";
import { Text, useTheme } from "@gryt/ui-native";
import * as WebBrowser from "expo-web-browser";
import { GlobeIcon } from "phosphor-react-native/src/icons/Globe";
import Svg, { Path } from "react-native-svg";

import { pictureHostOf, trustPictureHost, useTrustedPictureHosts } from "./trustedPictureHosts";

import {
  describePreviewFailure,
  fetchLinkPreview,
  getAccentColor,
  getCachedPreview,
  getCardSubtitle,
  getLinkCardLayout,
  getLinkProvider,
  getProviderDetail,
  getProviderLogo,
  hostnameOf,
  isPreviewRefused,
  type LinkPreviewData,
  LOGO_VIEW_BOX,
  previewImageUrl,
  type ServedPreview,
} from "./linkPreview";

/**
 * What a message links to, drawn rather than left as blue text. No players: there is
 * no WebView here, and the real app handles the link better. See `linkPreview.ts`.
 */

/** Same allow-list as the markdown renderer, for the same reasons. */
async function open(url: string) {
  try {
    if (/^https?:/i.test(url)) {
      await WebBrowser.openBrowserAsync(url);
      return;
    }
    if (await Linking.canOpenURL(url)) await Linking.openURL(url);
  } catch {
    /* The platform refusing to open a link is not something this app can fix,
       and a toast for it would be noise on a stray tap. */
  }
}

/**
 * One card, drawn from data already in hand. Split from the fetching so the catalogue
 * can draw every state without a server.
 */
export function LinkPreviewCard({
  data,
  width,
  host,
}: {
  data: ServedPreview;
  /** The server that fetched the preview; its copies of the pictures load without asking. */
  host?: string;
  /** Room the row leaves, so the picture is sized before it loads. */
  width: number;
}) {
  const theme = useTheme();
  const [imageFailed, setImageFailed] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);
  const [shown, setShown] = useState(false);
  const trusted = useTrustedPictureHosts();

  const url = data.url;
  // Without the server's copy, the picture loads from the site itself, which sees who looked (GRYT-1189).
  const site = pictureHostOf(url);
  const picturesOk = shown || (site !== "" && trusted.includes(site));
  const provider = getLinkProvider(url);
  const logo = provider ? getProviderLogo(provider.id) : undefined;
  const detail = getProviderDetail(url);
  const failure = describePreviewFailure(data.status);
  const layout = getLinkCardLayout(data);
  const accent =
    getAccentColor(url, data.themeColor, theme.appearance === "dark" ? "dark" : "light") ??
    theme.color.accent;

  const title = data.title || detail;

  const subtitle = getCardSubtitle(data.title, detail);

  const hasImage = Boolean(data.image) && !imageFailed && layout !== "text" && layout !== "bare";
  const pictureUri = (id: string | null | undefined, direct: string | null) => {
    if (host && id) return previewImageUrl(host, id);
    return picturesOk ? direct : null;
  };
  const imageUri = pictureUri(data.imageId, data.image);
  const faviconUri = pictureUri(data.faviconId, data.favicon);
  const showImage = hasImage && !!imageUri;

  /* The picture is drawn at the card's own width, minus the accent edge, at the ratio
     the page declared and capped. No declared size gets 16:9. */
  const innerWidth = Math.max(0, width - 4);
  const ratio =
    data.imageWidth && data.imageHeight ? data.imageWidth / data.imageHeight : 16 / 9;
  const imageHeight = Math.min(Math.round(innerWidth / ratio), 200);

  const picture = showImage && imageUri ? (
    <Image
      source={{ uri: imageUri }}
      accessibilityLabel={data.imageAlt || data.title || undefined}
      onError={() => setImageFailed(true)}
      resizeMode="cover"
      style={
        layout === "thumbnail"
          ? { width: 72, height: 72, borderRadius: theme.radius.sm }
          : { width: innerWidth, height: imageHeight }
      }
    />
  ) : null;

  return (
    <Pressable
      onPress={() => open(url)}
      accessibilityRole="link"
      accessibilityLabel={title ? `${provider?.label ?? hostnameOf(url)}: ${title}` : url}
      style={({ pressed }) => ({
        width,
        flexDirection: "row",
        borderRadius: theme.radius.md,
        overflow: "hidden",
        backgroundColor: pressed ? theme.color.surfaceHover : theme.color.surface,
        borderWidth: 1,
        borderColor: theme.color.border,
      })}
    >
      {/* The site's colour, or the app's when the site offers none. */}
      <View style={{ width: 4, backgroundColor: accent }} />

      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
          <View style={{ flex: 1, minWidth: 0, padding: theme.space(3), gap: theme.space(1) }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(2) }}>
              {/* The site's own mark first, its favicon second, a globe last.
                  The desktop has drawn these for a long time and the phone never
                  has, because the artwork was react-icons components there and
                  nothing here. It is path data in @gryt/core now, which both
                  can draw. */}
              {!!logo && (
                <Svg width={14} height={14} viewBox={LOGO_VIEW_BOX}>
                  <Path d={logo} fill={accent} />
                </Svg>
              )}
              {!logo && !!faviconUri && !faviconFailed && (
                <Image
                  source={{ uri: faviconUri }}
                  onError={() => setFaviconFailed(true)}
                  style={{ width: 14, height: 14, borderRadius: 2 }}
                />
              )}
              {!logo && !(faviconUri && !faviconFailed) && (
                <GlobeIcon size={14} color={accent} weight="fill" />
              )}
              <Text
                numberOfLines={1}
                style={{ color: theme.color.muted, fontSize: 12, flexShrink: 1 }}
              >
                {provider?.label || data.siteName || hostnameOf(url)}
              </Text>
            </View>

            {title ? (
              <Text
                numberOfLines={2}
                style={{ color: theme.color.text, fontSize: 14.5, fontWeight: "600", lineHeight: 19 }}
              >
                {title}
              </Text>
            ) : null}

            {subtitle ? (
              <Text numberOfLines={1} style={{ color: theme.color.muted, fontSize: 12.5 }}>
                {subtitle}
              </Text>
            ) : null}

            {data.description ? (
              <Text numberOfLines={3} style={{ color: theme.color.muted, fontSize: 13, lineHeight: 18 }}>
                {data.description}
              </Text>
            ) : null}

            {failure ? (
              <Text style={{ color: theme.color.muted, fontSize: 12.5, fontStyle: "italic" }}>
                {failure}
              </Text>
            ) : null}

            {hasImage && !imageUri ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space(3), paddingTop: theme.space(1) }}>
                <Pressable onPress={() => setShown(true)} accessibilityRole="button" hitSlop={8}>
                  <Text style={{ color: theme.color.accent, fontSize: 12.5, fontWeight: "600" }}>Show picture</Text>
                </Pressable>
                {site ? (
                  <Pressable onPress={() => void trustPictureHost(site)} accessibilityRole="button" hitSlop={8}>
                    <Text style={{ color: theme.color.muted, fontSize: 12.5 }}>Always for {site}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {!title && !data.description && !failure ? (
              <Text numberOfLines={1} style={{ color: theme.color.muted, fontSize: 12.5 }}>
                {hostnameOf(url)}
              </Text>
            ) : null}
          </View>

          {layout === "thumbnail" && picture ? (
            <View style={{ padding: theme.space(3), paddingLeft: 0 }}>{picture}</View>
          ) : null}
        </View>

        {layout === "large" && picture ? picture : null}
      </View>
    </Pressable>
  );
}

/**
 * A card that has not arrived yet. The hostname is known from the URL, so the
 * placeholder says which site is coming rather than being a grey slab.
 */
function LinkPreviewPending({ url, width }: { url: string; width: number }) {
  const theme = useTheme();
  const provider = getLinkProvider(url);
  const accent =
    getAccentColor(url, null, theme.appearance === "dark" ? "dark" : "light") ?? theme.color.accent;

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={`Loading preview for ${hostnameOf(url)}`}
      style={{
        width,
        flexDirection: "row",
        borderRadius: theme.radius.md,
        overflow: "hidden",
        backgroundColor: theme.color.surface,
        borderWidth: 1,
        borderColor: theme.color.border,
      }}
    >
      <View style={{ width: 4, backgroundColor: accent }} />
      <View style={{ flex: 1, padding: theme.space(3), gap: theme.space(2) }}>
        <Text numberOfLines={1} style={{ color: theme.color.muted, fontSize: 12 }}>
          {provider?.label || hostnameOf(url)}
        </Text>
        <View style={{ height: 12, width: "70%", borderRadius: 4, backgroundColor: theme.color.surfaceHover }} />
        <View style={{ height: 10, width: "45%", borderRadius: 4, backgroundColor: theme.color.surfaceHover }} />
      </View>
    </View>
  );
}

/** One link: pending, then a card, or nothing at all. */
function LinkEmbed({
  url,
  host,
  getAccessToken,
  width,
}: {
  url: string;
  host: string;
  getAccessToken: () => Promise<string | null>;
  width: number;
}) {
  const [data, setData] = useState<LinkPreviewData | null>(() => getCachedPreview(url));
  const [failed, setFailed] = useState(() => isPreviewRefused(url));

  useEffect(() => {
    if (data || failed) return;
    const controller = new AbortController();
    let cancelled = false;

    (async () => {
      try {
        const token = await getAccessToken();
        if (!token) {
          if (!cancelled) setFailed(true);
          return;
        }
        const preview = await fetchLinkPreview(host, token, url, controller.signal);
        if (cancelled) return;
        if (preview) setData(preview);
        else setFailed(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url, host, getAccessToken, data, failed]);

  if (failed) return null;
  if (!data) return <LinkPreviewPending url={url} width={width} />;

  const layout = getLinkCardLayout(data);
  const failure = describePreviewFailure(data.status);
  /* Nothing came back and nothing can be said about why. The link is already in the
     message text, unless we recognise the site. */
  if (layout === "bare" && !failure && !getLinkProvider(url)) return null;

  return <LinkPreviewCard data={data} width={width} host={host} />;
}

/**
 * Every link in one message, capped at three. Eight links would push the rest of the
 * conversation off a phone screen, and they are still there in the text.
 */
const MAX_EMBEDS_PER_MESSAGE = 3;

export function LinkEmbeds({
  urls,
  host,
  getAccessToken,
  width,
  flush,
}: {
  urls: string[];
  host: string;
  getAccessToken: () => Promise<string | null>;
  width: number;
  /** Inside a bubble the bubble spaces things, so no gap of its own above. */
  flush?: boolean;
}) {
  const theme = useTheme();
  if (urls.length === 0) return null;

  return (
    <View style={{ gap: theme.space(2), paddingTop: flush ? 0 : theme.space(2) }}>
      {urls.slice(0, MAX_EMBEDS_PER_MESSAGE).map((url) => (
        <LinkEmbed key={url} url={url} host={host} getAccessToken={getAccessToken} width={width} />
      ))}
    </View>
  );
}
