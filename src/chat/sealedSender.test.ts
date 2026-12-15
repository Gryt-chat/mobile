import { asIdentityScope, base64Url, deriveDmKeyPair, sealMessage } from "@gryt/crypto";
import { describe, expect, it } from "vitest";

import { sealedBySender } from "./sealedSender";

const scope = asIdentityScope("chat.example.invalid");
const keys = (n: number) => deriveDmKeyPair(Uint8Array.from({ length: 32 }, (_, i) => (i * n + n) % 251), scope);
const [alice, bob, mallory] = [keys(7), keys(11), keys(17)];
const seal = async (sender: typeof alice) =>
  JSON.stringify(
    await sealMessage({
      plaintext: "hi",
      conversationId: "dm_g",
      senderKeys: sender,
      recipients: [{ memberId: "x", publicKey: sender.publicKey }, { memberId: "bob", publicKey: bob.publicKey }],
    }),
  );
const me = { memberId: "bob", publicKey: bob.publicKey };
const pins = (id: string) => (id === "alice" ? base64Url(alice.publicKey) : undefined);

describe("who sealed it (GRYT-2733)", () => {
  it("is the sender only on their pinned key, or ours for our own", async () => {
    expect(sealedBySender(await seal(alice), "alice", me, pins)).toBe(true);
    expect(sealedBySender(await seal(mallory), "alice", me, pins)).toBe(false);
    expect(sealedBySender(await seal(mallory), "carol", me, pins)).toBe(false);
    expect(sealedBySender(await seal(bob), "bob", me, pins)).toBe(true);
    expect(sealedBySender(await seal(alice), null, me, pins)).toBe(false);
    expect(sealedBySender("not json", "alice", me, pins)).toBe(false);
  });
});
