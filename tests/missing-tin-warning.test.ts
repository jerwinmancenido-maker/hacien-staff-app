// PR-D (119 guard) — missing-TIN warning on the on-screen tax worksheets.
// The service exposes the distinct blank-TIN records per worksheet; only
// the two on-screen pages render the warning. Print views and export
// routes must stay free of it (filed output unchanged).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

const PAGE_2307 = "src/app/(app)/books/tax/2307-received/page.tsx";
const PAGE_EWT = "src/app/(app)/books/tax/ewt-withheld/page.tsx";
const PRINT_2307 = "src/app/print/books/tax/2307-received/page.tsx";
const PRINT_EWT = "src/app/print/books/tax/ewt-withheld/page.tsx";
const EXPORT_2307 = "src/app/(app)/books/tax/2307-received/export/route.ts";
const EXPORT_EWT = "src/app/(app)/books/tax/ewt-withheld/export/route.ts";

describe("missing-TIN warning wiring (119 guard)", () => {
  it("the service computes the missing-TIN list for both worksheets", () => {
    const service = read("src/lib/services/tax-worksheets.ts");
    expect(service).toContain("missingTinRecords: missingTinFromRows(mapped");
    expect(service).toContain("missingTinRecords: missingTinFromRows(rows");
  });

  it("the service judges blank TIN by the shared digit test, not a trim test", () => {
    // PR-D fix round: "blank" means no digits (tinHasDigits in tin-mask.ts),
    // the same definition the digit mask uses — a stored "---" or "N/A" is
    // no TIN and must surface in the warning.
    const service = read("src/lib/services/tax-worksheets.ts");
    expect(service).toContain("tinHasDigits(r.tin)");
    expect(service).not.toContain("r.tin.trim()");
  });

  it("both on-screen worksheet pages render the warning with record links", () => {
    for (const rel of [PAGE_2307, PAGE_EWT]) {
      const page = read(rel);
      expect(page).toContain("sheet.missingTinRecords");
      expect(page).toContain("No TIN on file for");
      expect(page).toContain("href={r.href}");
    }
  });

  it("print views carry no warning", () => {
    for (const rel of [PRINT_2307, PRINT_EWT]) {
      const page = read(rel);
      expect(page).not.toContain("missingTinRecords");
      expect(page).not.toContain("No TIN on file");
    }
  });

  it("export routes carry no warning", () => {
    for (const rel of [EXPORT_2307, EXPORT_EWT]) {
      const route = read(rel);
      expect(route).not.toContain("missingTinRecords");
      expect(route).not.toContain("No TIN on file");
    }
  });
});
