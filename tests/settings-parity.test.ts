/**
 * Render-parity harness proofs (Settings plan §8 PR 1; parity rule §8).
 *
 * Two surfaces render BOTH ways — conventional component and catalog
 * spec — from the same fixture, and the harness compares what a
 * browser would post (form fields) and what a person would read
 * (visible text):
 *
 * 1. The Approval rules card: a conventional SettingsForm (number
 *    fields) vs the spec form (NumberField + the new MoneyField). The
 *    spec side must post the same values for the same fields — the
 *    MoneyField's hidden raw-peso input is what makes the money fields
 *    post identically ("500000", not "500,000").
 * 2. The Users list (the §6.1 surface) in BOTH RecordList views —
 *    Card rows (a) and Compact (b), the Compact view-state proof of
 *    PR #538 debt (f): the conventional RecordList and the
 *    spec-rendered one read the same view state (the URL param, the
 *    host-owned mechanism of debt (a)) and read identically.
 *
 * The users parity spec is the §6.1 spec with the intro and Access
 * review nodes omitted — those are host/intro content, not list
 * content; the list subtree (list/row/chips/menu) is §6.1 verbatim.
 *
 * The form-state survival check (§3) has two legs: the structural pins
 * at the bottom of this file (fields render uncontrolled; surface
 * roots key by spec node id, never by model content) and a browser
 * proof on the desk (type into a spec-rendered card, force a model
 * update, the typed values survive) recorded in the PR.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ params: new URLSearchParams("view=a") }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => nav.params,
}));

import { RecordList, type RecordItem } from "@/components/RecordList";
import { SettingsForm } from "@/app/(app)/settings/SettingsForm";
import type { FormState } from "@/lib/validation/forms";
import { SpecSurface } from "@/lib/settings/catalog/render";
import type { SurfaceSpec } from "@/lib/settings/catalog/catalog";
import { USERS_SPEC } from "@/lib/settings/catalog/specs/users";
import { extractFormFields, extractText } from "./settings-parity-harness";

const noopAction = async (): Promise<FormState> => ({ ok: true });

// ---------------------------------------------------------------- approval

const APPROVAL_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.approval",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Approval rules" },
      children: ["f-margin", "f-total", "f-po", "save"],
    },
    {
      id: "f-margin",
      component: "FieldRow",
      props: { label: "Needs approval if margin is below" },
      children: ["f-margin-in"],
    },
    {
      id: "f-margin-in",
      component: "NumberField",
      props: { name: "marginBelowPct", value: { path: "/approval/marginBelowPct" }, suffix: "%" },
    },
    {
      id: "f-total",
      component: "FieldRow",
      props: { label: "Needs approval if total is above" },
      children: ["f-total-in"],
    },
    {
      id: "f-total-in",
      component: "MoneyField",
      props: { name: "totalAbove", value: { path: "/approval/totalAbove" }, currency: "PHP" },
    },
    {
      id: "f-po",
      component: "FieldRow",
      props: { label: "Needs approval if a PO total is above" },
      children: ["f-po-in"],
    },
    {
      id: "f-po-in",
      component: "MoneyField",
      props: { name: "poTotalAbove", value: { path: "/approval/poTotalAbove" }, currency: "PHP" },
    },
    {
      id: "save",
      component: "StickySaveBar",
      props: { scopeLabel: "Saves Approval rules only", action: "settings.save" },
    },
  ],
  dataModel: { approval: { path: "/approval" } },
  actions: { "settings.save": { handler: "saveSettingsAction (existing)" } },
};

const approvalModel = { approval: { marginBelowPct: 20, totalAbove: 500000, poTotalAbove: 100000 } };

describe("parity: Approval rules card (form fields)", () => {
  const conventional = renderToStaticMarkup(
    createElement(
      "form",
      null,
      createElement(SettingsForm, {
        title: "Approval rules",
        label: "approval",
        versionId: "v-test",
        action: noopAction,
        fields: [
          { name: "marginBelowPct", label: "Needs approval if margin is below", kind: "number", value: 20, suffix: "%" },
          { name: "totalAbove", label: "Needs approval if total is above", kind: "number", value: 500000 },
          { name: "poTotalAbove", label: "Needs approval if a PO total is above", kind: "number", value: 100000 },
        ],
      }),
    ),
  );
  const specHtml = renderToStaticMarkup(
    createElement("form", null, createElement(SpecSurface, { spec: APPROVAL_SPEC, model: approvalModel })),
  );

  it("posts the same values for the card's fields, money included", () => {
    const a = extractFormFields(conventional);
    const b = extractFormFields(specHtml);
    for (const name of ["marginBelowPct", "totalAbove", "poTotalAbove"]) {
      expect(b.get(name), `spec side posts ${name}`).toEqual(a.get(name));
    }
    expect(b.get("totalAbove")).toEqual(["500000"]);
    expect(b.get("poTotalAbove")).toEqual(["100000"]);
  });

  it("posts no field the conventional card does not post", () => {
    const a = extractFormFields(conventional);
    const b = extractFormFields(specHtml);
    for (const name of b.keys()) {
      expect(a.has(name), `spec-only field ${name}`).toBe(true);
    }
  });

  it("shows the same card title and field labels", () => {
    const text = extractText(specHtml);
    expect(text).toContain("Approval rules");
    expect(text).toContain("Needs approval if margin is below");
    expect(text).toContain("Needs approval if a PO total is above");
    expect(text).toContain("Saves Approval rules only");
  });
});

// ---------------------------------------------------------------- users list

type RowFixture = RecordItem & { email: string };

const userRows: RowFixture[] = [
  {
    id: "u1",
    href: "/settings/users/u1",
    inactive: false,
    avatarName: "Ana Santos",
    title: "Ana Santos",
    subtitle: "ana@example.com",
    email: "ana@example.com",
    chips: [
      { label: "Admin", tone: "grey" },
      { label: "Can see costs", tone: "blue" },
      { label: "Active", tone: "green" },
    ],
    meta: [
      { label: "Role", value: "Admin" },
      { label: "Email", value: "ana@example.com" },
      { label: "Costs", value: "Yes" },
    ],
    menuItems: [{ label: "Edit user", href: "/settings/users/u1" }],
    sortValues: { name: "Ana Santos", roles: "Admin", costs: 0, status: 0 },
  },
  {
    id: "u2",
    href: "/settings/users/u2",
    inactive: false,
    avatarName: "Ben Reyes",
    title: "Ben Reyes",
    subtitle: "ben@example.com",
    email: "ben@example.com",
    chips: [
      { label: "Staff", tone: "grey" },
      { label: "Cost hidden", tone: "grey" },
      { label: "Invited", tone: "blue" },
    ],
    meta: [
      { label: "Role", value: "Staff" },
      { label: "Email", value: "ben@example.com" },
      { label: "Costs", value: "No" },
    ],
    menuItems: [{ label: "Edit user", href: "/settings/users/u2" }],
    sortValues: { name: "Ben Reyes", roles: "Staff", costs: 1, status: 0 },
  },
  {
    id: "u3",
    href: "/settings/users/u3",
    inactive: true,
    avatarName: "Cora Diaz",
    title: "Cora Diaz",
    subtitle: "cora@example.com",
    email: "cora@example.com",
    chips: [
      { label: "Staff", tone: "grey" },
      { label: "Cost hidden", tone: "grey" },
      { label: "Turned off", tone: "red" },
    ],
    meta: [
      { label: "Role", value: "Staff" },
      { label: "Email", value: "cora@example.com" },
      { label: "Costs", value: "No" },
    ],
    menuItems: [{ label: "Edit user", href: "/settings/users/u3" }],
    sortValues: { name: "Cora Diaz", roles: "Staff", costs: 1, status: 1 },
  },
];

const usersModel = {
  users: {
    view: "a",
    items: userRows.map((u) => ({
      id: u.id,
      name: u.title,
      email: u.email,
      inactive: u.inactive,
      chips: u.chips,
      meta: u.meta,
      sortValues: u.sortValues,
    })),
  },
};

const LIST_ONLY_SPEC: SurfaceSpec = {
  ...USERS_SPEC,
  surface: "settings.users.list-parity",
  components: USERS_SPEC.components.filter((c) => ["list", "row", "chips", "menu"].includes(c.id)),
};

const SORT_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "roles", label: "Role" },
  { key: "costs", label: "Costs" },
  { key: "status", label: "Status" },
];

describe("parity: Users list, Card rows view (a)", () => {
  it("reads identically, conventional vs spec", () => {
    nav.params = new URLSearchParams("view=a");
    const conventional = renderToStaticMarkup(
      createElement(RecordList, {
        listKey: "users",
        label: "Users",
        items: userRows,
        sortColumns: SORT_COLUMNS,
        defaultSortKey: "name",
      }),
    );
    const specHtml = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec: LIST_ONLY_SPEC,
        model: usersModel,
        actionHrefs: { "users.edit": "/settings/users/{id}" },
      }),
    );
    expect(extractText(specHtml)).toBe(extractText(conventional));
  });
});

describe("parity: Users list, Compact view (b) — the view-state proof", () => {
  it("reads identically, conventional vs spec", () => {
    nav.params = new URLSearchParams("view=b");
    const conventional = renderToStaticMarkup(
      createElement(RecordList, {
        listKey: "users",
        label: "Users",
        items: userRows,
        sortColumns: SORT_COLUMNS,
        defaultSortKey: "name",
      }),
    );
    const specHtml = renderToStaticMarkup(
      createElement(SpecSurface, {
        spec: LIST_ONLY_SPEC,
        model: usersModel,
        actionHrefs: { "users.edit": "/settings/users/{id}" },
      }),
    );
    const text = extractText(specHtml);
    expect(text).toBe(extractText(conventional));
    expect(text).toContain("Ana Santos");
    expect(text).toContain("Cora Diaz");
  });
});

// ---------------------------------------------------------------- MoneyField edges

import { MoneyField } from "@/lib/settings/catalog/components";

describe("MoneyField: an unparseable model value is preserved, never silently emptied", () => {
  it("posts the legacy value back unchanged", () => {
    const html = renderToStaticMarkup(
      createElement(MoneyField, { name: "totalAbove", defaultValue: 10.005 }),
    );
    const fields = extractFormFields(html);
    expect(fields.get("totalAbove")).toEqual(["10.005"]);
  });

  it("posts the raw peso string for an exact value", () => {
    const html = renderToStaticMarkup(
      createElement(MoneyField, { name: "totalAbove", defaultValue: 3000000 }),
    );
    expect(extractFormFields(html).get("totalAbove")).toEqual(["3000000"]);
  });
});

// ---------------------------------------------------------------- survival pins

describe("form-state survival (§3) — structural pins", () => {
  const render = readFileSync("src/lib/settings/catalog/render.tsx", "utf8");
  const components = readFileSync("src/lib/settings/catalog/components.tsx", "utf8");

  it("field wrappers render uncontrolled (defaultValue / defaultChecked)", () => {
    expect(render).toContain("defaultValue");
    expect(render).toContain("defaultChecked");
    // No catalog field input takes its value from the model at render
    // time (MoneyField's component-owned hidden input is the one
    // documented exception, and it lives in components.tsx).
    expect(render).not.toMatch(/<input[^>]*\bvalue=\{resolve/);
  });

  it("surface roots key by spec node id, never by model content", () => {
    expect(render).toContain("key={c.id}");
    expect(components).not.toContain("key={");
  });
});
