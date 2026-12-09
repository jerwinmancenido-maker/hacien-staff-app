/**
 * Settings catalog foundation (PR 1) — the spec-validation suite.
 *
 * PR 0's tests/settings-catalog.test.ts proves the spike rules on the
 * §6.1 Users spec. This file proves the PR 1 hardening (PR #538's
 * recorded foundation debt) on the full 32-entry catalog:
 * - the census is exactly §5's 32, including the 7 new components;
 * - the §6.2 withholding and §6.3 booklet specs validate clean;
 * - the scenario hunt's M-1 family now bites: wildcard grammar,
 *   unexpanded "{group}" parameterisation, children cycles, row
 *   templates outside their parents, a list without its template,
 *   LinkedGroupToggle cross-references, FieldGroup roots;
 * - action references are recognised by the catalog's prop schemas
 *   (a FormActions cancelAction is checked; the spike's literal
 *   "action"-key scan would have missed it);
 * - prototype-chain names are unregistered names (Object.hasOwn);
 * - the style denylist is normalised — a DataTable column's
 *   "Class-Name" is caught like a top-level style key.
 */
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ params: new URLSearchParams("view=a") }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => nav.params,
}));
import {
  SETTINGS_CATALOG,
  type SpecComponent,
  type SurfaceSpec,
} from "@/lib/settings/catalog/catalog";
import { validateSpec } from "@/lib/settings/catalog/validate";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { USERS_SPEC } from "@/lib/settings/catalog/specs/users";
import { BOOKLET_SPEC } from "@/lib/settings/catalog/specs/booklet";
import { WITHHOLDING_SPEC } from "@/lib/settings/catalog/specs/withholding";
import { taxYearSpec, taxYearTabSpec } from "@/lib/settings/catalog/specs/tax-year";
import { TAX_CALENDAR_SPEC } from "@/lib/settings/catalog/specs/tax-calendar";
import { featuresSpec, featuresTabSpec } from "@/lib/settings/catalog/specs/features";
import { ALERTS_SPEC, ALERTS_TAB_SPEC } from "@/lib/settings/catalog/specs/alerts";
import { IDENTITY_SPEC, IDENTITY_TAB_SPEC } from "@/lib/settings/catalog/specs/identity";
import { PRINT_SPEC } from "@/lib/settings/catalog/specs/print";
import { approvalSpec, approvalTabSpec } from "@/lib/settings/catalog/specs/approval";
import { LISTS_SPEC, LISTS_TAB_SPEC } from "@/lib/settings/catalog/specs/lists";
import { AUDIT_LOG_SPEC, CHANGELOG_SPEC } from "@/lib/settings/catalog/specs/audit";
import { WORDING_SPEC, WORDING_TAB_SPEC } from "@/lib/settings/catalog/specs/wording";
import { DOCUMENTS_SPEC, DOCUMENTS_TAB_SPEC, NUMBERING_SPEC } from "@/lib/settings/catalog/specs/documents";
import { API_KEYS_SPEC } from "@/lib/settings/catalog/specs/api-keys";
import { PAYMENT_TERM_PRESETS_SPEC } from "@/lib/settings/catalog/specs/presets";
import { QUOTE_DEFAULTS_SPEC, QUOTE_DEFAULTS_TAB_SPEC } from "@/lib/settings/catalog/specs/quote-defaults";
import { COLLECTIONS_SPEC, COLLECTIONS_TAB_SPEC } from "@/lib/settings/catalog/specs/collections";

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function specWith(components: SpecComponent[], extra?: Partial<SurfaceSpec>): SurfaceSpec {
  return {
    protocolVersion: "1.0",
    surface: "test.surface",
    components,
    dataModel: {
      booklet: { path: "/booklet" },
      users: { path: "/users" },
      approval: { path: "/approval" },
    },
    actions: { "a.b": { handler: "existing" } },
    ...extra,
  };
}

const issuesText = (spec: SurfaceSpec): string => validateSpec(spec, SETTINGS_CATALOG).join("\n");

describe("the §5 census", () => {
  it("registers exactly the 32 catalogued components", () => {
    const names = Object.keys(SETTINGS_CATALOG).sort();
    expect(names).toEqual(
      [
        "BreadcrumbTrail", "ChipSet", "CollapsiblePanel", "DataTable", "DestructiveButton",
        "DiffRow", "FieldGroup", "FieldRow", "FileInput", "FormActions", "InlineNote",
        "LinesField", "LinkedGroupToggle", "ListPager", "MaskedField", "MoneyField",
        "NumberField", "PrimaryButton", "PrimaryCell", "PreviewPane", "RecordList",
        "RowMenu", "SecondaryButton", "SectionIntro", "SectionNav", "SelectField",
        "SettingsCard", "SettingsShell", "SmallButton", "StickySaveBar", "TextField",
        "ToggleRow",
      ].sort(),
    );
  });
});

describe("the plan's specs validate clean", () => {
  it("§6.1 Users", () => {
    expect(validateSpec(USERS_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.2 Withholding (HIGH RISK surface)", () => {
    expect(validateSpec(WITHHOLDING_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Tax year (full + the tab spec the page renders)", () => {
    expect(validateSpec(taxYearSpec([2025, 2026, 2027], 2026, "Now ₱3,000,000.00"), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(taxYearTabSpec([2025, 2026, 2027], 2026, "Now ₱3,000,000.00"), SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Tax calendar", () => {
    expect(validateSpec(TAX_CALENDAR_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.3 Booklet, expanded per group", () => {
    expect(validateSpec(BOOKLET_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Features (full + the tab spec the page renders)", () => {
    expect(validateSpec(featuresSpec("ACME"), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(featuresTabSpec("ACME"), SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Email alerts (full + tab)", () => {
    expect(validateSpec(ALERTS_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(ALERTS_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 App identity (full + tab)", () => {
    expect(validateSpec(IDENTITY_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(IDENTITY_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Print & company (document of record for the bespoke host, PR 7)", () => {
    expect(validateSpec(PRINT_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Approval rules (full + the tab spec the page renders; HIGH RISK surface, PR 8)", () => {
    expect(validateSpec(approvalSpec("Now ₱500,000.00", "At ₱100,000.00 or less"), SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(approvalTabSpec("Now ₱500,000.00", "At ₱100,000.00 or less"), SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Lists (full + the tab spec the page renders, PR 8)", () => {
    expect(validateSpec(LISTS_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(LISTS_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("§6.4 Audit log + Settings change log (documents of record for the bespoke hosts, PR 9)", () => {
    expect(validateSpec(AUDIT_LOG_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(CHANGELOG_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("PR 10 Print wording (full + the tab spec the page renders; §9.4 fence — shell only)", () => {
    expect(validateSpec(WORDING_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(WORDING_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("PR 10 Documents: Business documents (full + tab) and Numbering (document of record)", () => {
    expect(validateSpec(DOCUMENTS_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(DOCUMENTS_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(NUMBERING_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("PR 10 API keys (document of record for the bespoke host)", () => {
    expect(validateSpec(API_KEYS_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("PR 10 Payment term presets (document of record for the bespoke host)", () => {
    expect(validateSpec(PAYMENT_TERM_PRESETS_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
  it("PR 10 Quote defaults + Collections (full + the tab specs the page renders)", () => {
    expect(validateSpec(QUOTE_DEFAULTS_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(QUOTE_DEFAULTS_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(COLLECTIONS_SPEC, SETTINGS_CATALOG)).toEqual([]);
    expect(validateSpec(COLLECTIONS_TAB_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });
});

describe("the PR 4 specs bite under mutation (rule 2)", () => {
  it("alerts: dropping the save bar's scopeLabel is caught", () => {
    const spec = clone(ALERTS_SPEC);
    const bar = spec.components.find((c) => c.component === "StickySaveBar")!;
    delete bar.props!.scopeLabel;
    expect(issuesText(spec)).toContain('missing required prop "scopeLabel"');
  });
  it("features: pointing the bar at an undeclared action is caught", () => {
    const spec = featuresSpec("ACME");
    const bar = spec.components.find((c) => c.component === "StickySaveBar")!;
    bar.props!.action = "features.nope";
    expect(issuesText(spec)).toContain('action "features.nope" is not declared');
  });
  it("identity: dropping a FieldRow label is caught", () => {
    const spec = clone(IDENTITY_SPEC);
    const row = spec.components.find((c) => c.component === "FieldRow")!;
    delete row.props!.label;
    expect(issuesText(spec)).toContain('missing required prop "label"');
  });
});

describe("rule 2 bites (plan §8 PR 1 proof)", () => {
  it("fails on a deliberately non-catalog component name", () => {
    const spec = specWith([{ id: "x", component: "DataGrid", props: {} }]);
    expect(issuesText(spec)).toContain('"DataGrid" is not in the catalog');
  });

  it("fails on a prototype-chain component name", () => {
    const spec = specWith([{ id: "x", component: "constructor", props: {} }]);
    expect(issuesText(spec)).toContain('"constructor" is not in the catalog');
  });

  it("fails on a prototype-chain prop name", () => {
    const spec = specWith([
      { id: "x", component: "SettingsCard", props: { title: "T", constructor: "x" } },
    ]);
    expect(issuesText(spec)).toContain('prop "constructor" is not catalogued');
  });
});

describe("binding grammar (M-1: wildcards and parameterisation)", () => {
  const usersWithBinding = (path: string): SurfaceSpec => {
    const spec = clone(USERS_SPEC);
    const row = spec.components.find((c) => c.id === "row")!;
    (row.props!.name as { path: string }).path = path;
    return spec;
  };

  it("accepts the shipped single mid-path wildcard", () => {
    expect(validateSpec(usersWithBinding("/users/items/*/name"), SETTINGS_CATALOG)).toEqual([]);
  });
  it("rejects a wildcard fused into a segment", () => {
    expect(issuesText(usersWithBinding("/users/items/foo*/name"))).toContain("whole path segment");
  });
  it("rejects two wildcards in one path", () => {
    expect(issuesText(usersWithBinding("/users/*/items/*/name"))).toContain("at most one wildcard");
  });
  it("rejects a wildcard as the first segment", () => {
    expect(issuesText(usersWithBinding("/*/name"))).toContain("cannot be the first segment");
  });
  it("rejects unexpanded {group} parameterisation", () => {
    const spec = clone(BOOKLET_SPEC);
    const input = spec.components.find((c) => c.id === "gSI/fld-atpNo-in")!;
    (input.props!.value as { path: string }).path = "/booklet/{group}/atpNo";
    expect(issuesText(spec)).toContain("unexpanded parameterisation");
  });
  it("rejects a binding whose root is a prototype-chain name", () => {
    expect(issuesText(usersWithBinding("/constructor/name"))).toContain(
      'root "constructor" is not declared',
    );
  });
});

describe("children graph structure (M-1: cycles, parents, placement)", () => {
  it("rejects a cycle", () => {
    const spec = specWith([
      { id: "a", component: "SettingsCard", props: { title: "A" }, children: ["b"] },
      { id: "b", component: "SettingsCard", props: { title: "B" }, children: ["a"] },
    ]);
    expect(issuesText(spec)).toContain("cycle");
  });

  it("rejects a component with two parents", () => {
    const spec = specWith([
      { id: "a", component: "SettingsCard", props: { title: "A" }, children: ["c"] },
      { id: "b", component: "SettingsCard", props: { title: "B" }, children: ["c"] },
      { id: "c", component: "InlineNote", props: { text: "hi" } },
    ]);
    expect(issuesText(spec)).toContain("two parents");
  });

  it("rejects a row template at the top level", () => {
    const spec = clone(USERS_SPEC);
    const list = spec.components.find((c) => c.id === "list")!;
    list.children = [];
    expect(issuesText(spec)).toContain("cannot sit at the top level");
  });

  it("rejects a list without its row template", () => {
    const spec = specWith([
      {
        id: "list",
        component: "RecordList",
        props: { view: { path: "/users/view" }, sortColumns: ["name"] },
        children: [],
      },
    ]);
    expect(issuesText(spec)).toContain("must carry its PrimaryCell row template");
  });

  it("rejects a ChipSet outside a PrimaryCell", () => {
    const spec = specWith([
      { id: "card", component: "SettingsCard", props: { title: "T" }, children: ["chips"] },
      { id: "chips", component: "ChipSet", props: { chips: { path: "/users/chips" } } },
    ]);
    expect(issuesText(spec)).toContain("belongs inside PrimaryCell");
  });

  it("rejects children on a childless component", () => {
    const spec = specWith([
      { id: "card", component: "SettingsCard", props: { title: "T" }, children: ["chips"] },
      {
        id: "chips",
        component: "ChipSet",
        props: { chips: { path: "/users/chips" } },
        children: ["x"],
      },
      { id: "x", component: "InlineNote", props: { text: "hi" } },
    ]);
    expect(issuesText(spec)).toContain("does not take children");
  });
});

describe("schema-driven action recognition (debt (c))", () => {
  it("checks a FormActions cancelAction against the declared actions", () => {
    const spec = specWith([
      {
        id: "fa",
        component: "FormActions",
        props: { submitLabel: "Save", cancelAction: "ghost.cancel" },
      },
    ]);
    expect(issuesText(spec)).toContain('action "ghost.cancel" is not declared');
  });

  it("checks a StickySaveBar action", () => {
    const spec = specWith([
      { id: "s", component: "StickySaveBar", props: { scopeLabel: "Saves X only", action: "ghost.save" } },
    ]);
    expect(issuesText(spec)).toContain('action "ghost.save" is not declared');
  });

  it("accepts declared actions on every actionRef prop", () => {
    const spec = specWith([
      {
        id: "fa",
        component: "FormActions",
        props: { submitLabel: "Save", submitAction: "a.b", cancelAction: "a.b" },
      },
    ]);
    expect(validateSpec(spec, SETTINGS_CATALOG)).toEqual([]);
  });
});

describe("FieldGroup roots and LinkedGroupToggle references", () => {
  it("rejects a FieldGroup root outside the declared model path", () => {
    const spec = clone(BOOKLET_SPEC);
    const group = spec.components.find((c) => c.id === "gSI")!;
    group.props!.root = "/bookletX/salesInvoice";
    expect(issuesText(spec)).toContain("not declared in the spec dataModel");
  });

  it("rejects a FieldGroup root that does not extend the declared path", () => {
    // The declaration for key "deep" points at /users/deep; a root of
    // /deep/x hangs off the key, not off the declared path.
    const spec = specWith(
      [
        {
          id: "g",
          component: "FieldGroup",
          props: { legend: "G", root: "/deep/x" },
          children: [],
        },
      ],
      { dataModel: { deep: { path: "/users/deep" } } },
    );
    expect(issuesText(spec)).toContain("does not extend the dataModel path");
  });

  it("rejects a LinkedGroupToggle naming a non-FieldGroup", () => {
    const spec = clone(BOOKLET_SPEC);
    const toggle = spec.components.find((c) => c.id === "sameAs")!;
    toggle.props!.sourceGroup = "note";
    expect(issuesText(spec)).toContain("not a FieldGroup");
  });

  it("rejects a LinkedGroupToggle naming a missing group", () => {
    const spec = clone(BOOKLET_SPEC);
    const toggle = spec.components.find((c) => c.id === "sameAs")!;
    toggle.props!.targetGroups = ["gDR", "nope"];
    expect(issuesText(spec)).toContain('names group "nope"');
  });

  it("rejects a LinkedGroupToggle whose source is also its target", () => {
    const spec = clone(BOOKLET_SPEC);
    const toggle = spec.components.find((c) => c.id === "sameAs")!;
    toggle.props!.targetGroups = ["gSI", "gDR"];
    expect(issuesText(spec)).toContain("cannot mirror itself");
  });

  it("rejects linking a field that is not a plain input in the source group", () => {
    const spec = clone(BOOKLET_SPEC);
    const toggle = spec.components.find((c) => c.id === "sameAs")!;
    // isNonVat is a ToggleRow in the same groups — mirroring it would
    // silently do nothing at runtime, so the spec is refused.
    toggle.props!.fields = ["atpNo", "isNonVat"];
    expect(issuesText(spec)).toContain("plain text/number inputs only");
  });

  it("rejects linking a field the source group does not have", () => {
    const spec = clone(BOOKLET_SPEC);
    const toggle = spec.components.find((c) => c.id === "sameAs")!;
    toggle.props!.fields = ["atpNo", "vatNo"];
    expect(issuesText(spec)).toContain("not a field of source group");
  });
});

describe("prop schema discipline", () => {
  it("enforces the MoneyField currency enum", () => {
    const bad = specWith([
      {
        id: "m",
        component: "MoneyField",
        props: { name: "totalAbove", value: { path: "/approval/totalAbove" }, currency: "USD" },
      },
    ]);
    expect(issuesText(bad)).toContain('is not one of PHP');
    const good = specWith([
      {
        id: "m",
        component: "MoneyField",
        props: { name: "totalAbove", value: { path: "/approval/totalAbove" }, currency: "PHP" },
      },
    ]);
    expect(validateSpec(good, SETTINGS_CATALOG)).toEqual([]);
  });

  it("rejects a literal where a binding is catalogued, and a binding where it is not", () => {
    const literal = specWith([
      { id: "t", component: "TextField", props: { name: "atpNo", value: "ATP-1" } },
    ]);
    expect(issuesText(literal)).toContain("expected a binding");
    const bound = specWith([
      { id: "t", component: "TextField", props: { name: { path: "/booklet/x" }, value: { path: "/booklet/x" } } },
    ]);
    expect(issuesText(bound)).toContain("a binding is not catalogued for this prop");
  });

  it("allows bindings on allowBinding string props (SectionIntro title, MaskedField value)", () => {
    const spec = specWith([
      { id: "i", component: "SectionIntro", props: { title: { path: "/users/title" } } },
      {
        id: "mf",
        component: "MaskedField",
        props: { name: "accountNumber", maskedValue: { path: "/booklet/masked" }, revealable: true },
      },
    ]);
    expect(validateSpec(spec, SETTINGS_CATALOG)).toEqual([]);
  });
});

describe("the guard is total: malformed input is an issue, never a throw", () => {
  it("survives a null component entry", () => {
    const spec = specWith([null as never, { id: "n", component: "InlineNote", props: { text: "hi" } }]);
    expect(issuesText(spec)).toContain("malformed");
  });

  it("survives a dataModel entry without a path (FieldGroup root check)", () => {
    const spec = specWith(
      [{ id: "g", component: "FieldGroup", props: { legend: "G", root: "/booklet/x" }, children: [] }],
      { dataModel: { booklet: {} as never } },
    );
    expect(issuesText(spec)).toContain("not declared in the spec dataModel");
  });

  it("survives a null spec and non-array children", () => {
    expect(() => validateSpec(null as never, SETTINGS_CATALOG)).not.toThrow();
    expect(validateSpec(null as never, SETTINGS_CATALOG).length).toBeGreaterThan(0);
    const spec = specWith([
      { id: "card", component: "SettingsCard", props: { title: "T" }, children: "note" as never },
      { id: "note", component: "InlineNote", props: { text: "hi" } },
    ]);
    expect(issuesText(spec)).toContain("children must be an array");
  });

  it("names a twice-listed child as listed twice, not as two parents", () => {
    const spec = specWith([
      { id: "card", component: "SettingsCard", props: { title: "T" }, children: ["note", "note"] },
      { id: "note", component: "InlineNote", props: { text: "hi" } },
    ]);
    expect(issuesText(spec)).toContain('lists child "note" twice');
  });

  it("walks a pathologically deep children chain without overflowing", () => {
    const components: SpecComponent[] = [];
    const depth = 5000;
    for (let i = 0; i < depth; i += 1) {
      components.push({
        id: `n${i}`,
        component: "SettingsCard",
        props: { title: `Card ${i}` },
        children: i + 1 < depth ? [`n${i + 1}`] : [],
      });
    }
    const spec = specWith(components);
    expect(() => validateSpec(spec, SETTINGS_CATALOG)).not.toThrow();
    expect(validateSpec(spec, SETTINGS_CATALOG)).toEqual([]);
  });
});

describe("rule 3 bites, normalised (debt (c))", () => {
  it("catches a styling key inside a DataTable column, in any spelling", () => {
    const spec = clone(WITHHOLDING_SPEC);
    const table = spec.components.find((c) => c.id === "table")!;
    (table.props!.columns as Array<Record<string, unknown>>)[0]!["Class-Name"] = "wide";
    expect(issuesText(spec)).toContain("styling key");
  });

  it("catches font_size as readily as fontSize", () => {
    const spec = specWith([
      { id: "n", component: "InlineNote", props: { text: "hi", font_size: 12 } },
    ]);
    const text = issuesText(spec);
    expect(text).toContain("styling key");
  });
});

describe("binding path hygiene (scenario hunt, round 2)", () => {
  it("refuses dot and prototype segments in bindings", () => {
    for (const path of ["/users/../secret", "/users/./name", "/users/__proto__", "/users/constructor"]) {
      const spec = specWith(
        [{ id: "f", component: "TextField", props: { name: "x", label: "X", value: { path } } }],
        { dataModel: { users: { path: "/users" } } },
      );
      expect(issuesText(spec), path).toContain("plain data keys");
    }
  });

  it("refuses empty segments in bindings", () => {
    const spec = specWith(
      [{ id: "f", component: "TextField", props: { name: "x", label: "X", value: { path: "/users//name" } } }],
      { dataModel: { users: { path: "/users" } } },
    );
    expect(issuesText(spec)).toContain("empty segment");
  });

  it("refuses a non-finite number prop", () => {
    const spec = specWith([
      { id: "f", component: "NumberField", props: { name: "x", label: "X", min: Number.NaN } },
    ]);
    expect(issuesText(spec)).toContain("finite number");
  });

  it("requires the row wildcard in row-template bindings", () => {
    const spec = clone(USERS_SPEC);
    const cell = spec.components.find((c) => c.component === "PrimaryCell")!;
    (cell.props!.name as { path: string }).path = "/users/name";
    expect(issuesText(spec)).toContain("row wildcard");
  });
});

describe("renderer totality: hostile host data renders empty, never crashes", () => {
  it("RecordList rows resolving to a non-array render an empty list", () => {
    const html = renderToStaticMarkup(
      createElement(SpecSurface, { spec: USERS_SPEC, model: { users: { items: { nope: true } } } }),
    );
    expect(html).toContain("record-list");
  });

  it("a null row inside the rows array is skipped, the rest render", () => {
    const model = {
      users: {
        items: [
          null,
          { id: "u1", name: "Ana", email: "ana@example.com", chips: [], sortValues: { name: "Ana" } },
        ],
      },
    };
    const html = renderToStaticMarkup(createElement(SpecSurface, { spec: USERS_SPEC, model }));
    expect(html).toContain("Ana");
  });

  it("DataTable rows resolving to a non-array render an empty table", () => {
    const html = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec: WITHHOLDING_SPEC,
        model: { withholding: { rates: { x: 1 } } },
      }),
    );
    expect(html).toContain("<table");
  });

  it("a chip with an unlisted tone falls back to the default tone", () => {
    const model = {
      users: {
        items: [
          {
            id: "u1",
            name: "Ana",
            email: "ana@example.com",
            chips: [{ label: "Admin", tone: "INJECTED" }],
            sortValues: { name: "Ana" },
          },
        ],
      },
    };
    const html = renderToStaticMarkup(createElement(SpecSurface, { spec: USERS_SPEC, model }));
    expect(html).not.toContain("INJECTED");
    expect(html).toContain("Admin");
  });
});

describe("renderer totality, round 2: null ELEMENTS inside host arrays", () => {
  it("SectionNav skips a null item", () => {
    const spec = specWith(
      [
        {
          id: "nav",
          component: "SectionNav",
          props: { items: { path: "/nav/items" }, activeKey: { path: "/nav/active" } },
        },
      ],
      { dataModel: { nav: { path: "/nav" } } },
    );
    const html = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec,
        model: { nav: { items: [null, { key: "company", label: "Company" }], active: "company" } },
      }),
    );
    expect(html).toContain("Company");
  });

  it("BreadcrumbTrail skips a null crumb", () => {
    const spec = specWith(
      [{ id: "crumbs", component: "BreadcrumbTrail", props: { crumbs: { path: "/nav/crumbs" } } }],
      { dataModel: { nav: { path: "/nav" } } },
    );
    const html = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec,
        model: { nav: { crumbs: [null, { label: "Settings", href: "/settings" }] } },
      }),
    );
    expect(html).toContain("Settings");
  });

  it("SelectField skips a null option", () => {
    const spec = specWith(
      [
        {
          id: "f",
          component: "SelectField",
          props: { name: "choice", options: { path: "/nav/options" } },
        },
      ],
      { dataModel: { nav: { path: "/nav" } } },
    );
    const html = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec,
        model: { nav: { options: [null, { value: "a", label: "Alpha" }] } },
      }),
    );
    expect(html).toContain("Alpha");
  });
});

describe("the guard is total: the caller's spec is never mutated", () => {
  it("validates a deep-frozen spec without throwing", () => {
    const spec = clone(BOOKLET_SPEC);
    const freezeDeep = (v: unknown): void => {
      if (typeof v === "object" && v !== null) {
        Object.values(v).forEach(freezeDeep);
        Object.freeze(v);
      }
    };
    freezeDeep(spec);
    expect(() => validateSpec(spec, SETTINGS_CATALOG)).not.toThrow();
    expect(validateSpec(spec, SETTINGS_CATALOG)).toEqual([]);
  });

  it("reports a frozen spec's malformed children as an issue, not a throw", () => {
    const spec = specWith([
      { id: "card", component: "SettingsCard", props: { title: "T" }, children: "note" as never },
      { id: "note", component: "InlineNote", props: { text: "hi" } },
    ]);
    Object.freeze(spec.components[0]);
    expect(() => validateSpec(spec, SETTINGS_CATALOG)).not.toThrow();
    expect(issuesText(spec)).toContain("children must be an array");
  });
});
