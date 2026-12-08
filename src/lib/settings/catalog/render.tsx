"use client";

/**
 * Settings catalog renderer.
 *
 * A thin registry: each catalog name maps to a wrapper over the app's
 * existing React component or pattern, so rendering (and all MASTER
 * v1.5 styling) stays inside the app's own components. Specs carry
 * structure, bindings and action names only.
 *
 * Row-template entries (PrimaryCell / ChipSet / RowMenu) are
 * interpreted by the RecordList wrapper, the same way RecordList
 * itself renders a row's avatar, title, chips and menu from a
 * RecordItem. Bespoke existing cards whose internals are not
 * decomposed into catalog children (the Access review card) are
 * supplied by the host through `hostContent`, keyed by spec node
 * id — the registry resolves the node to the existing component
 * that realizes it today. The PR 0 spike proved this renderer
 * against the §6.1 Users spec (captures on file); its proof route
 * was retired in PR 0's fix round. PR 1 builds the catalog
 * foundation on this pattern.
 */

import type { ReactNode } from "react";
import { RecordList, type RecordItem } from "@/components/RecordList";
import type { ChipTone } from "@/components/ui";
import type { Binding, PropValue, SpecComponent, SurfaceSpec } from "./catalog";

export function resolvePath(model: unknown, path: string): unknown {
  let cur: unknown = model;
  for (const seg of path.split("/").filter(Boolean)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

export function resolveBindingPath(model: unknown, path: string, row?: unknown): unknown {
  const segs = path.split("/").filter(Boolean);
  const star = segs.indexOf("*");
  if (star === -1) return resolvePath(model, path);
  let cur: unknown = row;
  for (const seg of segs.slice(star + 1)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function isBinding(v: unknown): v is Binding {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.keys(v as object).length === 1 &&
    typeof (v as Binding).path === "string"
  );
}

export function resolveValue(value: PropValue, model: unknown, row?: unknown): unknown {
  if (isBinding(value)) return resolveBindingPath(model, value.path, row);
  if (Array.isArray(value)) return value.map((v) => resolveValue(v, model, row));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, PropValue>)) {
      out[k] = resolveValue(v, model, row);
    }
    return out;
  }
  return value;
}

type Ctx = {
  spec: SurfaceSpec;
  model: unknown;
  byId: Map<string, SpecComponent>;
  hostContent?: Record<string, ReactNode>;
  actionHrefs?: Record<string, string>;
};

function SectionIntroView({ node, ctx }: { node: SpecComponent; ctx: Ctx }) {
  const title = resolveValue(node.props?.title ?? "", ctx.model) as string;
  const help = node.props?.help ? (resolveValue(node.props.help, ctx.model) as string) : undefined;
  return (
    <div className="card settings-section-intro">
      <h2 className="settings-section-title">{title}</h2>
      {help && <p className="small muted">{help}</p>}
    </div>
  );
}

function SettingsCardView({ node, ctx }: { node: SpecComponent; ctx: Ctx }) {
  const hosted = ctx.hostContent?.[node.id];
  if (hosted) return <>{hosted}</>;
  const title = resolveValue(node.props?.title ?? "", ctx.model) as string;
  return (
    <div className="card settings-section">
      <div className="card-head">
        <h2 className="settings-section-title">{title}</h2>
      </div>
      {(node.children ?? []).map((id) => (
        <NodeView key={id} node={ctx.byId.get(id)!} ctx={ctx} />
      ))}
    </div>
  );
}

const SORT_LABELS: Record<string, string> = {
  name: "Name",
  roles: "Role",
  costs: "Costs",
  status: "Status",
};

function RecordListView({ node, ctx }: { node: SpecComponent; ctx: Ctx }) {
  const template = node.children?.map((id) => ctx.byId.get(id)!).find((c) => c.component === "PrimaryCell");
  if (!template) return null;
  const templateChildren = (template.children ?? [])
    .map((id) => ctx.byId.get(id)!)
    .filter(Boolean);
  const chipsNode = templateChildren.find((c) => c.component === "ChipSet");
  const menuNode = templateChildren.find((c) => c.component === "RowMenu");

  const nameBinding = template.props?.name as Binding;
  const itemsPath = nameBinding.path.split("/").slice(0, -2).join("/") || "/";
  const rows = (resolvePath(ctx.model, itemsPath) as Array<Record<string, unknown>>) ?? [];
  const listKey = itemsPath.split("/").filter(Boolean)[0] ?? "list";

  const items: RecordItem[] = rows.map((row) => {
    const title = resolveValue(template.props?.name ?? "", ctx.model, row) as string;
    const subtitle = resolveValue(template.props?.email ?? "", ctx.model, row) as string;
    const chips = chipsNode
      ? (resolveValue(chipsNode.props?.chips ?? [], ctx.model, row) as Array<{ label: string; tone?: string }>)
      : undefined;
    const menuItems = (
      (menuNode?.props?.items as Array<{ label: string; action?: string; danger?: boolean }>) ?? []
    ).map((mi) => {
      const templateHref = mi.action ? ctx.actionHrefs?.[mi.action] : undefined;
      return {
        label: mi.label,
        href: templateHref ? templateHref.replace("{id}", String(row.id ?? "")) : undefined,
      };
    });
    const firstHref = menuItems.find((m) => m.href)?.href;
    return {
      id: String(row.id ?? title),
      href: firstHref,
      inactive: Boolean(row.inactive),
      avatarName: title,
      title,
      subtitle,
      chips: chips?.map((c) => ({ label: c.label, tone: c.tone as ChipTone | undefined })),
      meta: row.meta as RecordItem["meta"],
      menuItems,
      sortValues: row.sortValues as RecordItem["sortValues"],
    };
  });

  const sortColumns = ((node.props?.sortColumns as string[]) ?? []).map((key) => ({
    key,
    label: SORT_LABELS[key] ?? key,
  }));

  return (
    <RecordList
      listKey={listKey}
      label={listKey === "users" ? "Users" : listKey}
      items={items}
      sortColumns={sortColumns}
      defaultSortKey="name"
    />
  );
}

function NodeView({ node, ctx }: { node: SpecComponent; ctx: Ctx }) {
  switch (node.component) {
    case "SectionIntro":
      return <SectionIntroView node={node} ctx={ctx} />;
    case "SettingsCard":
      return <SettingsCardView node={node} ctx={ctx} />;
    case "RecordList":
      return <RecordListView node={node} ctx={ctx} />;
    default:
      // Row-template entries (PrimaryCell / ChipSet / RowMenu) render
      // through their parent wrapper, never standalone.
      return null;
  }
}

export function SpecSurface({
  spec,
  model,
  hostContent,
  actionHrefs,
}: {
  spec: SurfaceSpec;
  model: unknown;
  hostContent?: Record<string, ReactNode>;
  actionHrefs?: Record<string, string>;
}) {
  const byId = new Map(spec.components.map((c) => [c.id, c]));
  const childIds = new Set(spec.components.flatMap((c) => c.children ?? []));
  const ctx: Ctx = { spec, model, byId, hostContent, actionHrefs };
  return (
    <>
      {spec.components
        .filter((c) => !childIds.has(c.id))
        .map((c) => (
          <NodeView key={c.id} node={c} ctx={ctx} />
        ))}
    </>
  );
}
