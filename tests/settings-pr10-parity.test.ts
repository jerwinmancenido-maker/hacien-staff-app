/**
 * Render parity + adoption proofs — Settings PR 10 (plan §8):
 * Documents + API keys + consistency sweep + the two census-found
 * cards (Print wording, Payment term presets).
 *
 * BASELINE (captured before replacement, per §8's baseline duty):
 * the golden posted-field maps below were recorded from the
 * CONVENTIONAL rendering at base 23786aec — the field arrays and
 * bespoke forms transcribed verbatim from the settings page at that
 * base. The converted surfaces are asserted against the SAME golden
 * maps: a converted card must post what the conventional card posts
 * — every field, including the pinned baseVersionId — and nothing
 * else. Coercion legs run each posted map through the real form
 * parser + section schema (with the save action's own last-value
 * getter) and require the identical stored value.
 *
 * STEP 0 DELTA CHECK (code half, recorded in the PR body): the Print
 * wording card's field set is pinned here against the schema — 27
 * fields across the schema object, the defaults, the parser's
 * `wording` case and the shipped card. (§11's census amendment said
 * 26; the code at the base agrees with itself at 27 — the
 * amendment's count was off by one, a census-fact correction, not a
 * scope change. The §9.4 fence holds: this PR changes no wording
 * value, no print content, and no version line — the wording legs
 * below prove the posted map and the stored value are unchanged.)
 *
 * Named deliberate deltas (asserted explicitly, never absorbed):
 * - Each converted/adopting card gains its StickySaveBar scope line
 *   (O1) and loses its top "Save changes" button (R-O1: one save
 *   per card). App identity keeps its top button (named R-O1
 *   exception) and is not touched.
 * - Wording/quote-terms textareas render through LinesField
 *   (auto-fit height, floor 3) instead of the conventional fixed
 *   rows=3 box. Height is not a posted value; posted text is
 *   byte-identical.
 * - Tax-category build (Release 31, NAMED DELIBERATE DELTA): the
 *   wording card's nonVatLabel editor is retired — the letterhead
 *   label is derived from the tax category setting. The spec renders
 *   26 fields plus a read-only derived display; the card still POSTS
 *   nonVatLabel, now via the host's hiddenFields preservation input
 *   exactly as the settings page passes it (specWording below mirrors
 *   the page: model + derived + hiddenFields), so the golden posted
 *   map is unchanged. The Step 0 census is updated to match: 26 spec
 *   fields + the retired leaf named against the schema's 27 keys.
 * - API keys (O3): the section intro help is trimmed to one line;
 *   the explanation lives only in the card (the spec's InlineNote
 *   text is the card's shipped paragraph, pinned below).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams("tab=documents"),
}));

import { SettingsForm, type FieldSpec } from "@/app/(app)/settings/SettingsForm";
import { NumberingForm } from "@/app/(app)/settings/NumberingForm";
import { PaymentTermPresetsForm } from "@/app/(app)/settings/PaymentTermPresetsForm";
import { registrationLabelDisplay, wordingModel } from "@/app/(app)/settings/company-model";
import { documentsModel } from "@/app/(app)/settings/documents-model";
import { quotesModel } from "@/app/(app)/settings/quote-terms-model";
import { collectionsModel } from "@/app/(app)/settings/booklet-model";
import { WORDING_SPEC, WORDING_TAB_SPEC } from "@/lib/settings/catalog/specs/wording";
import { DOCUMENTS_TAB_SPEC, NUMBERING_SPEC } from "@/lib/settings/catalog/specs/documents";
import { API_KEYS_SPEC } from "@/lib/settings/catalog/specs/api-keys";
import { PAYMENT_TERM_PRESETS_SPEC } from "@/lib/settings/catalog/specs/presets";
import { QUOTE_DEFAULTS_TAB_SPEC } from "@/lib/settings/catalog/specs/quote-defaults";
import { COLLECTIONS_TAB_SPEC } from "@/lib/settings/catalog/specs/collections";
import { NUMBERED_DOCS, settingsValueFromForm } from "@/lib/settings/form";
import { SETTINGS_LABELS, settingsSections, type Settings } from "@/lib/settings/schema";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { API_SCOPES } from "@/lib/api/scopes";
import type { FormState } from "@/lib/validation/forms";
import { extractFormFields } from "./settings-parity-harness";

const noopAction = async (): Promise<FormState> => ({ ok: true });
const VERSION_ID = "v-fixture-10";

/** The save action's own getter (actions.ts): the LAST posted value. */
function getter(posted: Map<string, string[]>) {
  return (name: string) => {
    const all = posted.get(name);
    const last = all?.[all.length - 1];
    return typeof last === "string" ? last : null;
  };
}

function expectGolden(actual: Map<string, string[]>, golden: Map<string, string[]>) {
  for (const [name, values] of golden) {
    expect(actual.get(name), `posts ${name}`).toEqual(values);
  }
  for (const name of actual.keys()) {
    expect(golden.has(name), `no extra posted field ${name}`).toBe(true);
  }
}

/** R-O1 proof: the card's ONLY submit button is the save bar's. */
function expectNoTopSave(html: string) {
  expect((html.match(/type="submit"/g) ?? []).length).toBe(1);
  const topbar = html.slice(html.indexOf("edit-topbar"), html.indexOf("form-grid"));
  expect(topbar).not.toContain("<button");
  expect(html.indexOf('class="sticky-save-bar"')).toBeGreaterThan(-1);
}

// ------------------------------------------------------------- wording

const WORDING: Settings["wording"] = DEFAULT_SETTINGS.wording;

// The conventional field array, transcribed verbatim from page.tsx
// at base 23786aec (the exact array the page passed SettingsForm).
function wordingFields(w: Settings["wording"]): FieldSpec[] {
  return [
    { group: "Document wording", name: "nonVatLabel", label: "Registration label on letterheads", kind: "text", value: w.nonVatLabel },
    { group: "Document wording", name: "inputTaxDisclaimer", label: "Input-tax disclaimer (billing & collection)", kind: "textarea", value: w.inputTaxDisclaimer },
    { group: "Document wording", name: "billingDisclaimer", label: "Billing disclaimer (the one disclaimer)", kind: "textarea", value: w.billingDisclaimer },
    { group: "Document wording", name: "packingListDisclaimer", label: "Packing list disclaimer", kind: "textarea", value: w.packingListDisclaimer },
    { group: "Document wording", name: "ewt2307Note", label: "2307 note (supplier payment voucher)", kind: "textarea", value: w.ewt2307Note },
    { group: "Document wording", name: "thankYou", label: "Thank-you line", kind: "text", value: w.thankYou },
    { group: "Document wording", name: "quotationNotInvoice", label: "Quotation footer line", kind: "text", value: w.quotationNotInvoice },
    { group: "Document wording", name: "salesOrderNotInvoice", label: "Sales order footer line", kind: "text", value: w.salesOrderNotInvoice },
    { group: "Terms of Sale — points 1 to 3", name: "termsHeading", label: "Terms heading", kind: "text", value: w.termsHeading },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint1ValidityDefault", label: "Point 1 — validity sentence (default)", kind: "textarea", value: w.termsPoint1ValidityDefault },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint1ValidityCustom", label: "Point 1 — validity sentence (custom days; keep {days})", kind: "text", value: w.termsPoint1ValidityCustom },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint1Body", label: "Point 1 — body", kind: "textarea", value: w.termsPoint1Body },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint2Upfront", label: "Point 2 — 100% upfront", kind: "textarea", value: w.termsPoint2Upfront },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint2FiftyFifty", label: "Point 2 — 50% down, 50% on delivery", kind: "textarea", value: w.termsPoint2FiftyFifty },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint2Net30", label: "Point 2 — Net 30", kind: "textarea", value: w.termsPoint2Net30 },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint2Cod", label: "Point 2 — COD (Option 1A)", kind: "textarea", value: w.termsPoint2Cod },
    { group: "Terms of Sale — points 1 to 3", name: "termsPaymentAntiFraud", label: "Point 2 — anti-fraud sentence (standard)", kind: "textarea", value: w.termsPaymentAntiFraud },
    { group: "Terms of Sale — points 1 to 3", name: "termsCustomTermsAntiFraud", label: "Point 2 — anti-fraud sentence (custom terms, Option 3A)", kind: "textarea", value: w.termsCustomTermsAntiFraud },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint3WithLeadTime", label: "Point 3 — with lead time (keep {days})", kind: "textarea", value: w.termsPoint3WithLeadTime },
    { group: "Terms of Sale — points 1 to 3", name: "termsPoint3NoLeadTime", label: "Point 3 — no lead time", kind: "textarea", value: w.termsPoint3NoLeadTime },
    { group: "Terms of Sale — points 4 to 7", name: "termsPoint4", label: "Point 4 — delivery & damage reporting", kind: "textarea", value: w.termsPoint4 },
    { group: "Terms of Sale — points 4 to 7", name: "termsPoint5Goods", label: "Point 5A — warranty (goods)", kind: "textarea", value: w.termsPoint5Goods },
    { group: "Terms of Sale — points 4 to 7", name: "termsPoint5Services", label: "Point 5B — warranty (services only)", kind: "textarea", value: w.termsPoint5Services },
    { group: "Terms of Sale — points 4 to 7", name: "termsPoint6", label: "Point 6 — withholding tax", kind: "textarea", value: w.termsPoint6 },
    { group: "Terms of Sale — points 4 to 7", name: "termsPoint7", label: "Point 7 — ownership, late payment & venue", kind: "textarea", value: w.termsPoint7 },
    { group: "Terms figures", name: "termsLateInterestPctPerYear", label: "Late-payment interest (point 7)", kind: "number", value: w.termsLateInterestPctPerYear, suffix: "% a year" },
    { group: "Terms figures", name: "termsAttorneysFeesPct", label: "Attorney's fees (point 7)", kind: "number", value: w.termsAttorneysFeesPct, suffix: "%" },
  ];
}

function conventionalWording(w: Settings["wording"]): string {
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Print wording (lawyer-governed)",
      label: SETTINGS_LABELS.wording,
      versionId: VERSION_ID,
      action: noopAction,
      fields: wordingFields(w),
    }),
  );
}

function specWording(w: Settings["wording"]): string {
  // Mirrors the settings page exactly (tax-category build): the
  // model gains the derived registration-label display, and the
  // retired nonVatLabel leaf posts via the host hiddenFields
  // preservation input.
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      title: "Print wording (lawyer-governed)",
      label: SETTINGS_LABELS.wording,
      versionId: VERSION_ID,
      action: noopAction,
      spec: WORDING_TAB_SPEC,
      model: { ...wordingModel(w), derived: { registrationLabel: registrationLabelDisplay(false) } },
      hiddenFields: [{ name: "nonVatLabel", value: w.nonVatLabel }],
    }),
  );
}

describe("print wording — the Step 0 delta check, pinned", () => {
  it("the spec's field set is the schema's wording keys minus the retired leaf — 26 fields + nonVatLabel", () => {
    // Tax-category build (named deliberate delta, see the header):
    // the schema keeps all 27 keys (the leaf is retained, ignored);
    // the spec renders 26 — every key except the retired nonVatLabel,
    // which posts via the host hiddenFields instead (parity legs
    // below prove the posted map is unchanged).
    const specNames = WORDING_SPEC.components
      .map((c) => c.props?.name)
      .filter((n): n is string => typeof n === "string")
      .sort();
    const schemaKeys = Object.keys(settingsSections.wording.shape).sort();
    expect(schemaKeys).toHaveLength(27);
    expect(specNames).toHaveLength(26);
    expect(specNames).toEqual(schemaKeys.filter((k) => k !== "nonVatLabel"));
  });

  it("the spec's only action is the existing wording save (the §9.4 fence)", () => {
    expect(Object.keys(WORDING_SPEC.actions)).toEqual(["wording.save"]);
    expect(WORDING_SPEC.actions["wording.save"]!.handler).toContain("saveSettingsAction('wording')");
    // No print-section or version-line node exists in the spec.
    const serialized = JSON.stringify(WORDING_SPEC);
    expect(serialized).not.toContain("policyVersionLine");
    expect(serialized).not.toContain('"print"');
  });
});

describe("print wording — parity", () => {
  it("the conventional card posts baseVersionId + the 27 stored values", () => {
    const posted = extractFormFields(conventionalWording(WORDING));
    expect(posted.get("baseVersionId")).toEqual([VERSION_ID]);
    expect(posted.size).toBe(28);
    for (const [name, value] of Object.entries(WORDING)) {
      expect(posted.get(name), `posts ${name}`).toEqual([String(value)]);
    }
  });

  it("the spec card posts the identical map, and its only submit is the bar's", () => {
    const html = specWording(WORDING);
    const posted = extractFormFields(html);
    const conventional = extractFormFields(conventionalWording(WORDING));
    expect(posted).toEqual(conventional);
    expectNoTopSave(html);
    expect(html).toContain("Saves Print wording only");
  });

  it("the posted map coerces through the real parser + schema to the stored wording", () => {
    const posted = extractFormFields(specWording(WORDING));
    const value = settingsValueFromForm("wording", getter(posted));
    expect(settingsSections.wording.parse(value)).toEqual(WORDING);
  });
});

// ------------------------------------------------------------- documents

const NUMBERING: Settings["numbering"] = {
  ...DEFAULT_SETTINGS.numbering,
  quote: { ...DEFAULT_SETTINGS.numbering.quote, resetYearly: false },
  lead: { ...DEFAULT_SETTINGS.numbering.lead, padding: 6 },
};
const DOCUMENTS: Settings["documents"] = { expiryWarningDays: 30 };

describe("numbering — adoption parity (bespoke host + StickySaveBar)", () => {
  function renderNumbering(): string {
    return renderToStaticMarkup(
      createElement(NumberingForm, {
        label: SETTINGS_LABELS.numbering,
        versionId: VERSION_ID,
        action: noopAction,
        numbering: NUMBERING,
        taxYear: 2026,
      }),
    );
  }

  it("posts baseVersionId + every doc's prefix/padding/resetYearly, nothing else", () => {
    const posted = extractFormFields(renderNumbering());
    const golden = new Map<string, string[]>([["baseVersionId", [VERSION_ID]]]);
    for (const d of NUMBERED_DOCS) {
      const f = NUMBERING[d.key];
      golden.set(`${d.key}.prefix`, [f.prefix]);
      golden.set(`${d.key}.padding`, [String(f.padding)]);
      golden.set(`${d.key}.resetYearly`, f.resetYearly ? ["false", "true"] : ["false"]);
    }
    expectGolden(posted, golden);
  });

  it("the posted map coerces through the real parser + schema to the stored numbering", () => {
    const posted = extractFormFields(renderNumbering());
    const value = settingsValueFromForm("numbering", getter(posted));
    expect(settingsSections.numbering.parse(value)).toEqual(NUMBERING);
  });

  it("the only submit button is the save bar's, labelled with the numbering scope", () => {
    const html = renderNumbering();
    expect((html.match(/type="submit"/g) ?? []).length).toBe(1);
    expect(html).toContain('class="sticky-save-bar"');
    expect(html).toContain("Saves Numbering only");
    const topbar = html.slice(html.indexOf("edit-topbar"), html.indexOf("numbering-settings-wrap"));
    expect(topbar).not.toContain("<button");
  });

  it("the spec of record names every numbered doc, pinned against NUMBERED_DOCS", () => {
    const groups = NUMBERING_SPEC.components.filter((c) => c.component === "FieldGroup");
    expect(groups.map((g) => g.props?.legend).sort()).toEqual(NUMBERED_DOCS.map((d) => d.label).sort());
    expect(groups.map((g) => g.props?.root).sort()).toEqual(
      NUMBERED_DOCS.map((d) => `/numbering/${d.key}`).sort(),
    );
  });
});

describe("business documents — parity", () => {
  function conventionalDocuments(d: Settings["documents"]): string {
    return renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Business documents",
        label: SETTINGS_LABELS.documents,
        versionId: VERSION_ID,
        action: noopAction,
        fields: [
          {
            name: "expiryWarningDays",
            label: "Show \"Expires in N days\" from",
            kind: "number",
            value: d.expiryWarningDays,
            suffix: "days before expiry",
          },
        ],
      }),
    );
  }

  function specDocuments(d: Settings["documents"]): string {
    return renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Business documents",
        label: SETTINGS_LABELS.documents,
        versionId: VERSION_ID,
        action: noopAction,
        spec: DOCUMENTS_TAB_SPEC,
        model: documentsModel(d),
      }),
    );
  }

  it("both post the golden map; the spec card's only submit is the bar's", () => {
    const golden = new Map<string, string[]>([
      ["baseVersionId", [VERSION_ID]],
      ["expiryWarningDays", ["30"]],
    ]);
    expectGolden(extractFormFields(conventionalDocuments(DOCUMENTS)), golden);
    const html = specDocuments(DOCUMENTS);
    expectGolden(extractFormFields(html), golden);
    expectNoTopSave(html);
    expect(html).toContain("Saves Business documents only");
  });

  it("the posted map coerces through the real parser + schema", () => {
    const posted = extractFormFields(specDocuments(DOCUMENTS));
    const value = settingsValueFromForm("documents", getter(posted));
    expect(settingsSections.documents.parse(value)).toEqual(DOCUMENTS);
  });
});

// ------------------------------------------------------------- quote defaults + collections (the sweep)

const QUOTES: Settings["quotes"] = { defaultValidityDays: 15, quoteTerms: "Payment due within 30 days of invoice." };
const COLLECTIONS: Settings["collections"] = DEFAULT_SETTINGS.collections;

describe("quote defaults — parity (consistency sweep conversion)", () => {
  function conventionalQuotes(q: Settings["quotes"]): string {
    return renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Quote defaults",
        label: SETTINGS_LABELS.quotes,
        versionId: VERSION_ID,
        action: noopAction,
        fields: [
          { name: "defaultValidityDays", label: "Quotes are valid for", kind: "number", value: q.defaultValidityDays, suffix: "days" },
          { name: "quoteTerms", label: "Default quote terms & conditions", kind: "textarea", value: q.quoteTerms },
        ],
      }),
    );
  }

  function specQuotes(q: Settings["quotes"]): string {
    return renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Quote defaults",
        label: SETTINGS_LABELS.quotes,
        versionId: VERSION_ID,
        action: noopAction,
        spec: QUOTE_DEFAULTS_TAB_SPEC,
        model: quotesModel(q, q.quoteTerms),
      }),
    );
  }

  it("both post the golden map; the spec card's only submit is the bar's", () => {
    const golden = new Map<string, string[]>([
      ["baseVersionId", [VERSION_ID]],
      ["defaultValidityDays", ["15"]],
      ["quoteTerms", [QUOTES.quoteTerms]],
    ]);
    expectGolden(extractFormFields(conventionalQuotes(QUOTES)), golden);
    const html = specQuotes(QUOTES);
    expectGolden(extractFormFields(html), golden);
    expectNoTopSave(html);
    expect(html).toContain("Saves Quote defaults only");
  });

  it("the posted map coerces through the real parser + schema", () => {
    const posted = extractFormFields(specQuotes(QUOTES));
    const value = settingsValueFromForm("quotes", getter(posted));
    expect(settingsSections.quotes.parse(value)).toEqual(QUOTES);
  });
});

describe("collections — parity (consistency sweep conversion)", () => {
  function conventionalCollections(c: Settings["collections"]): string {
    return renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Collections",
        label: SETTINGS_LABELS.collections,
        versionId: VERSION_ID,
        action: noopAction,
        fields: [
          {
            name: "overdueGraceDays",
            label: "Overdue grace days",
            kind: "number",
            value: c.overdueGraceDays,
            hint: "Days after due date before a balance is marked overdue.",
            suffix: "days",
          },
        ],
      }),
    );
  }

  function specCollections(c: Settings["collections"]): string {
    return renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Collections",
        label: SETTINGS_LABELS.collections,
        versionId: VERSION_ID,
        action: noopAction,
        spec: COLLECTIONS_TAB_SPEC,
        model: collectionsModel(c),
      }),
    );
  }

  it("both post the golden map; the spec card's only submit is the bar's", () => {
    const golden = new Map<string, string[]>([
      ["baseVersionId", [VERSION_ID]],
      ["overdueGraceDays", [String(COLLECTIONS.overdueGraceDays)]],
    ]);
    expectGolden(extractFormFields(conventionalCollections(COLLECTIONS)), golden);
    const html = specCollections(COLLECTIONS);
    expectGolden(extractFormFields(html), golden);
    expectNoTopSave(html);
    expect(html).toContain("Saves Collections only");
  });

  it("the posted map coerces through the real parser + schema", () => {
    const posted = extractFormFields(specCollections(COLLECTIONS));
    const value = settingsValueFromForm("collections", getter(posted));
    expect(settingsSections.collections.parse(value)).toEqual(COLLECTIONS);
  });

  it("the row hint renders as a block (the sweep's 'daysDays' catch)", () => {
    // Collections is the first spec field carrying BOTH a NumberField
    // suffix and a FieldRow hint: rendered inline, the hint ran
    // straight on from the suffix ("daysDays after due date…"). The
    // renderer's hint is a block div with the conventional .hint
    // styling, like the conventional field's own hint div.
    const render = readFileSync("src/lib/settings/catalog/render.tsx", "utf8");
    expect(render).toContain('<div className="hint">{hint}</div>');
    const html = specCollections(COLLECTIONS);
    expect(html).toContain('<div class="hint">Days after due date before a balance is marked overdue.</div>');
  });
});

// ------------------------------------------------------------- payment term presets (census card)

const PRESETS: Settings["lists"]["paymentTermPresets"] = [
  { name: "COD", text: "COD", active: true },
  { name: "Net 30", text: "Net 30 (approved accounts only)", active: false },
];

describe("payment term presets — adoption parity (bespoke host + StickySaveBar)", () => {
  function renderPresets(): string {
    return renderToStaticMarkup(
      createElement(PaymentTermPresetsForm, {
        presets: PRESETS,
        versionId: VERSION_ID,
        action: noopAction,
      }),
    );
  }

  it("posts baseVersionId + the rows JSON, nothing else", () => {
    const posted = extractFormFields(renderPresets());
    expectGolden(
      posted,
      new Map<string, string[]>([
        ["baseVersionId", [VERSION_ID]],
        ["rows", [JSON.stringify(PRESETS)]],
      ]),
    );
  });

  it("the only submit button is the save bar's, with the presets scope label", () => {
    const html = renderPresets();
    expect((html.match(/type="submit"/g) ?? []).length).toBe(1);
    expect(html).toContain('class="sticky-save-bar"');
    expect(html).toContain("Saves Payment term presets only");
    const topbar = html.slice(html.indexOf("edit-topbar"), html.indexOf("table-wrap"));
    expect(topbar).not.toContain("<button");
    // The bottom Add-preset action row (the FormActions pattern's
    // local shape) is still there, and it is not a submit.
    expect(html).toContain("Add preset");
  });

  it("the spec of record carries the shipped table columns and the one save action", () => {
    const table = PAYMENT_TERM_PRESETS_SPEC.components.find((c) => c.component === "DataTable")!;
    const columns = (table.props?.columns ?? []) as { label: string }[];
    expect(columns.map((c) => c.label)).toEqual(["Name", "Terms text it fills in", "Active"]);
    expect(PAYMENT_TERM_PRESETS_SPEC.actions["presets.save"]!.handler).toContain(
      "savePaymentTermPresetsAction",
    );
  });
});

// ------------------------------------------------------------- api keys

describe("api keys — spec of record + O3", () => {
  it("the spec's Scopes group lists every API_SCOPES entry, labels verbatim", () => {
    const toggles = API_KEYS_SPEC.components.filter((c) => c.component === "ToggleRow");
    expect(toggles).toHaveLength(API_SCOPES.length);
    expect(toggles.map((t) => t.props?.label)).toEqual(API_SCOPES.map((s) => s.label));
    // The leads/store scopes PR 0's spec named are present.
    const serialized = JSON.stringify(API_KEYS_SPEC);
    for (const scope of ["leads:write", "leads:read", "store:read"]) {
      expect(serialized).toContain(scope);
    }
  });

  it("the spec binds only the key prefix — never a full key or token", () => {
    const serialized = JSON.stringify(API_KEYS_SPEC);
    expect(serialized).toContain("keyPrefix");
    expect(serialized).not.toContain("fullKey");
    expect(serialized).not.toContain("token");
  });

  it("O3: the explanation lives in the card only; the intro help is one line", () => {
    const page = readFileSync("src/app/(app)/settings/page.tsx", "utf8");
    const tab = readFileSync("src/app/(app)/settings/ApiKeysTab.tsx", "utf8").replace(/\s+/g, " ");
    // The card keeps the full explanation (once).
    expect(tab.match(/can never move money or send email/g)).toHaveLength(1);
    // The intro help no longer repeats the card's two claims.
    const helpLine = page.split("\n").find((l) => l.includes('"api-keys"')) ?? "";
    expect(helpLine).toContain("Keys for other software using /api/v1.");
    expect(helpLine).not.toContain("shown once");
    expect(helpLine).not.toContain("API / Bot user");
    // The spec's InlineNote carries the same explanation as the card.
    const note = API_KEYS_SPEC.components.find((c) => c.component === "InlineNote")!;
    expect(String(note.props?.text)).toContain("can never move money or send email");
  });

  it("the card's chrome matches the section's other cards (shell consistency)", () => {
    const tab = readFileSync("src/app/(app)/settings/ApiKeysTab.tsx", "utf8");
    expect(tab).toContain('className="card settings-section"');
    expect(tab).toContain('className="settings-section-title"');
  });
});

// ------------------------------------------------- cold-review fixes

describe("cold-review fixes — the bespoke bars key on their OWN saves", () => {
  it("Numbering + Presets bars are keyed by their own save count, never the page-global version id", () => {
    // PR 4's scenario hunt settled this for the spec cards; the
    // PR 10 cold review caught the version-id keying on the two
    // bespoke hosts: another card's save would reset the bar over
    // unsaved edits, and a "Nothing changed." save would never
    // reset it. The mechanism is SettingsForm's: count this form's
    // completed saves (pending → ok) and key the bar by the count.
    for (const f of ["NumberingForm.tsx", "PaymentTermPresetsForm.tsx"]) {
      const src = readFileSync(`src/app/(app)/settings/${f}`, "utf8");
      expect(src, f).toContain("key={saveCount}");
      expect(src, f).not.toContain("key={versionId}");
      expect(src, f).toContain("wasPending.current && !pending && state.ok");
    }
  });

  it("Presets re-syncs its rows only after its OWN save (never on another card's version)", () => {
    const src = readFileSync("src/app/(app)/settings/PaymentTermPresetsForm.tsx", "utf8");
    expect(src).not.toContain("seenVersion");
    expect(src).toContain("seenSaveCount");
  });

  it("spec number inputs carry step=\"any\", like the conventional inputs they replace", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsForm, {
        title: "Collections",
        label: SETTINGS_LABELS.collections,
        versionId: VERSION_ID,
        action: noopAction,
        spec: COLLECTIONS_TAB_SPEC,
        model: collectionsModel(COLLECTIONS),
      }),
    );
    expect(html).toContain('step="any"');
  });
});
