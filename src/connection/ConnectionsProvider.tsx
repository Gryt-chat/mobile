import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useToast } from "@gryt/ui-native";

import { useGrytAccount } from "../account/AccountProvider";
import { useServerScheme } from "../servers/useServerScheme";
import type { JoinedServer } from "../servers/store";
import { useConnection, type Connection } from "./useConnection";
import { useRustCore } from "./useRustCore";
import { useRustCoreOn } from "./rustCoreSwitch";
import { isSystemMessage } from "../chat/system";
import { plainText } from "../chat/messageAbilities";
import type { Channel, Member, Message, ServerDetails } from "./types";
import { useAppearance } from "../preferences/appearance";
import {
  addMention,
  addThreadMention,
  applyCounts,
  applyThreadCounts,
  clearThreadMentions,
  clearTimelineMentions,
  countMentionRows,
  countThreadMentionRows,
  threadMentionsIn,
  type MentionCounts,
  type MentionsByHost,
  type ThreadMentionCounts,
  type ThreadMentionsByHost,
} from "./mentions";
import { announcesMessages, isChannelMuted } from "../notify/announce";
import { resolveAnnounceLevel } from "../notify/notificationPrefs";
import { resolveContactPrefs, useContactPrefs } from "./contactPrefs";
import { useFriendsSync } from "./useFriendsSync";
import { useSuppressEveryone } from "../notify/suppressEveryone";
import { mentionsMe } from "../chat/mentionReader";
import { MESSAGE_SOUNDS, playSound, presetFile } from "../notify/sounds";
import { mlsDmToast } from "../notify/mlsDmToast";
import { newDeviceToastText, type DeviceNotice } from "../pairing/newDeviceNotice";
import { useShell } from "../shell/ShellContext";
import { useServerMls } from "../mls/useServerMls";
import { usePushAskHeld } from "../notify/pushAskHold";
import { usePushRegistration } from "../notify/usePushRegistration";
import { markUnread, setServerUnread } from "./unread";
import { markThreadUnread, unreadTarget } from "../threads/threadUnread";
import type { MlsDmContent, MlsLogEntry } from "@gryt/core";

/**
 * A socket to every server you have joined, one of which you are looking at. Every server
 * carries messages; only the active one is listened to properly (GRYT-496).
 */

interface Connections {
  /** The server you are looking at. Idle when you are in none. */
  active: Connection;
  /** Every joined server that has published a connection yet, by host. */
  byHost: Record<string, Connection>;
  /**
   * Where you have been named and have not read it, by host and conversation. The
   * server records when a mention was seen; unread counts are in `unread.ts`.
   */
  mentions: MentionsByHost;
  /** Somebody opened this conversation, so the mentions in it are read. */
  markMentionsRead: (host: string, conversationId: string) => void;
  /** Where you were named inside a thread, by host and thread id. Also in `mentions`. */
  threadMentions: ThreadMentionsByHost;
  /** Opening a thread reads the mentions in it, here and on the server. */
  markThreadMentionsRead: (host: string, conversationId: string, threadId: string) => void;
}

/**
 * What a screen gets before any server is joined. A real shape rather than null, so
 * `useServerConnection` is not null-checked at forty call sites.
 */
const IDLE: Connection = {
  state: { status: "idle" },
  socket: null,
  me: null,
  online: false,
  getAccessToken: async () => null,
  rejoin: async () => {},
  reconnect: () => {},
};

const ConnectionsContext = createContext<Connections | null>(null);

export function useConnections(): Connections {
  const value = useContext(ConnectionsContext);
  if (!value) {
    throw new Error("useConnections must be used inside ConnectionsProvider.");
  }
  return value;
}

/**
 * The connections, or null where there are none. **Anything genuinely about a
 * server should keep using `useConnections`, which throws for a reason.**
 */
export function useOptionalConnections(): Connections | null {
  return useContext(ConnectionsContext);
}

/** The server you are looking at. What every screen has always asked for. */
/** Null outside the tabs, where a root screen or the dev gallery renders without one. */
export function useOptionalServerConnection(): Connection | null {
  return useContext(ConnectionsContext)?.active ?? null;
}

export function useServerConnection(): Connection {
  return useConnections().active;
}

export function ConnectionsProvider({
  servers,
  host,
  nickname,
  children,
}: {
  servers: JoinedServer[];
  /** The active server, or null when you are in none. */
  host: string | null;
  nickname: string;
  children?: ReactNode;
}) {
  const [byHost, setByHost] = useState<Record<string, Connection>>({});
  const [mentions, setMentions] = useState<MentionsByHost>({});
  const [threadMentions, setThreadMentions] = useState<ThreadMentionsByHost>({});
  const threadMentionsRef = useRef(threadMentions);
  threadMentionsRef.current = threadMentions;

  const publish = useCallback((server: string, connection: Connection | null) => {
    setByHost((prev) => {
      if (connection === null) {
        if (!(server in prev)) return prev;
        const next = { ...prev };
        delete next[server];
        return next;
      }
      if (prev[server] === connection) return prev;
      return { ...prev, [server]: connection };
    });
  }, []);

  const onMentionCounts = useCallback((server: string, counts: MentionCounts) => {
    setMentions((prev) => applyCounts(prev, server, counts));
  }, []);

  const onMention = useCallback((server: string, conversationId: string, threadId?: string | null) => {
    setMentions((prev) => addMention(prev, server, conversationId));
    if (threadId) setThreadMentions((prev) => addThreadMention(prev, server, conversationId, threadId));
  }, []);

  const onThreadMentionCounts = useCallback((server: string, counts: ThreadMentionCounts) => {
    setThreadMentions((prev) => applyThreadCounts(prev, server, counts));
  }, []);

  /*
   * Cleared here as well as on the server, so the badge goes when they open the
   * channel. The server is told too — a read here has to stop showing elsewhere.
   */
  const markMentionsRead = useCallback((server: string, conversationId: string) => {
    const inThreads = threadMentionsIn(threadMentionsRef.current, server, conversationId);
    setMentions((prev) => clearTimelineMentions(prev, server, conversationId, inThreads));
    setByHost((prev) => {
      prev[server]?.socket?.emit("mentions:seen", { conversationId });
      return prev;
    });
  }, []);

  /* The server's reply to the seen carries the channel's corrected count. */
  const markThreadMentionsRead = useCallback((server: string, conversationId: string, threadId: string) => {
    setThreadMentions((prev) => clearThreadMentions(prev, server, threadId));
    setByHost((prev) => {
      prev[server]?.socket?.emit("mentions:seen", { conversationId, threadId });
      return prev;
    });
  }, []);

  const value = useMemo<Connections>(
    () => ({
      active: (host && byHost[host]) || IDLE,
      byHost,
      mentions,
      markMentionsRead,
      threadMentions,
      markThreadMentionsRead,
    }),
    [host, byHost, mentions, markMentionsRead, threadMentions, markThreadMentionsRead],
  );

  return (
    <ConnectionsContext.Provider value={value}>
      {/* One per joined server, keyed by host so switching does not remount
          anything — which is what makes a switch instant rather than a fresh
          handshake. */}
      {servers.map((server) => (
        <ServerConnection
          key={server.host}
          server={server}
          nickname={nickname}
          active={server.host === host}
          publish={publish}
          onMentionCounts={onMentionCounts}
          onThreadMentionCounts={onThreadMentionCounts}
          onMention={onMention}
        />
      ))}
      {children}
    </ConnectionsContext.Provider>
  );
}

/**
 * One server's socket, and the little done with it when it is not on screen. Draws
 * nothing: `useConnection` is a hook, so one per server is one component each.
 */
function ServerConnection({
  server,
  nickname,
  active,
  publish,
  onMentionCounts,
  onThreadMentionCounts,
  onMention,
}: {
  server: JoinedServer;
  nickname: string;
  active: boolean;
  publish: (host: string, connection: Connection | null) => void;
  onMentionCounts: (host: string, counts: MentionCounts) => void;
  onThreadMentionCounts: (host: string, counts: ThreadMentionCounts) => void;
  onMention: (host: string, conversationId: string, threadId?: string | null) => void;
}) {
  const { getAccessToken } = useGrytAccount();
  const toast = useToast();
  const { sounds: soundsOn, messageSound } = useAppearance();
  const messageFile = presetFile(messageSound, MESSAGE_SOUNDS);

  /**
   * Whether a call is running, in a ref — the chime plays from a handler that
   * outlives its render. **Not about whether to play the sound** (GRYT-578).
   */
  const { voiceChannel } = useShell();
  const inCall = useRef(false);
  inCall.current = voiceChannel !== null;
  /* Resolved here rather than inside the connection because it can involve a round
   * trip, and an effect that opens a socket should not wait on a fetch. */
  const address = useServerScheme(server.host);
  const js = useConnection(server.host, nickname, address, getAccessToken);
  const connection = useRustCore(useRustCoreOn() ? server.host : null, nickname, address.scheme === "https", js);
  const suppressEveryone = useSuppressEveryone(server.host);

  useEffect(() => {
    publish(server.host, connection);
  }, [server.host, connection, publish]);

  /* Who may message or ring you here, told to the server on every connect and
     change (GRYT-1470). An older server ignores it; the phone still filters. */
  const contactPrefs = resolveContactPrefs(useContactPrefs(), server.host);
  useEffect(() => {
    const socket = connection.socket;
    if (!socket || !connection.online) return;
    let cancelled = false;
    void connection.getAccessToken().then((accessToken) => {
      if (cancelled || !accessToken) return;
      socket.emit("contact:prefs:set", { accessToken, ...contactPrefs });
    });
    return () => {
      cancelled = true;
    };
    // The two words, not the object, which is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.socket, connection.online, connection.getAccessToken, contactPrefs.messages, contactPrefs.calls]);

  const pushAskHeld = usePushAskHeld();
  const pushChannels = useMemo(
    () => (connection.state.status === "ready" ? connection.state.channels : []),
    [connection.state],
  );
  usePushRegistration({
    host: server.host,
    serverName: server.name,
    socket: connection.socket,
    online: connection.online,
    getAccessToken: connection.getAccessToken,
    channels: pushChannels,
    onScreen: active && !pushAskHeld,
  });

  useFriendsSync({
    host: server.host,
    serverName: server.name,
    socket: connection.socket,
    online: connection.online,
    getAccessToken: connection.getAccessToken,
    notify: (description) => toast.show({ description }),
  });

  useEffect(
    () => () => publish(server.host, null),
    [server.host, publish],
  );

  /**
   * A live MLS DM, once decrypted and archived: a toast and a sound, same as a
   * plain message. `deliverRef` always holds this render's closure (GRYT-1525).
   */
  const activeRef = useRef(active);
  activeRef.current = active;
  type MlsDelivered = { conversationId: string; senderId: string; content: Extract<MlsDmContent, { type: "message" }> | null };
  const deliverRef = useRef<(message: MlsDelivered) => void>(() => {});
  const handleMlsDelivered = useCallback((message: MlsDelivered) => deliverRef.current(message), []);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const handleNewOwnDevice = useCallback(
    (notice: DeviceNotice) => toastRef.current.show({ description: newDeviceToastText(notice.name), severity: "warning" }),
    [],
  );

  useServerMls({
    host: server.host,
    socket: connection.socket,
    online: connection.online,
    ready: connection.state.status === "ready",
    serverUserId: connection.me?.serverUserId ?? null,
    getAccessToken: connection.getAccessToken,
    senderName: connection.me?.nickname ?? nickname,
    onDelivered: handleMlsDelivered,
    onNewOwnDevice: handleNewOwnDevice,
  });

  /**
   * What a server you are not looking at is for: a message arrived, count it and say
   * so once. The channel list is the one thing it asks for eagerly.
   */
  const [channels, setChannels] = useState<Record<string, Channel>>({});

  useEffect(() => {
    if (connection.state.status !== "ready") return;
    setChannels(Object.fromEntries(connection.state.channels.map((c) => [c.id, c])));
  }, [connection.state]);

  /* Names for the MLS toast below — a decrypted message only carries a server user id. */
  const [members, setMembers] = useState<Record<string, string>>({});
  useEffect(() => {
    const socket = connection.socket;
    if (!socket) return;
    const listed = (list: Member[]) => {
      if (Array.isArray(list)) setMembers(Object.fromEntries(list.map((m) => [m.serverUserId, m.nickname])));
    };
    socket.on("members:list", listed);
    if (connection.online) socket.emit("members:fetch");
    return () => {
      socket.off("members:list", listed);
    };
  }, [connection.socket, connection.online]);

  deliverRef.current = (message) => {
    const toastMessage = mlsDmToast(
      { conversationId: message.conversationId, senderId: message.senderId, content: message.content },
      {
        active: activeRef.current,
        host: server.host,
        serverName: server.name,
        channel: channels[message.conversationId] ?? { id: message.conversationId },
        senderName: members[message.senderId],
        preview: (text) => plainText(text, (id, host) => (host && host !== server.host ? null : channels[id]?.name ?? null)),
      },
    );
    if (!toastMessage) return;
    if (soundsOn) playSound("message", { inCall: inCall.current, file: messageFile });
    toast.show(toastMessage);
  };

  useEffect(() => {
    const socket = connection.socket;
    if (!socket || active) return;

    const arrived = (message: Message) => {
      /* Your own message, echoed back on a server you are not looking at. Counting
       * it would badge a server for something you did. */
      if (connection.me && message.sender_server_id === connection.me.serverUserId) return;

      /* The server talking, not a person. Two guest joins turned two messages into
       * a count of four. */
      if (isSystemMessage(message)) return;

      const channel = channels[message.conversation_id] ?? { id: message.conversation_id };

      const level = resolveAnnounceLevel(server.host, channel);
      const named =
        level === "mentions" &&
        mentionsMe(message.text, {
          serverUserId: connection.me?.serverUserId,
          nickname,
          roleIds: connection.state.status === "ready" ? connection.state.details?.role_ids : undefined,
          suppressEveryone,
        });
      if (!announcesMessages(server.host, channel) && !named) return;

      /* The same condition the toast uses, so the sound and the banner are one
       * notification rather than two that can disagree. */
      if (soundsOn) playSound("message", { inCall: inCall.current, file: messageFile });

      // Words, not markdown: a mention link or a fenced block would otherwise
      // show up in the banner exactly as typed.
      const preview = message.text
        ? plainText(message.text, (id, host) => (host && host !== server.host ? null : channels[id]?.name ?? null))
        : undefined;
      toast.show({
        title: channel ? `${server.name} · #${channel.name}` : server.name,
        description: message.sender_nickname
          ? `${message.sender_nickname}: ${preview ?? ""}`.trim()
          : preview,
      });
    };

    socket.on("chat:new", arrived);
    return () => {
      socket.off("chat:new", arrived);
    };
  }, [connection.socket, connection.me, connection.state, active, channels, server, toast, soundsOn, messageFile, nickname, suppressEveryone]);

  /* Unread, per conversation and on every server, the one on screen included. The
     conversation open on screen counts nothing, which `markUnread` checks. */
  useEffect(() => {
    const socket = connection.socket;
    if (!socket) return;
    const mine = (sender?: string) => !!connection.me && sender === connection.me.serverUserId;

    const counted = (message: Message & { thread_id?: string | null }) => {
      // Muted is silent outright, unread pill included, and thread replies too (GRYT-1465).
      const target = unreadTarget(message, {
        mine: mine(message.sender_server_id),
        system: isSystemMessage(message),
        muted: isChannelMuted(server.host, channels[message.conversation_id] ?? { id: message.conversation_id }),
      });
      if (target === "conversation") {
        // On screen: read as it arrives, so the marker keeps up. The server ignores a DM.
        if (!markUnread(server.host, message.conversation_id)) {
          socket.emit("read:set", { conversationId: message.conversation_id, messageId: message.message_id });
        }
      }
      else if (target) markThreadUnread(server.host, message.conversation_id, target.thread);
    };
    /* An MLS message leaves only a system placeholder in `chat:new`. The log entry is what counts (GRYT-1517). */
    const countedMls = (entry: MlsLogEntry) => {
      if (entry?.kind !== "application" || mine(entry.senderServerUserId)) return;
      markUnread(server.host, entry.conversationId);
    };

    socket.on("chat:new", counted);
    socket.on("mls:message", countedMls);
    return () => {
      socket.off("chat:new", counted);
      socket.off("mls:message", countedMls);
    };
  }, [connection.socket, connection.me, channels, server.host]);

  /* What arrived while away. Asked for on every connect, and the answer to `read:set` too, so devices converge. */
  useEffect(() => {
    const socket = connection.socket;
    if (!socket) return;
    const listed = (payload: { counts?: Record<string, number>; markers?: { conversation_id: string }[] }) => {
      const counts = Object.fromEntries(
        Object.entries(payload?.counts ?? {}).filter(([id]) => !isChannelMuted(server.host, channels[id])),
      );
      const behind = setServerUnread(server.host, counts, (payload?.markers ?? []).map((m) => m.conversation_id));
      if (behind) socket.emit("read:set", { conversationId: behind });
    };
    socket.on("read:list", listed);
    if (connection.state.status === "ready") socket.emit("read:list");
    return () => {
      socket.off("read:list", listed);
    };
  }, [connection.socket, connection.state.status, server.host, channels]);

  /**
   * Where you have been named, on every server. **Not gated on `active`.** Asked for
   * on every connect: the reply replaces what is held.
   */
  useEffect(() => {
    const socket = connection.socket;
    if (!socket) return;

    /* Counted from the rows when they say what named you, so Suppress can drop
       @everyone and @here. An older server sends no kind, and its counts stand. */
    const listed = (payload: {
      counts?: MentionCounts;
      mentions?: { conversation_id?: string; thread_id?: string | null; kind?: string }[];
    }) => {
      const rows = payload?.mentions;
      const counts = Array.isArray(rows) && rows.some((r) => r?.kind)
        ? countMentionRows(rows, suppressEveryone)
        : payload?.counts ?? {};
      /* A muted channel's mentions never reach the badge, same as a plain
         message's — the level the server set for it decides this (GRYT-1465). */
      const visible = Object.fromEntries(
        Object.entries(counts).filter(([id]) => !isChannelMuted(server.host, channels[id])),
      );
      onMentionCounts(server.host, visible);
      const inThreads = Array.isArray(rows) ? countThreadMentionRows(rows, suppressEveryone) : {};
      onThreadMentionCounts(
        server.host,
        Object.fromEntries(Object.entries(inThreads).filter(([, t]) => !isChannelMuted(server.host, channels[t.conversationId]))),
      );
    };
    const named = (payload: { conversationId?: string; threadId?: string | null; kind?: string }) => {
      if (suppressEveryone && (payload?.kind === "everyone" || payload?.kind === "here")) return;
      if (!payload?.conversationId || isChannelMuted(server.host, channels[payload.conversationId])) return;
      onMention(server.host, payload.conversationId, payload.threadId);
    };

    socket.on("mentions:list", listed);
    socket.on("mention:new", named);
    if (connection.state.status === "ready") socket.emit("mentions:list");

    return () => {
      socket.off("mentions:list", listed);
      socket.off("mention:new", named);
    };
  }, [connection.socket, connection.state.status, server.host, channels, onMentionCounts, onThreadMentionCounts, onMention, suppressEveryone]);

  return null;
}

export type { Connection, ServerDetails };
