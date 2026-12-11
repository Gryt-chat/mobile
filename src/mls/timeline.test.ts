import { describe, expect, it } from "vitest";

import type { ArchivedMessage } from "../archive/messageArchive";
import type { LocalMessage } from "../connection/outbox";
import { applyMlsContent } from "./applyContent";
import { readMlsReports } from "./capability";
import { archivedRow, mergeTimeline, mlsNotice, mlsReportCopy, newMessage, sendFailure, withOpenedFiles } from "./timeline";

const row = (id: string, minute: number, extra: Partial<LocalMessage> = {}): LocalMessage => ({
  conversation_id: "dm_1",
  message_id: id,
  sender_server_id: "kari",
  text: id,
  created_at: new Date(Date.UTC(2026, 8, 28, 10, minute)).toISOString(),
  ...extra,
});

describe("mergeTimeline", () => {
  it("drops the placeholder lines and interleaves both sides by time", () => {
    const server = [row("old", 1), row("ph", 3, { sender_server_id: "system", mls_placeholder: { seq: 1, sender_server_id: "kari" } })];
    const archived = [row("mls-a", 3, { mls: true }), row("mls-b", 5, { mls: true })];
    const merged = mergeTimeline({ server, serverHasMore: false, archived, archiveHasMore: false });
    expect(merged.map((m) => m.message_id)).toEqual(["old", "mls-a", "mls-b"]);
  });

  it("holds back what is older than the other side has loaded", () => {
    const server = [row("s4", 4), row("s6", 6)];
    const archived = [row("a1", 1, { mls: true }), row("a5", 5, { mls: true })];
    const merged = mergeTimeline({ server, serverHasMore: true, archived, archiveHasMore: false });
    // s4 is the oldest server row loaded and more is up there, so a1 waits.
    expect(merged.map((m) => m.message_id)).toEqual(["s4", "a5", "s6"]);
  });

  it("lets a shared copy take the place of a sealed row with the same id (GRYT-2139)", () => {
    const server = [row("sealed", 1, { sealed: "{}", text: null }), row("plain", 2)];
    const archived = [row("sealed", 1, { mls: true, text: "readable" })];
    const merged = mergeTimeline({ server, serverHasMore: false, archived, archiveHasMore: false });
    expect(merged.map((m) => m.text)).toEqual(["readable", "plain"]);
  });

  it("keeps a failed draft at the bottom whatever its time", () => {
    const server = [row("s1", 1)];
    const archived = [row("a2", 2, { mls: true }), row("pending:x", 0, { failed: true, nonce: "x", mls: true })];
    const merged = mergeTimeline({ server, serverHasMore: false, archived, archiveHasMore: true });
    expect(merged.map((m) => m.message_id)).toEqual(["pending:x", "a2"]);
  });
});

describe("archivedRow", () => {
  it("draws an archived message as a row, with its reply and edit", () => {
    const m: ArchivedMessage = {
      scope: "s",
      conversationId: "dm_1",
      messageId: "m1",
      sentAt: 1000,
      senderId: "mia",
      text: "hei",
      attachments: {},
      editedAt: 2000,
      replyTo: "m0",
    };
    expect(archivedRow(m, () => "Mia")).toMatchObject({
      message_id: "m1",
      sender_nickname: "Mia",
      created_at: new Date(1000).toISOString(),
      edited_at: new Date(2000).toISOString(),
      reply_to_message_id: "m0",
      mls: true,
    });
  });
});

describe("mlsNotice", () => {
  const none = { undecryptable: 0, lost: null };
  it("says nothing on a healthy MLS conversation", () => {
    expect(mlsNotice({ kind: "mls" }, none, false, "Mia")).toBeNull();
    expect(mlsNotice({ kind: "sealed-v1", reason: "peer_without_mls" }, none, false, "Mia")).toBeNull();
  });

  it("says why a send is refused, and counts what couldn't be read", () => {
    expect(mlsNotice({ kind: "refused", reason: "peer_left_mls" }, none, false, "Mia")).toContain("Mia");
    expect(mlsNotice({ kind: "mls" }, { undecryptable: 1, lost: null }, false, "Mia")).toBe(
      "1 message couldn't be decrypted on this phone.",
    );
    expect(mlsNotice({ kind: "mls" }, { undecryptable: 3, lost: null }, false, "Mia")).toContain("3 messages");
    expect(mlsNotice({ kind: "mls" }, none, true, "Mia")).toBe("Older messages were cleared from this phone.");
  });
});

const key = (id: string) => ({ id, key: "k".repeat(43), iv: "i".repeat(16), mime: "image/png" });

describe("files in an MLS message (GRYT-1523)", () => {
  it("puts every uploaded file's key in the message", () => {
    expect(newMessage("m", "", "r", { ids: ["f1", "f2"], keys: { f1: key("a"), f2: key("b") } })).toEqual({
      type: "message",
      id: "m",
      text: "",
      replyTo: "r",
      attachments: { f1: key("a"), f2: key("b") },
    });
    expect(newMessage("m", "hei", null, null)).toEqual({ type: "message", id: "m", text: "hei" });
  });

  it("won't send a file that has no key", () => {
    expect(newMessage("m", "hei", null, { ids: ["f1", "f2"], keys: { f1: key("a") } })).toBeNull();
  });

  it("shows files as they open, and a failed one as its id", () => {
    const r = row("m", 1, { attachments: ["f1", "f2", "f3"], mls: true });
    const opened = new Map<string, { file_id: string; local_uri?: string } | "failed">([
      ["f1", { file_id: "f1", local_uri: "file:///f1" }],
      ["f3", "failed"],
    ]);
    expect(withOpenedFiles(r, opened).enriched_attachments).toEqual([{ file_id: "f1", local_uri: "file:///f1" }, { file_id: "f3" }]);
    expect(withOpenedFiles(r, new Map()).enriched_attachments).toBeUndefined();
  });

  it("lists an archived message's files by upload id", () => {
    const m: ArchivedMessage = { scope: "s", conversationId: "c", messageId: "m", sentAt: 1, senderId: "mia", text: "", attachments: { f1: key("a") } };
    expect(archivedRow(m, () => undefined).attachments).toEqual(["f1"]);
    expect(archivedRow({ ...m, attachments: {} }, () => undefined).attachments).toBeNull();
  });
});

describe("sendFailure", () => {
  it("names the two failures somebody can do something about", () => {
    expect(sendFailure({ code: "peer_unverified" })).toContain("keys");
    expect(sendFailure({ code: "waiting_for_welcome" })).toContain("added");
    expect(sendFailure({ code: "other_identity" })).toContain("linked");
    expect(sendFailure(new Error("socket"))).toBe("Not sent.");
  });
});

describe("applyMlsContent", () => {
  function memory() {
    const rows = new Map<string, ArchivedMessage>();
    return {
      rows,
      get: async (_s: string, _c: string, id: string) => rows.get(id) ?? null,
      put: async (ms: ArchivedMessage[]) => void ms.forEach((m) => rows.set(m.messageId, m)),
      remove: async (_s: string, _c: string, id: string) => void rows.delete(id),
    };
  }
  const base = { scope: "s", conversationId: "dm_1", self: "me", at: 1000 };

  it("files an import under whoever sent it, tagged, never overwriting, and drops future dates (GRYT-1965)", async () => {
    const db = memory();
    const t = Date.UTC(2023, 3, 12);
    await applyMlsContent(db, { ...base, senderId: "kari", content: { type: "message", id: "discord-1", text: "already here" } });
    await applyMlsContent(db, {
      ...base,
      at: t + 60_000,
      senderId: "kari",
      content: {
        type: "import",
        id: "i1",
        source: "discord",
        entries: [
          { id: "discord-1", sentAt: t, text: "overwrite?" },
          { id: "discord-2", sentAt: t + 1, text: "nordlys" },
          { id: "discord-3", sentAt: t + 120_000, text: "from the future" },
        ],
      },
    });
    expect(db.rows.get("discord-2")).toMatchObject({ senderId: "kari", importedFrom: "discord", sentAt: t + 1 });
    expect(db.rows.get("discord-1")?.text).toBe("already here");
    expect(db.rows.has("discord-3")).toBe(false);
    expect(archivedRow(db.rows.get("discord-2")!, () => undefined).imported_from).toBe("discord");
  });

  it("fills gaps from the other person's copy, marked as theirs, and never overwrites (GRYT-1875)", async () => {
    const db = memory();
    await applyMlsContent(db, { ...base, senderId: "kari", content: { type: "message", id: "mine", text: "min versjon" } });
    await applyMlsContent(db, {
      ...base,
      senderId: "sable",
      content: {
        type: "history",
        id: "h1",
        entries: [
          { id: "old", senderId: "kari", sentAt: 10, text: "gammel" },
          { id: "mine", senderId: "kari", sentAt: 20, text: "endret av dem" },
        ],
      },
    });
    expect(db.rows.get("old")).toMatchObject({ senderId: "kari", sharedBy: "sable", text: "gammel" });
    expect(db.rows.get("mine")?.text).toBe("min versjon");
    expect(archivedRow(db.rows.get("old")!, (id) => ({ sable: "Sable" })[id]).shared_by).toBe("Sable");
  });

  it("never edits or deletes a shared copy, and lets the real message take its id (GRYT-2684)", async () => {
    const db = memory();
    const history = (entries: { id: string; senderId: string; sentAt: number; text: string }[]) =>
      applyMlsContent(db, { ...base, senderId: "sable", content: { type: "history", id: "h1", entries } });
    await history([
      { id: "claimed", senderId: "sable", sentAt: 10, text: "hers?" },
      { id: "squat", senderId: "sable", sentAt: 5, text: "not hers" },
    ]);
    await applyMlsContent(db, { ...base, senderId: "sable", content: { type: "edit", id: "claimed", text: "edited" } });
    await applyMlsContent(db, { ...base, senderId: "sable", content: { type: "delete", id: "claimed" } });
    expect(db.rows.get("claimed")).toMatchObject({ text: "hers?", sharedBy: "sable" });
    await applyMlsContent(db, { ...base, at: 3000, senderId: "kari", content: { type: "message", id: "squat", text: "the real one" } });
    expect(db.rows.get("squat")).toEqual(expect.objectContaining({ senderId: "kari", text: "the real one", sentAt: 3000 }));
    expect(db.rows.get("squat")?.sharedBy).toBeUndefined();
  });

  it("stores, edits and deletes a message from its sender", async () => {
    const db = memory();
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "message", id: "m", text: "hei", replyTo: "q" } });
    await applyMlsContent(db, { ...base, at: 2000, senderId: "mia", content: { type: "edit", id: "m", text: "hallo" } });
    expect(db.rows.get("m")).toMatchObject({ text: "hallo", editedAt: 2000, sentAt: 1000, replyTo: "q" });
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "delete", id: "m" } });
    expect(db.rows.has("m")).toBe(false);
  });

  it("won't let somebody else overwrite, edit or delete your message", async () => {
    const db = memory();
    await applyMlsContent(db, { ...base, senderId: "me", content: { type: "message", id: "m", text: "mine" } });
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "message", id: "m", text: "theirs" } });
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "edit", id: "m", text: "edited" } });
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "delete", id: "m" } });
    expect(db.rows.get("m")).toMatchObject({ text: "mine", senderId: "me" });
  });

  it("keeps the files' keys with the message", async () => {
    const db = memory();
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "message", id: "m", text: "", attachments: { f1: key("a") } } });
    expect(db.rows.get("m")?.attachments).toEqual({ f1: key("a") });
  });

  it("ignores an edit for a message this phone never had", async () => {
    const db = memory();
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "edit", id: "gone", text: "x" } });
    expect(db.rows.size).toBe(0);
  });

  it("lets anyone in the DM react, lands a repeat once, and clears the last one taken off", async () => {
    const db = memory();
    const react = (senderId: string, emoji: string, action: "add" | "remove") =>
      applyMlsContent(db, { ...base, senderId, content: { type: "reaction", id: "m", emoji, action } });
    await applyMlsContent(db, { ...base, senderId: "me", content: { type: "message", id: "m", text: "mine" } });
    await react("mia", "👍", "add");
    await react("mia", "👍", "add");
    await react("me", "👍", "add");
    await react("me", ":owl:", "add");
    expect(db.rows.get("m")?.reactions).toEqual([
      { src: "👍", amount: 2, users: ["mia", "me"] },
      { src: ":owl:", amount: 1, users: ["me"] },
    ]);
    expect(db.rows.get("m")?.text).toBe("mine");
    await react("mia", "👍", "remove");
    await react("me", "👍", "remove");
    await react("me", ":owl:", "remove");
    expect(db.rows.get("m")).not.toHaveProperty("reactions");
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "reaction", id: "never-had", emoji: "👍", action: "add" } });
    expect(db.rows.has("never-had")).toBe(false);
  });

  it("keeps reactions through an edit and a repeat of the message, and draws them", async () => {
    const db = memory();
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "message", id: "m", text: "hei" } });
    await applyMlsContent(db, { ...base, senderId: "me", content: { type: "reaction", id: "m", emoji: "👍", action: "add" } });
    await applyMlsContent(db, { ...base, at: 2000, senderId: "mia", content: { type: "edit", id: "m", text: "hallo" } });
    await applyMlsContent(db, { ...base, senderId: "mia", content: { type: "message", id: "m", text: "hallo" } });
    const stored = db.rows.get("m")!;
    expect(stored.reactions).toEqual([{ src: "👍", amount: 1, users: ["me"] }]);
    expect(archivedRow(stored, () => undefined).reactions).toEqual([{ src: "👍", amount: 1, users: ["me"] }]);
    expect(archivedRow({ ...stored, reactions: undefined }, () => undefined).reactions).toBeNull();
  });
});

describe("reporting an MLS message (GRYT-1557)", () => {
  it("sends this phone's copy, and only to a server that takes it", () => {
    expect(mlsReportCopy({ sender_server_id: "mia", text: "hei" })).toEqual({ senderServerUserId: "mia", text: "hei" });
    expect(mlsReportCopy({ sender_server_id: "mia", text: null })).toEqual({ senderServerUserId: "mia", text: "" });
    expect(readMlsReports({ version: 1, ciphersuites: [1], reports: true })).toBe(true);
    expect(readMlsReports({ version: 1, ciphersuites: [1] })).toBe(false);
    expect(readMlsReports({ reports: "yes" })).toBe(false);
    expect(readMlsReports(undefined)).toBe(false);
  });
});

describe("a phone with its own key (GRYT-1868)", () => {
  it("says so above the composer, and how to fix it", () => {
    const line = mlsNotice({ kind: "mls" }, { undecryptable: 0, lost: "other_identity" }, false, "Mia");
    expect(line).toContain("different encryption key");
    expect(line).toContain("Link it");
  });

  it("says when the device limit keeps the phone out, and where to fix it", () => {
    const line = mlsNotice({ kind: "mls" }, { undecryptable: 0, lost: "too_many_devices" }, false, "Mia");
    expect(line).toContain("most devices allowed");
  });
});
