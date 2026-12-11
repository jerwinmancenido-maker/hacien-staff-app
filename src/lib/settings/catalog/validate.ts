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
  type SpecComponent,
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

const MAX_PROPS_DEPTH = 100;

function checkStyleKeys(value: unknown, at: string, issues: string[], depth = 0): void {
  if (depth > MAX_PROPS_DEPTH) {
    issues.push(`${at}: props are nested implausibly deep — a spec is a shallow tree`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => checkStyleKeys(v, `${at}[${i}]`, issues, depth + 1));
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_STYLE_KEYS.has(k.toLowerCase().replace(/[-_\s]/g, ""))) {
        issues.push(`${at}: styling key "${k}" is not allowed in a spec (styling lives in components)`);
      }
      checkStyleKeys(v, `${at}.${k}`, issues, depth + 1);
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
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push(`${at}: expected a finite number`);
      }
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

function collectBindings(value: unknown, out: Binding[], depth = 0): void {
  if (depth > MAX_PROPS_DEPTH) return;
  if (isBinding(value)) {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v) => collectBindings(v, out, depth + 1));
    return;
  }
  if (typeof value === "object" && value !== null) {
    Object.values(value as Record<string, unknown>).forEach((v) => collectBindings(v, out, depth + 1));
  }
}

function checkBindingPath(path: string, spec: SurfaceSpec, at: string, issues: string[]): void {
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) {
    issues.push(`${at}: binding "${path}" names no data-model value`);
    return;
  }
  if (path.includes("//") || (path.length > 1 && path.endsWith("/"))) {
    issues.push(`${at}: binding "${path}" has an empty segment — write each segment once`);
  }
  let wildcards = 0;
  segments.forEach((segment, index) => {
    if (segment === "." || segment === "..") {
      issues.push(`${at}: binding "${path}": "${segment}" is not a data segment — bindings name plain data keys`);
    }
    if (segment === "__proto__" || segment === "constructor" || segment === "prototype") {
      issues.push(`${at}: binding "${path}": "${segment}" would walk the prototype chain — bindings name plain data keys`);
    }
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
  if (!spec || typeof spec !== "object") return ["the spec is not an object"];

  if (spec.protocolVersion !== PROTOCOL_VERSION) {
    issues.push(
      `protocolVersion is "${spec.protocolVersion}", catalog pin is "${PROTOCOL_VERSION}"`,
    );
  }
  if (!spec.surface) issues.push("surface name is empty");

  // Malformed input is an issue, never a throw: this validator is the
  // runtime guard for future non-static spec sources, so a hostile or
  // broken spec must come back as a list of problems (SpecSurface then
  // refuses it) — not as a TypeError from inside the guard itself.
  const rawComponents = Array.isArray(spec.components) ? spec.components : [];
  // Sanitised COPIES: the validator never mutates the caller's spec (a
  // frozen or reused spec object must survive validation untouched).
  const components: SpecComponent[] = [];
  for (const c of rawComponents) {
    if (!c || typeof c !== "object" || typeof c.id !== "string" || typeof c.component !== "string") {
      issues.push("a component entry is malformed (each entry needs a string id and component)");
      continue;
    }
    let children = c.children;
    if (children !== undefined && !Array.isArray(children)) {
      issues.push(`component "${c.id}": children must be an array of component ids`);
      children = [];
    } else if (Array.isArray(children)) {
      const filtered = children.filter((child) => typeof child === "string");
      if (filtered.length !== children.length) {
        issues.push(`component "${c.id}": a child entry is not a component id string`);
      }
      children = filtered;
    }
    components.push(children === c.children ? c : { ...c, children });
  }
  const safeSpec: SurfaceSpec = {
    ...spec,
    components,
    dataModel:
      spec.dataModel && typeof spec.dataModel === "object" ? spec.dataModel : {},
    actions: spec.actions && typeof spec.actions === "object" ? spec.actions : {},
  };

  const byId = new Map<string, (typeof components)[number]>();
  for (const c of components) {
    if (byId.has(c.id)) issues.push(`duplicate component id "${c.id}"`);
    byId.set(c.id, c);
  }

  // Parent map: the children graph must be a tree.
  const parentOf = new Map<string, string>();
  for (const c of components) {
    for (const childId of c.children ?? []) {
      if (!byId.has(childId)) continue;
      if (parentOf.has(childId)) {
        issues.push(
          parentOf.get(childId) === c.id
            ? `component "${c.id}" lists child "${childId}" twice`
            : `component "${childId}" has two parents ("${parentOf.get(childId)}" and "${c.id}") — a spec is a tree`,
        );
      }
      parentOf.set(childId, c.id);
    }
  }
  // Acyclicity — an explicit-stack DFS (a recursive walk overflows on
  // a pathologically deep chain; the stack keeps the guard total).
  const state = new Map<string, "open" | "done">();
  for (const root of components) {
    if (state.get(root.id) === "done") continue;
    const path: string[] = [];
    const stack: Array<{ id: string; exiting?: boolean }> = [{ id: root.id }];
    while (stack.length > 0) {
      const frame = stack.pop()!;
      if (frame.exiting) {
        state.set(frame.id, "done");
        path.pop();
        continue;
      }
      if (state.get(frame.id) === "done") continue;
      if (state.get(frame.id) === "open") {
        issues.push(`children graph has a cycle: ${[...path, frame.id].join(" → ")}`);
        continue;
      }
      state.set(frame.id, "open");
      path.push(frame.id);
      stack.push({ id: frame.id, exiting: true });
      for (const childId of byId.get(frame.id)?.children ?? []) {
        if (byId.has(childId)) stack.push({ id: childId });
      }
    }
  }

  for (const c of components) {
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
      if (hasOwn(props, key)) checkProp(schema, props[key]!, `${at} prop "${key}"`, safeSpec, issues);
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
      const declared = rootSegments[0] ? safeSpec.dataModel[rootSegments[0]] : undefined;
      if (!declared || typeof declared.path !== "string") {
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
    // node ids in the same spec; the source is never its own target;
    // the toggle never sits inside a group it drives; and every linked
    // field must be a plain text/number input in the source group (the
    // runtime mirrors DOM inputs — a toggle-row or money field under a
    // linked name would silently not mirror).
    if (c.component === "LinkedGroupToggle") {
      const source = typeof props.sourceGroup === "string" ? props.sourceGroup : null;
      const targets = Array.isArray(props.targetGroups)
        ? props.targetGroups.filter((t): t is string => typeof t === "string")
        : [];
      for (const ref of [...(source ? [source] : []), ...targets]) {
        const target = byId.get(ref);
        if (!target) {
          issues.push(`${at}: LinkedGroupToggle names group "${ref}", which is not a component in the spec`);
        } else if (target.component !== "FieldGroup") {
          issues.push(`${at}: LinkedGroupToggle names group "${ref}", which is a ${target.component}, not a FieldGroup`);
        }
      }
      if (source && targets.includes(source)) {
        issues.push(`${at}: LinkedGroupToggle lists its source group "${source}" as a target — a group cannot mirror itself`);
      }
      const driven = new Set([...(source ? [source] : []), ...targets]);
      let ancestor = parentOf.get(c.id);
      while (ancestor) {
        if (driven.has(ancestor)) {
          issues.push(`${at}: LinkedGroupToggle sits inside group "${ancestor}", which it drives — place it outside the groups it links`);
          break;
        }
        ancestor = parentOf.get(ancestor);
      }
      const fieldKinds = new Map<string, string>();
      const collectFields = (node: (typeof components)[number], depth: number) => {
        if (depth > 2) return;
        for (const childId of node.children ?? []) {
          const child = byId.get(childId);
          if (!child) continue;
          const childProps = (child.props ?? {}) as Record<string, unknown>;
          if (typeof childProps.name === "string" && child.component !== "FieldRow") {
            fieldKinds.set(childProps.name, child.component);
          } else if (child.component === "FieldRow") {
            collectFields(child, depth + 1);
          }
        }
      };
      const sourceNode = source ? byId.get(source) : undefined;
      if (sourceNode?.component === "FieldGroup") collectFields(sourceNode, 0);
      const fieldNames = Array.isArray(props.fields)
        ? props.fields.filter((f): f is string => typeof f === "string")
        : [];
      for (const name of fieldNames) {
        const kind = fieldKinds.get(name);
        if (!kind) {
          issues.push(`${at}: LinkedGroupToggle links field "${name}", which is not a field of source group "${source ?? ""}"`);
        } else if (kind !== "TextField" && kind !== "NumberField") {
          issues.push(
            `${at}: LinkedGroupToggle links field "${name}", a ${kind} — linked mirroring supports plain text/number inputs only`,
          );
        }
      }
    }

    const bindings: Binding[] = [];
    collectBindings(props, bindings);
    for (const b of bindings) checkBindingPath(b.path, safeSpec, at, issues);

    // Row templates resolve per row: the list view derives its rows
    // path from the template's wildcard, so a template binding without
    // one is a render crash, not a style choice.
    if (entry.role === "row-template") {
      for (const b of bindings) {
        if (!b.path.split("/").includes("*")) {
          issues.push(
            `${at}: a row-template binding must run through the row wildcard ("/…/*/…") — the list view derives its rows from it`,
          );
        }
      }
    }
  }

  return issues;
}
