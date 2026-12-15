import {
  decodePairingEnvelope,
  encodePairingEnvelope,
  type PairingEnvelope,
} from "@gryt/crypto";
import { describe, expect, it } from "vitest";

import type { RustCommand, RustEvent } from "../../modules/rust-core";
import type { ArchivedMessage } from "../archive/messageArchive";
import { base64Url, base64UrlDecode } from "../identity/encoding";
import { createRustApprover, createRustNewDevice } from "./rustPairing";

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const ENVELOPE: PairingEnvelope = {
  seed: SEED,
  keys: [],
  servers: [],
  pins: {},
  from: "Mac",
};
const EMOJI = [{ emoji: "🐶", name: "Dog" }];
const DEVICE = { name: "iPhone", app: "Gryt mobile", platform: "iOS 27" };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeCore() {
  const sent: RustCommand[] = [];
  let emit: (event: RustEvent) => void = () => {};
  let closed = false;
  const open = (onEvent: (event: RustEvent) => void) => {
    emit = onEvent;
    return {
      send: (c: RustCommand) => (sent.push(c), true),
      close: () => void (closed = true),
    };
  };
  return {
    sent,
    open,
    emit: (e: object) => emit(e as RustEvent),
    closed: () => closed,
  };
}

describe("createRustNewDevice", () => {
  it("hands the envelope to the app, says ready with the core's devices, and closes when done", async () => {
    const core = fakeCore();
    const commits: PairingEnvelope[] = [];
    const link = createRustNewDevice({
      relayOrigin: "https://id.example",
      ownRelay: false,
      device: DEVICE,
      commit: async (envelope, tokens) => {
        expect(tokens).toEqual({
          idToken: "i",
          accessToken: "a",
          refreshToken: "r",
        });
        commits.push(envelope);
      },
      deviceOn: async (host) => (host === "chat.example" ? "dev-1" : null),
      keepHistory: async () => {},
      open: core.open,
    });
    link.start();
    expect(core.sent[0]).toEqual({
      type: "link_start",
      relay: "https://id.example",
      qr_relay: false,
      ...DEVICE,
    });

    core.emit({
      type: "link",
      phase: "showing",
      qr: "q",
      code: "ABCD",
      expires_at: "2026-12-01T10:00:00Z",
      renewed: null,
    });
    expect(link.state.pairing).toEqual({
      phase: "showing",
      qr: "q",
      code: "ABCD",
      expiresAt: Date.parse("2026-12-01T10:00:00Z"),
    });

    const envelope = base64Url(
      encodePairingEnvelope({
        ...ENVELOPE,
        servers: [
          {
            host: "chat.example",
            name: "Chat",
            scope: "chat.example",
          } as never,
        ],
      }),
    );
    core.emit({
      type: "link_commit",
      envelope,
      tokens: {
        id_token: "i",
        access_token: "a",
        refresh_token: "r",
        expires_in: null,
      },
    });
    await settle();
    expect(commits[0].seed).toEqual(SEED);
    expect(core.sent.at(-1)).toEqual({ type: "link_committed", ok: true });

    core.emit({
      type: "link",
      phase: "joining",
      from: "Mac",
      servers: [
        {
          host: "chat.example",
          name: "Chat",
          scope: "chat.example",
          nickname: null,
          scheme: "https",
        },
        {
          host: "gone.example",
          name: "Gone",
          scope: "gone.example",
          nickname: null,
          scheme: null,
        },
      ],
    });
    expect(link.state.committed).toBe(true);
    expect(link.state.historyLeftBehind).toBe(false);
    await settle();
    expect(core.sent.at(-1)).toEqual({
      type: "link_ready",
      devices: [{ host: "chat.example", device_id: "dev-1" }],
    });
    expect(link.state.joined).toEqual({ done: 1, total: 2 });

    core.emit({ type: "link", phase: "done", from: "Mac" });
    expect(link.state.pairing).toEqual({ phase: "done", from: "Mac" });
    expect(link.state.historyLeftBehind, "no history came, so it stayed on the Mac").toBe(true);
    expect(core.closed()).toBe(true);
  });

  it("tells the core They match, and only while comparing (GRYT-2734)", () => {
    const core = fakeCore();
    const link = createRustNewDevice({
      relayOrigin: "https://id.example",
      ownRelay: true,
      device: DEVICE,
      commit: async () => {},
      deviceOn: async () => null,
      keepHistory: async () => {},
      open: core.open,
    });
    link.start();
    link.match();
    expect(core.sent.some((c) => c.type === "link_match")).toBe(false);
    core.emit({ type: "link", phase: "comparing", emoji: [], deadline: 1 });
    expect(link.state.pairing).toMatchObject({ phase: "comparing", matched: false });
    link.match();
    expect(core.sent.at(-1)).toEqual({ type: "link_match" });
    expect(link.state.pairing).toMatchObject({ phase: "comparing", matched: true });
  });

  it("tells the core when the app couldn't keep the link, and stops on a mismatch", async () => {
    const core = fakeCore();
    const link = createRustNewDevice({
      relayOrigin: "https://id.example",
      ownRelay: true,
      device: DEVICE,
      commit: () => Promise.reject(new Error("Keychain said no")),
      deviceOn: async () => null,
      keepHistory: async () => {},
      open: core.open,
    });
    link.start();
    core.emit({
      type: "link_commit",
      envelope: base64Url(encodePairingEnvelope(ENVELOPE)),
      tokens: null,
    });
    await settle();
    expect(core.sent.at(-1)).toEqual({
      type: "link_committed",
      ok: false,
      message: "Keychain said no",
    });
    await link.mismatch();
    expect(core.sent.at(-1)).toEqual({ type: "link_stop", reason: "mismatch" });
    core.emit({ type: "link", phase: "ended", reason: "mismatch" });
    expect(link.state.pairing).toEqual({ phase: "ended", reason: "mismatch" });
  });

  it("ends at once when there's no core", () => {
    const link = createRustNewDevice({
      relayOrigin: "x",
      ownRelay: false,
      device: DEVICE,
      commit: async () => {},
      deviceOn: async () => null,
      keepHistory: async () => {},
      open: () => null,
    });
    link.start();
    expect(link.state.pairing).toEqual({
      phase: "ended",
      reason: "relay_error",
    });
  });
});

describe("history on the core", () => {
  const progress = { messages: 2, total: 2, complete: true, oldest: 5, truncated: false, missing: 0, refused: 0 };

  it("keeps what the core fetches in the app's archive and says how far it got", async () => {
    const core = fakeCore();
    const kept: ArchivedMessage[] = [];
    const link = createRustNewDevice({
      relayOrigin: "x",
      ownRelay: false,
      device: DEVICE,
      commit: async () => {},
      deviceOn: async () => null,
      keepHistory: async (messages) => void kept.push(...messages),
      open: core.open,
    });
    link.start();
    core.emit({
      type: "link_history",
      records: [
        { scope: "chat.example", conversationId: "dm_1", messageId: "m1", sentAt: 5, message: { senderId: "u", text: "old", attachments: {} } },
        { scope: "chat.example", conversationId: "dm_1", messageId: "m2", sentAt: 6, message: { text: "no sender" } },
      ],
    });
    await settle();
    expect(kept).toEqual([{ scope: "chat.example", conversationId: "dm_1", messageId: "m1", sentAt: 5, senderId: "u", text: "old", attachments: {} }]);
    expect(core.sent.at(-1)).toEqual({ type: "link_history_kept", ok: true });
    core.emit({ type: "link_history_progress", ...progress });
    expect(link.state.history).toMatchObject({ messages: 2, complete: true, chunks: 0 });
    core.emit({ type: "link", phase: "joining", from: "Mac", servers: [{ host: "a", name: "A", scope: "a", nickname: null, scheme: null }] });
    core.emit({ type: "link", phase: "done", from: "Mac" });
    expect(link.state.historyLeftBehind).toBe(false);
  });

  it("tells the core when the archive wouldn't take it", async () => {
    const core = fakeCore();
    const link = createRustNewDevice({
      relayOrigin: "x",
      ownRelay: false,
      device: DEVICE,
      commit: async () => {},
      deviceOn: async () => null,
      keepHistory: () => Promise.reject(new Error("disk full")),
      open: core.open,
    });
    link.start();
    core.emit({ type: "link_history", records: [{ scope: "s", conversationId: "c", messageId: "m", sentAt: 1, message: { senderId: "u", text: "t", attachments: {} } }] });
    await settle();
    expect(core.sent.at(-1)).toEqual({ type: "link_history_kept", ok: false, message: "disk full" });
  });
});

describe("createRustApprover", () => {
  function approver(
    check: "ok" | "refused",
    envelope: PairingEnvelope = ENVELOPE,
    token: string | null = "tok",
  ) {
    const core = fakeCore();
    const linked: string[] = [];
    const a = createRustApprover({
      relayOrigin: "https://id.example",
      confirmOwner: async () => check,
      collectEnvelope: async () => envelope,
      refreshAccessToken: async () => token,
      markLinked: async (host, deviceId) => void linked.push(`${host} ${deviceId}`),
      open: core.open,
    });
    a.claim({ code: "ABCD-EFGH" });
    core.emit({
      type: "approve",
      phase: "confirming",
      device: DEVICE,
      location: "Oslo",
      your_location: null,
      emoji: EMOJI,
      deadline: 5,
    });
    return { core, a, linked };
  }

  it("claims, approves with the envelope after the owner check, and follows the core to done", async () => {
    const { core, a, linked } = approver("ok");
    expect(core.sent[0]).toEqual({
      type: "approve_start",
      relay: "https://id.example",
      code: "ABCD-EFGH",
    });
    expect(a.state.pairing).toEqual({
      phase: "confirming",
      device: DEVICE,
      location: "Oslo",
      yourLocation: null,
      emoji: EMOJI,
      deadline: 5,
    });
    await a.approve();
    const sent = core.sent.at(-1) as Extract<RustCommand, { type: "approve" }>;
    expect(sent.type).toBe("approve");
    expect(sent.access_token).toBeUndefined();
    expect(decodePairingEnvelope(base64UrlDecode(sent.envelope)).from).toBe(
      "Mac",
    );

    core.emit({
      type: "approve",
      phase: "adding",
      device: DEVICE,
      done: 0,
      total: 0,
    });
    core.emit({ type: "approve", phase: "adding", device: DEVICE, host: "chat.example", device_id: "new-1", done: 0, total: 0 });
    core.emit({
      type: "approve",
      phase: "adding",
      device: DEVICE,
      host: "chat.example",
      device_id: "new-1",
      done: 2,
      total: 3,
    });
    expect(linked, "marked once, before it's added").toEqual(["chat.example new-1"]);
    expect(a.state.pairing).toEqual({
      phase: "adding",
      device: DEVICE,
      host: "chat.example",
      done: 2,
      total: 3,
    });
    expect(a.state.historyLeftBehind).toBe(false);
    core.emit({ type: "approve", phase: "done", device: DEVICE });
    expect(a.state.historyLeftBehind, "nothing was sent").toBe(true);
    expect(a.state.pairing).toEqual({
      phase: "done",
      device: DEVICE,
      added: {},
    });
    expect(core.closed()).toBe(true);
  });

  it("sends nothing when the owner check is refused, and denies through the core", async () => {
    const { core, a } = approver("refused");
    await a.approve();
    expect(a.state.ownerRefused).toBe(true);
    expect(core.sent.some((c) => c.type === "approve")).toBe(false);
    await a.deny();
    expect(core.sent.at(-1)).toEqual({
      type: "approve_stop",
      reason: "cancelled",
    });
  });

  it("ends locally when an account link has no token", async () => {
    const account = {
      issuer: "https://auth.example/realms/gryt",
      clientId: "gryt-web",
      identityUrl: "https://id.example",
      sub: "u1",
      username: "wren",
    };
    const { core, a } = approver("ok", { ...ENVELOPE, account }, null);
    await a.approve();
    expect(a.state.localEnd).toBe("approve:no_token");
    expect(core.sent.at(-1)).toEqual({
      type: "approve_stop",
      reason: "cancelled",
    });
  });
});
