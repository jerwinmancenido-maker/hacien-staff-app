/**
 * Render parity + adoption proofs — Settings PR 8 (plan §8): Money +
 * Lists (HIGH RISK — approval-limit money thresholds).
 *
 * BASELINE (captured before replacement, per §8's baseline duty): the
 * golden posted-field maps below were recorded from the CONVENTIONAL
 * rendering at base c4ba0ba8 — the Approval rules and Lists field
 * arrays transcribed verbatim from the settings page at that base and
 * rendered through the conventional SettingsForm. The converted
 * surfaces are asserted against the SAME golden maps: a converted
 * card must post what the conventional card posts — every field,
 * including the pinned baseVersionId — and nothing else.
 *
 * HIGH RISK fence (§8): approval-rule semantics are untouched. The
 * two peso thresholds render through MoneyField, whose hidden input
 * posts the raw peso string; the parity goldens pin that string, and
 * the coercion leg below runs both sides' posted maps through the
 * real form parser + section schema and requires the identical
 * stored value.
 *
 * Named deliberate deltas (asserted explicitly, never absorbed):
 * - Centavo posted string: for a value with centavos the conventional
 *   number input posts "100000.5" while MoneyField posts Money's
 *   canonical "100000.50" (toPesosString pads centavos to two
 *   places). Whole pesos post byte-identically ("500000"). Both
 *   strings coerce to the identical stored number — proven below.
 * - Display: the money inputs show the grouped value ("500,000") at
 *   rest and while editing; the conventional ₱ prefix adornment has
 *   no catalog counterpart (the sign lives in the "Now ₱…" hint, the
 *   Tax year precedent). The margin field keeps its "%" suffix.
 * - Lists textareas fit their content (auto-grow LinesField, floor
 *   3) instead of the conventional fixed rows=8 box. Height is not a
 *   posted value; the posted text is byte-identical.
 * - Each converted card gains its StickySaveBar scope line (O1) and
 *   loses the top "Save changes" button (R-O1: one save per card).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=quote-terms"),
}));

import { SettingsForm, type FieldSpec } from "@/app/(app)/settings/SettingsForm";
import { approvalModel, listsModel } from "@/app/(app)/settings/quote-terms-model";
import { SETTINGS_CATALOG } from "@/lib/settings/catalog/catalog";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { validateSpec } from "@/lib/settings/catalog/validate";
import { approvalSpec, approvalTabSpec } from "@/lib/settings/catalog/specs/approval";
import { LISTS_SPEC, LISTS_TAB_SPEC } from "@/lib/settings/catalog/specs/lists";
import { settingsValueFromForm } from "@/lib/settings/form";
import { SETTINGS_LABELS, settingsSections, type Settings } from "@/lib/settings/schema";
import { formatPeso } from "@/lib/format";
import type { FormState } from "@/lib/validation/forms";
import { extractFormFields } from "./settings-parity-harness";

const noopAction = async (): Promise<FormState> => ({ ok: true });
const VERSION_ID = "v-fixture-8";

const APPROVAL: Settings["approval"] = { marginBelowPct: 18, totalAbove: 500000, poTotalAbove: 100000.5 };
const APPROVAL_ZERO: Settings["approval"] = { marginBelowPct: 0, totalAbove: 0, poTotalAbove: 0 };
const LISTS: Settings["lists"] = {
  paymentTerms: ["COD", "50% down, 50% on delivery", "Net 30", "Net 60", "100% upfront"],
  contactRoles: ["Owner / Admin", "Purchasing", "Accounting", "Warehouse"],
  paymentTermPresets: [
    { name: "COD", text: "COD", active: true },
    { name: "Net 30", text: "Net 30 (approved accounts only)", active: false },
  ],
};

// The conventional field arrays, transcribed from page.tsx at base
// c4ba0ba8 (the exact arrays the page passed SettingsForm).
function approvalFields(a: Settings["approval"]): FieldSpec[] {
  return [
    { name: "marginBelowPct", label: "Needs approval if margin is below", kind: "number", value: a.marginBelowPct, suffix: "%" },
    { name: "totalAbove", label: "Needs approval if total is above", kind: "number", value: a.totalAbove, prefix: "₱", hint: `Now ${formatPeso(a.totalAbove)}` },
    {
      name: "poTotalAbove",
      label: "PO needs Approver/Admin if total is above",
      kind: "number",
      value: a.poTotalAbove,
      prefix: "₱",
      hint: `At ${formatPeso(a.poTotalAbove)} or less: no approval step. Strictly above: Approver/Admin sign-off (Admin may self-approve; Approver may not). Applies to new POs; each PO keeps the limit from when it was created.`,
    },
  ];
}

function listsFields(l: Settings["lists"]): FieldSpec[] {
  return [
    { name: "paymentTerms", label: "Payment terms options", kind: "lines", value: l.paymentTerms, hint: "One per line." },
    { name: "contactRoles", label: "Contact roles", kind: "lines", value: l.contactRoles, hint: "One per line." },
    { name: "paymentTermPresets", label: "Payment term presets", kind: "hidden", value: JSON.stringify(l.paymentTermPresets) },
  ];
}

function approvalHints(a: Settings["approval"]): [string, string] {
  return [
    `Now ${formatPeso(a.totalAbove)}`,
    `At ${formatPeso(a.poTotalAbove)} or less: no approval step. Strictly above: Approver/Admin sign-off (Admin may self-approve; Approver may not). Applies to new POs; each PO keeps the limit from when it was created.`,
  ];
}

function conventionalApproval(a: Settings["approval"]): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Approval rules",
      label: SETTINGS_LABELS.approval,
      versionId: VERSION_ID,
      action: noopAction,
      fields: approvalFields(a),
    }),
  );
}

function specApproval(a: Settings["approval"]): string {
  const [h1, h2] = approvalHints(a);
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Approval rules",
      label: SETTINGS_LABELS.approval,
      versionId: VERSION_ID,
      action: noopAction,
      spec: approvalTabSpec(h1, h2),
      model: approvalModel(a),
    }),
  );
}

function conventionalLists(l: Settings["lists"]): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Lists",
      label: SETTINGS_LABELS.lists,
      versionId: VERSION_ID,
      action: noopAction,
      fields: listsFields(l),
    }),
  );
}

function specLists(l: Settings["lists"]): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Lists",
      label: SETTINGS_LABELS.lists,
      versionId: VERSION_ID,
      action: noopAction,
      spec: LISTS_TAB_SPEC,
      model: listsModel(l),
      hiddenFields: [{ name: "paymentTermPresets", value: JSON.stringify(l.paymentTermPresets) }],
    }),
  );
}

// The goldens, recorded from the conventional rendering at base
// c4ba0ba8 (see this file's header).
const APPROVAL_GOLDEN = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["marginBelowPct", ["18"]],
  ["totalAbove", ["500000"]],
  ["poTotalAbove", ["100000.5"]],
]);
const APPROVAL_ZERO_GOLDEN = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["marginBelowPct", ["0"]],
  ["totalAbove", ["0"]],
  ["poTotalAbove", ["0"]],
]);
const LISTS_GOLDEN = new Map<string, string[]>([
  ["baseVersionId", [VERSION_ID]],
  ["paymentTerms", ["COD\n50% down, 50% on delivery\nNet 30\nNet 60\n100% upfront"]],
  ["contactRoles", ["Owner / Admin\nPurchasing\nAccounting\nWarehouse"]],
  ["paymentTermPresets", [JSON.stringify(LISTS.paymentTermPresets)]],
]);

/**
 * R-O1 proof: the card's ONLY submit button is the save bar's — the
 * top bar (which carries the "Changes apply…" note) holds no button.
 * (The bar's own button is also labelled "Save changes", so the
 * check is structural, not textual.)
 */
function expectNoTopSave(html: string) {
  expect((html.match(/type="submit"/g) ?? []).length).toBe(1);
  const topbar = html.slice(html.indexOf("edit-topbar"), html.indexOf("form-grid"));
  expect(topbar).not.toContain("<button");
  expect(html.indexOf('class="sticky-save-bar"')).toBeGreaterThan(-1);
  expect(html.indexOf('class="sticky-save-bar"')).toBeGreaterThan(html.indexOf("form-grid"));
}

function expectGolden(actual: Map<string, string[]>, golden: Map<string, string[]>) {
  for (const [name, values] of golden) {
    expect(actual.get(name), `posts ${name}`).toEqual(values);
  }
  for (const name of actual.keys()) {
    expect(golden.has(name), `no extra posted field ${name}`).toBe(true);
  }
}

describe("approval rules — parity", () => {
  it("the conventional card posts the golden map (baseline transcription check)", () => {
    expectGolden(extractFormFields(conventionalApproval(APPROVAL)), APPROVAL_GOLDEN);
    expectGolden(extractFormFields(conventionalApproval(APPROVAL_ZERO)), APPROVAL_ZERO_GOLDEN);
  });

  it("the spec card posts the golden map, with the one named centavo delta", () => {
    const actual = extractFormFields(specApproval(APPROVAL));
    // Named delta: the centavo value posts Money's canonical string.
    expect(actual.get("poTotalAbove")).toEqual(["100000.50"]);
    actual.set("poTotalAbove", ["100000.5"]);
    expectGolden(actual, APPROVAL_GOLDEN);
    expectGolden(extractFormFields(specApproval(APPROVAL_ZERO)), APPROVAL_ZERO_GOLDEN);
  });

  it("both sides' posts coerce to the identical stored approval value", () => {
    const parse = (map: Map<string, string[]>) =>
      settingsSections.approval.parse(
        settingsValueFromForm("approval", (name) => map.get(name)?.[0] ?? null),
      );
    const fromConventional = parse(extractFormFields(conventionalApproval(APPROVAL)));
    const fromSpec = parse(extractFormFields(specApproval(APPROVAL)));
    expect(fromSpec).toEqual(fromConventional);
    expect(fromSpec).toEqual({ marginBelowPct: 18, totalAbove: 500000, poTotalAbove: 100000.5 });
  });

  it("displays the grouped amounts at rest, with the save bar and no top save", () => {
    const html = specApproval(APPROVAL);
    // The visible money inputs carry the grouped display values; the
    // hidden inputs carry the raw posts (pinned by the golden above).
    expect(html).toContain('value="500,000"');
    expect(html).toContain('value="100,000.50"');
    expect(html).toContain("Saves Approval rules only");
    expectNoTopSave(html);
  });
});

describe("lists — parity", () => {
  it("the conventional card posts the golden map (baseline transcription check)", () => {
    expectGolden(extractFormFields(conventionalLists(LISTS)), LISTS_GOLDEN);
  });

  it("the spec card posts the golden map, presets preservation included", () => {
    expectGolden(extractFormFields(specLists(LISTS)), LISTS_GOLDEN);
  });

  it("carries its save bar and no top save", () => {
    const html = specLists(LISTS);
    expect(html).toContain("Saves Lists only");
    expectNoTopSave(html);
  });
});

describe("the PR 8 specs validate against the catalog", () => {
  it("approval + lists, full and tab shapes", () => {
    const [h1, h2] = approvalHints(APPROVAL);
    expect(validateSpec(approvalSpec(h1, h2), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(approvalTabSpec(h1, h2), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(LISTS_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(LISTS_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });

  it("the tab specs render through SpecSurface without a card node", () => {
    const html = renderToStaticMarkup(
      createElement(SpecSurface, { spec: LISTS_TAB_SPEC, model: listsModel(LISTS) }),
    );
    expect(html).toContain("Payment terms options");
    expect(html).toContain("Contact roles");
  });
});
