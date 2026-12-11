/**
 * Settings PR 9 (plan §8) — Audit: change-log parity + coverage proof.
 *
 * Baseline duty (§8): the goldens below were recorded from the
 * CONVENTIONAL change-log rendering at base 44ecff0c before the
 * replacement (a scratch run over page.tsx's own path — changedLeaves
 * + readableDiffValue, the pre-PR 9 `show()`), and the baseline leg
 * re-renders the transcribed pre-PR 9 row against them, so the
 * fixture is proven to be the old rendering, not a guess. The new
 * leg renders the catalog DiffRow exactly as page.tsx's ChangeLog
 * now composes it (fieldPath = `${changedKey}.${leaf}`) and asserts:
 * the label is the registry's human label for that path, and the
 * before → after value text is byte-identical to the golden.
 *
 * The coverage leg is §8's PR 9 proof row: it enumerates the leaf
 * paths the change log can actually render — changedLeaves over a
 * fully-tweaked copy of every section's real default shape, plus
 * the withholding code-keyed family — and asserts every one
 * resolves to a human label (settingsLeafLabel never falls back to
 * the raw path for a renderable path), incl. storeCatalogue.*.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { changedLeaves } from "@/lib/settings/form";
import { readableDiffValue } from "@/components/DiffView";
import { DiffRow } from "@/lib/settings/catalog/components";
import { settingsLeafLabel } from "@/lib/settings/labels";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { extractText } from "./settings-parity-harness";

// The pre-PR 9 hand-rendered row, transcribed from base page.tsx.
function OldRow({ k, before, after }: { k: string; before: unknown; after: unknown }) {
  return createElement(
    "div",
    { className: "changelog-diff-row" },
    createElement("span", { className: "diff-key strong" }, `${k}:`),
    createElement("span", { className: "diff-old" }, readableDiffValue(before)),
    createElement("span", { className: "diff-arrow faint" }, "→"),
    createElement("span", { className: "diff-new" }, readableDiffValue(after)),
  );
}

type Fixture = { changedKey: string; before: unknown; after: unknown; golden: string[] };

const FIXTURES: Record<string, Fixture> = {
  features: {
    changedKey: "features",
    before: { booksEnabled: false, payablesEnabled: true },
    after: { booksEnabled: true, payablesEnabled: true },
    golden: ["booksEnabled: false → true"],
  },
  invoiceBooklet: {
    changedKey: "invoiceBooklet",
    before: { salesInvoice: { atpNo: "", atpDate: "" } },
    after: { salesInvoice: { atpNo: "043AU20260000021243", atpDate: "2026-01-15" } },
    golden: ["salesInvoice.atpNo: — → 043AU20260000021243", "salesInvoice.atpDate: — → 2026-01-15"],
  },
  taxCalendar: {
    changedKey: "taxCalendar",
    before: { corUploadedAndChecked: false, obligations: { "1701q": { enabled: true, dueDay: null, dueMonth: 4 } } },
    after: { corUploadedAndChecked: true, obligations: { "1701q": { enabled: true, dueDay: 15, dueMonth: 4 } } },
    golden: ["corUploadedAndChecked: false → true", "obligations.1701q.dueDay: — → 15"],
  },
  storeCatalogue: {
    changedKey: "storeCatalogue",
    before: { categoryVocabulary: ["tools"] },
    after: { categoryVocabulary: ["tools", "electrical"] },
    golden: ["categoryVocabulary: tools → tools; electrical"],
  },
  print: {
    changedKey: "print",
    before: {
      banks: [
        {
          bankName: "Union Bank of the Philippines",
          accountName: "HACIEN",
          accountLast4: "1177",
          accountNumberFull: "[redacted]",
        },
      ],
      quoteTerms: "",
    },
    after: {
      banks: [
        {
          bankName: "Union Bank of the Philippines",
          accountName: "HACIEN",
          accountLast4: "2233",
          accountNumberFull: "[redacted]",
        },
      ],
      quoteTerms: "Net 30 days.",
    },
    golden: [
      "banks: Bank name: Union Bank of the Philippines, Account name: HACIEN, Account last4: 1177, Account number full: [redacted] → Bank name: Union Bank of the Philippines, Account name: HACIEN, Account last4: 2233, Account number full: [redacted]",
      "quoteTerms: — → Net 30 days.",
    ],
  },
  lists: {
    changedKey: "lists",
    before: { paymentTerms: ["Cash on delivery"] },
    after: { paymentTerms: ["Cash on delivery", "Net 30"] },
    golden: ["paymentTerms: Cash on delivery → Cash on delivery; Net 30"],
  },
  numbering: {
    changedKey: "numbering",
    before: { quote: { prefix: "QT", padding: 4, resetYearly: true } },
    after: { quote: { prefix: "Q", padding: 6, resetYearly: true } },
    golden: ["quote.prefix: QT → Q", "quote.padding: 4 → 6"],
  },
  approval: {
    changedKey: "approval",
    before: { totalAbove: 500000 },
    after: { totalAbove: 3000000 },
    golden: ["totalAbove: 500000 → 3000000"],
  },
  withholding: {
    changedKey: "withholding",
    before: {
      GOV_GOODS_1: { label: "Government — goods", appliesTo: "goods", atcCode: "WI640", rate: "1", active: true, note: "" },
    },
    after: {
      GOV_GOODS_1: { label: "Government — goods", appliesTo: "goods", atcCode: "WI640", rate: "2", active: false, note: "" },
    },
    golden: ["GOV_GOODS_1.rate: 1 → 2", "GOV_GOODS_1.active: true → false"],
  },
};

const LONG_AFTER =
  "Thank you for your business — we appreciate your trust and look forward to serving you again on your next order with us.";

describe("change log rows — parity against the base goldens", () => {
  for (const [name, f] of Object.entries(FIXTURES)) {
    it(`${name}: the old row reproduces the golden; the DiffRow keeps the values, gains the human label`, () => {
      const changes = changedLeaves(f.before, f.after);
      expect(changes.map((c) => c.key)).toEqual(f.golden.map((g) => g.slice(0, g.indexOf(": "))));
      changes.forEach((c, i) => {
        const golden = f.golden[i]!;
        const oldText = extractText(
          renderToStaticMarkup(createElement(OldRow, { k: c.key, before: c.before, after: c.after })),
        );
        expect(oldText).toBe(golden);
        const fieldPath = `${f.changedKey}.${c.key}`;
        const newHtml = renderToStaticMarkup(
          createElement(DiffRow, { fieldPath, before: c.before, after: c.after }),
        );
        const newText = extractText(newHtml);
        // The values half of the golden, byte-identical; the key half
        // is now the registry label for the composed path.
        const valuesPart = golden.slice(c.key.length + 2);
        const isLong =
          String(typeof c.before === "object" ? JSON.stringify(c.before) : (c.before ?? "")).length > 80 ||
          String(typeof c.after === "object" ? JSON.stringify(c.after) : (c.after ?? "")).length > 80;
        if (isLong) {
          // DiffRow's long form: the summary carries the same one-line
          // diff, and the expandable block repeats both values in full
          // (the O8 fix — nothing is truncated away).
          expect(newHtml).toContain("<details");
          expect(newText).toContain(`${settingsLeafLabel(fieldPath)} ${valuesPart}`);
          expect(newText).toContain(`Before: ${readableDiffValue(c.before)}`);
          expect(newText).toContain(`After: ${readableDiffValue(c.after)}`);
        } else {
          expect(newText).toBe(`${settingsLeafLabel(fieldPath)} ${valuesPart}`);
        }
        expect(settingsLeafLabel(fieldPath)).not.toBe(fieldPath);
      });
    });
  }

  it("a long diff expands in full (details + the complete text); a short one does not", () => {
    const longHtml = renderToStaticMarkup(
      createElement(DiffRow, { fieldPath: "wording.thankYou", before: "Thank you.", after: LONG_AFTER }),
    );
    expect(longHtml).toContain("<details");
    expect(longHtml).toContain("diff-row-full");
    expect(extractText(longHtml)).toContain(LONG_AFTER);
    const shortHtml = renderToStaticMarkup(
      createElement(DiffRow, { fieldPath: "features.booksEnabled", before: false, after: true }),
    );
    expect(shortHtml).not.toContain("<details");
    // The boolean leg: scalars render as text, never as React's
    // invisible raw booleans.
    expect(extractText(shortHtml)).toContain("false → true");
  });
});

function tweak(value: unknown): unknown {
  if (Array.isArray(value)) return [...value, "__pr9__"];
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, tweak(v)]));
  }
  if (typeof value === "string") return `${value} x`;
  if (typeof value === "number") return value + 1;
  if (typeof value === "boolean") return !value;
  return "set-by-pr9";
}

describe("change log leaf-path coverage (the PR 9 proof row)", () => {
  it("every leaf path changedLeaves can produce from the real section shapes resolves to a human label", () => {
    const unresolved: string[] = [];
    let enumerated = 0;
    for (const [section, value] of Object.entries(DEFAULT_SETTINGS)) {
      const changes = changedLeaves(value, tweak(value));
      for (const c of changes) {
        enumerated += 1;
        const path = `${section}.${c.key}`;
        if (settingsLeafLabel(path) === path) unresolved.push(path);
      }
    }
    expect(enumerated).toBeGreaterThan(150);
    expect(unresolved).toEqual([]);
  });

  it("the withholding code-keyed family resolves (code — field), incl. every snapshot field", () => {
    const view = { label: "L", appliesTo: "goods", atcCode: "WI640", rate: "1", active: true, note: "" };
    const changed = { ...view, label: "L2", appliesTo: "services", atcCode: "WI641", rate: "2", active: false, note: "n" };
    const changes = changedLeaves({ GOV_GOODS_1: view }, { GOV_GOODS_1: changed });
    expect(changes).toHaveLength(6);
    for (const c of changes) {
      const path = `withholding.${c.key}`;
      expect(settingsLeafLabel(path)).not.toBe(path);
      expect(settingsLeafLabel(path).startsWith("GOV_GOODS_1 — ")).toBe(true);
    }
    expect(settingsLeafLabel("withholding.GOV_GOODS_1.rate")).toBe("GOV_GOODS_1 — Rate %");
  });

  it("storeCatalogue.* leaves resolve (the catalogue lane's leaves are in registry scope, §2/§4)", () => {
    expect(settingsLeafLabel("storeCatalogue.categoryVocabulary")).toBe("Store category vocabulary");
  });
});

describe("DiffRow full-value expansion — array truncation fix (M1)", () => {
  const HOLIDAYS_BEFORE = [
    { ymd: "2026-01-01", kind: "regular", name: "New Year's Day" },
    { ymd: "2026-04-09", kind: "regular", name: "Araw ng Kagitingan" },
    { ymd: "2026-04-03", kind: "regular", name: "Good Friday" },
    { ymd: "2026-12-25", kind: "regular", name: "Christmas Day" },
    { ymd: "2026-12-30", kind: "regular", name: "Rizal Day (old observance)" },
  ];
  const HOLIDAYS_AFTER = [
    ...HOLIDAYS_BEFORE.slice(0, 4),
    { ymd: "2026-12-30", kind: "regular", name: "Rizal Day (new observance)" },
  ];
  const renderHoliday = (h: (typeof HOLIDAYS_BEFORE)[number]) => `Ymd: ${h.ymd}, Kind: ${h.kind}, Name: ${h.name}`;

  it("(a) a 5-element array changed only at index 4 shows BOTH 5th values in full in the details block", () => {
    const html = renderToStaticMarkup(
      createElement(DiffRow, { fieldPath: "taxYear.holidays", before: HOLIDAYS_BEFORE, after: HOLIDAYS_AFTER }),
    );
    expect(html).toContain("<details");
    const text = extractText(html);
    // The details (full) block repeats both sides in full.
    expect(text).toContain("Rizal Day (old observance)");
    expect(text).toContain("Rizal Day (new observance)");
    expect(text).toContain(`Before: ${HOLIDAYS_BEFORE.map(renderHoliday).join("; ")}`);
    expect(text).toContain(`After: ${HOLIDAYS_AFTER.map(renderHoliday).join("; ")}`);
  });

  it("(b) a >3-element short-string array gets an expand control at all", () => {
    const html = renderToStaticMarkup(
      createElement(DiffRow, {
        fieldPath: "lists.paymentTerms",
        before: ["Cash", "Net 7", "Net 15", "Net 30"],
        after: ["Cash", "Net 7", "Net 15", "Net 45"],
      }),
    );
    expect(html).toContain("<details");
    expect(html).toContain("diff-row-full");
    const text = extractText(html);
    expect(text).toContain("Net 30");
    expect(text).toContain("Net 45");
  });

  it("(c) readableDiffValue truncates at 3 by default and renders every element with { full: true }", () => {
    const values = ["one", "two", "three", "four", "five"];
    const truncated = readableDiffValue(values);
    expect(truncated).toContain("… and 2 more");
    expect(truncated).not.toContain("five");
    const full = readableDiffValue(values, { full: true });
    expect(full).toBe("one; two; three; four; five");
    expect(full).not.toContain("more");
    // Nested: the object branch passes the option down recursively.
    const nestedFull = readableDiffValue({ holidays: values }, { full: true });
    expect(nestedFull).toContain("five");
    expect(nestedFull).not.toContain("more");
    const nestedTrunc = readableDiffValue({ holidays: values });
    expect(nestedTrunc).toContain("… and 2 more");
  });

  it("(d) the existing long-string expansion still holds", () => {
    const longHtml = renderToStaticMarkup(
      createElement(DiffRow, { fieldPath: "wording.thankYou", before: "Thank you.", after: LONG_AFTER }),
    );
    expect(longHtml).toContain("<details");
    expect(longHtml).toContain("diff-row-full");
    expect(extractText(longHtml)).toContain(LONG_AFTER);
    expect(extractText(longHtml)).toContain(`After: ${LONG_AFTER}`);
  });
});

describe("audit tab landings — source pins", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

  it("the person filter and the Who column carry the name + email pair", () => {
    const tab = read("src/app/(app)/settings/AuditLogTab.tsx");
    expect(tab).toContain("select: { id: true, name: true, email: true }");
    expect(tab).toContain("select: { name: true, email: true }");
    expect(tab).toContain("{u.name} — {u.email}");
    expect(tab).toContain("r.user?.email");
  });

  it("the pager is the shared ListPager, filters preserved; the inline pager is gone", () => {
    const tab = read("src/app/(app)/settings/AuditLogTab.tsx");
    expect(tab).toContain("ListPager");
    expect(tab).toContain("jumpParams");
    expect(tab).toContain('noun="entries"');
    expect(tab).not.toContain("Previous");
  });

  it("the change log renders DiffRows composed from the changed key; the raw-key row is gone", () => {
    const page = read("src/app/(app)/settings/page.tsx");
    expect(page).toContain('from "@/lib/settings/catalog/components"');
    expect(page).toContain("<DiffRow");
    expect(page).toContain("`${v.changedKey}.${c.key}`");
    expect(page).not.toContain("diff-key strong");
    expect(page).not.toContain("function show(");
  });
});
