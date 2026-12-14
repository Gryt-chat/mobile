import type { LinkPreviewData } from "@gryt/core";

import { fileAccessParams } from "../connection/fileAccess";
import { getServerHttpBase } from "../servers/address";

/**
 * Link previews on a phone: getting them, and remembering what came back. What a preview
 * *means* is in `@gryt/core`. No player — this app has no WebView.
 */

export {
  describePreviewFailure,
  extractUrls,
  getAccentColor,
  getCardSubtitle,
  getLinkCardLayout,
  getLinkProvider,
  getProviderDetail,
  getProviderLogo,
  hostnameOf,
  LINK_PROVIDERS,
  LOGO_VIEW_BOX,
  type LinkCardLayout,
  type LinkPreviewData,
  type LinkProvider,
} from "@gryt/core";

/**
 * Previews already fetched, so scrolling back up does not ask again. A module-level Map:
 * it lives as long as the process, and the server caches for an hour behind it.
 */
const cache = new Map<string, LinkPreviewData>();

/** URLs this server has already refused. Asking again gets the same answer. */
const refused = new Set<string>();

/** Ids for the server's own copy of the picture and favicon, so the site never sees the reader. */
export type ServedPreview = LinkPreviewData & { imageId?: string | null; faviconId?: string | null };

export function previewImageUrl(host: string, id: string): string {
  const params = new URLSearchParams(fileAccessParams(host, id, false));
  return `${getServerHttpBase(host)}/api/link-preview/image/${encodeURIComponent(id)}?${params}`;
}

export function getCachedPreview(url: string): LinkPreviewData | null {
  return cache.get(url) ?? null;
}

export function isPreviewRefused(url: string): boolean {
  return refused.has(url);
}

/** The server gives its own fetch about 20 seconds; past this, it isn't going to answer. */
export const PREVIEW_REQUEST_TIMEOUT_MS = 25_000;

export async function fetchLinkPreview(
  host: string,
  token: string,
  url: string,
  signal?: AbortSignal,
): Promise<LinkPreviewData | null> {
  const cached = cache.get(url);
  if (cached) return cached;
  if (refused.has(url)) return null;

  const endpoint = `${getServerHttpBase(host)}/api/link-preview?url=${encodeURIComponent(url)}`;
  // A server that never answers would leave the card loading for good (GRYT-2027).
  const timed = new AbortController();
  const timer = setTimeout(() => timed.abort(), PREVIEW_REQUEST_TIMEOUT_MS);
  const forward = () => timed.abort();
  signal?.addEventListener("abort", forward);
  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
      signal: timed.signal,
    });

    if (!response.ok) {
      /* 4xx is the server's verdict and will not change; 5xx and a dropped connection are
         worth another go. A 404 page arrives as a 200 carrying `status: 404`. */
      if (response.status >= 400 && response.status < 500) refused.add(url);
      return null;
    }

    const data = (await response.json()) as LinkPreviewData;
    cache.set(url, data);
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }
}
