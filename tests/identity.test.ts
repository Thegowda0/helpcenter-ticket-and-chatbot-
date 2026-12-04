import { describe, expect, it } from "vitest";
import { normalizeEmail, normalizeWordPressUserId } from "../src/identity/types";

describe("identity normalization", () => {
  it("normalizes numeric WordPress IDs and rejects unsafe subjects", () => {
    expect(normalizeWordPressUserId(42)).toBe("42");
    expect(() => normalizeWordPressUserId(" 007 ")).toThrow();
    expect(() => normalizeWordPressUserId("0")).toThrow();
    expect(() => normalizeWordPressUserId("42abc")).toThrow();
    expect(() => normalizeWordPressUserId("-2")).toThrow();
  });

  it("normalizes email addresses without inventing missing values", () => {
    expect(normalizeEmail("  Support@Example.COM ")).toBe("support@example.com");
    expect(normalizeEmail(null)).toBeNull();
    expect(normalizeEmail("   ")).toBeNull();
    expect(() => normalizeEmail("not-an-email")).toThrow();
  });
});
