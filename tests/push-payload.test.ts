// Phase 3 P3-E (#64/#65): the Web Push payload privacy rule and the
// app-badge rule — security paths, written before the implementation
// (test_driven_development).
//
// THE RULE: a push payload is built from a section key and counts ONLY.
// It can never carry a customer name, an amount, or a document number,
// because the builder accepts nothing else — privacy by construction,
// not by filtering. These tests pin the builder's exact output for
// every section, so any future field added to a payload fails here.
//
// The badge rule: the installed app's icon badge is the bell's UNREAD
// count — set when positive, cleared at zero (Jerwin's ruling, #65).

import { describe, expect, it } from "vitest";
import { appBadgeAction, buildPushPayload, PUSH_SECTION_KEYS } from "@/lib/push-payload";

describe("P3-E push payload — privacy by construction", () => {
  it("covers exactly the three settled sections", () => {
    expect([...PUSH_SECTION_KEYS].sort()).toEqual(["approvals", "collections", "goods-received"]);
  });

  it("approvals payload: section label + generic waiting line + unread badge", () => {
    expect(buildPushPayload("approvals", 1, 4)).toEqual({
      title: "Waiting for approval",
      body: "1 approval waiting",
      url: "/quotes",
      section: "approvals",
      badge: 4,
    });
    expect(buildPushPayload("approvals", 5, 9)).toEqual({
      title: "Waiting for approval",
      body: "5 approvals waiting",
      url: "/quotes",
      section: "approvals",
      badge: 9,
    });
  });

  it("goods-received payload: generic line only, no record data", () => {
    expect(buildPushPayload("goods-received", 3, 7)).toEqual({
      title: "Goods received",
      body: "New goods received",
      url: "/receiving",
      section: "goods-received",
      badge: 7,
    });
  });

  it("collections payload: generic line only, no amount, no customer", () => {
    expect(buildPushPayload("collections", 1, 2)).toEqual({
      title: "Collection recorded",
      body: "A collection was recorded",
      url: "/billing/collections",
      section: "collections",
      badge: 2,
    });
  });

  it("every payload carries exactly the five allowed fields — nothing else can ride along", () => {
    for (const section of PUSH_SECTION_KEYS) {
      const payload = buildPushPayload(section, 2, 6);
      expect(Object.keys(payload).sort()).toEqual(["badge", "body", "section", "title", "url"]);
      const serialized = JSON.stringify(payload);
      // No money formatting, no document-number shapes, no name slots.
      expect(serialized).not.toContain("₱");
      expect(serialized).not.toMatch(/customer/i);
      expect(serialized).not.toMatch(/amount/i);
      expect(serialized).not.toMatch(/\b(?:QT|SO|PO|BL|COL|PAY)-\d{4}-/);
    }
  });

  it("the badge in the payload is the unread total, never the section count", () => {
    expect(buildPushPayload("approvals", 2, 11).badge).toBe(11);
    expect(buildPushPayload("collections", 1, 0).badge).toBe(0);
  });
});

describe("P3-E app badge rule (#65)", () => {
  it("a positive unread count sets the badge to that count", () => {
    expect(appBadgeAction(1)).toEqual({ kind: "set", count: 1 });
    expect(appBadgeAction(27)).toEqual({ kind: "set", count: 27 });
  });

  it("zero unread clears the badge", () => {
    expect(appBadgeAction(0)).toEqual({ kind: "clear" });
  });

  it("a negative count (defensive) also clears, never sets", () => {
    expect(appBadgeAction(-3)).toEqual({ kind: "clear" });
  });
});
