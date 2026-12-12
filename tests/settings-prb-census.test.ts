/**
 * PR-B — Settings cross-card unsaved-edit census pins.
 *
 * The census (plan §4 PR-B, filed as pr-b-census-2026-12-12.md)
 * classified every stateful Settings card by its remount / re-seed
 * basis. Exactly one card still re-seeded from the page-global
 * settings version: WithholdingForm took its rows again whenever
 * `versionId` changed, so ANY sibling card's save (Tax year and Tax
 * calendar share its section) discarded every unsaved rate edit,
 * including added rows. The fix keys the re-seed to the card's own
 * seed data — `withholdingRowsSeed`, the same rule the print form's
 * seed-hash key implements — so a sibling save leaves the rows
 * untouched and the card's own save still re-aligns.
 *
 * The unit project runs in node without a DOM (repo convention), so
 * the behaviour is pinned at the levels the repo pins behaviour:
 * the pure seed discriminator the component runs on every render,
 * static markup of the fixed form, and source pins for the wiring
 * (the PR-A letterhead-settle precedent). The browser proof on the
 * local staging instance covers the lived interaction.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=tax"),
}));

import { WithholdingForm, withholdingRowsSeed, type RateRow } from "@/app/(app)/settings/WithholdingForm";
import type { FormState } from "@/lib/validation/forms";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const noopAction = async (): Promise<FormState> => ({ ok: true });

const ROWS: RateRow[] = [
  { id: "r1", code: "WI010", label: "Goods", lineKind: "GOODS", atcCode: "WI010", ratePct: "1", active: true, note: "" },
  { id: "r2", code: "WC160", label: "Services", lineKind: "SERVICES", atcCode: "WC160", ratePct: "2", active: true, note: "verify" },
];

/** A fresh array of fresh row objects with identical content — what
 * a page re-render hands the form after a sibling card saved. */
const sameRows = (): RateRow[] => ROWS.map((r) => ({ ...r }));

describe("withholding re-seed decision (the PR-B discriminator)", () => {
  it("edit Withholding → save sibling Tax year / Tax calendar (rows untouched) → NO re-seed: the seed is identical", () => {
    // A sibling save bumps the settings version and re-renders the
    // page; the rates the form seeds from are byte-identical, so the
    // seed the component compares must not move.
    expect(withholdingRowsSeed(sameRows())).toBe(withholdingRowsSeed(ROWS));
  });

  it("save Withholding itself → the saved rows come back with ids on new rows → re-seed", () => {
    const withDraft = [...sameRows(), { code: "NEW1", label: "New", lineKind: "GOODS", atcCode: "", ratePct: "5", active: true, note: "" }];
    const saved = [...sameRows(), { id: "r3", code: "NEW1", label: "New", lineKind: "GOODS", atcCode: "", ratePct: "5", active: true, note: "" }];
    expect(withholdingRowsSeed(saved)).not.toBe(withholdingRowsSeed(withDraft));
  });

  it("save Withholding itself → a rate re-formats on the way back (1.50 → 1.5) → re-seed", () => {
    const typed = sameRows();
    typed[0] = { ...typed[0]!, ratePct: "1.50" };
    expect(withholdingRowsSeed(typed)).not.toBe(withholdingRowsSeed(ROWS));
  });

  it("the seed moves when any seeded field changes, and only then", () => {
    const base = withholdingRowsSeed(ROWS);
    for (const patch of [
      { code: "WI011" },
      { label: "Goods!" },
      { lineKind: "SERVICES" },
      { atcCode: "WI011" },
      { ratePct: "1.5" },
      { active: false },
      { note: "changed" },
    ]) {
      const changed = sameRows();
      changed[0] = { ...changed[0]!, ...patch };
      expect(withholdingRowsSeed(changed), JSON.stringify(patch)).not.toBe(base);
    }
    // Row count and order are seed content too.
    expect(withholdingRowsSeed([...sameRows()].reverse())).not.toBe(base);
    expect(withholdingRowsSeed(sameRows().slice(1))).not.toBe(base);
    expect(withholdingRowsSeed([])).toBe(withholdingRowsSeed([]));
  });
});

describe("withholding form wiring (source pins)", () => {
  const src = read("src/app/(app)/settings/WithholdingForm.tsx");

  it("the re-seed compares the rows seed, never the version id", () => {
    expect(src).toContain("withholdingRowsSeed(initial)");
    expect(src).toContain("seenSeed");
    expect(src).not.toContain("seenVersion");
  });

  it("the version pin itself is untouched: baseVersionId still posts the prop, and the bar still keys on the form's own saves", () => {
    expect(src).toContain('name="baseVersionId" value={versionId}');
    expect(src).toContain("key={String(saveCount)}");
    expect(src).not.toContain("key={versionId}");
  });

  it("the fixed form still posts the rows JSON it posts today (static markup)", () => {
    const html = renderToStaticMarkup(
      createElement(WithholdingForm, { rows: ROWS, versionId: "v-fixture-b", action: noopAction }),
    );
    expect(html).toContain('name="baseVersionId" value="v-fixture-b"');
    expect(html).toContain(`value="${JSON.stringify(ROWS).replace(/"/g, "&quot;")}"`);
    expect(html).toContain("Withholding rates");
  });
});

describe("census class closure (source pins)", () => {
  it("no Settings form re-seeds from the page-global version id any more", () => {
    const dir = join(process.cwd(), "src/app/(app)/settings");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".tsx"))) {
      expect(readFileSync(join(dir, f), "utf8"), f).not.toContain("seenVersion");
    }
  });

  it("the print form's seed-hash key — the census's reference mechanism — still stands", () => {
    const page = read("src/app/(app)/settings/page.tsx");
    expect(page).toContain("printCompanyKey");
    expect(page).toContain("key={printCompanyKey}");
    // The seed basis still excludes the legacy quoteTerms leaf, so the
    // quotes card's legacy clear cannot remount the print form.
    expect(page).toContain("delete printSeed.quoteTerms");
  });

  it("the presets form still re-seeds only after its own save", () => {
    const src = read("src/app/(app)/settings/PaymentTermPresetsForm.tsx");
    expect(src).toContain("seenSaveCount");
    expect(src).not.toContain("seenVersion");
  });

  it("the shared SettingsForm never remounts a card on the version id", () => {
    const src = read("src/app/(app)/settings/SettingsForm.tsx");
    expect(src).not.toContain("key={versionId}");
    expect(src).toContain('barKey={String(saveCount)}');
  });
});
