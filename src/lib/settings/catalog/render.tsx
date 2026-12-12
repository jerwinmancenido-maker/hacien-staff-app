"use client";

/**
 * Settings catalog renderer (PR 0 spike pattern; PR 1 full registry).
 *
 * A thin registry: each catalog name maps to a wrapper over the app's
 * existing React component or pattern, so rendering (and all MASTER
 * v1.5 styling) stays inside the app's own components. Specs carry
 * structure, bindings and action names only.
 *
 * SpecSurface validates before it renders (validateSpec against the
 * catalog) and throws on an invalid spec: validation is the runtime
 * rule, not a test-only courtesy, so no future non-static spec source
 * can reach this renderer unchecked (PR #538 debt (e)). Styling
 * injection is impossible regardless — no wrapper spreads spec props
 * onto a DOM node, and every className below is hard-coded.
 *
 * Host-owned surface state (catalog header, debt (a)): a list's view
 * mode and its rows' fields are the host's — RecordList resolves the
 * view itself and consumes rows in its RecordItem shape; the wrappers
 * pass host rows through untouched. Row-template entries (PrimaryCell
 * / ChipSet / RowMenu) are interpreted by the RecordList wrapper, the
 * same way RecordList itself renders a row's avatar, title, chips and
 * menu from a RecordItem.
 *
 * The form element is the host's: a form surface's host wraps
 * SpecSurface in the <form> whose action posts the save, exactly as
 * the conventional cards sit inside their forms today. Field wrappers
 * are uncontrolled (defaultValue / defaultChecked) so typed values
 * survive a data-model update (plan §3); a field's posted name
 * composes from its enclosing FieldGroup (catalog header, §6.3).
 *
 * Bespoke existing cards whose internals are not decomposed into
 * catalog children (the Access review card) are supplied by the host
 * through `hostContent`, keyed by spec node id.
 *
 * The shell (PR 2) adds two host slots, both keyed off the shell node's
 * own id: `hostContent[<shell id>]` is the section body — the cards stay
 * host content until their own card PRs spec them (PRs 3-10) — rendered
 * inside the page column after the shell's spec children; and
 * `hostContent[`<shell id>:actions`]` is the header actions slot (the
 * users section's Add user button), rendered by the real PageHeader the
 * shell wrapper renders. The shell owns the layout structure: the
 * SectionNav child sits in the layout's nav column, every other child
 * (the SectionIntro) in the page column.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { RecordList, type RecordItem } from "@/components/RecordList";
import { FileInput } from "@/components/FileInput";
import { ListPager } from "@/components/ListPager";
import { DataTable, type BlankKind, type Column as DataColumn, type Row as DataRow } from "@/components/DataTable";
import { PageHeader, type ChipTone } from "@/components/ui";
import { GearIcon } from "@/components/Icons";
import {
  SETTINGS_CATALOG,
  type Binding,
  type PropValue,
  type SpecComponent,
  type SurfaceSpec,
} from "./catalog";
import { validateSpec } from "./validate";
import {
  DiffRow,
  FormActions,
  InlineNote,
  LinesField,
  LinkedGroupToggle,
  MaskedField,
  MoneyField,
  StickySaveBar,
} from "./components";

export function resolvePath(model: unknown, path: string): unknown {
  let cur: unknown = model;
  for (const seg of path.split("/").filter(Boolean)) {
    if (cur === null || typeof cur !== "object") return undefined;
    // Own properties only: a binding names plain data keys, never the
    // prototype chain (the validator refuses proto segments in specs;
    // this keeps direct resolution honest too).
    if (!Object.hasOwn(cur, seg)) return undefined;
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
    if (!Object.hasOwn(cur, seg)) return undefined;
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
  actionHandlers?: Record<string, () => unknown>;
  onRevealValue?: (nodeId: string) => Promise<string | null> | string | null;
  /** Host-supplied remount key for the surface's save bar (PR 4). */
  barKey?: string;
  /** The host form's save is in flight — the save bar's busy lock. */
  saveBusy?: boolean;
};

type ViewProps = { node: SpecComponent; ctx: Ctx; groupKey?: string };

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strOpt = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** "/booklet/salesInvoice" → "salesInvoice" (the posted-name prefix). */
function groupKeyOf(rootPath: string): string {
  return rootPath.split("/").filter(Boolean).slice(1).join(".");
}

function fieldName(node: SpecComponent, groupKey?: string): string {
  const name = str(node.props?.name);
  return groupKey ? `${groupKey}.${name}` : name;
}

function Children({ node, ctx, groupKey }: ViewProps) {
  return (
    <>
      {(node.children ?? []).map((id) => {
        const child = ctx.byId.get(id);
        return child ? <NodeView key={id} node={child} ctx={ctx} groupKey={groupKey} /> : null;
      })}
    </>
  );
}

// ---- Shell + structure -----------------------------------------------------

function SectionIntroView({ node, ctx }: ViewProps) {
  const title = resolveValue(node.props?.title ?? "", ctx.model) as string;
  const help = node.props?.help ? (resolveValue(node.props.help, ctx.model) as string) : undefined;
  return (
    <div className="card settings-section-intro">
      <h2 className="settings-section-title">{title}</h2>
      {help && <p className="small muted">{help}</p>}
    </div>
  );
}

function SettingsCardView({ node, ctx, groupKey }: ViewProps) {
  const hosted = ctx.hostContent?.[node.id];
  if (hosted) return <>{hosted}</>;
  const title = resolveValue(node.props?.title ?? "", ctx.model) as string;
  const scopeNote = strOpt(node.props?.scopeNote);
  return (
    <div className="card settings-section">
      <div className="card-head">
        <h2 className="settings-section-title">{title}</h2>
        {scopeNote && <p className="small muted">{scopeNote}</p>}
      </div>
      <Children node={node} ctx={ctx} groupKey={groupKey} />
    </div>
  );
}

function SettingsShellView({ node, ctx }: ViewProps) {
  const versionLine = str(resolveValue(node.props?.versionLine ?? "", ctx.model));
  const children = (node.children ?? [])
    .map((id) => ctx.byId.get(id))
    .filter((c): c is SpecComponent => Boolean(c));
  const navChildren = children.filter((c) => c.component === "SectionNav");
  const pageChildren = children.filter((c) => c.component !== "SectionNav");
  return (
    <div className="settings-shell">
      <PageHeader
        title="Settings"
        subtitle={versionLine}
        actions={ctx.hostContent?.[`${node.id}:actions`]}
      />
      <div className="settings-layout">
        {navChildren.map((c) => (
          <NodeView key={c.id} node={c} ctx={ctx} />
        ))}
        <div className="settings-page">
          {pageChildren.map((c) => (
            <NodeView key={c.id} node={c} ctx={ctx} />
          ))}
          {ctx.hostContent?.[node.id]}
        </div>
      </div>
    </div>
  );
}

function SectionNavView({ node, ctx }: ViewProps) {
  const resolvedNav = resolveValue(node.props?.items ?? "", ctx.model);
  const items = (Array.isArray(resolvedNav) ? resolvedNav : []).filter(
    (i): i is { key: string; label: string } => typeof i === "object" && i !== null,
  );
  const activeKey = resolveValue(node.props?.activeKey ?? "", ctx.model) as string;
  return (
    <nav className="settings-nav" aria-label="Settings sections">
      {items.map((item) => (
        <Link
          key={item.key}
          href={`/settings?tab=${item.key}`}
          className={`settings-nav-link${item.key === activeKey ? " active" : ""}`}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

function BreadcrumbTrailView({ node, ctx }: ViewProps) {
  const resolvedCrumbs = resolveValue(node.props?.crumbs ?? "", ctx.model);
  const crumbs = (Array.isArray(resolvedCrumbs) ? resolvedCrumbs : []).filter(
    (c): c is { label: string; href: string } => typeof c === "object" && c !== null,
  );
  return (
    <nav className="small muted" aria-label="Breadcrumb">
      {crumbs.map((crumb, i) => (
        <span key={`${crumb.href}-${i}`}>
          {i > 0 && <span aria-hidden="true"> / </span>}
          <Link href={crumb.href}>{crumb.label}</Link>
        </span>
      ))}
    </nav>
  );
}

function CollapsiblePanelView({ node, ctx, groupKey }: ViewProps) {
  const title = str(resolveValue(node.props?.title ?? "", ctx.model));
  const summaryHint = strOpt(node.props?.summaryHint);
  const expanded = node.props?.expanded
    ? Boolean(resolveValue(node.props.expanded, ctx.model))
    : undefined;
  return (
    <details className="collapsible-panel" open={expanded}>
      <summary>
        <span>{title}</span>
        {summaryHint && <span className="small muted"> {summaryHint}</span>}
      </summary>
      <Children node={node} ctx={ctx} groupKey={groupKey} />
    </details>
  );
}

function PreviewPaneView({ node, ctx, groupKey }: ViewProps) {
  const hosted = ctx.hostContent?.[node.id];
  if (hosted) return <>{hosted}</>;
  return (
    <div className="preview-pane">
      <Children node={node} ctx={ctx} groupKey={groupKey} />
    </div>
  );
}

function FieldGroupView({ node, ctx }: ViewProps) {
  // The app's group pattern (SettingsForm's grouped fields): the
  // legend as an h3.section-title — whose CSS spans the form grid —
  // followed by the group's fields as grid siblings. (PR 4 correction:
  // PR 1 rendered a bordered fieldset box, a shape no app surface uses;
  // fieldsets here are borderless disable wrappers, and grouped form
  // sections are h3-headed everywhere they exist.)
  const root = str(node.props?.root);
  const legend = strOpt(node.props?.legend);
  const innerKey = root ? groupKeyOf(root) : undefined;
  return (
    <>
      {legend && <h3 className="section-title">{legend}</h3>}
      <Children node={node} ctx={ctx} groupKey={innerKey} />
    </>
  );
}

function FieldRowView({ node, ctx, groupKey }: ViewProps) {
  const label = str(resolveValue(node.props?.label ?? "", ctx.model));
  const hint = strOpt(node.props?.hint);
  const full = node.props?.full === true;
  const error = node.props?.error
    ? strOpt(resolveValue(node.props.error, ctx.model))
    : undefined;
  // The label names the row's first field child: the child's control
  // carries id = its composed field name (the ToggleRow precedent), so
  // htmlFor restores the association the conventional form has always
  // had (PR #542 cold-review Major).
  const labelTarget = (node.children ?? [])
    .map((id) => ctx.byId.get(id))
    .find((c) => typeof c?.props?.name === "string");
  const labelFor = labelTarget ? fieldName(labelTarget, groupKey) : undefined;
  return (
    <div className={`${full ? "field full" : "field"}${error ? " has-error" : ""}`}>
      <span className="field-label-row">
        <label htmlFor={labelFor}>{label}</label>
      </span>
      <Children node={node} ctx={ctx} groupKey={groupKey} />
      {error ? (
        <span className="small form-error-text" role="alert">
          {error}
        </span>
      ) : hint ? (
        // A block, like the conventional field's hint div (.field
        // .hint): inline it would run straight on from a NumberField
        // suffix ("daysDays after...", caught on the Collections card
        // in PR 10's sweep).
        <div className="hint">{hint}</div>
      ) : null}
    </div>
  );
}

// ---- Fields ------------------------------------------------------------------

function TextFieldView({ node, ctx, groupKey }: ViewProps) {
  const value = node.props?.value ? resolveValue(node.props.value, ctx.model) : undefined;
  return (
    <input
      type="text"
      id={fieldName(node, groupKey)}
      name={fieldName(node, groupKey)}
      defaultValue={typeof value === "string" || typeof value === "number" ? String(value) : ""}
      placeholder={strOpt(node.props?.placeholder)}
      title={strOpt(node.props?.formatHint)}
    />
  );
}

function NumberFieldView({ node, ctx, groupKey }: ViewProps) {
  const value = node.props?.value ? resolveValue(node.props.value, ctx.model) : undefined;
  const prefix = strOpt(node.props?.prefix);
  const suffix = strOpt(node.props?.suffix);
  return (
    <>
      {prefix && <span className="small muted">{prefix} </span>}
      <input
        type="number"
        inputMode="decimal"
        step="any"
        id={fieldName(node, groupKey)}
        name={fieldName(node, groupKey)}
        defaultValue={typeof value === "number" || typeof value === "string" ? String(value) : ""}
        min={typeof node.props?.min === "number" ? node.props.min : undefined}
      />
      {suffix && <span className="small muted"> {suffix}</span>}
    </>
  );
}

function MoneyFieldView({ node, ctx, groupKey }: ViewProps) {
  const value = node.props?.value ? resolveValue(node.props.value, ctx.model) : undefined;
  return (
    <MoneyField
      id={fieldName(node, groupKey)}
      name={fieldName(node, groupKey)}
      defaultValue={typeof value === "number" || typeof value === "string" ? value : null}
    />
  );
}

function SelectFieldView({ node, ctx, groupKey }: ViewProps) {
  const value = node.props?.value ? resolveValue(node.props.value, ctx.model) : undefined;
  const resolvedOptions = resolveValue(node.props?.options ?? [], ctx.model);
  const options = (Array.isArray(resolvedOptions) ? resolvedOptions : []).filter(
    (o): o is { value: string; label: string } => typeof o === "object" && o !== null,
  );
  const unsetLabel = strOpt(node.props?.unsetLabel);
  return (
    <select
      id={fieldName(node, groupKey)}
      name={fieldName(node, groupKey)}
      defaultValue={typeof value === "string" ? value : ""}
    >
      {unsetLabel && <option value="">{unsetLabel}</option>}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function ToggleRowView({ node, ctx, groupKey }: ViewProps) {
  // The settings toggle as built (SettingsForm's checkbox pattern):
  // a hidden "false" input plus the checkbox's "true", so the field
  // always posts; the label rides the .check pattern, the description
  // is the row's hint line.
  const name = fieldName(node, groupKey);
  const checked = node.props?.value ? Boolean(resolveValue(node.props.value, ctx.model)) : false;
  const description = strOpt(node.props?.description);
  return (
    <div className="field field-check">
      <label className="check" htmlFor={name}>
        <input type="hidden" name={name} value="false" />
        <input id={name} name={name} type="checkbox" value="true" defaultChecked={checked} />
        <span className="check-label-text">{str(node.props?.label)}</span>
      </label>
      {description && <span className="small muted">{description}</span>}
    </div>
  );
}

function LinesFieldView({ node, ctx, groupKey }: ViewProps) {
  const value = node.props?.value ? resolveValue(node.props.value, ctx.model) : undefined;
  const text = Array.isArray(value) ? value.join("\n") : typeof value === "string" ? value : "";
  // The catalog LinesField (§5 #21, fixed in PR 8): the box fits its
  // content (auto-grow); the spec's rows is the floor, default 3.
  return (
    <LinesField
      id={fieldName(node, groupKey)}
      name={fieldName(node, groupKey)}
      defaultValue={text}
      rows={typeof node.props?.rows === "number" ? node.props.rows : 3}
    />
  );
}

function FileInputView({ node, ctx, groupKey }: ViewProps) {
  const currentLabel = node.props?.currentLabel
    ? strOpt(resolveValue(node.props.currentLabel, ctx.model))
    : undefined;
  // The shared FileInput is the app's only file picker (its styled
  // button + names replace the browser chrome; the raw input inside it
  // is the one file input the codebase allows) — the wrapper renders
  // through it, never a raw input of its own.
  return (
    <>
      <FileInput
        name={fieldName(node, groupKey)}
        accept={strOpt(node.props?.accept)}
        multiple={node.props?.multiple === true}
        required={node.props?.required === true}
      />
      {currentLabel && <span className="small muted">{currentLabel}</span>}
    </>
  );
}

function MaskedFieldView({ node, ctx }: ViewProps) {
  const maskedValue = str(resolveValue(node.props?.maskedValue ?? "", ctx.model));
  const revealable = node.props?.revealable === true;
  return (
    <MaskedField
      maskedValue={maskedValue}
      revealable={revealable}
      onReveal={revealable && ctx.onRevealValue ? () => ctx.onRevealValue!(node.id) : undefined}
    />
  );
}

function LinkedGroupToggleView({ node, ctx }: ViewProps) {
  const groupKeyFor = (nodeId: string): string => {
    const target = ctx.byId.get(nodeId);
    return target ? groupKeyOf(str(target.props?.root)) : nodeId;
  };
  return (
    <LinkedGroupToggle
      label={str(node.props?.label)}
      sourceGroupKey={groupKeyFor(str(node.props?.sourceGroup))}
      targetGroupKeys={((node.props?.targetGroups as string[]) ?? []).map(groupKeyFor)}
      fields={(node.props?.fields as string[]) ?? []}
    />
  );
}

// ---- Buttons + save bars ------------------------------------------------------

function actionButton(
  node: SpecComponent,
  ctx: Ctx,
  className: string,
  label: string,
  opts?: { confirm?: string; busy?: boolean },
) {
  const actionName = strOpt(node.props?.action) ?? strOpt(node.props?.submitAction);
  const href = actionName ? ctx.actionHrefs?.[actionName] : undefined;
  const handler = actionName ? ctx.actionHandlers?.[actionName] : undefined;
  if (href) {
    return (
      <Link
        href={href}
        className={className}
        onClick={
          opts?.confirm
            ? (e) => {
                if (typeof window !== "undefined" && !window.confirm(opts.confirm)) e.preventDefault();
              }
            : undefined
        }
      >
        {label}
      </Link>
    );
  }
  const onClick = handler
    ? () => {
        if (opts?.confirm && typeof window !== "undefined" && !window.confirm(opts.confirm)) return;
        handler();
      }
    : undefined;
  return (
    <button type="button" className={className} onClick={onClick} disabled={!onClick || opts?.busy}>
      {label}
    </button>
  );
}

function PrimaryButtonView({ node, ctx }: ViewProps) {
  const busy = node.props?.busy ? Boolean(resolveValue(node.props.busy, ctx.model)) : false;
  return actionButton(node, ctx, "btn", str(node.props?.label), { busy });
}

function SmallButtonView({ node, ctx }: ViewProps) {
  return actionButton(node, ctx, "btn btn-sm", str(node.props?.label));
}

function SecondaryButtonView({ node, ctx }: ViewProps) {
  return actionButton(node, ctx, "btn btn-secondary", str(node.props?.label));
}

function DestructiveButtonView({ node, ctx }: ViewProps) {
  return actionButton(node, ctx, "btn btn-danger", str(node.props?.label), {
    confirm: strOpt(node.props?.confirm),
  });
}

function StickySaveBarView({ node, ctx }: ViewProps) {
  // barKey: the host keys the bar by its OWN completed saves
  // (SettingsForm passes a per-form save counter, PR 4) so a completed
  // save remounts ONLY this form's bar — its dirty state resets while
  // the surface's fields, uncontrolled, never remount (§3's survival
  // rule; the §9.5 note). The key must NOT be the settings version id:
  // that id is page-global, and keying by it reset every card's bar on
  // any card's save (PR 4 scenario hunt).
  return (
    <StickySaveBar
      key={ctx.barKey ?? "save-bar"}
      scopeLabel={str(node.props?.scopeLabel)}
      busy={ctx.saveBusy ?? false}
    />
  );
}

function FormActionsView({ node, ctx }: ViewProps) {
  const cancelAction = strOpt(node.props?.cancelAction);
  const cancelHref = cancelAction ? ctx.actionHrefs?.[cancelAction] : undefined;
  const cancelHandler = cancelAction ? ctx.actionHandlers?.[cancelAction] : undefined;
  return (
    <FormActions
      submitLabel={str(node.props?.submitLabel)}
      cancelHref={cancelHref}
      onCancel={cancelHandler ? () => void cancelHandler() : undefined}
    />
  );
}

function InlineNoteView({ node, ctx }: ViewProps) {
  return <InlineNote text={str(resolveValue(node.props?.text ?? "", ctx.model))} />;
}

// ---- Lists, tables, audit ------------------------------------------------------

const SORT_LABELS: Record<string, string> = {
  name: "Name",
  roles: "Role",
  costs: "Costs",
  status: "Status",
};

const CHIP_TONES: readonly string[] = ["green", "amber", "red", "grey", "dark", "blue"];

function sortLabel(key: string): string {
  return SORT_LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

function RecordListView({ node, ctx }: ViewProps) {
  const template = node.children?.map((id) => ctx.byId.get(id)!).find((c) => c.component === "PrimaryCell");
  if (!template) return null;
  const templateChildren = (template.children ?? [])
    .map((id) => ctx.byId.get(id)!)
    .filter(Boolean);
  const chipsNode = templateChildren.find((c) => c.component === "ChipSet");
  const menuNode = templateChildren.find((c) => c.component === "RowMenu");

  const nameBinding = template.props?.name as Binding;
  const itemsPath = nameBinding.path.split("/").slice(0, -2).join("/") || "/";
  // Host data is runtime input: a non-array resolution or a null row
  // renders as an empty list, never as a crashed surface.
  const resolvedRows = resolvePath(ctx.model, itemsPath);
  const rows = (Array.isArray(resolvedRows) ? resolvedRows : []).filter(
    (r): r is Record<string, unknown> => typeof r === "object" && r !== null,
  );
  const listKey = itemsPath.split("/").filter(Boolean)[0] ?? "list";

  const items: RecordItem[] = rows.map((row) => {
    const title = resolveValue(template.props?.name ?? "", ctx.model, row) as string;
    const subtitle = resolveValue(template.props?.email ?? "", ctx.model, row) as string;
    const rawChips = chipsNode ? resolveValue(chipsNode.props?.chips ?? [], ctx.model, row) : undefined;
    const chips = Array.isArray(rawChips)
      ? rawChips.filter(
          (c): c is { label: string; tone?: string } => typeof c === "object" && c !== null,
        )
      : undefined;
    const rawMenu = menuNode ? resolveValue(menuNode.props?.items ?? [], ctx.model, row) : undefined;
    const menuData = (Array.isArray(rawMenu) ? rawMenu : []).filter(
      (m): m is { label: string; action?: string; danger?: boolean; href?: string } =>
        typeof m === "object" && m !== null,
    );
    const menuItems = menuData.map((mi) => {
      const templateHref = mi.action ? ctx.actionHrefs?.[mi.action] : undefined;
      // A {id} template with no row id would fabricate a broken link;
      // the item then carries no href (and renders disabled when it
      // also has no handler — fail-visible, never a dead route).
      const href =
        mi.href ??
        (templateHref && row.id !== undefined && row.id !== null
          ? templateHref.replace("{id}", String(row.id))
          : undefined);
      const hasHandler = mi.action ? Boolean(ctx.actionHandlers?.[mi.action]) : false;
      return {
        label: mi.label,
        href,
        danger: mi.danger,
        // An action with no route and no handler would be a dead
        // control; render it disabled instead (fail-visible).
        disabled: Boolean(mi.action) && !href && !hasHandler,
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
      // A tone is a class fragment: only the Chip component's own
      // tones may pass — model data never injects arbitrary classes.
      chips: chips?.map((c) => ({
        label: c.label,
        tone: (CHIP_TONES.includes(c.tone ?? "") ? c.tone : undefined) as ChipTone | undefined,
      })),
      meta: row.meta as RecordItem["meta"],
      menuItems,
      sortValues: row.sortValues as RecordItem["sortValues"],
    };
  });

  const sortColumns = ((node.props?.sortColumns as string[]) ?? []).map((key) => ({
    key,
    label: sortLabel(key),
  }));

  return (
    <RecordList
      emptyIcon={<GearIcon size={20} />}
      listKey={listKey}
      label={listKey === "users" ? "Users" : listKey}
      items={items}
      sortColumns={sortColumns}
      defaultSortKey={sortColumns[0]?.key}
    />
  );
}

function DataTableView({ node, ctx }: ViewProps) {
  // The shared DataTable takes pre-rendered cells + sort values; the
  // wrapper projects the model's row objects into that shape.
  // stickyHeader / blankKinds (§5 #25) landed with PR 5's DataTable
  // adoption: the wrapper passes both through, and when blankKinds is
  // declared an absent cell projects to null so the component renders
  // the kind glyph (R-O10) instead of an ambiguous empty cell.
  const resolvedColumns = resolveValue(node.props?.columns ?? [], ctx.model);
  const columns = (Array.isArray(resolvedColumns) ? resolvedColumns : [])
    .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
    .map(
    (c): DataColumn => ({
      key: String(c.key),
      label: String(c.label),
      numeric: c.numeric === true,
      sortable: c.sortable !== false,
    }),
  );
  const stickyHeader = resolveValue(node.props?.stickyHeader ?? false, ctx.model) === true;
  const resolvedKinds = node.props?.blankKinds ? resolveValue(node.props.blankKinds, ctx.model) : undefined;
  const kindsRecord =
    typeof resolvedKinds === "object" && resolvedKinds !== null ? (resolvedKinds as Record<string, unknown>) : null;
  const blankKinds: Record<BlankKind, string> | undefined =
    kindsRecord && typeof kindsRecord.unset === "string" && typeof kindsRecord.notApplicable === "string"
      ? { unset: kindsRecord.unset, notApplicable: kindsRecord.notApplicable }
      : undefined;
  const resolvedTableRows = node.props?.rows ? resolveValue(node.props.rows, ctx.model) : undefined;
  const rawRows = (Array.isArray(resolvedTableRows) ? resolvedTableRows : []).map(
    (r) => (typeof r === "object" && r !== null ? (r as Record<string, unknown>) : {}),
  );
  if (rawRows.length === 0 && node.props?.emptyText) {
    return <p className="small muted">{str(node.props.emptyText)}</p>;
  }
  const rows: DataRow[] = rawRows.map((row, i) => {
    const cells: Record<string, ReactNode> = {};
    const sort: Record<string, string | number | null> = {};
    for (const c of columns) {
      const value = row[c.key];
      cells[c.key] =
        blankKinds && (value === null || value === undefined || value === "")
          ? null
          : value === null || value === undefined
            ? ""
            : String(value);
      sort[c.key] = typeof value === "number" || typeof value === "string" ? value : null;
    }
    const bk =
      typeof row.blankKinds === "object" && row.blankKinds !== null ? (row.blankKinds as Record<string, unknown>) : null;
    const rowKinds: NonNullable<DataRow["blankKinds"]> = {};
    if (bk) {
      for (const c of columns) {
        if (bk[c.key] === "unset" || bk[c.key] === "notApplicable") rowKinds[c.key] = bk[c.key] as BlankKind;
      }
    }
    return {
      id: String(row.id ?? i),
      inactive: Boolean(row.inactive),
      cells,
      sort,
      ...(Object.keys(rowKinds).length ? { blankKinds: rowKinds } : {}),
    };
  });
  return (
    <DataTable
      columns={columns}
      rows={rows}
      label={strOpt(node.props?.label) ?? ctx.spec.surface}
      stickyHeader={stickyHeader}
      blankKinds={blankKinds}
    />
  );
}

function ListPagerView({ node, ctx }: ViewProps) {
  const page = Number(resolveValue(node.props?.page ?? 1, ctx.model)) || 1;
  const totalPages = Number(resolveValue(node.props?.totalPages ?? 1, ctx.model)) || 1;
  const total = node.props?.total ? Number(resolveValue(node.props.total, ctx.model)) || 0 : 0;
  const hrefTemplate = str(node.props?.hrefFor);
  return (
    <ListPager
      page={page}
      totalPages={totalPages}
      total={total}
      noun={strOpt(node.props?.noun) ?? "entries"}
      jumpAction={str(node.props?.jumpAction)}
      hrefFor={(p) => hrefTemplate.replace("{page}", String(p))}
    />
  );
}

function DiffRowView({ node, ctx }: ViewProps) {
  return (
    <DiffRow
      fieldPath={str(node.props?.fieldPath)}
      before={node.props?.before ? resolveValue(node.props.before, ctx.model) : undefined}
      after={node.props?.after ? resolveValue(node.props.after, ctx.model) : undefined}
      expandable={node.props?.expandable !== false}
    />
  );
}

function NodeView(props: ViewProps) {
  const { node } = props;
  switch (node.component) {
    case "SectionIntro":
      return <SectionIntroView {...props} />;
    case "SettingsCard":
      return <SettingsCardView {...props} />;
    case "SettingsShell":
      return <SettingsShellView {...props} />;
    case "SectionNav":
      return <SectionNavView {...props} />;
    case "BreadcrumbTrail":
      return <BreadcrumbTrailView {...props} />;
    case "CollapsiblePanel":
      return <CollapsiblePanelView {...props} />;
    case "PreviewPane":
      return <PreviewPaneView {...props} />;
    case "FieldGroup":
      return <FieldGroupView {...props} />;
    case "FieldRow":
      return <FieldRowView {...props} />;
    case "TextField":
      return <TextFieldView {...props} />;
    case "NumberField":
      return <NumberFieldView {...props} />;
    case "MoneyField":
      return <MoneyFieldView {...props} />;
    case "SelectField":
      return <SelectFieldView {...props} />;
    case "ToggleRow":
      return <ToggleRowView {...props} />;
    case "LinesField":
      return <LinesFieldView {...props} />;
    case "FileInput":
      return <FileInputView {...props} />;
    case "MaskedField":
      return <MaskedFieldView {...props} />;
    case "LinkedGroupToggle":
      return <LinkedGroupToggleView {...props} />;
    case "PrimaryButton":
      return <PrimaryButtonView {...props} />;
    case "SmallButton":
      return <SmallButtonView {...props} />;
    case "SecondaryButton":
      return <SecondaryButtonView {...props} />;
    case "DestructiveButton":
      return <DestructiveButtonView {...props} />;
    case "StickySaveBar":
      return <StickySaveBarView {...props} />;
    case "FormActions":
      return <FormActionsView {...props} />;
    case "InlineNote":
      return <InlineNoteView {...props} />;
    case "RecordList":
      return <RecordListView {...props} />;
    case "DataTable":
      return <DataTableView {...props} />;
    case "ListPager":
      return <ListPagerView {...props} />;
    case "DiffRow":
      return <DiffRowView {...props} />;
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
  actionHandlers,
  onRevealValue,
  barKey,
  saveBusy,
}: {
  spec: SurfaceSpec;
  model: unknown;
  hostContent?: Record<string, ReactNode>;
  actionHrefs?: Record<string, string>;
  actionHandlers?: Record<string, () => unknown>;
  onRevealValue?: (nodeId: string) => Promise<string | null> | string | null;
  barKey?: string;
  saveBusy?: boolean;
}) {
  const issues = validateSpec(spec, SETTINGS_CATALOG);
  if (issues.length > 0) {
    throw new Error(`SpecSurface: spec "${spec.surface}" is invalid: ${issues.join("; ")}`);
  }
  const byId = new Map(spec.components.map((c) => [c.id, c]));
  const childIds = new Set(spec.components.flatMap((c) => c.children ?? []));
  const ctx: Ctx = { spec, model, byId, hostContent, actionHrefs, actionHandlers, onRevealValue, barKey, saveBusy };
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
