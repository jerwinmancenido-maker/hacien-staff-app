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
import { describe, expect, it } from "vitest";
import {
  SETTINGS_CATALOG,
  type SpecComponent,
  type SurfaceSpec,
} from "@/lib/settings/catalog/catalog";
import { validateSpec } from "@/lib/settings/catalog/validate";
import { USERS_SPEC } from "@/lib/settings/catalog/specs/users";
import { BOOKLET_SPEC } from "@/lib/settings/catalog/specs/booklet";
import { WITHHOLDING_SPEC } from "@/lib/settings/catalog/specs/withholding";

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
  it("§6.3 Booklet, expanded per group", () => {
    expect(validateSpec(BOOKLET_SPEC, SETTINGS_CATALOG)).toEqual([]);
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
