// Settings catalog — PR 0 spike: spec validation + binding resolution.
//
// The validator is the mechanical bite behind A2UI rule 2 (a spec may
// only name catalogued components) and rule 3 (no spec-carried
// styling). These tests prove both on the real §6.1 spec and on
// deliberately broken variants.

import { describe, expect, it } from "vitest";
import { SETTINGS_CATALOG, type SurfaceSpec } from "@/lib/settings/catalog/catalog";
import { validateSpec } from "@/lib/settings/catalog/validate";
import { resolveBindingPath, resolvePath, resolveValue } from "@/lib/settings/catalog/render";
import { USERS_SPEC } from "@/lib/settings/catalog/specs/users";

const clone = (spec: SurfaceSpec): SurfaceSpec => JSON.parse(JSON.stringify(spec)) as SurfaceSpec;

describe("the §6.1 Users spec against the catalog", () => {
  it("validates clean", () => {
    expect(validateSpec(USERS_SPEC, SETTINGS_CATALOG)).toEqual([]);
  });

  it("carries the pinned protocolVersion", () => {
    expect(USERS_SPEC.protocolVersion).toBe("1.0");
  });

  it("fails when the protocolVersion drifts from the pin", () => {
    const spec = clone(USERS_SPEC);
    spec.protocolVersion = "0.9.1";
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes("protocolVersion"))).toBe(true);
  });

  it("fails on a component that is not in the catalog (rule 2 bites)", () => {
    const spec = clone(USERS_SPEC);
    spec.components.push({ id: "bogus", component: "TimelineList", props: {} });
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes("TimelineList") && i.includes("not in the catalog"))).toBe(true);
  });

  it("fails on a prop the catalog does not catalogue for that component", () => {
    const spec = clone(USERS_SPEC);
    spec.components[0]!.props = { ...spec.components[0]!.props, level: 2 };
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes('"level"'))).toBe(true);
  });

  it("fails when a required prop is missing", () => {
    const spec = clone(USERS_SPEC);
    delete spec.components[0]!.props?.title;
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes('missing required prop "title"'))).toBe(true);
  });

  it("fails on spec-carried styling (rule 3 bites)", () => {
    const spec = clone(USERS_SPEC);
    spec.components[0]!.props = { ...spec.components[0]!.props, style: { color: "red" } };
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes("styling key"))).toBe(true);
  });

  it("fails on a styling key nested inside a menu item", () => {
    const spec = clone(USERS_SPEC);
    const menu = spec.components.find((c) => c.id === "menu")!;
    (menu.props!.items as Array<Record<string, unknown>>)[0]!.className = "danger";
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes("styling key"))).toBe(true);
  });

  it("fails when a child reference does not resolve", () => {
    const spec = clone(USERS_SPEC);
    spec.components.find((c) => c.id === "list")!.children = ["ghost"];
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes('"ghost"'))).toBe(true);
  });

  it("fails when a menu action is not declared in the spec actions", () => {
    const spec = clone(USERS_SPEC);
    delete spec.actions["users.edit"];
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes('action "users.edit"'))).toBe(true);
  });

  it("fails when a binding root is not declared in the dataModel", () => {
    const spec = clone(USERS_SPEC);
    const chips = spec.components.find((c) => c.id === "chips")!;
    chips.props = { chips: { path: "/people/items/*/chips" } };
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes('root "people"'))).toBe(true);
  });

  it("fails when a binding prop is not a binding", () => {
    const spec = clone(USERS_SPEC);
    const row = spec.components.find((c) => c.id === "row")!;
    row.props = { ...row.props, name: "Name" };
    const issues = validateSpec(spec, SETTINGS_CATALOG);
    expect(issues.some((i) => i.includes("expected a binding"))).toBe(true);
  });
});

describe("binding resolution", () => {
  const model = {
    users: {
      view: "a",
      items: [
        { id: "u1", name: "Ana", email: "ana@example.com", chips: [{ label: "Admin" }] },
        { id: "u2", name: "Ben", email: "ben@example.com", chips: [{ label: "Staff" }] },
      ],
    },
  };

  it("resolves a plain path", () => {
    expect(resolvePath(model, "/users/view")).toBe("a");
    expect(resolveBindingPath(model, "/users/view")).toBe("a");
  });

  it("resolves a wildcard path against the current row", () => {
    expect(resolveBindingPath(model, "/users/items/*/name", model.users.items[1])).toBe("Ben");
    expect(resolveValue({ path: "/users/items/*/email" }, model, model.users.items[0])).toBe(
      "ana@example.com",
    );
  });

  it("resolves missing paths to undefined, never throws", () => {
    expect(resolvePath(model, "/users/nope/deeper")).toBeUndefined();
    expect(resolveBindingPath(model, "/users/items/*/nope", model.users.items[0])).toBeUndefined();
  });

  it("passes literals through resolveValue untouched", () => {
    expect(resolveValue("Users and roles", model)).toBe("Users and roles");
    expect(resolveValue(["name", "roles"], model)).toEqual(["name", "roles"]);
  });
});
