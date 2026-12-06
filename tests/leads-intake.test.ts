// Leads intake PR 2 — registration pins: the leads scopes exist alongside the
// store scopes, coarse grants behave the same way, and the audit log knows
// the Lead entity (writeAudit's entityType is typed from AUDIT_ENTITIES).
import { describe, expect, it } from "vitest";
import { AUDIT_ENTITIES, AUDIT_ENTITY_LABELS } from "@/lib/audit-log";
import { API_SCOPE_VALUES, hasScope, sanitizeScopes } from "@/lib/api/scopes";

describe("leads scopes", () => {
  it("registers leads:write and leads:read", () => {
    expect(API_SCOPE_VALUES).toContain("leads:write");
    expect(API_SCOPE_VALUES).toContain("leads:read");
  });

  it("sanitize keeps the leads scopes and drops unknown ones", () => {
    expect(sanitizeScopes(["leads:write", "leads:read", "leads:delete"])).toEqual(["leads:write", "leads:read"]);
  });

  it("a leads:write key does not gain leads:read, and vice versa", () => {
    expect(hasScope(["leads:write"], "leads:write")).toBe(true);
    expect(hasScope(["leads:write"], "leads:read")).toBe(false);
    expect(hasScope(["leads:read"], "leads:read")).toBe(true);
    expect(hasScope(["leads:read"], "leads:write")).toBe(false);
  });

  it("coarse write covers leads:write but not leads:read; coarse read covers leads:read only", () => {
    expect(hasScope(["write"], "leads:write")).toBe(true);
    expect(hasScope(["write"], "leads:read")).toBe(false);
    expect(hasScope(["read"], "leads:read")).toBe(true);
    expect(hasScope(["read"], "leads:write")).toBe(false);
  });
});

describe("lead audit entity", () => {
  it("registers Lead in AUDIT_ENTITIES with a label", () => {
    expect(AUDIT_ENTITIES).toContain("Lead");
    expect(AUDIT_ENTITY_LABELS.Lead).toBe("Lead");
  });
});
