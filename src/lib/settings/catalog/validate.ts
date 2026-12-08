/**
 * Spec validation for the settings catalog (PR 0 spike).
 *
 * Pure functions, no I/O: `validateSpec` returns a list of issues (empty
 * = valid). It enforces, mechanically:
 * - the protocolVersion pin (catalog header, A2UI rule: specs carry it);
 * - rule 2 — a spec may only name catalog components, catalogued props;
 * - rule 3 — no spec-carried styling: a named set of style keys is
 *   rejected anywhere inside component props;
 * - structure: unique ids, children resolve, actions referenced by props
 *   are declared in the spec's action table, and every binding's root is
 *   declared in the spec's dataModel.
 */

import {
  PROTOCOL_VERSION,
  type Binding,
  type CatalogEntry,
  type PropSchema,
  type PropValue,
  type SurfaceSpec,
} from "./catalog";

const FORBIDDEN_STYLE_KEYS = new Set([
  "style",
  "classname",
  "class",
  "css",
  "theme",
  "color",
  "background",
  "backgroundcolor",
  "font",
  "fontsize",
  "fontfamily",
  "fontweight",
  "spacing",
  "margin",
  "padding",
  "width",
  "height",
  "border",
  "borderradius",
  "radius",
]);

function isBinding(v: unknown): v is Binding {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.keys(v as object).length === 1 &&
    typeof (v as Binding).path === "string"
  );
}

function checkStyleKeys(value: unknown, at: string, issues: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => checkStyleKeys(v, `${at}[${i}]`, issues));
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_STYLE_KEYS.has(k.toLowerCase())) {
        issues.push(`${at}: styling key "${k}" is not allowed in a spec (styling lives in components)`);
      }
      checkStyleKeys(v, `${at}.${k}`, issues);
    }
  }
}

function checkProp(
  schema: PropSchema,
  value: PropValue,
  at: string,
  issues: string[],
): void {
  switch (schema.type) {
    case "binding":
      if (!isBinding(value)) issues.push(`${at}: expected a binding { "path": "/…" }`);
      return;
    case "string":
      if (typeof value !== "string") issues.push(`${at}: expected a string`);
      return;
    case "number":
      if (typeof value !== "number") issues.push(`${at}: expected a number`);
      return;
    case "boolean":
      if (typeof value !== "boolean") issues.push(`${at}: expected a boolean`);
      return;
    case "array": {
      if (!Array.isArray(value)) {
        issues.push(`${at}: expected an array`);
        return;
      }
      if (schema.items) value.forEach((v, i) => checkProp(schema.items!, v, `${at}[${i}]`, issues));
      return;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value) || isBinding(value)) {
        issues.push(`${at}: expected an object`);
        return;
      }
      const obj = value as Record<string, PropValue>;
      const props = schema.properties ?? {};
      for (const key of Object.keys(obj)) {
        if (!(key in props)) issues.push(`${at}: unknown property "${key}"`);
      }
      for (const [key, sub] of Object.entries(props)) {
        if (sub.required && !(key in obj)) issues.push(`${at}: missing required property "${key}"`);
        if (key in obj) checkProp(sub, obj[key]!, `${at}.${key}`, issues);
      }
      return;
    }
  }
}

function collectBindings(value: unknown, out: Binding[]): void {
  if (isBinding(value)) {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v) => collectBindings(v, out));
    return;
  }
  if (typeof value === "object" && value !== null) {
    Object.values(value as Record<string, unknown>).forEach((v) => collectBindings(v, out));
  }
}

function collectActionRefs(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((v) => collectActionRefs(v, out));
    return;
  }
  if (typeof value === "object" && value !== null && !isBinding(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "action" && typeof v === "string") out.push(v);
      else collectActionRefs(v, out);
    }
  }
}

export function validateSpec(
  spec: SurfaceSpec,
  catalog: Record<string, CatalogEntry>,
): string[] {
  const issues: string[] = [];

  if (spec.protocolVersion !== PROTOCOL_VERSION) {
    issues.push(
      `protocolVersion is "${spec.protocolVersion}", catalog pin is "${PROTOCOL_VERSION}"`,
    );
  }
  if (!spec.surface) issues.push("surface name is empty");

  const byId = new Map<string, (typeof spec.components)[number]>();
  for (const c of spec.components) {
    if (byId.has(c.id)) issues.push(`duplicate component id "${c.id}"`);
    byId.set(c.id, c);
  }

  const modelRoots = new Set(Object.keys(spec.dataModel ?? {}));

  for (const c of spec.components) {
    const entry = catalog[c.component];
    if (!entry) {
      issues.push(`component "${c.id}": "${c.component}" is not in the catalog`);
      continue;
    }
    const at = `component "${c.id}" (${c.component})`;
    const props = c.props ?? {};

    checkStyleKeys(props, `${at} props`, issues);

    for (const key of Object.keys(props)) {
      if (!(key in entry.props)) issues.push(`${at}: prop "${key}" is not catalogued for ${c.component}`);
    }
    for (const [key, schema] of Object.entries(entry.props)) {
      if (schema.required && !(key in props)) issues.push(`${at}: missing required prop "${key}"`);
      if (key in props) checkProp(schema, props[key]!, `${at} prop "${key}"`, issues);
    }

    if (c.children?.length && !entry.children) {
      issues.push(`${at}: ${c.component} does not take children`);
    }
    for (const childId of c.children ?? []) {
      if (!byId.has(childId)) issues.push(`${at}: child "${childId}" does not exist in the spec`);
    }

    const bindings: Binding[] = [];
    collectBindings(props, bindings);
    for (const b of bindings) {
      const root = b.path.split("/").filter(Boolean)[0];
      if (!root || !modelRoots.has(root)) {
        issues.push(`${at}: binding "${b.path}" root "${root}" is not declared in the spec dataModel`);
      }
    }

    const refs: string[] = [];
    collectActionRefs(props, refs);
    for (const r of refs) {
      if (!(r in (spec.actions ?? {}))) issues.push(`${at}: action "${r}" is not declared in the spec actions`);
    }
  }

  return issues;
}
