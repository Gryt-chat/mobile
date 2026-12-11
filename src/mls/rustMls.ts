import type { DmSealingMode, MlsDmContent, MlsDmDiagnostics, MlsOwnDevice, MlsServerCapability } from "@gryt/core";
import { base64Url } from "@gryt/crypto";
import { useSyncExternalStore } from "react";

import type { RustCommand, RustDmContent, RustEvent } from "../../modules/rust-core";
import type { MessageArchive } from "../archive/messageArchive";
import { applyMlsContent } from "./applyContent";
import type { ConversationProblems, MlsSession } from "./session";

const NO_PROBLEMS: ConversationProblems = { undecryptable: 0, lost: null };
const closed = () => new Error("This connection has closed.");
const SIGN_WAIT_MS = 10_000;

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

export interface RustMls extends MlsSession {
  readonly rustCore: true;
  handle(event: RustEvent): void;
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
  capability = null,
  messages,
  openBundle = async () => null,
  onOwnDevicesChanged,
  onDelivered,
}: {
  send: (command: RustCommand) => boolean;
  storeScope: string;
  me: string;
  capability?: MlsServerCapability | null;
  messages: Promise<Pick<MessageArchive, "get" | "put" | "remove">>;
  /** An import's sealed file, as the `import` it stands for, or null when it can't be read. */
  openBundle?: (conversationId: string, content: Extract<MlsDmContent, { type: "import_bundle" }>) => Promise<Extract<MlsDmContent, { type: "import" }> | null>;
  onOwnDevicesChanged?: () => void;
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
  const problems = new Map<string, ConversationProblems>();
  const setProblems = (conversationId: string, next: Partial<ConversationProblems>) => {
    problems.set(conversationId, { ...(problems.get(conversationId) ?? NO_PROBLEMS), ...next });
    changed(conversationId);
  };
  const unreadable = (conversationId: string) => setProblems(conversationId, { undecryptable: (problems.get(conversationId)?.undecryptable ?? 0) + 1 });
  const apply = async (conversationId: string, senderId: string, senderDeviceId: string | undefined, content: MlsDmContent, at: number) => {
    const opened = content.type === "import_bundle" ? await openBundle(conversationId, content) : content;
    if (!opened) return unreadable(conversationId);
    await applyMlsContent(await messages, { scope: storeScope, conversationId, senderId, senderDeviceId, self: me, content: opened, at });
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
    for (const waiters of asks.values()) for (const waiter of waiters) waiter(null);
    asks.clear();
  };

  /* The core answers these without an id, so each waits on what it asked about. */
  const asks = new Map<string, ((answer: RustEvent | null) => void)[]>();
  const ask = <T>(key: string, command: RustCommand, read: (answer: RustEvent) => T): Promise<T> =>
    new Promise((resolve, reject) => {
      if (disposed) return reject(closed());
      const waiter = (answer: RustEvent | null) => {
        if (!answer) return reject(closed());
        try {
          resolve(read(answer));
        } catch (e) {
          reject(e as Error);
        }
      };
      asks.set(key, [...(asks.get(key) ?? []), waiter]);
      if (!send(command)) {
        asks.set(key, (asks.get(key) ?? []).filter((w) => w !== waiter));
        reject(new Error("The Rust core didn't take the request."));
      }
    });
  const refused = (error: string | undefined, message: string | null | undefined) =>
    Object.assign(new Error(message || "Something went wrong with your devices here. Try again."), { code: error ?? "unknown" });
  const answered = (event: RustEvent): boolean => {
    const answer = (key: string) => {
      const waiters = asks.get(key) ?? [];
      asks.delete(key);
      for (const waiter of waiters) waiter(event);
      return true;
    };
    switch (event.type) {
      case "dm_devices":
        return answer("devices");
      case "dm_device_removed":
        changed(null);
        return answer(`removed\n${event.device_id}`);
      case "dm_diagnose":
        return answer(`diagnose\n${event.conversation_id}`);
      case "dm_preview_signed":
        return answer(`preview\n${event.key}`);
      case "dm_undecryptable":
        unreadable(event.conversation_id);
        return true;
      case "dm_lost":
        setProblems(event.conversation_id, { lost: event.reason as ConversationProblems["lost"] });
        return true;
      case "dm_joined":
        setProblems(event.conversation_id, { lost: null });
        return true;
      case "dm_devices_changed":
        changed(null);
        onOwnDevicesChanged?.();
        return true;
      default:
        return false;
    }
  };

  return {
    rustCore: true,
    storeScope,
    capability,
    start: async () => {},
    noteConversations: () => {},
    ownDevices: () =>
      ask("devices", { type: "dm_devices" }, (e) => {
        if (e.type !== "dm_devices") throw refused(undefined, null);
        if (!e.devices) throw refused(e.error, e.message);
        return e.devices.map(
          (d): MlsOwnDevice => ({ serverUserId: me, deviceId: d.device_id, name: d.name, addedAt: d.added_at, lastSeenAt: d.last_seen_at, thisDevice: d.this_device }),
        );
      }),
    removeOwnDevice: (deviceId) =>
      ask(`removed\n${deviceId}`, { type: "dm_device_remove", device_id: deviceId }, (e) => {
        if (e.type === "dm_device_removed" && e.error) throw refused(e.error, e.message);
      }),
    diagnose: (conversationId) =>
      ask(`diagnose\n${conversationId}`, { type: "dm_diagnose", conversation_id: conversationId }, (e) => (e.type === "dm_diagnose" ? e.details : null) as MlsDmDiagnostics),
    signDmPreview: (publicKey) => {
      const key = base64Url(publicKey);
      const signed = ask(`preview\n${key}`, { type: "dm_preview_sign", key }, (e) =>
        e.type === "dm_preview_signed" && e.device_id && e.sig ? { deviceId: e.device_id, sig: e.sig } : null,
      ).catch(() => null);
      // A push registration waits on this, so it gives up rather than hang.
      const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), SIGN_WAIT_MS));
      return Promise.race([signed, late]);
    },
    // Linking on the core goes through its own pairing; registry.sessionAddingDevicesOn leaves this source out.
    addOwnDevice: () => Promise.reject(Object.assign(new Error("Linking goes through the core's own pairing."), { code: "unsupported" })),
    groupPositions: async () => [],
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
      const previous = queues.get(conversationId) ?? Promise.resolve();
      const job = previous
        .catch(() => undefined)
        .then(
          () =>
            new Promise<void>((resolve, reject) => {
              sending.set(conversationId, { id: content.id, resolve, reject, waiting: false });
              if (!send({ type: "dm_send", conversation_id: conversationId, content: content as RustDmContent })) {
                sending.delete(conversationId);
                reject(new Error("The Rust core didn't take the message."));
              }
            }),
        )
        .then(() => apply(conversationId, me, undefined, content, Date.now()));
      queues.set(conversationId, job);
      return job;
    },
    problems: (conversationId) => problems.get(conversationId) ?? NO_PROBLEMS,
    waiting: () => [...sending.values()].some((p) => p.waiting),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    handle(event) {
      if (disposed || answered(event)) return;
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
    async dispose() {
      failAll(closed());
      disposed = true;
      listeners.clear();
    },
  };
}
