import type { SealDecision } from "@gryt/crypto";

/**
 * What to say above the composer when a conversation is not encrypted. Pure, so the
 * wording has a test. The same three phrasings as the desktop (GRYT-729).
 */
export function sealingNotice(
  decision: SealDecision,
  nameFor: (memberId: string) => string | undefined,
): string | null {
  // Drawn only when it is *not* encrypted. A permanent badge saying it is becomes
  // furniture nobody reads, which is the state where it going missing means nothing.
  if (decision.kind !== "plaintext") return null;
  if (decision.blockedBy.length === 0) return null;

  const parts = decision.blockedBy.map((blocked) => {
    if (blocked.reason === "own-key") return "this device has no DM key yet";
    const who = nameFor(blocked.memberId) ?? "somebody in this conversation";

    // "Changed" is deliberately not "somebody swapped their key": a restored seed and a
    // substituted key look identical from here, and only one is anybody's doing.
    if (blocked.reason === "changed") return `${who}'s key changed`;
    if (blocked.reason === "unusable") return `${who}'s key did not check out`;
    if (blocked.reason === "claimed") return `another member here had ${who}'s key first, so messages stay with them`;
    if (blocked.reason === "conflict") return `${who} and another member here have the same key, so neither can be used`;
    // `no-key`, and anything the package adds later. A reason nobody has written a
    // sentence for still has to produce one, or the notice stops being drawn.
    return `${who} has not published a key`;
  });

  return `Not encrypted: ${parts.join(", ")}.`;
}

/** A DM whose own key or member id isn't known yet. Sending then would skip the seal and the ask, so it waits. */
export function sealPending(members: readonly object[] | null, keys: object | null | undefined, myServerUserId: string | null | undefined): boolean {
  return members !== null && (keys === undefined || !myServerUserId);
}

/** Which plaintext send has to be asked about, one key per conversation and blocking state, or null to send. */
export function plaintextAskKey(decision: SealDecision, conversationId: string): string | null {
  if (decision.kind !== "plaintext" || decision.blockedBy.length === 0) return null;
  return `${conversationId} ${decision.blockedBy.map((b) => `${b.memberId}:${b.reason}`).sort().join("|")}`;
}
