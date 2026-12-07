import { describe, expect, it } from "vitest";

import { formatSample, readCallSample, readTransportSample } from "./callRecorder";

const report = (stats: Record<string, unknown>[]) => new Map(stats.map((s, i) => [String(i), s]));

describe("readCallSample", () => {
  it("reads only the audio, summing what arrives from everyone", () => {
    const sample = readCallSample(
      report([
        { type: "outbound-rtp", kind: "audio", packetsSent: 500 },
        { type: "outbound-rtp", kind: "video", packetsSent: 9000 },
        { type: "media-source", kind: "audio", audioLevel: 0.2 },
        { type: "inbound-rtp", kind: "audio", packetsReceived: 300, audioLevel: 0.1, concealedSamples: 10 },
        { type: "inbound-rtp", kind: "audio", packetsReceived: 200, audioLevel: 0.4, concealedSamples: 5 },
        { type: "inbound-rtp", kind: "video", packetsReceived: 7000 },
        { type: "candidate-pair", state: "succeeded", nominated: true, currentRoundTripTime: 0.042 },
      ]),
    );
    expect(sample).toEqual({ outPackets: 500, outLevel: 0.2, inPackets: 500, inLevel: 0.4, inConcealed: 15, rttMs: 42 });
  });

  it("says unknown, not zero, when a field is missing", () => {
    expect(readCallSample(report([])).outPackets).toBeNull();
  });
});

describe("formatSample", () => {
  const base = { outPackets: 100, outLevel: 0.1, inPackets: 100, inLevel: 0.05, inConcealed: 0, rttMs: 30 };

  it("shows what moved in the last second, so a stop reads as +0", () => {
    const line = formatSample(5, { ...base, outPackets: 150, inPackets: 100 }, base, null);
    expect(line).toBe("+5s | out +50pk mic 0.10 | in +0pk lvl 0.05 hid +0 | rtt 30ms");
  });

  it("adds what the iOS audio session says", () => {
    const line = formatSample(2, base, null, {
      category: "AVAudioSessionCategoryPlayAndRecord",
      mode: "AVAudioSessionModeVoiceChat",
      outputs: ["Speaker"],
      webRTCActive: false,
    });
    expect(line).toContain("ios PlayAndRecord/VoiceChat Speaker webrtc-off");
  });
});

describe("readTransportSample", () => {
  it("turns the core's dB into getStats' levels and sums the hidden frames", () => {
    const sample = readTransportSample(
      { users: new Map([["kari", -20], ["bo", -60]]), mic: -40 },
      { rttByUser: new Map([["kari", 18.4], ["bo", 41.6]]), concealedByUser: new Map([["kari", 3], ["bo", 2]]) },
    );
    expect(sample).toMatchObject({ outPackets: null, outLevel: 0.01, inPackets: null, inLevel: 0.1, inConcealed: 5, rttMs: 42 });
    expect(readTransportSample(null, null)).toEqual({ outPackets: null, outLevel: null, inPackets: null, inLevel: null, inConcealed: null, rttMs: null });
    expect(readTransportSample({ users: new Map(), mic: -120 }, { rttByUser: new Map(), concealedByUser: new Map() }).inLevel).toBeNull();
  });

  it("counts hidden frames per sender, so someone leaving doesn't count backwards", () => {
    const at = (concealed: [string, number][]) =>
      readTransportSample({ users: new Map(), mic: -40 }, { rttByUser: new Map(), concealedByUser: new Map(concealed) });
    const line = formatSample(2, at([["kari", 12]]), at([["kari", 10], ["bo", 5]]), null);
    expect(line).toContain("hid +2");
  });
});
