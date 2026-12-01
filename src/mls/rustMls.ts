import type { DmSealingMode, MlsDmContent } from "@gryt/core";
import { useSyncExternalStore } from "react";

import type { RustCommand, RustDmContent, RustEvent } from "../../modules/rust-core";
import type { MessageArchive } from "../archive/messageArchive";
import { applyMlsContent } from "./applyContent";
import type { ConversationProblems, MlsSource } from "./session";

const NO_PROBLEMS: ConversationProblems = { undecryptable: 0, lost: null };

type Sendable = Extract<MlsDmContent, { type: "message" | "edit" | "delete" | "reaction" }>;

export interface RustDms {
  deviceId: string;
  send: (command: RustCommand) => boolean;
  listen: (listener: (event: RustEvent) => void) => () => void;
}

let published: ReadonlyMap<string, RustDms> = new Map();
const watchers = new Set<() => void>();

export function publishRustDms(host: string, dms: RustDms | null): void {
  const next = new Map(published);
  if (dms) next.set(host, dms);
  else next.delete(host);
  published = next;
  for (const watcher of watchers) watcher();
}

/** This phone's core MLS device on `host`, once the core there is ready, or null if `signal` aborts first. */
export function rustDeviceOn(host: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const check = () => {
      const id = published.get(host)?.deviceId ?? null;
      if (!id && !signal.aborted) return;
      watchers.delete(check);
      signal.removeEventListener("abort", check);
      resolve(id);
    };
    watchers.add(check);
    signal.addEventListener("abort", check, { once: true });
    check();
  });
}

export function useRustDms(host: string): RustDms | null {
  const map = useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => published,
  );
  return map.get(host) ?? null;
}

export interface RustMls extends MlsSource {
  handle(event: RustEvent): void;
  dispose(): void;
}

interface Pending {
  id: string;
  resolve: () => void;
  reject: (error: Error) => void;
  waiting: boolean;
}

export function createRustMls({
  send,
  storeScope,
  me,
  messages,
  onDelivered,
}: {
  send: (command: RustCommand) => boolean;
  storeScope: string;
  me: string;
  messages: Promise<Pick<MessageArchive, "get" | "put" | "remove">>;
  onDelivered?: (message: { conversationId: string; senderId: string; content: Extract<MlsDmContent, { type: "message" }> | null; live: boolean }) => void;
}): RustMls {
  const listeners = new Set<(conversationId: string | null) => void>();
  const modes = new Map<string, { resolve: (mode: DmSealingMode) => void; reject: (error: Error) => void }[]>();
  const sending = new Map<string, Pending>();
  const queues = new Map<string, Promise<void>>();
  let disposed = false;
  let arriving: Promise<void> = Promise.resolve();

  const changed = (conversationId: string | null) => {
    for (const listener of listeners) listener(conversationId);
  };
  const apply = async (conversationId: string, senderId: string, senderDeviceId: string | undefined, content: MlsDmContent, at: number) => {
    await applyMlsContent(await messages, { scope: storeScope, conversationId, senderId, senderDeviceId, content, at });
    changed(conversationId);
  };
  const keep = (conversationId: string, senderId: string, senderDeviceId: string | undefined, wire: RustDmContent, at: number) => {
    const { v: _v, ...fields } = wire;
    const content = fields as MlsDmContent;
    const kept = arriving.then(() => apply(conversationId, senderId, senderDeviceId, content, at));
    arriving = kept.catch((e) => console.warn("[rust-core] Couldn't keep a DM:", e));
    return { content, kept };
  };
  const failAll = (error: Error) => {
    for (const p of sending.values()) p.reject(error);
    sending.clear();
    for (const waiters of modes.values()) for (const waiter of waiters) waiter.reject(error);
    modes.clear();
  };

  return {
    storeScope,
    modeFor(conversationId, peer) {
      if (disposed) return Promise.reject(new Error("This connection has closed."));
      return new Promise((resolve, reject) => {
        const key = `${conversationId}\n${peer}`;
        modes.set(key, [...(modes.get(key) ?? []), { resolve, reject }]);
        send({ type: "dm_mode", conversation_id: conversationId, peer });
      });
    },
    send(conversationId, _peer, content) {
      if (disposed) return Promise.reject(new Error("This connection has closed."));
      if (!["message", "edit", "delete", "reaction"].includes(content.type)) {
        return Promise.reject(Object.assign(new Error("The Rust core doesn't send this yet."), { code: "unsupported" }));
      }
      const previous = queues.get(conversationId) ?? Promise.resolve();
      const job = previous
        .catch(() => undefined)
        .then(
          () =>
            new Promise<void>((resolve, reject) => {
              sending.set(conversationId, { id: content.id, resolve, reject, waiting: false });
              if (!send({ type: "dm_send", conversation_id: conversationId, content: content as Sendable })) {
                sending.delete(conversationId);
                reject(new Error("The Rust core didn't take the message."));
              }
            }),
        )
        .then(() => apply(conversationId, me, undefined, content, Date.now()));
      queues.set(conversationId, job);
      return job;
    },
    problems: () => NO_PROBLEMS,
    waiting: () => [...sending.values()].some((p) => p.waiting),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    handle(event) {
      if (disposed) return;
      switch (event.type) {
        case "dm_mode": {
          const key = `${event.conversation_id}\n${event.peer}`;
          const waiters = modes.get(key) ?? [];
          modes.delete(key);
          const mode = (event.mode === "mls" ? { kind: "mls" } : { kind: event.mode === "sealed_v1" ? "sealed-v1" : "refused", reason: event.reason }) as DmSealingMode;
          for (const waiter of waiters) waiter.resolve(mode);
          return;
        }
        case "dm_message":
        case "dm_change": {
          const { content, kept } = keep(event.conversation_id, event.sender_id, event.device_id, event.content, event.at);
          arriving = kept
            .then(() => {
              if (event.sender_id === me || event.type !== "dm_message") return;
              // Caught up or live, it counts; only a live one toasts. A core from before `live` toasts as it always has.
              onDelivered?.({ conversationId: event.conversation_id, senderId: event.sender_id, content: content as Extract<MlsDmContent, { type: "message" }>, live: event.live ?? true });
            })
            .catch((e) => console.warn("[rust-core] Couldn't keep a DM:", e));
          return;
        }
        case "dm_sent":
        case "dm_waiting":
        case "dm_failed": {
          const pending = sending.get(event.conversation_id);
          if (pending?.id !== event.id) {
            // The core sent this from its outbox after a restart, so nothing here is waiting to keep it.
            if (event.type === "dm_sent") keep(event.conversation_id, me, undefined, event.content, event.at);
            return;
          }
          if (event.type === "dm_waiting") {
            pending.waiting = true;
            changed(event.conversation_id);
            return;
          }
          sending.delete(event.conversation_id);
          if (event.type !== "dm_failed") pending.resolve();
          else pending.reject(Object.assign(new Error("The message couldn't be sent."), { code: event.error }));
          if (pending.waiting) changed(event.conversation_id);
          return;
        }
        case "mls_removed":
          failAll(new Error("This phone was removed from its DMs here."));
          changed(null);
          return;
      }
    },
    dispose() {
      disposed = true;
      failAll(new Error("This connection has closed."));
      listeners.clear();
    },
  };
}
