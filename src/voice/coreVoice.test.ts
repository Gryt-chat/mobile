import { describe, expect, it } from "vitest";

import { callAfter, heardFrom, IDLE_CALL, sameSet, type CoreCallState } from "./coreVoice";

const asking: CoreCallState = { call: "asking", error: null };

describe("a call on the core", () => {
  it("goes from asking to connected once the engine starts", () => {
    const connecting = callAfter(asking, { type: "voice_granted", room_id: "r" });
    expect(connecting).toEqual({ call: "connecting", error: null });
    expect(callAfter(connecting, { type: "voice_started", ok: true })).toEqual({ call: "connected", error: null });
  });

  it("fails with the server's words when the room is refused, but only while asking", () => {
    const refused = { type: "refused", message: "You do not have permission to join this voice channel." } as const;
    expect(callAfter(asking, refused)).toEqual({ call: "failed", error: refused.message });
    const connected: CoreCallState = { call: "connected", error: null };
    expect(callAfter(connected, refused)).toBe(connected);
  });

  it("fails when the engine doesn't start, the SFU goes for good, or the server does", () => {
    expect(callAfter(asking, { type: "voice_started", ok: false }).call).toBe("failed");
    expect(callAfter(asking, { type: "voice_failed", message: "the SFU closed the connection" })).toEqual({ call: "failed", error: "the SFU closed the connection" });
    const dropped = (gave_up: boolean) => ({ type: "dropped", error: "closed", misses: 1, gave_up }) as const;
    expect(callAfter({ call: "connected", error: null }, dropped(true)).call).toBe("failed");
    expect(callAfter(IDLE_CALL, dropped(false))).toBe(IDLE_CALL);
    const crashed = { type: "crashed", error: "boom" } as const;
    expect(callAfter({ call: "connected", error: null }, crashed)).toEqual({ call: "failed", error: "Lost the connection to the server." });
    expect(callAfter(IDLE_CALL, crashed)).toBe(IDLE_CALL);
  });

  it("waits while the core gets the call back, and connects again once the engine starts", () => {
    const connected: CoreCallState = { call: "connected", error: null };
    const dropped = { type: "dropped", error: "closed", misses: 1, gave_up: false } as const;
    expect(callAfter(connected, dropped)).toEqual({ call: "connecting", error: null });
    const again = callAfter(connected, { type: "voice_reconnecting", message: "the SFU closed the connection" });
    expect(again).toEqual({ call: "connecting", error: null });
    expect(callAfter(again, { type: "voice_started", ok: true })).toEqual(connected);
    expect(callAfter(IDLE_CALL, { type: "voice_reconnecting", message: null })).toBe(IDLE_CALL);
    expect(callAfter(callAfter(connected, dropped), { type: "voice_resumed" }), "the SFU link outlived the server's").toEqual(connected);
    const failed: CoreCallState = { call: "failed", error: "no" };
    expect(callAfter(failed, dropped)).toBe(failed);
    expect(callAfter(asking, dropped)).toBe(asking);
  });

  it("fails when the seat is refused while the core asks for it again", () => {
    const refused = { type: "refused", message: "You do not have permission to join this voice channel." } as const;
    expect(callAfter({ call: "connecting", error: null }, refused)).toEqual({ call: "failed", error: refused.message });
  });

  it("ends without an error on leaving, and with the server's reason when it drops you", () => {
    expect(callAfter({ call: "connected", error: null }, { type: "voice_left" })).toEqual(IDLE_CALL);
    const failed: CoreCallState = { call: "failed", error: "the SFU closed the connection" };
    expect(callAfter(failed, { type: "voice_left" })).toBe(failed);
    expect(callAfter({ call: "connected", error: null }, { type: "voice_dropped", reason: "kicked", message: "You were disconnected from voice by an admin." })).toEqual({
      call: "idle",
      error: "You were disconnected from voice by an admin.",
    });
  });

  it("reads levels, buffers and round trips by user from a report", () => {
    const heard = heardFrom({ type: "voice_report", mic_db: -30, mic_speaking: true, levels: { kari: -20 }, buffered: { kari: 22 }, rtt: { kari: 18 }, concealed: { kari: 4 }, speaking: ["kari"] });
    expect(heard.users.get("kari")).toBe(-20);
    expect(heard.concealedByUser.get("kari")).toBe(4);
    expect(heard.bufferedByUser.get("kari")).toBe(22);
    expect(heard.rttByUser.get("kari")).toBe(18);
    expect([heard.mic, heard.micSpeaking]).toEqual([-30, true]);
    expect(sameSet(heard.speaking, new Set(["kari"]))).toBe(true);
    expect(sameSet(heard.speaking, new Set())).toBe(false);
  });
});
