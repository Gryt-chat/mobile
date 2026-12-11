import { readFileSync } from "node:fs";

import { OwnMemberIdChanged } from "@gryt/core";
import { describe, expect, it, vi } from "vitest";

const alerts = vi.hoisted(() => [] as string[]);
vi.mock("react-native", () => ({ Alert: { alert: (title: string) => alerts.push(title) } }));
vi.mock("../account/certificate", () => ({ accountKeyProof: () => undefined }));
vi.mock("../identity/dmKeys", () => ({ dmKeyBindingFor: async () => "" }));
vi.mock("../identity/seed", () => ({ getOrCreateSeed: async () => new Uint8Array(32) }));
vi.mock("./pins", () => ({ dmScopeFor: async () => "srv:x" }));

const { sayIfIdRefused } = await import("./publishDmKey");

describe("an id this phone won't sign for (GRYT-2689)", () => {
  it("is said once per server, and other errors are left to the caller", () => {
    expect(sayIfIdRefused("a.example", new OwnMemberIdChanged())).toBe(true);
    expect(sayIfIdRefused("a.example", new OwnMemberIdChanged())).toBe(true);
    expect(alerts).toHaveLength(1);
    expect(sayIfIdRefused("a.example", new Error("storage"))).toBe(false);
  });

  it("stops the person key publish, never the MLS session", () => {
    const source = readFileSync(new URL("../mls/useServerMls.ts", import.meta.url), "utf8");
    expect(source).toMatch(/personKeyBindingFor\(dmScope, serverUserId\)\.catch\(\(e: unknown\) => \{\s*if \(sayIfIdRefused\(host, e\)\) return null;/);
    expect(source).not.toMatch(/publishPersonKey\([^)]*await personKeyBindingFor/);
  });

  it("opens an id move only from this phone's own claim or sign-in", () => {
    const join = readFileSync(new URL("./useConnection.ts", import.meta.url), "utf8");
    expect(join).toMatch(/claimSent = tier === "account" && claimPriorMembership;/);
    expect(join).not.toMatch(/joined\.identityClaim/);
    const account = readFileSync(new URL("../account/useAccount.ts", import.meta.url), "utf8");
    expect(account.match(/await expectAccountMemberIds\(\);/g)).toHaveLength(3);
  });
});
