import type {
  ApproverState,
  NewDeviceState,
  PairedServerDevice,
  PairingDeviceInfo,
  PairingEndReason,
  PairingTokens,
} from "@gryt/core";
import {
  asIdentityScope,
  decodePairingEnvelope,
  encodePairingEnvelope,
  type PairingEnvelope,
  type PairingServer,
} from "@gryt/crypto";

import type { HistoryProgress } from "@gryt/core";

import type {
  RustEvent,
  RustHistoryProgress,
  RustPairingEvent,
  RustSession,
} from "../../modules/rust-core";
import type { ArchivedMessage } from "../archive/messageArchive";
import { fromHistoryRecord } from "./historyRecords";
import { base64Url, base64UrlDecode } from "../identity/encoding";
import type { OwnerCheck, PhoneApprover, PhoneApproverState } from "./approver";
import type { PhoneNewDevice, PhoneNewDeviceState } from "./newDevice";

type Open = (onEvent: (event: RustEvent) => void) => RustSession | null;
type LinkEvent = Extract<RustPairingEvent, { type: "link" }>;
type ApproveEvent = Extract<RustPairingEvent, { type: "approve" }>;

const JOIN_TIMEOUT_MS = 90_000;

/** The core counts messages, not chunks. */
function progressOf(p: RustHistoryProgress): HistoryProgress {
  const { messages, total, complete, oldest, truncated, missing, refused } = p;
  return { messages, total, complete, oldest, truncated, missing, refused, chunks: 0, listed: 0 };
}

function serversOf(e: LinkEvent): PairingServer[] {
  return (e.servers ?? []).map((s) => ({
    host: s.host,
    name: s.name,
    scope: asIdentityScope(s.scope),
    ...(s.nickname ? { nickname: s.nickname } : {}),
    ...(s.scheme === "http" || s.scheme === "https"
      ? { scheme: s.scheme }
      : {}),
  }));
}

function linkState(e: LinkEvent): NewDeviceState {
  const from = e.from ?? "";
  switch (e.phase) {
    case "opening":
      return { phase: "opening" };
    case "showing":
      return {
        phase: "showing",
        qr: e.qr ?? "",
        code: e.code ?? "",
        expiresAt: Date.parse(e.expires_at ?? "") || 0,
        ...(e.renewed ? { renewed: e.renewed } : {}),
      };
    case "comparing":
      return {
        phase: "comparing",
        emoji: e.emoji ?? [],
        deadline: e.deadline ?? 0,
        matched: false,
      };
    case "signing_in":
      return { phase: "signing_in", username: e.username ?? "", from };
    case "joining":
      return { phase: "joining", servers: serversOf(e), from };
    case "linked":
    case "done":
      return { phase: e.phase, from };
    case "ended":
      return {
        phase: "ended",
        reason: (e.reason ?? "relay_error") as PairingEndReason,
      };
  }
}

export interface RustNewDeviceOptions {
  relayOrigin: string;
  /** Only when this phone uses its own identity service: the QR names it for the other device to check. */
  ownRelay: boolean;
  device: PairingDeviceInfo;
  commit: (
    envelope: PairingEnvelope,
    tokens: PairingTokens | null,
  ) => Promise<void>;
  deviceOn: (host: string, signal: AbortSignal) => Promise<string | null>;
  /** Where the other device's message history goes: the archive the DM screens read. */
  keepHistory: (messages: ArchivedMessage[]) => Promise<void>;
  joinTimeoutMs?: number;
  open: Open;
}

/** `createPhoneNewDevice`'s link, run by the Rust core. */
export function createRustNewDevice(
  options: RustNewDeviceOptions,
): PhoneNewDevice {
  const abort = new AbortController();
  const listeners = new Set<(state: PhoneNewDeviceState) => void>();
  let state: PhoneNewDeviceState = {
    pairing: { phase: "idle" },
    joined: null,
    committed: false,
    history: null,
    historyLeftBehind: false,
  };
  let session: RustSession | null = null;
  let joining = false;

  const set = (next: Partial<PhoneNewDeviceState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l(state);
  };

  async function deviceWithin(
    host: string,
  ): Promise<PairedServerDevice | null> {
    const own = new AbortController();
    const stop = () => own.abort();
    abort.signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, options.joinTimeoutMs ?? JOIN_TIMEOUT_MS);
    try {
      const deviceId = await options.deviceOn(host, own.signal);
      return deviceId ? { host, deviceId } : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      abort.signal.removeEventListener("abort", stop);
    }
  }

  async function join(hosts: string[]) {
    let done = 0;
    set({ joined: { done, total: hosts.length } });
    const devices = await Promise.all(
      hosts.map(async (host) => {
        const found = await deviceWithin(host);
        if (found) set({ joined: { done: ++done, total: hosts.length } });
        return found;
      }),
    );
    if (abort.signal.aborted) return;
    const ready = devices
      .filter((d): d is PairedServerDevice => d !== null)
      .map((d) => ({ host: d.host, device_id: d.deviceId }));
    session?.send({ type: "link_ready", devices: ready });
  }

  async function commit(e: Extract<RustPairingEvent, { type: "link_commit" }>) {
    try {
      const tokens = e.tokens && {
        idToken: e.tokens.id_token,
        accessToken: e.tokens.access_token,
        ...(e.tokens.refresh_token
          ? { refreshToken: e.tokens.refresh_token }
          : {}),
        ...(e.tokens.expires_in != null
          ? { expiresIn: e.tokens.expires_in }
          : {}),
      };
      await options.commit(
        decodePairingEnvelope(base64UrlDecode(e.envelope)),
        tokens,
      );
      session?.send({ type: "link_committed", ok: true });
    } catch (error) {
      session?.send({
        type: "link_committed",
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function keep(e: Extract<RustPairingEvent, { type: "link_history" }>) {
    try {
      const messages = e.records.map(fromHistoryRecord).filter((m): m is ArchivedMessage => m !== null);
      if (messages.length) await options.keepHistory(messages);
      session?.send({ type: "link_history_kept", ok: true });
    } catch (error) {
      session?.send({ type: "link_history_kept", ok: false, message: error instanceof Error ? error.message : String(error) });
    }
  }

  let servers = 0;
  const onEvent = (event: RustEvent) => {
    if (event.type === "link_commit") return void commit(event);
    if (event.type === "link_history") return void keep(event);
    if (event.type === "link_history_progress") return set({ history: progressOf(event) });
    if (event.type !== "link") return;
    const pairing = linkState(event);
    if (pairing.phase === "done" && servers > 0 && !state.history) set({ historyLeftBehind: true });
    if (pairing.phase === "joining") {
      servers = pairing.servers.length;
      set({ pairing, committed: true });
      if (!joining) {
        joining = true;
        void join(pairing.servers.map((s) => s.host));
      }
    } else {
      set({ pairing });
    }
    if (pairing.phase === "done" || pairing.phase === "ended") {
      session?.close();
      session = null;
    }
  };

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start() {
      if (state.pairing.phase !== "idle")
        throw new Error("This pairing has started already.");
      session = options.open(onEvent);
      if (!session)
        return set({ pairing: { phase: "ended", reason: "relay_error" } });
      const { name, app, platform } = options.device;
      session.send({
        type: "link_start",
        relay: options.relayOrigin,
        qr_relay: options.ownRelay,
        name,
        app,
        platform,
      });
    },
    async cancel() {
      abort.abort();
      session?.send({ type: "link_stop", reason: "cancelled" });
    },
    async mismatch() {
      abort.abort();
      session?.send({ type: "link_stop", reason: "mismatch" });
    },
    match() {
      if (state.pairing.phase !== "comparing") return;
      session?.send({ type: "link_match" });
      set({ pairing: { ...state.pairing, matched: true } });
    },
  };
}

function approveState(e: ApproveEvent, previous: ApproverState): ApproverState {
  const device: PairingDeviceInfo = e.device ?? {
    name: "",
    app: "",
    platform: "",
  };
  switch (e.phase) {
    case "claiming":
    case "waiting":
      return { phase: e.phase };
    case "confirming":
      return {
        phase: "confirming",
        device,
        location: e.location ?? null,
        yourLocation: e.your_location ?? null,
        emoji: e.emoji ?? [],
        deadline: e.deadline ?? 0,
      };
    case "signing_in":
    case "waiting_ready":
      return { phase: e.phase, device };
    case "browser":
      return { phase: "browser", device, url: e.url ?? "" };
    case "adding":
      return {
        phase: "adding",
        device,
        host: e.host ?? (previous.phase === "adding" ? previous.host : ""),
        done: e.done ?? 0,
        total: e.total ?? 0,
      };
    case "sending":
    case "done":
      return { phase: e.phase, device, added: {} };
    case "ended":
      return {
        phase: "ended",
        reason: (e.reason ?? "relay_error") as PairingEndReason,
      };
  }
}

export interface RustApproverOptions {
  relayOrigin: string;
  confirmOwner: (deviceName: string) => Promise<OwnerCheck>;
  collectEnvelope: () => Promise<PairingEnvelope>;
  refreshAccessToken: () => Promise<string | null>;
  /** The new device, as linked here, so adding it raises no "new device" notice on this phone. */
  markLinked: (host: string, deviceId: string) => Promise<void>;
  open: Open;
}

/** `createPhoneApprover`'s link, run by the Rust core. The core adds the device to the DMs it runs and sends their history. */
export function createRustApprover(
  options: RustApproverOptions,
): PhoneApprover {
  const listeners = new Set<(state: PhoneApproverState) => void>();
  let state: PhoneApproverState = {
    pairing: { phase: "idle" },
    approving: false,
    ownerRefused: false,
    localEnd: null,
    history: null,
    historyLeftBehind: false,
  };
  let session: RustSession | null = null;

  const set = (next: Partial<PhoneApproverState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l(state);
  };
  const stop = (reason: "cancelled" | "mismatch") =>
    void session?.send({ type: "approve_stop", reason });
  const endLocally = (reason: PairingEndReason) => {
    set({ localEnd: reason, approving: false });
    stop("cancelled");
  };

  const marked = new Set<string>();
  const onEvent = (event: RustEvent) => {
    if (event.type === "approve_history") return set({ history: progressOf(event) });
    if (event.type !== "approve") return;
    const { host, device_id: deviceId } = event;
    if (event.phase === "adding" && host && deviceId && !marked.has(`${host}\n${deviceId}`)) {
      marked.add(`${host}\n${deviceId}`);
      void options.markLinked(host, deviceId).catch(() => {});
    }
    const pairing = approveState(event, state.pairing);
    set({
      pairing,
      ...(pairing.phase === "ended" ? { approving: false } : {}),
      // Sending without any history progress means no server would hold it.
      ...(pairing.phase === "sending" || pairing.phase === "done" ? { historyLeftBehind: !state.history } : {}),
    });
    if (pairing.phase === "done" || pairing.phase === "ended") {
      session?.close();
      session = null;
    }
  };

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    claim(input) {
      if (state.pairing.phase !== "idle") return;
      session = options.open(onEvent);
      if (!session)
        return set({ pairing: { phase: "ended", reason: "relay_error" } });
      session.send({
        type: "approve_start",
        relay: options.relayOrigin,
        ...input,
      });
    },
    async approve() {
      const current = state.pairing;
      if (current.phase !== "confirming" || state.approving) return;
      set({ approving: true, ownerRefused: false });
      try {
        const check = await options.confirmOwner(current.device.name);
        if (check === "refused")
          return set({ approving: false, ownerRefused: true });
        const envelope = await options.collectEnvelope();
        const token = envelope.account
          ? await options.refreshAccessToken()
          : null;
        if (envelope.account && !token) return endLocally("approve:no_token");
        if (state.pairing.phase !== "confirming")
          return set({ approving: false });
        session?.send({
          type: "approve",
          envelope: base64Url(encodePairingEnvelope(envelope)),
          ...(token ? { access_token: token } : {}),
        });
        set({ approving: false });
      } catch {
        endLocally("relay_error");
      }
    },
    deny: async () => stop("cancelled"),
    mismatch: async () => stop("mismatch"),
    cancel: async () => stop("cancelled"),
    noteMessage: () => {},
  };
}
