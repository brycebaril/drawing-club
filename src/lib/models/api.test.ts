import { describe, expect, it } from "vitest";
import { isUuid, parseDays, parseModelInput, parseModifiedSince, parseSessionInput, parseSessionWindow } from "./api";

describe("isUuid", () => {
  it("accepts a UUID and rejects anything else", () => {
    expect(isUuid("3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b")).toBe(true);
    expect(isUuid("abc")).toBe(false);
    expect(isUuid("")).toBe(false);
    expect(isUuid("3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0bx")).toBe(false);
  });
});

describe("parseDays", () => {
  it("defaults to 60 when absent or empty", () => {
    expect(parseDays(null)).toEqual({ ok: true, days: 60 });
    expect(parseDays("")).toEqual({ ok: true, days: 60 });
  });

  it("accepts whole numbers from 1 to 120", () => {
    expect(parseDays("1")).toEqual({ ok: true, days: 1 });
    expect(parseDays("120")).toEqual({ ok: true, days: 120 });
  });

  it.each(["0", "121", "-5", "abc", "1.5"])("rejects %s", (raw) => {
    expect(parseDays(raw).ok).toBe(false);
  });
});

describe("parseSessionWindow", () => {
  function params(query: Record<string, string>): URLSearchParams {
    return new URLSearchParams(query);
  }

  it("falls back to the days-based forward window when from/to are absent", () => {
    const result = parseSessionWindow(params({}));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 60-day default, give or take the clock ticking between these two `new Date()` calls.
    const spanDays = (result.window.toExclusive.getTime() - result.window.from.getTime()) / 86_400_000;
    expect(spanDays).toBeCloseTo(60, 1);
  });

  it("accepts an explicit from/to range, inclusive of the whole `to` calendar day", () => {
    const result = parseSessionWindow(params({ from: "2026-01-01", to: "2026-01-01" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const spanDays = (result.window.toExclusive.getTime() - result.window.from.getTime()) / 86_400_000;
    expect(spanDays).toBe(1);
  });

  it.each([
    ["only from given", { from: "2026-01-01" }],
    ["only to given", { to: "2026-01-01" }],
    ["malformed from", { from: "Jan 1 2026", to: "2026-01-02" }],
    ["to before from", { from: "2026-01-05", to: "2026-01-01" }],
  ])("rejects %s", (_label, query) => {
    expect(parseSessionWindow(params(query)).ok).toBe(false);
  });
});

describe("parseModifiedSince", () => {
  it("defaults to null when absent or empty", () => {
    expect(parseModifiedSince(null)).toEqual({ ok: true, value: null });
    expect(parseModifiedSince("")).toEqual({ ok: true, value: null });
  });

  it("parses a valid ISO 8601 timestamp", () => {
    const result = parseModifiedSince("2026-11-12T03:00:00.000Z");
    expect(result).toEqual({ ok: true, value: new Date("2026-11-12T03:00:00.000Z") });
  });

  it("rejects an unparseable timestamp", () => {
    expect(parseModifiedSince("not-a-date").ok).toBe(false);
  });
});

describe("parseModelInput (create)", () => {
  it("trims strings and turns empty optional fields into null", () => {
    expect(parseModelInput({ name: "  Ana  ", email: "", phone: " 555 " }, "create")).toEqual({
      ok: true,
      input: { name: "Ana", email: null, phone: "555" },
    });
  });

  it("takes publicName like any other optional text field", () => {
    expect(parseModelInput({ name: "Jane Doe", publicName: " Savannah " }, "create")).toEqual({
      ok: true,
      input: { name: "Jane Doe", publicName: "Savannah" },
    });
    expect(parseModelInput({ publicName: "" }, "update")).toEqual({ ok: true, input: { publicName: null } });
    expect(parseModelInput({ name: "X", publicName: 7 }, "create").ok).toBe(false);
  });

  it("accepts an integer legacyId and stores it as a string", () => {
    expect(parseModelInput({ legacyId: 57, name: "X" }, "create")).toEqual({
      ok: true,
      input: { legacyId: "57", name: "X" },
    });
  });

  it.each([
    ["missing name", {}],
    ["blank name", { name: "   " }],
    ["non-string name", { name: 42 }],
    ["256-char name", { name: "x".repeat(256) }],
    ["retired on create", { name: "X", retired: true }],
  ])("rejects %s", (_label, body) => {
    expect(parseModelInput(body, "create").ok).toBe(false);
  });

  it.each([["str"], [null], [[]]])("rejects a non-object body: %j", (body) => {
    expect(parseModelInput(body, "create").ok).toBe(false);
  });
});

describe("parseModelInput (update)", () => {
  it("accepts an empty body as a no-op", () => {
    expect(parseModelInput({}, "update")).toEqual({ ok: true, input: {} });
  });

  it("accepts retired as a boolean and legacyId as null", () => {
    expect(parseModelInput({ retired: true }, "update")).toEqual({ ok: true, input: { retired: true } });
    expect(parseModelInput({ legacyId: null }, "update")).toEqual({ ok: true, input: { legacyId: null } });
  });

  it.each([
    ["non-boolean retired", { retired: "yes" }],
    ["blank name", { name: "" }],
  ])("rejects %s", (_label, body) => {
    expect(parseModelInput(body, "update").ok).toBe(false);
  });
});

describe("parseSessionInput", () => {
  it("takes legacyId as a string, an integer, or null", () => {
    expect(parseSessionInput({ legacyId: " 2811 " })).toEqual({ ok: true, input: { legacyId: "2811" } });
    expect(parseSessionInput({ legacyId: 2811 })).toEqual({ ok: true, input: { legacyId: "2811" } });
    expect(parseSessionInput({ legacyId: null })).toEqual({ ok: true, input: { legacyId: null } });
  });

  it.each([
    ["no legacyId", {}],
    ["any other field", { legacyId: "1", startTime: "2026-12-20T18:00:00Z" }],
    ["a non-text legacyId", { legacyId: true }],
    ["a 256-char legacyId", { legacyId: "x".repeat(256) }],
    ["a non-object body", []],
  ])("rejects %s", (_label, body) => {
    expect(parseSessionInput(body).ok).toBe(false);
  });
});
