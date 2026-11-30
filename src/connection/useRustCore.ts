import { useEffect, useMemo, useRef, useState } from "react";

import { openRustSession, type RustChannel, type RustEvent, type RustSession } from "../../modules/rust-core";
import { getLocalIdentity } from "../identity/localIdentity";
import { base64Url } from "../identity/encoding";
import { readyState, routeSocket, toMessage, type CoreVoiceLink, type RustLink } from "./rustCore";
import type { Connection } from "./useConnection";

type Listener = Parameters<NonNullable<Connection["socket"]>["on"]>[1];

export function useRustCore(host: string | null, nickname: string, secure: boolean, js: Connection): Connection {
  const [channels, setChannels] = useState<RustChannel[] | null>(null);
  const [session, setSession] = useState<RustSession | null>(null);
  const listeners = useRef(new Map<string, Set<Listener>>());
  const voiceListeners = useRef(new Set<(event: RustEvent) => void>());
  const owned = useRef(new Set<string>());
  const joined = useRef<string | null>(null);
  const me = useRef<string | null>(null);
  const outgoing = useRef<{ conversationId: string; text: string; nonce: string }[]>([]);
  const nicknameRef = useRef(nickname);
  nicknameRef.current = nickname;
  const [provedHost, setProvedHost] = useState<string | null>(null);
  if (host && js.online && provedHost !== host) setProvedHost(host);
  const proved = !!host && provedHost === host;

  useEffect(() => {
    if (!host || !proved) return;
    let cancelled = false;
    const fire = (event: string, payload: object) => {
      for (const cb of listeners.current.get(event) ?? []) cb(payload);
    };
    const onEvent = (event: RustEvent) => {
      for (const cb of voiceListeners.current) cb(event);
      if (event.type === "ready") {
        me.current = event.me;
      } else if (event.type === "channels") {
        const list = event.channels;
        owned.current = new Set(list.filter((c) => c.kind === "text").map((c) => c.id));
        setChannels(list);
      } else if (event.type === "message") {
        const m = event;
        if (m.thread_id || !owned.current.has(m.conversation_id)) return;
        const i = m.sender_id === me.current ? outgoing.current.findIndex((o) => o.conversationId === m.conversation_id && o.text === m.text) : -1;
        const nonce = i >= 0 ? outgoing.current.splice(i, 1)[0].nonce : undefined;
        fire("chat:new", { ...toMessage(m), ...(nonce ? { nonce } : null) });
      } else if (event.type === "history") {
        const id = event.conversation_id ?? joined.current;
        const items = event.messages.map(toMessage);
        fire("chat:history", { conversation_id: id, items, hasMore: event.has_more === true });
      } else if (event.type === "refused" || event.type === "identity_refused" || event.type === "error") {
        console.warn("[rust-core]", event);
      }
    };
    const opened = openRustSession(onEvent);
    if (!opened) return;
    void getLocalIdentity(host).then((identity) => {
      if (cancelled) return;
      opened.send({ type: "connect", host, secure, nickname: nicknameRef.current, secret: base64Url(identity.privateKey) });
      setSession(opened);
    });
    return () => {
      cancelled = true;
      opened.close();
      owned.current = new Set();
      joined.current = null;
      outgoing.current = [];
      setSession(null);
      setChannels(null);
    };
  }, [host, secure, proved]);

  const listed = channels !== null;
  const link = useMemo<RustLink | null>(() => {
    if (!session || !listed) return null;
    const set = (event: string) => {
      let s = listeners.current.get(event);
      if (!s) listeners.current.set(event, (s = new Set()));
      return s;
    };
    return {
      owns: (id) => owned.current.has(id),
      join: (id) => {
        joined.current = id;
        session.send({ type: "join", conversation_id: id });
      },
      send: (id, text, nonce) => {
        if (nonce && !outgoing.current.some((o) => o.nonce === nonce)) outgoing.current.push({ conversationId: id, text, nonce });
        session.send({ type: "send", conversation_id: id, text });
      },
      listen: (event, cb) => void set(event).add(cb),
      unlisten: (event, cb) => void set(event).delete(cb),
    };
  }, [session, listed]);

  const coreVoice = useMemo<CoreVoiceLink | undefined>(
    () =>
      session
        ? {
            send: (command) => void session.send(command),
            listen: (cb) => {
              voiceListeners.current.add(cb);
              return () => void voiceListeners.current.delete(cb);
            },
          }
        : undefined,
    [session],
  );
  const socket = useMemo(() => (js.socket && link ? routeSocket(js.socket, link) : js.socket), [js.socket, link]);
  const state = useMemo(() => (channels && link ? readyState(channels, js.state) : js.state), [channels, link, js.state]);

  return useMemo(() => (link ? { ...js, socket, state, coreVoice } : js), [js, link, socket, state, coreVoice]);
}
