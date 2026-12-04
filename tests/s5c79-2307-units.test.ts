import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Task 7.9 (finding 120, remaining leg): the 2307-received worksheet header
// counted CERTIFICATES ("pending 5 · received 0") while the table under it
// renders one row per ATC LINE (8 rows), so the two numbers on one screen
// looked like they disagreed. Fix: label the units — the header says
// certificates, the table's count says ATC lines ("5 certificates ·
// 8 ATC lines" shape). The counting itself does not change: pending/received
// still count Withholding2307 records, atcLineCount is the mapped row count.
const read = (rel: string) =>
  readFileSync(join(process.cwd(), rel), "utf8")
    // Strip block and line comments so comment text can neither pass nor fail the pin.
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

const service = read("src/lib/services/tax-worksheets.ts");
const page = read("src/app/(app)/books/tax/2307-received/page.tsx");

describe("2307 worksheet header labels its units (task 7.9, finding 120)", () => {
  it("service: pending/received still count certificates (pre-split rows), unchanged", () => {
    expect(service).toContain('pendingCount: rows.filter((w) => w.status !== "RECEIVED").length');
    expect(service).toContain('receivedCount: rows.filter((w) => w.status === "RECEIVED").length');
  });

  it("service: atcLineCount is the mapped per-ATC-line row count", () => {
    expect(service).toContain("atcLineCount: mapped.length");
    expect(service).toContain("atcLineCount: number;");
  });

  it("page: pending and received counts are labelled certificates", () => {
    expect(page).toContain('{sheet.pendingCount === 1 ? "certificate" : "certificates"}');
    expect(page).toContain('{sheet.receivedCount === 1 ? "certificate" : "certificates"}');
  });

  it("page: the table row count is labelled ATC lines", () => {
    expect(page).toContain("{sheet.atcLineCount}");
    expect(page).toContain('{sheet.atcLineCount === 1 ? "ATC line" : "ATC lines"}');
  });

  it("page: the old unlabelled header text is gone", () => {
    expect(page).not.toContain("pending {sheet.pendingCount} ·");
    expect(page).not.toContain("received {sheet.receivedCount}.");
  });
});
