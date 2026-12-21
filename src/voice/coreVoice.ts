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
    case "voice_resumed":
      return was.call === "connecting" ? { call: "connected", error: null } : was;
    case "voice_reconnecting":
      return was.call === "idle" ? was : { call: "connecting", error: null };
    case "voice_dropped":
      return { call: "idle", error: event.message };
    case "voice_left":
      return was.call === "failed" ? was : IDLE_CALL;
    case "refused":
    case "error":
      // A refusal while the core asks for the seat again ends the call too; it won't ask a third time.
      return was.call === "asking" || was.call === "connecting" ? { call: "failed", error: event.message } : was;
    case "crashed":
      return was.call === "idle" ? was : { call: "failed", error: "Lost the connection to the server." };
    case "dropped":
      if (event.gave_up) return was.call === "idle" ? was : { call: "failed", error: "Lost the connection to the server." };
      return was.call === "connected" || was.call === "connecting" ? { call: "connecting", error: null } : was;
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
  concealedByUser: ReadonlyMap<string, number>;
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
    concealedByUser: map(event.concealed ?? {}),
    speaking: new Set(event.speaking),
  };
}

export function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
