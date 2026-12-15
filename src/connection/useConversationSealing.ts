import {
  asIdentityScope,
  decideSealing,
  type DmKeyPair,
  getPeerPin,
  openAttachment,
  openForConversation,
  type OpenedMessage,
  sealAttachment,
  type SealDecision,
  type SealedAttachmentKey,
  sealForConversation,
} from "@gryt/crypto";
import { useCallback, useEffect, useMemo, useState } from "react";

import { sealedBySender } from "../chat/sealedSender";
import { dmKeyPairFor } from "../identity/dmKeys";
import { useMembers } from "./MembersProvider";
import { peerPinStore } from "./peerPins";
import { dmScopeFor } from "./pins";
import { sealPending } from "../chat/sealingNotice";

/**
 * Whether the conversation on screen can be encrypted, and doing it. The same three
 * `@gryt/crypto` calls the desktop makes (GRYT-729).
 */

export interface ConversationSealing {
  /**
   * Whether the next message will be sealed, and who is stopping it if not. A
   * composer that does not draw this sends in the clear without saying so.
   */
  decision: SealDecision;
  /**
   * Null means send it as text. `attachments` is what `sealFile` handed back, so the
   * order is: encrypt and upload each file, then seal the message.
   */
  seal: (
    plaintext: string,
    attachments?: Record<string, SealedAttachmentKey>,
  ) => Promise<string | null>;
  /**
   * Encrypt one file, or null when this conversation is not being sealed. **A caller
   * treating null as an error stops pictures in channels** (GRYT-761).
   */
  sealFile: (
    bytes: Uint8Array,
    about?: { name?: string; mime?: string; width?: number; height?: number },
  ) => { ciphertext: Uint8Array; meta: SealedAttachmentKey } | null;
  /** Turn a downloaded attachment back into its bytes. Throws if it will not. */
  openFile: (ciphertext: Uint8Array, meta: SealedAttachmentKey) => Uint8Array;
  /**
   * Null means there is no wrapped key for us. Throws when a key is there and does
   * not open, or isn't the sender's. Undefined until member keys are evaluated.
   */
  open: ((sealed: string, senderId?: string | null) => Promise<OpenedMessage | null>) | undefined;
  /** A DM whose own key or member id is still loading: hold the send. */
  pending: boolean;
}

export function useConversationSealing({
  host,
  conversationId,
  myServerUserId,
  members,
}: {
  host: string | null;
  conversationId: string | null;
  myServerUserId?: string | null;
  /**
   * Everybody in the conversation apart from you, or null for a channel. Passed in:
   * the direct-message list is a subscription and the caller holds the participants.
   */
  members: { server_user_id: string }[] | null;
}): ConversationSealing {
  const { keyStates } = useMembers();
  // Undefined while deriving; null when there's no key to derive.
  const [keys, setKeys] = useState<DmKeyPair | null | undefined>(undefined);

  // A channel never seals, and deriving the pair is ~120 ms of curve maths on Hermes.
  const sealable = members !== null;
  useEffect(() => {
    if (!host || !sealable) {
      setKeys(null);
      return;
    }
    setKeys(undefined);

    // Cancelled on a host change rather than left to land, so switching servers
    // cannot leave one server's keys in place while another's are derived.
    let live = true;
    void dmScopeFor(host)
      .then((scope) => dmKeyPairFor(scope))
      .then((pair) => {
        if (live) setKeys(pair);
      })
      .catch(() => {
        if (live) setKeys(null);
      });

    return () => {
      live = false;
    };
  }, [host, sealable]);

  const decision = useMemo<SealDecision>(() => {
    // A channel, or a conversation this client does not know yet. Neither is
    // sealable and neither is anybody's fault, so `blockedBy` stays empty.
    if (!members) return { kind: "plaintext", blockedBy: [] };
    // Still loading our own key or id: `pending` holds the send meanwhile.
    if (keys === undefined || !myServerUserId) return { kind: "plaintext", blockedBy: [] };

    return decideSealing({
      members: members.map((member) => ({
        memberId: member.server_user_id,
        keyState: keyStates[member.server_user_id],
      })),
      self: keys ? { memberId: myServerUserId, publicKey: keys.publicKey } : null,
    });
  }, [members, keyStates, keys, myServerUserId]);

  const seal = useCallback(
    async (plaintext: string, attachments?: Record<string, SealedAttachmentKey>) => {
      if (!keys || !conversationId) return null;
      return sealForConversation({
        plaintext,
        conversationId,
        senderKeys: keys,
        decision,
        attachments,
      });
    },
    [keys, conversationId, decision],
  );

  const sealFile = useCallback(
    (
      bytes: Uint8Array,
      about?: { name?: string; mime?: string; width?: number; height?: number },
    ) => {
      // The same condition the text obeys, checked here rather than trusted: a file
      // sealed for a message that goes out plain is an upload nobody opens.
      if (!conversationId || decision.kind !== "seal") return null;

      return sealAttachment({ bytes, conversationId, ...about });
    },
    [conversationId, decision],
  );

  const openFile = useCallback(
    (ciphertext: Uint8Array, meta: SealedAttachmentKey) => {
      if (!conversationId) throw new Error("No conversation to open this against.");
      return openAttachment({ ciphertext, conversationId, meta });
    },
    [conversationId],
  );

  const open = useCallback(
    async (sealed: string, senderId?: string | null) => {
      if (!keys || !conversationId || !myServerUserId || !host) return null;
      const opened = await openForConversation({
        sealed,
        conversationId,
        memberId: myServerUserId,
        recipientKeys: keys,
      });
      const scope = asIdentityScope(await dmScopeFor(host));
      const self = { memberId: myServerUserId, publicKey: keys.publicKey };
      if (opened && !sealedBySender(sealed, senderId, self, (id) => getPeerPin(peerPinStore, scope, id)?.dmPublicKey)) {
        throw new Error("Sealed with a key that isn't the sender's.");
      }
      return opened;
    },
    [keys, conversationId, myServerUserId, host],
  );

  // Pins come from evaluating the member list, and a row opened before that would read as forged.
  const evaluated = Object.keys(keyStates).length > 0;
  return {
    decision,
    seal,
    sealFile,
    openFile,
    open: evaluated ? open : undefined,
    pending: sealPending(members, keys, myServerUserId),
  };
}
