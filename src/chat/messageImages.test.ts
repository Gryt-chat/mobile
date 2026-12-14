import { describe, expect, it } from "vitest";

import { emojiSource, imageVerdict } from "./messageImages";

describe("images in messages", () => {
  const here = "community.gryt.chat";

  it("draws this server's emoji", () => {
    expect(imageVerdict("https://community.gryt.chat/api/emojis/img/kek", ":kek:", here, false)).toBe("emoji");
  });

  it("shows another server's emoji as its name unless this server allows them", () => {
    const other = "https://other.gryt.example/api/emojis/img/kek";
    expect(imageVerdict(other, ":kek:", here, false)).toBe("name");
    expect(imageVerdict(other, ":kek:", here, true)).toBe("emoji");
  });

  it("never loads a picture dressed up as an emoji from elsewhere", () => {
    expect(imageVerdict("https://tracker.example/p.png", ":kek:", here, true)).toBe("name");
  });

  it("offers any other picture as a link", () => {
    expect(imageVerdict("https://imgur.example/a.png", "a cat", here, true)).toBe("link");
  });

  it("is a name with no server or a broken address", () => {
    expect(imageVerdict("https://community.gryt.chat/api/emojis/img/kek", ":kek:", null, true)).toBe("name");
    expect(imageVerdict("not a url", ":kek:", here, true)).toBe("name");
  });

  it("loads another server's emoji through this server, and this server's directly", () => {
    const own = "https://community.gryt.chat/api/emojis/img/kek";
    expect(emojiSource(own, here)).toBe(own);
    const other = "https://other.gryt.example/api/emojis/img/kek?v=f1";
    const proxied = new URL(emojiSource(other, here));
    expect(proxied.host).toBe(here);
    expect(proxied.pathname).toBe("/api/emojis/external");
    expect(proxied.searchParams.get("src")).toBe(other);
  });
});
