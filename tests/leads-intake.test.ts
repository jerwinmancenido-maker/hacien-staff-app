// Leads intake PR 2 — registration pins: the leads scopes exist alongside the
// store scopes, coarse grants behave the same way, and the audit log knows
// the Lead entity (writeAudit's entityType is typed from AUDIT_ENTITIES).
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_ENTITIES, AUDIT_ENTITY_LABELS } from "@/lib/audit-log";
import { API_SCOPE_VALUES, hasScope, sanitizeScopes } from "@/lib/api/scopes";
import { isBarePlaceholderMessage, LEAD_IDEMPOTENCY_EXCLUDE_PATHS, parseLeadIntake } from "@/lib/leads/intake";
import { formatAgreementAcceptedAt } from "@/lib/leads/views";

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

describe("lead pages — LEAD-2026-000023 pins", () => {
  const detailSrc = readFileSync(join(process.cwd(), "src/app/(app)/leads/[id]/page.tsx"), "utf8");
  const listSrc = readFileSync(join(process.cwd(), "src/app/(app)/leads/page.tsx"), "utf8");

  it("renders requirements in its own block and suppresses its extras row only then", () => {
    expect(detailSrc).toContain("payloadRequirementsText(lead.payloadJson)");
    expect(detailSrc).toContain("alsoShown");
  });

  it("renders the agreement stamp through the strict PHT formatter", () => {
    expect(detailSrc).toContain("formatAgreementAcceptedAt(lead.agreementAcceptedAt)");
  });

  it("shows the exact blanked value in the placeholder row", () => {
    expect(detailSrc).toContain("rawChainValue(lead.payloadJson)");
  });

  it("surfaces the placeholder flag on the detail and the list", () => {
    expect(detailSrc).toContain("lead.messagePlaceholder");
    expect(listSrc).toContain("r.messagePlaceholder");
    expect(listSrc).toContain("Hide test leads");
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

// LEAD-2026-000023: the website chat emitted "<UNKNOWN>" as the customer's
// `need`; it rode the notes fallback into Lead.message verbatim. The guard
// is whole-value only — a placeholder never wins the message chain, the
// lead is still accepted, and the flag (not the sentinel) is what staff see.
describe("lead placeholder message guard", () => {
  it("matches bare placeholders, bare or bracketed, and nothing else", () => {
    for (const v of [
      "<UNKNOWN>",
      "unknown",
      "Unknown.",
      "N/A",
      "n/a",
      "<not provided>",
      "Not specified",
      "TBD",
      "<missing>",
      // Trailing punctuation never rescues a sentinel (Website M1).
      "<UNKNOWN>.",
      "<unknown.>",
      "N/A!",
      "unknown?",
    ]) {
      expect(isBarePlaceholderMessage(v), v).toBe(true);
    }
    for (const v of [
      "",
      "The exact model is unknown to us.",
      "Unknown brand — please advise what fits.",
      "None of the listed models; we need the heavy-duty one.",
      "<urgent> please quote today",
      "We need 5 units of item X.",
    ]) {
      expect(isBarePlaceholderMessage(v), v).toBe(false);
    }
  });

  function parse(payload: Record<string, unknown>) {
    const fields: Record<string, string> = {};
    const parsed = parseLeadIntake({ submissionType: "RFQ", payload }, fields);
    expect(fields).toEqual({});
    return parsed;
  }

  const describeShape = (extra: Record<string, unknown>) => ({
    type: "Universal RFQ Gateway Submission",
    intakePath: "Describe requirements",
    name: "Describe Buyer",
    email: "describe@example.com",
    ...extra,
  });

  it("a Describe-requirements payload's notes text becomes the message", () => {
    const parsed = parse(describeShape({ notes: "Please quote 2 units of Widget A, delivered to Quiapo." }));
    expect(parsed?.message).toBe("Please quote 2 units of Widget A, delivered to Quiapo.");
    expect(parsed?.messagePlaceholder).toBe(false);
  });

  it("a placeholder in notes is stored as an empty message with the flag set", () => {
    const parsed = parse(describeShape({ notes: "<UNKNOWN>" }));
    expect(parsed?.message).toBe("");
    expect(parsed?.messagePlaceholder).toBe(true);
    // The payload itself is returned untouched — the sentinel stays as evidence.
    expect((parsed?.payload as { notes?: string }).notes).toBe("<UNKNOWN>");
  });

  it("a placeholder in an earlier chain field falls through to real text", () => {
    const parsed = parse(describeShape({ message: "<UNKNOWN>", notes: "Real ask in notes." }));
    expect(parsed?.message).toBe("Real ask in notes.");
    expect(parsed?.messagePlaceholder).toBe(false);
  });

  it("a real sentence containing the word unknown is stored untouched", () => {
    const parsed = parse(describeShape({ message: "We need 5 units; the exact model is unknown to us." }));
    expect(parsed?.message).toBe("We need 5 units; the exact model is unknown to us.");
    expect(parsed?.messagePlaceholder).toBe(false);
  });

  it("an over-cap real fallback cannot win either — the next storable field does (S3)", () => {
    const parsed = parse(
      describeShape({ message: "<UNKNOWN>", notes: "x".repeat(4001), details: "Short real ask." }),
    );
    expect(parsed?.message).toBe("Short real ask.");
    expect(parsed?.messagePlaceholder).toBe(false);
  });

  it("a placeholder plus only an over-cap fallback is accepted, blanked and flagged — never refused (S3)", () => {
    const parsed = parse(describeShape({ notes: "<UNKNOWN>", details: "x".repeat(4001) }));
    expect(parsed).not.toBeNull();
    expect(parsed?.message).toBe("");
    expect(parsed?.messagePlaceholder).toBe(true);
  });
});

describe("lead agreement stamp formatting", () => {
  it("renders a full UTC ISO stamp in PHT", () => {
    const out = formatAgreementAcceptedAt("2026-12-28T04:04:06.592Z");
    expect(out).not.toBe("2026-12-28T04:04:06.592Z");
    expect(out).toContain("2026");
    expect(out).toContain("12:04");
  });

  it("returns anything else exactly as stored — no lenient normalisation", () => {
    for (const raw of ["2026-02-30T00:00:00.000Z", "2026-13-45T00:00:00.000Z", "2026", "2026-12", "Dec 28, 2026", "28/12/2026", "not a date"]) {
      expect(formatAgreementAcceptedAt(raw), raw).toBe(raw);
    }
  });
});
