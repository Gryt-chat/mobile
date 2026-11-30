import type { Socket } from "socket.io-client";

import type { RustChannel, RustCommand, RustEvent, RustMessage } from "../../modules/rust-core";
import type { Channel, ConnectionState, Message } from "./types";

type Listener = Parameters<Socket["on"]>[1];

export interface RustLink {
  owns(conversationId: string): boolean;
  join(conversationId: string): void;
  send(conversationId: string, text: string, nonce?: string): void;
  listen(event: "chat:new" | "chat:history", cb: Listener): void;
  unlisten(event: "chat:new" | "chat:history", cb: Listener): void;
}

export interface CoreVoiceLink {
  send(command: RustCommand): void;
  listen(cb: (event: RustEvent) => void): () => void;
}

interface Outgoing {
  conversationId?: string;
  text?: string;
  nonce?: string;
  sealed?: string;
  threadId?: string;
  replyToMessageId?: string;
  attachments?: string[];
  before?: string;
  after?: string;
  around?: string;
}

export function toMessage(m: RustMessage): Message {
  return {
    conversation_id: m.conversation_id,
    message_id: m.message_id,
    sender_server_id: m.sender_id ?? "",
    sender_nickname: m.nickname ?? undefined,
    text: m.text,
    thread_id: m.thread_id ?? null,
    created_at: typeof m.created_at === "number" ? new Date(m.created_at).toISOString() : m.created_at ?? new Date().toISOString(),
  };
}

export function readyState(rust: RustChannel[], js: ConnectionState): ConnectionState {
  if (js.status === "refused" || js.status === "error") return js;
  const rich = js.status === "ready" ? js : null;
  const byId = new Map(rich?.channels.map((c) => [c.id, c]));
  const channels: Channel[] = rust.map(
    (c) => byId.get(c.id) ?? { id: c.id, name: c.name, type: c.kind === "voice" ? "voice" : "text" },
  );
  return { status: "ready", channels, sidebar: rich?.sidebar ?? [], details: rich?.details, stunHosts: rich?.stunHosts ?? [] };
}

const firstPage = (p: Outgoing) => p.before === undefined && p.after === undefined && p.around === undefined;

const plainText = (p: Outgoing) => !p.sealed && !p.threadId && !p.replyToMessageId && !p.attachments?.length;

export function routeSocket(real: Socket, link: RustLink): Socket {
  const filtered = new Map<Listener, Listener>();
  const jsNew = (cb: Listener): Listener => {
    let wrapped = filtered.get(cb);
    if (!wrapped) {
      wrapped = (m: Message) => {
        if (m?.thread_id || !link.owns(m?.conversation_id)) cb(m);
      };
      filtered.set(cb, wrapped);
    }
    return wrapped;
  };

  const routed: Pick<Socket, "on" | "off" | "emit"> = {
    on(event: string, cb: Listener) {
      if (event === "chat:new") {
        real.on(event, jsNew(cb));
        link.listen(event, cb);
      } else {
        real.on(event, cb);
        if (event === "chat:history") link.listen(event, cb);
      }
      return proxy;
    },
    off(event?: string, cb?: Listener) {
      if (event === "chat:new" && cb) {
        real.off(event, filtered.get(cb) ?? cb);
        link.unlisten(event, cb);
      } else {
        real.off(event, cb);
        if (event === "chat:history" && cb) link.unlisten(event, cb);
      }
      return proxy;
    },
    emit(event: string, ...args: Parameters<Listener>) {
      const p: Outgoing = args[0] ?? {};
      const id = p.conversationId;
      if (id && link.owns(id) && event === "chat:fetch" && firstPage(p)) link.join(id);
      else if (id && link.owns(id) && event === "chat:send" && typeof p.text === "string" && plainText(p)) link.send(id, p.text, p.nonce);
      else real.emit(event, ...args);
      return proxy;
    },
  };

  const proxy: Socket = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "on" || prop === "off" || prop === "emit") return routed[prop];
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return proxy;
}
