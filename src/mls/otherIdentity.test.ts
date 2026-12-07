import { describe, expect, it } from "vitest";

import type { RustCommand } from "../../modules/rust-core";

import { createRustMls } from "./rustMls";
import { otherIdentitySource } from "./otherIdentity";

describe("the core's DMs on a phone with its own key", () => {
  it("say so on every DM and send nothing new until linked", async () => {
    const sent: RustCommand[] = [];
    const base = createRustMls({ send: (c) => (sent.push(c), true), storeScope: "s", me: "u-me", messages: new Promise(() => {}) });
    const source = otherIdentitySource(base, false);
    expect(source.problems("dm_1")).toEqual({ undecryptable: 0, lost: "other_identity" });
    await expect(source.send("dm_1", "u-bo", { type: "message", id: "m1", text: "hi" })).rejects.toMatchObject({ code: "other_identity" });
    const mode = source.modeFor("dm_1", "u-bo");
    base.handle({ type: "dm_mode", conversation_id: "dm_1", peer: "u-bo", mode: "refused", reason: "no_own_device" });
    await expect(mode).resolves.toEqual({ kind: "refused", reason: "no_own_device" });
    expect(sent).toEqual([{ type: "dm_mode", conversation_id: "dm_1", peer: "u-bo" }]);
  });
});
