import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { base64UrlDecode } from "./encoding";
import { evaluateServerProof } from "./serverProof";

/**
 * A real proof captured from a real server. The hand-built ones prove the refusals; this
 * proves the acceptance, **the half that broke on a device while the tests stayed green**.
 */
const PROOF = "eyJhbGciOiJFUzI1NiIsImtpZCI6Ik1GUkZHY1U2S1NxZFhsQi1BLW5XbnJ4b1NlTUpaLWI3Znp0U3drUHB4b0kiLCJqd2siOnsia3R5IjoiRUMiLCJ4IjoienF2YTZFYmNBY00wS1BPMjdsX3Z0NjF6Z3AwQzdyRlB0STdoR0Y4RXJ3MCIsInkiOiJFbWJ1S2toVlpaTEU4V01TeWIwSkVHTXZoTHpZSjVHZ0V5b284UmxUVmxJIiwiY3J2IjoiUC0yNTYiLCJ1c2UiOiJzaWciLCJhbGciOiJFUzI1NiIsImtpZCI6Ik1GUkZHY1U2S1NxZFhsQi1BLW5XbnJ4b1NlTUpaLWI3Znp0U3drUHB4b0kifX0.eyJub25jZSI6ImZpeGVkLXRlc3Qtbm9uY2UiLCJpc3MiOiJNRlJGR2NVNktTcWRYbEItQS1uV25yeG9TZU1KWi1iN2Z6dFN3a1BweG9JIiwiaWF0IjoxNzg3MzAwNDcxLCJleHAiOjE3ODczMDA1MzF9.L8C9jUEqr3ouMM4U4cgUFn6CLuDknqvZdlMF98xCuegb6vbI0aN35Qt9ghT7_5dHNctECiyJWO2zcbRCaY-7uQ";
const NONCE = "fixed-test-nonce";

/**
 * The proof carries a 60-second `exp`, so the clock is pinned to when it was issued.
 * Otherwise the fixture works for one minute after capture and rots by design.
 */
beforeAll(() => {
  const payload = JSON.parse(
    new TextDecoder().decode(base64UrlDecode(PROOF.split(".")[1])),
  ) as { iat: number };
  vi.useFakeTimers();
  vi.setSystemTime(payload.iat * 1000);
});

afterAll(() => {
  vi.useRealTimers();
});

describe("a real server proof", () => {
  it("is pinned on first sight", () => {
    const decision = evaluateServerProof({ proof: PROOF, sentNonce: NONCE, pinned: null });
    expect(decision.action).toBe("pin");
  });
});
