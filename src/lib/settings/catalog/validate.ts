/**
 * Spec validation for the settings catalog (PR 0 spike; PR 1 hardened).
 *
 * Pure functions, no I/O: `validateSpec` returns a list of issues (empty
 * = valid). It enforces, mechanically:
 * - the protocolVersion pin (catalog header, A2UI rule: specs carry it);
 * - rule 2 — a spec may only name catalog components, catalogued props,
 *   with catalogued types (the JSON-Schema-shaped prop schemas);
 * - rule 3 — no spec-carried styling: a named set of style keys is
 *   rejected anywhere inside component props;
 * - structure: unique ids, children resolve and form a tree (no second
 *   parent, no cycle), row templates sit under their catalogued
 *   parents, a list carries its row template, and a LinkedGroupToggle's
 *   groups are FieldGroup nodes of the same spec;
 * - actions: a prop the catalog marks `actionRef` names an action the
 *   spec declares — recognition is by schema, not by scanning props
 *   for a key that happens to be called "action" (PR #538 debt (c));
 * - bindings: every binding in the props is path-checked — its root is
 *   a declared dataModel key, and the path grammar holds (a "*"
 *   wildcard is a whole segment, at most one per path, never the first
 *   segment; a "{...}" segment is unexpanded parameterisation, §6.3's
 *   {group}, and never ships);
 * - a FieldGroup's root path string must extend the dataModel path
 *   declared for its root key.
 *
 * PR 1 hardening over the spike (PR #538 debt (b)/(c)): the structural
 * checks above (wildcard grammar, acyclicity, role placement) are the
 * scenario hunt's M-1 family — the spike validator accepted specs the
 * renderer could not honour. Membership tests are Object.hasOwn
 * throughout, so prototype-chain names ("constructor", "__proto__")
 * are the unregistered names they are, never accidental matches. The
 * style denylist is normalised (case- and separator-insensitive) and
 * complete for the styling vocabulary a spec could smuggle — a
 * DataTable column's className is caught exactly like a top-level
 * style key.
 *
 * SpecSurface refuses to render a spec this validator rejects (debt
 * (e)): validation is not a test-only courtesy, so no future
 * non-static spec source can reach the renderer unchecked.
 */

import {
  PROTOCOL_VERSION,
  type Binding,
  type CatalogEntry,
  type PropSchema,
  type PropValue,
  type SurfaceSpec,
} from "./catalog";

const hasOwn = (obj: object, key: string): boolean => Object.hasOwn(obj, key);

const FORBIDDEN_STYLE_KEYS = new Set(
  [
    "style", "className", "class", "css", "cssClass", "styleClass", "inlineStyle", "sx",
    "theme", "color", "background", "backgroundColor", "font", "fontSize", "fontFamily",
    "fontWeight", "spacing", "margin", "padding", "width", "height", "minWidth", "maxWidth",
    "minHeight", "maxHeight", "border", "borderRadius", "radius", "display", "position",
    "align", "alignItems", "justify", "justifyContent", "gap", "flex", "grid", "zIndex",
    "opacity", "shadow", "boxShadow", "textAlign", "lineHeight", "letterSpacing",
    "overflow", "overflowX", "overflowY",
  ].map((key) => key.toLowerCase().replace(/[-_\s]/g, "")),
);

export function isBinding(v: unknown): v is Binding {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.keys(v as object).length === 1 &&
    hasOwn(v, "path") &&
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
      if (FORBIDDEN_STYLE_KEYS.has(k.toLowerCase().replace(/[-_\s]/g, ""))) {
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
  spec: SurfaceSpec,
  issues: string[],
): void {
  if (isBinding(value)) {
    if (schema.type === "binding" || schema.allowBinding) return;
    issues.push(`${at}: a binding is not catalogued for this prop (expected ${schema.type})`);
    return;
  }
  switch (schema.type) {
    case "binding":
      issues.push(`${at}: expected a binding { "path": "/…" }`);
      return;
    case "string":
      if (typeof value !== "string") {
        issues.push(`${at}: expected a string`);
        return;
      }
      if (schema.enum && !schema.enum.includes(value)) {
        issues.push(`${at}: "${value}" is not one of ${schema.enum.join(", ")}`);
      }
      if (schema.actionRef && !hasOwn(spec.actions ?? {}, value)) {
        issues.push(`${at}: action "${value}" is not declared in the spec actions`);
      }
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
      if (schema.items) value.forEach((v, i) => checkProp(schema.items!, v, `${at}[${i}]`, spec, issues));
      return;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        issues.push(`${at}: expected an object`);
        return;
      }
      const obj = value as Record<string, PropValue>;
      const props = schema.properties ?? {};
      for (const key of Object.keys(obj)) {
        if (!hasOwn(props, key)) issues.push(`${at}: unknown property "${key}"`);
      }
      for (const [key, sub] of Object.entries(props)) {
        if (sub.required && !hasOwn(obj, key)) issues.push(`${at}: missing required property "${key}"`);
        if (hasOwn(obj, key)) checkProp(sub, obj[key]!, `${at}.${key}`, spec, issues);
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

function checkBindingPath(path: string, spec: SurfaceSpec, at: string, issues: string[]): void {
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) {
    issues.push(`${at}: binding "${path}" names no data-model value`);
    return;
  }
  let wildcards = 0;
  segments.forEach((segment, index) => {
    if (segment.includes("*")) {
      if (segment !== "*") {
        issues.push(`${at}: binding "${path}": a wildcard must be a whole path segment, not part of "${segment}"`);
      } else {
        wildcards += 1;
        if (index === 0) issues.push(`${at}: binding "${path}": a wildcard cannot be the first segment`);
      }
    }
    if (segment.startsWith("{") || segment.endsWith("}")) {
      issues.push(
        `${at}: binding "${path}": "${segment}" is unexpanded parameterisation — specs ship expanded, one node set per group`,
      );
    }
  });
  if (wildcards > 1) issues.push(`${at}: binding "${path}": at most one wildcard segment per path`);
  if (!hasOwn(spec.dataModel ?? {}, segments[0]!)) {
    issues.push(`${at}: binding "${path}" root "${segments[0]}" is not declared in the spec dataModel`);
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

  // Parent map: the children graph must be a tree.
  const parentOf = new Map<string, string>();
  for (const c of spec.components) {
    for (const childId of c.children ?? []) {
      if (!byId.has(childId)) continue;
      if (parentOf.has(childId)) {
        issues.push(
          `component "${childId}" has two parents ("${parentOf.get(childId)}" and "${c.id}") — a spec is a tree`,
        );
      }
      parentOf.set(childId, c.id);
    }
  }
  // Acyclicity (iterative DFS over the children graph).
  const state = new Map<string, "open" | "done">();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "open") {
      issues.push(`children graph has a cycle: ${[...trail, id].join(" → ")}`);
      return;
    }
    state.set(id, "open");
    for (const childId of byId.get(id)?.children ?? []) {
      if (byId.has(childId)) visit(childId, [...trail, id]);
    }
    state.set(id, "done");
  };
  for (const c of spec.components) visit(c.id, []);

  for (const c of spec.components) {
    const entry = hasOwn(catalog, c.component) ? catalog[c.component] : undefined;
    if (!entry) {
      issues.push(`component "${c.id}": "${c.component}" is not in the catalog`);
      continue;
    }
    const at = `component "${c.id}" (${c.component})`;
    const props = c.props ?? {};

    checkStyleKeys(props, `${at} props`, issues);

    for (const key of Object.keys(props)) {
      if (!hasOwn(entry.props, key)) issues.push(`${at}: prop "${key}" is not catalogued for ${c.component}`);
    }
    for (const [key, schema] of Object.entries(entry.props)) {
      if (schema.required && !hasOwn(props, key)) issues.push(`${at}: missing required prop "${key}"`);
      if (hasOwn(props, key)) checkProp(schema, props[key]!, `${at} prop "${key}"`, spec, issues);
    }

    if (c.children?.length && !entry.children) {
      issues.push(`${at}: ${c.component} does not take children`);
    }
    for (const childId of c.children ?? []) {
      if (!byId.has(childId)) issues.push(`${at}: child "${childId}" does not exist in the spec`);
    }

    // Children placement: the parent's allowed names + the child's own
    // template parent + a list's required template child.
    const parentId = parentOf.get(c.id);
    const parent = parentId ? byId.get(parentId) : undefined;
    if (entry.templateParent) {
      if (!parent) {
        issues.push(`${at}: ${c.component} is a row template for ${entry.templateParent} and cannot sit at the top level`);
      } else if (parent.component !== entry.templateParent) {
        issues.push(`${at}: ${c.component} belongs inside ${entry.templateParent}, not inside ${parent.component}`);
      }
    }
    if (parent) {
      const parentEntry = hasOwn(catalog, parent.component) ? catalog[parent.component] : undefined;
      if (parentEntry?.childComponents && !parentEntry.childComponents.includes(c.component)) {
        issues.push(
          `component "${c.id}": ${parent.component} may contain only ${parentEntry.childComponents.join(", ")}, not ${c.component}`,
        );
      }
    }
    if (entry.requiresChild) {
      const childComponents = (c.children ?? []).map((id) => byId.get(id)?.component);
      if (!childComponents.includes(entry.requiresChild)) {
        issues.push(`${at}: ${c.component} must carry its ${entry.requiresChild} row template as a child`);
      }
    }

    // FieldGroup root: a path string extending the dataModel path
    // declared for its root key ("/booklet/salesInvoice" extends the
    // booklet declaration "/booklet").
    if (c.component === "FieldGroup" && typeof props.root === "string") {
      const rootSegments = props.root.split("/").filter(Boolean);
      const declared = rootSegments[0] ? (spec.dataModel ?? {})[rootSegments[0]] : undefined;
      if (!declared) {
        issues.push(`${at}: FieldGroup root "${props.root}" root "${rootSegments[0] ?? ""}" is not declared in the spec dataModel`);
      } else {
        const declaredSegments = declared.path.split("/").filter(Boolean);
        const extendsDeclared =
          rootSegments.length >= declaredSegments.length &&
          declaredSegments.every((seg, i) => rootSegments[i] === seg);
        if (!extendsDeclared) {
          issues.push(
            `${at}: FieldGroup root "${props.root}" does not extend the dataModel path "${declared.path}" declared for "${rootSegments[0]}"`,
          );
        }
      }
    }

    // LinkedGroupToggle cross-references: its groups are FieldGroup
    // node ids in the same spec.
    if (c.component === "LinkedGroupToggle") {
      const refs = [
        ...(typeof props.sourceGroup === "string" ? [props.sourceGroup] : []),
        ...(Array.isArray(props.targetGroups) ? props.targetGroups : []),
      ];
      for (const ref of refs) {
        if (typeof ref !== "string") continue;
        const target = byId.get(ref);
        if (!target) {
          issues.push(`${at}: LinkedGroupToggle names group "${ref}", which is not a component in the spec`);
        } else if (target.component !== "FieldGroup") {
          issues.push(`${at}: LinkedGroupToggle names group "${ref}", which is a ${target.component}, not a FieldGroup`);
        }
      }
    }

    const bindings: Binding[] = [];
    collectBindings(props, bindings);
    for (const b of bindings) checkBindingPath(b.path, spec, at, issues);
  }

  return issues;
}
