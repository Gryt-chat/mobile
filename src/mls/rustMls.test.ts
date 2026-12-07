import { describe, expect, it, vi } from "vitest";

import type { RustCommand, RustEvent } from "../../modules/rust-core";
import type { ArchivedMessage } from "../archive/messageArchive";
import { publishMlsSource, sessionAddingDevicesOn, sessionOn } from "./registry";
import { createRustMls } from "./rustMls";

function harness() {
  const rows = new Map<string, ArchivedMessage>();
  const key = (scope: string, conversationId: string, id: string) => `${scope}|${conversationId}|${id}`;
  const messages = {
    get: async (scope: string, conversationId: string, id: string) => rows.get(key(scope, conversationId, id)) ?? null,
    put: async (list: ArchivedMessage[]) => {
      for (const m of list) rows.set(key(m.scope, m.conversationId, m.messageId), m);
    },
    remove: async (scope: string, conversationId: string, id: string) => {
      rows.delete(key(scope, conversationId, id));
    },
  };
  const sent: RustCommand[] = [];
  const delivered: string[] = [];
  const mls = createRustMls({
    send: (command) => (sent.push(command), true),
    storeScope: "chat.example",
    me: "u-me",
    messages: Promise.resolve(messages),
    onDelivered: (m) => delivered.push(`${m.senderId}: ${m.content?.text}${m.live ? "" : " (caught up)"}`),
  });
  const row = (id: string) => rows.get(key("chat.example", "dm_1", id));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { mls, sent, delivered, row, settle };
}

const incoming = (type: "dm_message" | "dm_change", sender: string, content: Record<string, string>, live = true): RustEvent =>
  ({ type, conversation_id: "dm_1", seq: 1, sender_id: sender, device_id: "d1", at: 1000, id: content.id, content: { v: 1, ...content }, live }) as RustEvent;

describe("createRustMls", () => {
  it("keeps what the core decrypts in the archive and reports only other people's messages", async () => {
    const h = harness();
    h.mls.handle(incoming("dm_message", "u-bo", { type: "message", id: "m1", text: "hei" }));
    h.mls.handle(incoming("dm_change", "u-bo", { type: "edit", id: "m1", text: "hei igjen" }));
    h.mls.handle(incoming("dm_change", "u-bo", { type: "reaction", id: "m1", emoji: "👍", action: "add" }));
    h.mls.handle(incoming("dm_message", "u-me", { type: "message", id: "m2", text: "from my laptop" }));
    await h.settle();
    expect(h.row("m1")).toMatchObject({ text: "hei igjen", senderId: "u-bo", senderDeviceId: "d1", editedAt: 1000 });
    expect(h.row("m2")?.text).toBe("from my laptop");
    expect(h.delivered).toEqual(["u-bo: hei"]);
  });

  it("delivers a caught-up message too, marked as not live, so it counts without a toast", async () => {
    const h = harness();
    h.mls.handle(incoming("dm_message", "u-bo", { type: "message", id: "m0", text: "while you were away" }, false));
    h.mls.handle(incoming("dm_message", "u-bo", { type: "message", id: "m1", text: "now" }));
    await h.settle();
    expect(h.delivered).toEqual(["u-bo: while you were away (caught up)", "u-bo: now"]);
  });

  it("sends through the core, waits while it's held and keeps its own copy once sent", async () => {
    const h = harness();
    const changes = vi.fn();
    h.mls.onChange(changes);
    const done = h.mls.send("dm_1", "u-bo", { type: "message", id: "m3", text: "hello", replyTo: "m1" });
    await h.settle();
    expect(h.sent).toEqual([{ type: "dm_send", conversation_id: "dm_1", content: { type: "message", id: "m3", text: "hello", replyTo: "m1" } }]);
    h.mls.handle({ type: "dm_waiting", conversation_id: "dm_1", id: "m3" });
    expect(h.mls.waiting()).toBe(true);
    h.mls.handle({ type: "dm_sent", conversation_id: "dm_1", id: "an-older-one", at: 900, content: { v: 1, type: "message", id: "an-older-one", text: "from the outbox" } });
    expect(h.mls.waiting()).toBe(true);
    h.mls.handle({ type: "dm_sent", conversation_id: "dm_1", id: "m3", at: 1000, content: { v: 1, type: "message", id: "m3", text: "hello", replyTo: "m1" } });
    await done;
    expect(h.mls.waiting()).toBe(false);
    expect(h.row("m3")).toMatchObject({ text: "hello", senderId: "u-me", replyTo: "m1" });
    expect(h.row("an-older-one")).toMatchObject({ text: "from the outbox", senderId: "u-me", sentAt: 900 });
    expect(changes).toHaveBeenCalledWith("dm_1");
  });

  it("fails a send with the core's reason, and hands history to the core like any other content", async () => {
    const h = harness();
    const failed = h.mls.send("dm_1", "u-bo", { type: "reaction", id: "m1", emoji: "🦉", action: "add" });
    await h.settle();
    h.mls.handle({ type: "dm_failed", conversation_id: "dm_1", id: "m1", error: "unknown_conversation" });
    await expect(failed).rejects.toMatchObject({ code: "unknown_conversation" });
    void h.mls.send("dm_1", "u-bo", { type: "history", id: "h1", entries: [{ id: "m0", senderId: "u-bo", sentAt: 1, text: "old" }] });
    await h.settle();
    expect(h.sent.at(-1)).toMatchObject({ type: "dm_send", content: { type: "history", id: "h1" } });
  });

  it("answers the mode from the core, and gives up on everything when it closes", async () => {
    const h = harness();
    const mode = h.mls.modeFor("dm_1", "u-bo");
    expect(h.sent).toEqual([{ type: "dm_mode", conversation_id: "dm_1", peer: "u-bo" }]);
    h.mls.handle({ type: "dm_mode", conversation_id: "dm_1", peer: "u-bo", mode: "sealed_v1", reason: "peer_without_mls" });
    await expect(mode).resolves.toEqual({ kind: "sealed-v1", reason: "peer_without_mls" });
    const hanging = h.mls.modeFor("dm_1", "u-bo");
    h.mls.dispose();
    await expect(hanging).rejects.toThrow();
    await expect(h.mls.modeFor("dm_1", "u-bo")).rejects.toThrow();
  });

  it("asks the core about its own devices, a DM's details and the preview key, and fails what it refuses", async () => {
    const h = harness();
    const devices = h.mls.ownDevices();
    expect(h.sent.at(-1)).toEqual({ type: "dm_devices" });
    h.mls.handle({ type: "dm_devices", devices: [{ device_id: "d1", name: "iPhone", added_at: null, last_seen_at: null, this_device: true }] });
    await expect(devices).resolves.toEqual([{ serverUserId: "u-me", deviceId: "d1", name: "iPhone", addedAt: null, lastSeenAt: null, thisDevice: true }]);

    const removal = h.mls.removeOwnDevice("d2");
    h.mls.handle({ type: "dm_device_removed", device_id: "d2", error: "not_found", message: "Expected" });
    await expect(removal).rejects.toMatchObject({ code: "not_found", message: "Expected" });

    const signed = h.mls.signDmPreview(new Uint8Array(32).fill(1));
    const ask = h.sent.at(-1) as Extract<RustCommand, { type: "dm_preview_sign" }>;
    h.mls.handle({ type: "dm_preview_signed", device_id: "d1", key: ask.key, sig: "sig" });
    await expect(signed).resolves.toEqual({ deviceId: "d1", sig: "sig" });

    const early = h.mls.signDmPreview(new Uint8Array(32).fill(2));
    const asked = h.sent.at(-1) as Extract<RustCommand, { type: "dm_preview_sign" }>;
    h.mls.handle({ type: "dm_preview_signed", device_id: null, key: asked.key, sig: null, error: "not_ready" });
    await expect(early, "the core isn't running yet").resolves.toBeNull();

    const details = h.mls.diagnose("dm_1");
    void h.mls.dispose();
    await expect(details).rejects.toThrow();
  });

  it("shows what a DM can't read until the core joins it again", () => {
    const h = harness();
    const changes = vi.fn();
    h.mls.onChange(changes);
    h.mls.handle({ type: "dm_undecryptable", conversation_id: "dm_1", seq: 4, reason: "undecryptable" });
    h.mls.handle({ type: "dm_lost", conversation_id: "dm_1", reason: "out_of_sync" });
    expect(h.mls.problems("dm_1")).toEqual({ undecryptable: 1, lost: "out_of_sync" });
    h.mls.handle({ type: "dm_joined", conversation_id: "dm_1" });
    expect(h.mls.problems("dm_1")).toEqual({ undecryptable: 1, lost: null });
    expect(h.mls.problems("dm_2")).toEqual({ undecryptable: 0, lost: null });
    expect(changes).toHaveBeenCalledTimes(3);
  });

  it("gives up on signing when the core never answers, and leaves pairing to the core", async () => {
    vi.useFakeTimers();
    const h = harness();
    const signed = h.mls.signDmPreview(new Uint8Array(32));
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(signed).resolves.toBeNull();
    vi.useRealTimers();
    publishMlsSource("chat.example", h.mls);
    expect(sessionAddingDevicesOn("chat.example")).toBeUndefined();
    expect(sessionOn("chat.example")).toBe(h.mls);
    publishMlsSource("chat.example", null);
  });
});
