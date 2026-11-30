import { describe, expect, it } from "vitest";
import type { Socket } from "socket.io-client";

import { readyState, routeSocket, toMessage, type RustLink } from "./rustCore";
import type { Message } from "./types";

function harness() {
  const real = new Map<string, Set<(m: Message) => void>>();
  const emitted: [string, object][] = [];
  const socket = {
    connected: true,
    on(e: string, cb: (m: Message) => void) {
      real.set(e, (real.get(e) ?? new Set()).add(cb));
      return socket;
    },
    off(e: string, cb: (m: Message) => void) {
      real.get(e)?.delete(cb);
      return socket;
    },
    emit(e: string, p: object) {
      emitted.push([e, p]);
      return socket;
    },
  } as Partial<Socket> as Socket;
  const rust = new Map<string, Set<(m: Message) => void>>();
  const calls: string[] = [];
  const link: RustLink = {
    owns: (id) => id === "general",
    join: (id) => calls.push(`join ${id}`),
    send: (id, text, nonce) => calls.push(`send ${id} ${text} ${nonce}`),
    listen: (e, cb) => rust.set(e, (rust.get(e) ?? new Set()).add(cb)),
    unlisten: (e, cb) => rust.get(e)?.delete(cb),
  };
  const fire = (from: typeof real, e: string, m: Partial<Message>) => from.get(e)?.forEach((cb) => cb(m as Message));
  return { socket: routeSocket(socket, link), real, rust, emitted, calls, fire };
}

describe("routeSocket", () => {
  it("sends a first page and plain text in an owned channel to the core, the rest to the socket", () => {
    const h = harness();
    h.socket.emit("chat:fetch", { conversationId: "general", limit: 50 });
    h.socket.emit("chat:fetch", { conversationId: "general", limit: 50, before: "2026-01-01" });
    h.socket.emit("chat:send", { conversationId: "general", text: "hi", nonce: "n1" });
    h.socket.emit("chat:send", { conversationId: "general", text: "pic", attachments: ["f"] });
    h.socket.emit("chat:send", { conversationId: "dm", text: "hey" });
    h.socket.emit("typing:start", { conversationId: "general" });
    expect(h.calls).toEqual(["join general", "send general hi n1"]);
    expect(h.emitted.map(([e, p]) => `${e} ${JSON.stringify(p)}`)).toEqual([
      'chat:fetch {"conversationId":"general","limit":50,"before":"2026-01-01"}',
      'chat:send {"conversationId":"general","text":"pic","attachments":["f"]}',
      'chat:send {"conversationId":"dm","text":"hey"}',
      'typing:start {"conversationId":"general"}',
    ]);
  });

  it("hears an owned channel's messages from the core only, and everything else from the socket", () => {
    const h = harness();
    const heard: string[] = [];
    const cb = (m: Message) => heard.push(m.message_id);
    h.socket.on("chat:new", cb);
    h.fire(h.real, "chat:new", { conversation_id: "general", message_id: "js-general" });
    h.fire(h.real, "chat:new", { conversation_id: "general", message_id: "js-thread", thread_id: "t" });
    h.fire(h.real, "chat:new", { conversation_id: "dm", message_id: "js-dm" });
    h.fire(h.rust, "chat:new", { conversation_id: "general", message_id: "rust-general" });
    h.socket.off("chat:new", cb);
    h.fire(h.real, "chat:new", { conversation_id: "dm", message_id: "after-off" });
    h.fire(h.rust, "chat:new", { conversation_id: "general", message_id: "after-off" });
    expect(heard).toEqual(["js-thread", "js-dm", "rust-general"]);
  });
});

describe("readyState", () => {
  it("lists the core's channels with the socket's details, and keeps a refusal", () => {
    const rust = [{ id: "general", name: "general", kind: "text" }, { id: "lounge", name: "lounge", kind: "voice" }];
    const js = { status: "ready" as const, channels: [{ id: "general", name: "General", type: "text" as const, myPermissions: ["send"] }], sidebar: [], stunHosts: ["stun"] };
    expect(readyState(rust, js)).toEqual({
      status: "ready",
      channels: [js.channels[0], { id: "lounge", name: "lounge", type: "voice" }],
      sidebar: [],
      details: undefined,
      stunHosts: ["stun"],
    });
    const refused = { status: "refused" as const, reason: "pin", detail: "" };
    expect(readyState(rust, refused)).toBe(refused);
  });
});

describe("toMessage", () => {
  it("fills what the timeline reads", () => {
    expect(toMessage({ conversation_id: "c", message_id: "m", sender_id: null, text: "hi", created_at: 0 })).toEqual({
      conversation_id: "c",
      message_id: "m",
      sender_server_id: "",
      sender_nickname: undefined,
      text: "hi",
      thread_id: null,
      created_at: "1970-01-01T00:00:00.000Z",
    });
  });
});
