import type { RustEvent } from "../../modules/rust-core";

export type CoreCall = "idle" | "asking" | "connecting" | "connected" | "failed";

export interface CoreCallState {
  call: CoreCall;
  error: string | null;
}

export const IDLE_CALL: CoreCallState = { call: "idle", error: null };

export function callAfter(was: CoreCallState, event: RustEvent): CoreCallState {
  switch (event.type) {
    case "voice_granted":
      return was.call === "asking" ? { call: "connecting", error: null } : was;
    case "voice_started":
      return event.ok ? { call: "connected", error: null } : { call: "failed", error: "The voice engine didn't start." };
    case "voice_failed":
      return { call: "failed", error: event.message };
    case "voice_reconnecting":
      return was.call === "idle" ? was : { call: "connecting", error: null };
    case "voice_dropped":
      return { call: "idle", error: event.message };
    case "voice_left":
      return was.call === "failed" ? was : IDLE_CALL;
    case "refused":
    case "error":
      return was.call === "asking" ? { call: "failed", error: event.message } : was;
    case "dropped":
      if (was.call === "idle") return was;
      return event.gave_up ? { call: "failed", error: "Lost the connection to the server." } : { call: "connecting", error: null };
    default:
      return was;
  }
}

export interface CoreHeard {
  users: ReadonlyMap<string, number>;
  mic: number;
  micSpeaking: boolean;
  bufferedByUser: ReadonlyMap<string, number>;
  rttByUser: ReadonlyMap<string, number>;
  speaking: ReadonlySet<string>;
}

export function heardFrom(event: Extract<RustEvent, { type: "voice_report" }>): CoreHeard {
  const map = (r: Record<string, number>) => new Map(Object.entries(r));
  return {
    users: map(event.levels),
    mic: event.mic_db,
    micSpeaking: event.mic_speaking,
    bufferedByUser: map(event.buffered),
    rttByUser: map(event.rtt),
    speaking: new Set(event.speaking),
  };
}

export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
