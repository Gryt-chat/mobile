import type { SealDecision } from "@gryt/crypto";
import { describe, expect, it } from "vitest";

import { plaintextAskKey, sealPending, sealingNotice } from "./sealingNotice";

/**
 * The one line that says a message is going out in the open. Everything it can get wrong
 * is quiet — drawn when encrypted it is furniture, missing it is a false promise.
 */

const names: Record<string, string> = { u1: "Ada", u2: "Grace" };
const nameFor = (id: string) => names[id];

describe("sealingNotice", () => {
  it("says nothing when the conversation seals", () => {
    const decision: SealDecision = {
      kind: "seal",
      recipients: [{ memberId: "u1", publicKey: new Uint8Array(32) }],
    };

    expect(sealingNotice(decision, nameFor)).toBe(null);
  });

  it("says nothing for a channel", () => {
    // Plaintext with nobody blocking it. A channel has no member list to seal
    // to and nothing has gone wrong, so naming somebody would be a lie.
    expect(sealingNotice({ kind: "plaintext", blockedBy: [] }, nameFor)).toBe(null);
  });

  it("names who is stopping it, and why", () => {
    expect(
      sealingNotice(
        { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "no-key" }] },
        nameFor,
      ),
    ).toBe("Not encrypted: Ada has not published a key.");

    expect(
      sealingNotice(
        { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "changed" }] },
        nameFor,
      ),
    ).toBe("Not encrypted: Ada's key changed.");

    expect(
      sealingNotice(
        { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "unusable" }] },
        nameFor,
      ),
    ).toBe("Not encrypted: Ada's key did not check out.");

    expect(
      sealingNotice(
        { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "conflict" }] },
        nameFor,
      ),
    ).toBe("Not encrypted: Ada and another member here have the same key, so neither can be used.");

    expect(
      sealingNotice(
        { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "claimed" }] },
        nameFor,
      ),
    ).toBe("Not encrypted: another member here had Ada's key first, so messages stay with them.");
  });

  it("says when it's this device with no key, not somebody else (GRYT-2695)", () => {
    expect(
      sealingNotice({ kind: "plaintext", blockedBy: [{ memberId: "", reason: "own-key" }] }, nameFor),
    ).toBe("Not encrypted: this device has no DM key yet.");
  });

  it("does not guess at a cause", () => {
    // The two reasons a key changes look identical from here. "Got a new device" would
    // be the reassuring half of a guess this client cannot make.
    const notice = sealingNotice(
      { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "changed" }] },
      nameFor,
    );

    expect(notice).not.toMatch(/device|phone|reinstall|new seed/i);
  });

  it("lists everybody rather than the first one", () => {
    expect(
      sealingNotice(
        {
          kind: "plaintext",
          blockedBy: [
            { memberId: "u1", reason: "no-key" },
            { memberId: "u2", reason: "changed" },
          ],
        },
        nameFor,
      ),
    ).toBe("Not encrypted: Ada has not published a key, Grace's key changed.");
  });

  it("still says something for a reason nobody has worded", () => {
    // The union can grow. A reason with no sentence written for it must not make the
    // notice disappear.
    const notice = sealingNotice(
      {
        kind: "plaintext",
        blockedBy: [{ memberId: "u1", reason: "something-new" as never }],
      },
      nameFor,
    );

    expect(notice).toBe("Not encrypted: Ada has not published a key.");
  });

  it("still says something when the name is not known yet", () => {
    // The member list arrives on its own schedule. A blank where a name should
    // be reads as a bug and buries the part that matters.
    expect(
      sealingNotice(
        { kind: "plaintext", blockedBy: [{ memberId: "stranger", reason: "no-key" }] },
        nameFor,
      ),
    ).toBe("Not encrypted: somebody in this conversation has not published a key.");
  });
});

describe("holding a DM send while this phone's key or id loads (GRYT-2689)", () => {
  const dm = [{ server_user_id: "u2" }];
  it("holds until both are known, and never for a channel", () => {
    expect(sealPending(dm, undefined, "u1")).toBe(true);
    expect(sealPending(dm, { publicKey: new Uint8Array(32) }, null)).toBe(true);
    expect(sealPending(dm, { publicKey: new Uint8Array(32) }, "u1")).toBe(false);
    // No key at all is not loading: the notice names this device and the send goes on.
    expect(sealPending(dm, null, "u1")).toBe(false);
    expect(sealPending(null, undefined, null)).toBe(false);
  });
});

describe("plaintextAskKey (GRYT-2688)", () => {
  it("asks about a blocked send, again when the blocking changes, and never about a sealed one", () => {
    const own: SealDecision = { kind: "plaintext", blockedBy: [{ memberId: "", reason: "own-key" }] };
    const theirs: SealDecision = { kind: "plaintext", blockedBy: [{ memberId: "u1", reason: "changed" }] };
    expect(plaintextAskKey(own, "dm_1")).not.toBe(null);
    expect(plaintextAskKey(own, "dm_1")).not.toBe(plaintextAskKey(theirs, "dm_1"));
    expect(plaintextAskKey(own, "dm_1")).not.toBe(plaintextAskKey(own, "dm_2"));
    expect(plaintextAskKey({ kind: "plaintext", blockedBy: [] }, "dm_1")).toBe(null);
    expect(plaintextAskKey({ kind: "seal", recipients: [] }, "dm_1")).toBe(null);
  });
});
