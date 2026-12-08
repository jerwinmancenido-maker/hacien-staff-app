/**
 * Render parity + adoption proofs — Settings PR 6 (plan §8): Invoice
 * booklet. HIGH RISK surface (BIR booklet data on printed invoices) —
 * display + linking only; ATP/series values' semantics unchanged.
 *
 * BASELINE (captured before replacement, per §8's baseline duty): the
 * golden posted-field maps below were recorded from the CONVENTIONAL
 * rendering at base 82c723b4 — the booklet field array transcribed
 * verbatim from the settings page at that base. The converted card is
 * asserted against the SAME golden maps: it must post what the
 * conventional card posts — every field, including the pinned
 * baseVersionId — and nothing else. In particular the
 * LinkedGroupToggle posts NOTHING (it is a form-state control with no
 * name), and the mirrored DR/CR values post as ordinary read-only
 * inputs (read-only controls DO post; the harness is FormData-
 * faithful on exactly that distinction).
 *
 * Named deliberate deltas (asserted explicitly, never absorbed):
 * - The card gains the InlineNote ("One ATP covers all three receipt
 *   types…"), the "Same as Sales Invoice" LinkedGroupToggle and its
 *   StickySaveBar "Saves Invoice booklet only" (O5 + O1); the top
 *   "Save changes" button steps aside (R-O1: one save per card).
 * - The NON-VAT ToggleRow gains its §6.3 description ("Marks this
 *   receipt type as NON-VAT"); the conventional checkbox has none.
 * - §6.3 draws the series pair as one "Series from / to" row; the
 *   spec carries the shipped card's TWO rows ("Series from" /
 *   "Series to"), each with its own label association and error
 *   slot (see specs/booklet.ts). Posted names/values are identical.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=booklet"),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsForm, type FieldSpec } from "@/app/(app)/settings/SettingsForm";
import { bookletModel } from "@/app/(app)/settings/booklet-model";
import { SETTINGS_CATALOG } from "@/lib/settings/catalog/catalog";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { validateSpec } from "@/lib/settings/catalog/validate";
import { BOOKLET_SPEC, BOOKLET_TAB_SPEC } from "@/lib/settings/catalog/specs/booklet";
import { SETTINGS_LABELS, type Settings } from "@/lib/settings/schema";
import type { FormState } from "@/lib/validation/forms";
import { extractFormFields, extractText } from "./settings-parity-harness";

const noopAction = async (): Promise<FormState> => ({ ok: true });
const VERSION_ID = "v-fixture-6";
const check = (on: boolean): string[] => (on ? ["false", "true"] : ["false"]);

function expectGolden(actual: Map<string, string[]>, golden: Map<string, string[]>) {
  for (const [name, values] of golden) {
    expect(actual.get(name), `posts ${name}`).toEqual(values);
  }
  for (const name of actual.keys()) {
    expect(golden.has(name), `no extra posted field ${name}`).toBe(true);
  }
}

type Booklet = Settings["invoiceBooklet"];
type GroupValues = {
  atpNo: string;
  atpDate: string;
  printer: string;
  seriesFrom: number;
  seriesTo: number;
  bookletCount: number;
  setsPerBooklet: number;
  isNonVat: boolean;
};
const GROUP_KEYS = ["salesInvoice", "deliveryReceipt", "collectionReceipt"] as const;

// ------------------------------------------------------------- fixtures

/** Every group populated, all three different where it matters. */
const MIXED: Booklet = {
  seriesFrom: 1,
  seriesTo: 500,
  label: "Booklet 1",
  atpNo: "LEGACY-ATP",
  atpDate: "2025-01-01",
  printer: "LEGACY PRINTER",
  bookletCount: 10,
  setsPerBooklet: 50,
  isNonVat: true,
  salesInvoice: {
    atpNo: "043AU20260000021243",
    atpDate: "2026-01-05",
    printer: "CEPRINTS EMPIRE INC.",
    seriesFrom: 1,
    seriesTo: 500,
    bookletCount: 10,
    setsPerBooklet: 50,
    isNonVat: true,
  },
  deliveryReceipt: {
    atpNo: "043AU20260000077777",
    atpDate: "2026-02-01",
    printer: "OTHER PRINTER CO.",
    seriesFrom: 1,
    seriesTo: 500,
    bookletCount: 5,
    setsPerBooklet: 25,
    isNonVat: false,
  },
  collectionReceipt: {
    atpNo: "043AU20260000021243",
    atpDate: "2026-01-05",
    printer: "CEPRINTS EMPIRE INC.",
    seriesFrom: 101,
    seriesTo: 600,
    bookletCount: 3,
    setsPerBooklet: 50,
    isNonVat: true,
  },
};

/**
 * A pre-group stored value: no per-group objects at all, so every
 * fallback in the conventional array fires (SI series from the legacy
 * top-level pair, DR/CR series 1/500, counts 10/50, NON-VAT on).
 */
const LEGACY = {
  seriesFrom: 7,
  seriesTo: 900,
  label: "Booklet 1",
  atpNo: "",
  atpDate: "",
  printer: "",
  bookletCount: 10,
  setsPerBooklet: 50,
  isNonVat: true,
} as unknown as Booklet;

const LEGACY_RESOLVED: Record<(typeof GROUP_KEYS)[number], GroupValues> = {
  salesInvoice: {
    atpNo: "",
    atpDate: "",
    printer: "",
    seriesFrom: 7,
    seriesTo: 900,
    bookletCount: 10,
    setsPerBooklet: 50,
    isNonVat: true,
  },
  deliveryReceipt: {
    atpNo: "",
    atpDate: "",
    printer: "",
    seriesFrom: 1,
    seriesTo: 500,
    bookletCount: 10,
    setsPerBooklet: 50,
    isNonVat: true,
  },
  collectionReceipt: {
    atpNo: "",
    atpDate: "",
    printer: "",
    seriesFrom: 1,
    seriesTo: 500,
    bookletCount: 10,
    setsPerBooklet: 50,
    isNonVat: true,
  },
};

function goldenFor(resolved: Record<(typeof GROUP_KEYS)[number], GroupValues>) {
  const golden = new Map<string, string[]>([["baseVersionId", [VERSION_ID]]]);
  for (const key of GROUP_KEYS) {
    const g = resolved[key];
    golden.set(`${key}.atpNo`, [g.atpNo]);
    golden.set(`${key}.atpDate`, [g.atpDate]);
    golden.set(`${key}.printer`, [g.printer]);
    golden.set(`${key}.seriesFrom`, [String(g.seriesFrom)]);
    golden.set(`${key}.seriesTo`, [String(g.seriesTo)]);
    golden.set(`${key}.bookletCount`, [String(g.bookletCount)]);
    golden.set(`${key}.setsPerBooklet`, [String(g.setsPerBooklet)]);
    golden.set(`${key}.isNonVat`, check(g.isNonVat));
  }
  return golden;
}

// ------------------------------------------- the conventional baseline

// The conventional field array, transcribed verbatim from page.tsx at
// base 82c723b4 (the exact array the page passed SettingsForm).
function bookletFields(s: Booklet): FieldSpec[] {
  return [
    { group: "Sales Invoice (SI)", name: "salesInvoice.atpNo", label: "ATP no.", kind: "text", value: s.salesInvoice?.atpNo ?? "" },
    { group: "Sales Invoice (SI)", name: "salesInvoice.atpDate", label: "ATP date", kind: "text", value: s.salesInvoice?.atpDate ?? "", hint: "YYYY-MM-DD" },
    { group: "Sales Invoice (SI)", name: "salesInvoice.printer", label: "Printer", kind: "text", value: s.salesInvoice?.printer ?? "", hint: "e.g. CEPRINTS EMPIRE INC." },
    { group: "Sales Invoice (SI)", name: "salesInvoice.seriesFrom", label: "Series from", kind: "number", value: s.salesInvoice?.seriesFrom ?? s.seriesFrom },
    { group: "Sales Invoice (SI)", name: "salesInvoice.seriesTo", label: "Series to", kind: "number", value: s.salesInvoice?.seriesTo ?? s.seriesTo },
    { group: "Sales Invoice (SI)", name: "salesInvoice.bookletCount", label: "Number of booklets", kind: "number", value: s.salesInvoice?.bookletCount ?? 10 },
    { group: "Sales Invoice (SI)", name: "salesInvoice.setsPerBooklet", label: "Sets per booklet", kind: "number", value: s.salesInvoice?.setsPerBooklet ?? 50 },
    { group: "Sales Invoice (SI)", name: "salesInvoice.isNonVat", label: "Marked NON-VAT", kind: "checkbox", value: s.salesInvoice?.isNonVat ?? true },

    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.atpNo", label: "ATP no.", kind: "text", value: s.deliveryReceipt?.atpNo ?? "" },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.atpDate", label: "ATP date", kind: "text", value: s.deliveryReceipt?.atpDate ?? "", hint: "YYYY-MM-DD" },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.printer", label: "Printer", kind: "text", value: s.deliveryReceipt?.printer ?? "", hint: "e.g. CEPRINTS EMPIRE INC." },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.seriesFrom", label: "Series from", kind: "number", value: s.deliveryReceipt?.seriesFrom ?? 1 },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.seriesTo", label: "Series to", kind: "number", value: s.deliveryReceipt?.seriesTo ?? 500 },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.bookletCount", label: "Number of booklets", kind: "number", value: s.deliveryReceipt?.bookletCount ?? 10 },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.setsPerBooklet", label: "Sets per booklet", kind: "number", value: s.deliveryReceipt?.setsPerBooklet ?? 50 },
    { group: "Delivery Receipt (DR)", name: "deliveryReceipt.isNonVat", label: "Marked NON-VAT", kind: "checkbox", value: s.deliveryReceipt?.isNonVat ?? true },

    { group: "Collection Receipt (CR)", name: "collectionReceipt.atpNo", label: "ATP no.", kind: "text", value: s.collectionReceipt?.atpNo ?? "" },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.atpDate", label: "ATP date", kind: "text", value: s.collectionReceipt?.atpDate ?? "", hint: "YYYY-MM-DD" },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.printer", label: "Printer", kind: "text", value: s.collectionReceipt?.printer ?? "", hint: "e.g. CEPRINTS EMPIRE INC." },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.seriesFrom", label: "Series from", kind: "number", value: s.collectionReceipt?.seriesFrom ?? 1 },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.seriesTo", label: "Series to", kind: "number", value: s.collectionReceipt?.seriesTo ?? 500 },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.bookletCount", label: "Number of booklets", kind: "number", value: s.collectionReceipt?.bookletCount ?? 10 },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.setsPerBooklet", label: "Sets per booklet", kind: "number", value: s.collectionReceipt?.setsPerBooklet ?? 50 },
    { group: "Collection Receipt (CR)", name: "collectionReceipt.isNonVat", label: "Marked NON-VAT", kind: "checkbox", value: s.collectionReceipt?.isNonVat ?? true },
  ];
}

function conventionalCard(booklet: Booklet): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Invoice booklet",
      label: SETTINGS_LABELS.invoiceBooklet,
      versionId: VERSION_ID,
      action: noopAction,
      fields: bookletFields(booklet),
    }),
  );
}

function specCard(booklet: Booklet): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Invoice booklet",
      label: SETTINGS_LABELS.invoiceBooklet,
      versionId: VERSION_ID,
      action: noopAction,
      spec: BOOKLET_TAB_SPEC,
      model: bookletModel(booklet),
    }),
  );
}

// ---------------------------------------------------------------- tests

describe("Invoice booklet parity (base 82c723b4)", () => {
  it("baseline: the conventional card posts the golden map (mixed fixture)", () => {
    expectGolden(extractFormFields(conventionalCard(MIXED)), goldenFor(MIXED));
  });

  it("baseline: the conventional card posts the golden map (legacy fixture)", () => {
    expectGolden(extractFormFields(conventionalCard(LEGACY)), goldenFor(LEGACY_RESOLVED));
  });

  it("spec: the converted card posts the same golden map (mixed fixture)", () => {
    expectGolden(extractFormFields(specCard(MIXED)), goldenFor(MIXED));
  });

  it("spec: the converted card posts the same golden map (legacy fixture)", () => {
    // The model builder resolves the same fallbacks the conventional
    // array applied — SI series from the legacy pair, DR/CR defaults.
    expectGolden(extractFormFields(specCard(LEGACY)), goldenFor(LEGACY_RESOLVED));
  });

  it("spec: the O5/O1 furniture renders, and the top button stepped aside", () => {
    const html = specCard(MIXED);
    const text = extractText(html);
    for (const words of [
      "One ATP covers all three receipt types — enter it once on the Sales Invoice group.",
      "Same as Sales Invoice",
      "Saves Invoice booklet only",
      "Sales Invoice (SI)",
      "Delivery Receipt (DR)",
      "Collection Receipt (CR)",
      "ATP no.",
      "ATP date",
      "Printer",
      "Series from",
      "Series to",
      "Number of booklets",
      "Sets per booklet",
      "Marked NON-VAT",
      "Marks this receipt type as NON-VAT",
      "YYYY-MM-DD",
      "e.g. CEPRINTS EMPIRE INC.",
    ]) {
      expect(text, `shows ${words}`).toContain(words);
    }
    // The named series delta: the shipped two labels, never §6.3's
    // single-row wording.
    expect(text).not.toContain("Series from / to");
    expect(html).toContain("sticky-save-bar");
    // The host's topbar survives only as the documents-only footer
    // line — its save button stepped aside for the bar (R-O1).
    const topbar = html.slice(html.indexOf("edit-topbar"), html.indexOf("form-grid"));
    expect(topbar).toContain("Changes apply to new documents only.");
    expect(topbar).not.toContain("<button");
  });

  it("baseline: the conventional card has none of the O5/O1 furniture", () => {
    const text = extractText(conventionalCard(MIXED));
    expect(text).not.toContain("Same as Sales Invoice");
    expect(text).not.toContain("Saves Invoice booklet only");
    expect(text).not.toContain("One ATP covers all three receipt types");
    expect(text).not.toContain("Marks this receipt type as NON-VAT");
  });

  it("spec: every field label is associated with its control (PR #543 standard)", () => {
    const html = specCard(MIXED);
    for (const key of GROUP_KEYS) {
      for (const name of [
        "atpNo",
        "atpDate",
        "printer",
        "seriesFrom",
        "seriesTo",
        "bookletCount",
        "setsPerBooklet",
        "isNonVat",
      ]) {
        expect(html, `${key}.${name} label`).toContain(`for="${key}.${name}"`);
        expect(html, `${key}.${name} control`).toContain(`id="${key}.${name}"`);
      }
    }
  });

  it("spec: a failed save marks the errored rows, seriesTo included", () => {
    const html = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec: BOOKLET_TAB_SPEC,
        model: {
          ...bookletModel(MIXED),
          errors: {
            salesInvoice: { seriesFrom: "At least 1.", seriesTo: "At least 1." },
            deliveryReceipt: { atpNo: "Too long." },
          },
        },
      }),
    );
    const text = extractText(html);
    expect(text).toContain("At least 1.");
    expect(text).toContain("Too long.");
    expect(html).toContain('role="alert"');
    expect(html).toContain("has-error");
    // Both series errors land — the two-row shape gives seriesTo its
    // own slot (the reason for the named delta in specs/booklet.ts).
    expect(html.match(/At least 1\./g)).toHaveLength(2);
  });

  it("the linked set is exactly §6.3's enumerated fields[]", () => {
    const toggle = BOOKLET_SPEC.components.find((c) => c.id === "sameAs")!;
    expect(toggle.component).toBe("LinkedGroupToggle");
    expect(toggle.props).toEqual({
      label: "Same as Sales Invoice",
      sourceGroup: "gSI",
      targetGroups: ["gDR", "gCR"],
      fields: ["atpNo", "atpDate", "printer"],
    });
    // Nothing outside the enumerated set is a link candidate: the
    // toggle names no series/count/sets/NON-VAT field.
    for (const notLinked of ["seriesFrom", "seriesTo", "bookletCount", "setsPerBooklet", "isNonVat"]) {
      expect(toggle.props!.fields as string[]).not.toContain(notLinked);
    }
  });

  it("the booklet specs validate clean", () => {
    expect(validateSpec(BOOKLET_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(BOOKLET_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });

  it("the page renders the booklet card from the spec and keeps the usage-grid link", () => {
    const page = readFileSync(
      join(process.cwd(), "src/app/(app)/settings/page.tsx"),
      "utf8",
    );
    expect(page).toContain("BOOKLET_TAB_SPEC");
    expect(page).toContain("bookletModel(s.invoiceBooklet)");
    expect(page).toContain('href="/billing/booklet"');
    expect(page).toContain("Open booklet usage grid →");
  });
});
