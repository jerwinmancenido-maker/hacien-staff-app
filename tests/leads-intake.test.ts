// Leads intake PR 2 — registration pins: the leads scopes exist alongside the
// store scopes, coarse grants behave the same way, and the audit log knows
// the Lead entity (writeAudit's entityType is typed from AUDIT_ENTITIES).
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_ENTITIES, AUDIT_ENTITY_LABELS } from "@/lib/audit-log";
import { API_SCOPE_VALUES, hasScope, sanitizeScopes } from "@/lib/api/scopes";
import { LEAD_IDEMPOTENCY_EXCLUDE_PATHS } from "@/lib/leads/intake";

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


// Round-1 review follow-up pins (PR #518 detail + inbox surfacing): the
// detail page must not double-render attachmentType (it has its own
// attachment row) and must show the stored user agent; the bulk action
// must surface the service's counts instead of discarding them.

describe("lead pages — round-1 review follow-up pins", () => {
  const detailSrc = readFileSync(
    join(process.cwd(), "src/app/(app)/leads/[id]/page.tsx"),
    "utf8",
  );

  it("excludes attachmentType from the payload extras (no double render)", () => {
    const block =
      detailSrc.match(/SHOWN_PAYLOAD_KEYS = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? "";
    expect(block).toContain('"attachmentType"');
  });

  it("shows the stored user agent in the Sent-from row", () => {
    expect(detailSrc).toContain("lead.userAgent");
  });

  it("the bulk action surfaces changed/skipped counts and the list page renders them", () => {
    const actionsSrc = readFileSync(
      join(process.cwd(), "src/app/(app)/leads/actions.ts"),
      "utf8",
    );
    expect(actionsSrc).toContain("bulkChanged");
    expect(actionsSrc).toContain("bulkSkipped");
    const listSrc = readFileSync(
      join(process.cwd(), "src/app/(app)/leads/page.tsx"),
      "utf8",
    );
    expect(listSrc).toContain("bulkChanged");
  });

  it("the bulk cap is 100 ids (four list pages of 25)", () => {
    const statusSrc = readFileSync(
      join(process.cwd(), "src/lib/leads/status.ts"),
      "utf8",
    );
    expect(statusSrc).toContain("LEAD_BULK_MAX_IDS = 100");
  });
});

describe("lead idempotency exclude paths — unit pin (PR-G)", () => {
  it("pins exactly the four volatile paths, in order", () => {
    // The DB suite exercises this constant end-to-end, but those tests are
    // skipped without a test database; this pin makes a future edit to the
    // list fail loudly in the fast unit suite instead.
    expect([...LEAD_IDEMPOTENCY_EXCLUDE_PATHS]).toEqual([
      "turnstileToken",
      "antiSpamVerification.verifiedAt",
      "submitterContext.ip",
      "payload.submittedAt",
    ]);
  });

  it("is wired into exactly one route: the gateway submissions route", () => {
    const root = join(process.cwd(), "src/app");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".ts") && readFileSync(p, "utf8").includes("LEAD_IDEMPOTENCY_EXCLUDE_PATHS")) {
          hits.push(p.slice(root.length + 1));
        }
      }
    };
    walk(root);
    expect(hits).toEqual(["api/v1/gateway/submissions/route.ts"]);
    const routeSrc = readFileSync(join(root, "api/v1/gateway/submissions/route.ts"), "utf8");
    expect(routeSrc).toContain("idempotencyExcludePaths: LEAD_IDEMPOTENCY_EXCLUDE_PATHS");
  });
});
