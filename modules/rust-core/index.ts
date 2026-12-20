import type { HistoryRecord } from "@gryt/crypto";
import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core";

interface RustCoreModule {
  isAvailable(): boolean;
  open(id: string, seedHex: string | null): boolean;
  send(id: string, json: string): boolean;
  close(id: string): void;
  addListener(event: "onEvent", listener: (payload: { id: string; json: string }) => void): EventSubscription;
}

export interface RustChannel {
  id: string;
  name: string;
  kind: string;
}

export interface RustMessage {
  conversation_id: string;
  message_id: string;
  sender_id?: string | null;
  nickname?: string | null;
  text: string;
  thread_id?: string | null;
  created_at?: string | number | null;
}

export interface RustDmContent {
  type: "message" | "edit" | "delete" | "reaction" | "history" | "import" | "import_bundle";
  id: string;
  v?: number;
  text?: string;
  replyTo?: string;
  attachments?: Record<string, object>;
  emoji?: string;
  action?: "add" | "remove";
  entries?: object[];
  source?: "discord";
}

export interface RustOwnDevice {
  device_id: string;
  name: string | null;
  added_at: string | null;
  last_seen_at: string | null;
  this_device: boolean;
}

type RustDmIncoming = { conversation_id: string; seq: number; sender_id: string; device_id: string; at: number; id: string; content: RustDmContent; live?: boolean };

export type RustEvent =
  | { type: "ready"; server: string; me: string | null }
  | { type: "mls_ready"; device_id: string }
  | { type: "mls_removed" }
  | { type: "mls_other_identity"; registered: boolean }
  | { type: "mls_error"; message: string }
  | ({ type: "dm_message" | "dm_change" } & RustDmIncoming)
  | { type: "dm_mode"; conversation_id: string; peer: string; mode: "mls" | "sealed_v1" | "refused"; reason: string | null }
  | { type: "dm_sent"; conversation_id: string; id: string; at: number; content: RustDmContent }
  | { type: "dm_waiting"; conversation_id: string; id: string }
  | { type: "dm_failed"; conversation_id: string; id: string; error: string }
  | { type: "dm_undecryptable"; conversation_id: string; seq: number; reason: string }
  | { type: "dm_lost"; conversation_id: string; reason: string }
  | { type: "dm_joined"; conversation_id: string }
  | { type: "dm_devices"; devices: RustOwnDevice[] | null; error?: string; message?: string }
  | { type: "dm_device_removed"; device_id: string; error: string | null; message?: string | null }
  | { type: "dm_devices_changed" }
  | { type: "dm_diagnose"; conversation_id: string; details: object | null }
  | { type: "dm_preview_signed"; device_id: string | null; key: string; sig: string | null; error?: string }
  | { type: "channels"; channels: RustChannel[] }
  | ({ type: "message" } & RustMessage)
  | { type: "history"; conversation_id: string | null; has_more: boolean | null; messages: RustMessage[] }
  | { type: "refused" | "identity_refused" | "error"; message: string }
  | { type: "dropped"; error: string; misses: number; gave_up: boolean }
  | { type: "crashed"; error: string }
  | { type: "connecting" | "members" | "dms" | "pong" }
  | RustVoiceEvent
  | RustPairingEvent;

type RustPairingEmoji = { emoji: string; name: string }[];
type RustPairingDevice = { name: string; app: string; platform: string };

export type RustPairingEvent =
  | {
      type: "link";
      phase: "opening" | "showing" | "comparing" | "signing_in" | "joining" | "linked" | "done" | "ended";
      qr?: string;
      code?: string;
      expires_at?: string;
      renewed?: "expired" | "timed_out" | null;
      emoji?: RustPairingEmoji;
      deadline?: number;
      username?: string;
      from?: string;
      servers?: { host: string; name: string; scope: string; nickname: string | null; scheme: string | null }[];
      reason?: string;
    }
  | {
      type: "link_commit";
      envelope: string;
      tokens: { id_token: string; access_token: string; refresh_token: string | null; expires_in: number | null } | null;
    }
  | {
      type: "approve";
      phase: "claiming" | "waiting" | "confirming" | "signing_in" | "browser" | "waiting_ready" | "adding" | "sending" | "done" | "ended";
      device?: RustPairingDevice;
      location?: string | null;
      your_location?: string | null;
      emoji?: RustPairingEmoji;
      deadline?: number;
      url?: string;
      host?: string;
      device_id?: string;
      done?: number;
      total?: number;
      reason?: string;
    }
  | ({ type: "link_history_progress" | "approve_history" } & RustHistoryProgress)
  | { type: "link_history"; records: HistoryRecord[] };

export interface RustHistoryProgress {
  messages: number;
  total: number | null;
  complete: boolean;
  oldest: number | null;
  truncated: boolean;
  missing: number;
  refused: number;
}

export type RustVoiceEvent =
  | { type: "voice_granted"; room_id: string }
  | { type: "voice_started"; ok: boolean }
  | { type: "voice_failed"; message: string }
  | { type: "voice_reconnecting"; message: string | null }
  | { type: "voice_resumed" }
  | { type: "voice_dropped"; reason: string; message: string | null }
  | { type: "voice_left" }
  | {
      type: "voice_report";
      mic_db: number;
      mic_speaking: boolean;
      levels: Record<string, number>;
      buffered: Record<string, number>;
      rtt: Record<string, number>;
      concealed?: Record<string, number>;
      speaking: string[];
    };

export type RustCommand =
  | { type: "connect"; host: string; secure: boolean; nickname: string; secret?: string; scope?: string }
  | { type: "dm_send"; conversation_id: string; content: RustDmContent }
  | { type: "dm_mode"; conversation_id: string; peer: string }
  | { type: "dm_devices" }
  | { type: "dm_device_remove"; device_id: string }
  | { type: "dm_diagnose"; conversation_id: string }
  | { type: "dm_preview_sign"; key: string }
  | { type: "join"; conversation_id: string }
  | { type: "send"; conversation_id: string; text: string }
  | { type: "voice_join"; channel_id: string }
  | { type: "voice_leave" }
  | { type: "voice_mute"; muted: boolean; deafened: boolean; talking: boolean }
  | { type: "voice_gains"; gains: Record<string, number> }
  | { type: "link_start"; relay: string; qr_relay: boolean; name: string; app: string; platform: string }
  | { type: "link_committed"; ok: boolean; message?: string }
  | { type: "link_history_kept"; ok: boolean; message?: string }
  | { type: "link_ready"; devices: { host: string; device_id: string }[] }
  | { type: "link_stop" | "approve_stop"; reason: "cancelled" | "mismatch" }
  | { type: "link_match" }
  | ({ type: "approve_start"; relay: string } & ({ qr: string } | { code: string }))
  | { type: "approve"; envelope: string; access_token?: string };

export interface RustSession {
  send(command: RustCommand): boolean;
  close(): void;
}

const native = requireOptionalNativeModule<RustCoreModule>("RustCore");

export const rustCoreAvailable = native?.isAvailable() ?? false;

export function openRustSession(onEvent: (event: RustEvent) => void, seedHex: string | null = null): RustSession | null {
  if (!native || !rustCoreAvailable) return null;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const subscription = native.addListener("onEvent", (payload) => {
    if (payload.id === id) onEvent(JSON.parse(payload.json) as RustEvent);
  });
  let opened = false;
  try {
    opened = native.open(id, seedHex);
  } catch (error) {
    console.warn("[rust-core] open failed", error);
  }
  if (!opened) {
    subscription.remove();
    return null;
  }
  return {
    send: (command) => native.send(id, JSON.stringify(command)),
    close: () => {
      subscription.remove();
      native.close(id);
    },
  };
}
