"use client";

// Editor for quotes (new / edit) and sales orders (edit): header fields,
// item lines and a live totals box. Totals here are a preview; the server
// recomputes and stores them on save (src/lib/quotes/calc.ts).
//
// Cost fields (supplier, supplier unit cost, margins) only exist when the
// server says the user can see costs; otherwise they're never rendered or sent.
//
// Line withholding defaults come from the quote-level pick (or the customer's
// defaultWithholding on re-apply / sales orders), not from customer type.
// Staff can override a line (flag + note). Changing the pick re-applies to
// non-override lines. Draft save is never blocked by a null (not set) pick.

import { useCallback, useRef, useState, type FormEvent } from "react";
import { useFormAction } from "@/components/useFormAction";
import { SaveStatus } from "@/components/SaveStatus";
import { FirstErrorFocus } from "@/components/FirstErrorFocus";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { WithholdingPickField } from "@/components/WithholdingPickField";
import {
  COST_NOT_SET_LABEL,
  docTotals,
  lineAmounts,
  linesMissingSupplierCost,
  ratePctLabel,
  supplierCostMissing,
  toScaled,
  withholdingSnapshotFromLines,
  type ItemKind,
  type WithholdingSnapshot,
} from "@/lib/quotes/calc";
import {
  lineDiffersFromUsualPicks,
  lineWithholdingSnapshotFromPicks,
  pickCodesChanged,
  rateAppliesToKind,
  WITHHOLDING_NOT_SET_NOTICE,
  WITHHOLDING_INTERNAL_PANEL_LABEL,
  customerWithholdingHint,
  OVERRIDE_NOTE,
  REAPPLY_WITHHOLDING_LABEL,
  allowGovVatOption,
  WITHHOLDING_DEFAULT_CODES,
} from "@/lib/quotes/withholding-defaults";
import { parseWithholdingPercentInput } from "@/lib/quotes/withholding-percent";
import { formatMoneyInput, formatPeso } from "@/lib/format";
import type { FormState } from "@/lib/validation/forms";
import { TotalsBox } from "./DocParts";
import { FALLBACK_SHORT_NAME } from "@/lib/settings/identity";
import { AddCustomerDialog } from "./AddCustomerDialog";
import { AddContactDialog } from "./AddContactDialog";
import { SearchPicker } from "@/components/SearchPicker";

/** One saved address of a customer, shaped for the quote editor's
 * delivery-address picker (label matches the Convert dialog's options). */
export type EditorAddressOption = {
  id: string;
  kind: string;
  label: string;
  isDefault: boolean;
  /** Multi-line formatted text — what prints. */
  text: string;
  /** One-line formatted text. */
  oneLine: string;
};

export type EditorCustomer = {
  id: string;
  name: string;
  address: string | null;
  defaultTerms: string | null;
  withholdingType: string;
  /** null = not set, [] = none, [codes] = picks. */
  defaultWithholding: string[] | null;
  /** S-54: null = no limit. Money string from Prisma Decimal. */
  creditLimit: string | null;
  contacts: { id: string; name: string; isMain: boolean }[];
  /** Quote editor only: the customer's saved addresses (delivery first),
   * its default DELIVERY address id, and the billing block text. */
  addresses?: EditorAddressOption[];
  defaultDeliveryId?: string | null;
  billingText?: string | null;
  /** 134 guard: the default BILLING record itself is incomplete (the
   * OFFICE fallback behind billingText is never judged). */
  billingAddressIncomplete?: boolean;
};

export type EditorNewCatalog = {
  brand: string;
  model: string;
  category: string;
  sku: string;
  details: string;
};

/** One internal component of a lot (bundle) line (quote editor only). */
export type EditorComponent = {
  key: string;
  id: string | null;
  itemId: string | null;
  description: string;
  qty: string;
  unit: string;
  supplierId: string | null;
  unitCost: string;
};

export type EditorItem = {
  key: string;
  id: string | null;
  description: string;
  kind: ItemKind;
  qty: string;
  unit: string;
  unitPrice: string;
  supplierId: string | null;
  supplierUnitCost: string;
  withholdingRate: string | null;
  withholdingAtc: string | null;
  withholdingOverride: boolean;
  /** Catalog Step 3: the linked catalog item, or null for a free-text line. */
  itemId: string | null;
  itemName: string | null;
  /** Catalog Step 3 (quote editor only): fields for a not-yet-catalogued line. */
  newCatalog?: EditorNewCatalog | null;
  /** Lot (bundle) line (quote editor only): cost comes from components. */
  isLot?: boolean;
  components?: EditorComponent[];
  /** Quote editor only: qty/unit the line had before it became a lot, so
   * unticking Lot restores them. Editor state only — never saved. */
  preLotQty?: string;
  preLotUnit?: string;
  /** SO editor only (Part A audit A7): downstream state for the per-line
   * note — qty already on live POs / already delivered. Display only. */
  orderedQty?: string;
  deliveredQty?: string;
  /** SO editor only: "Changed vs quote" marker (labels + quote-vs-now
   * summary), computed server-side from the quote line. Display only. */
  changedVsQuote?: string[];
  changedSummary?: string;
};

export type EditorInitial = {
  customerId: string;
  contactId: string;
  date: string;
  validUntil: string;
  terms: string;
  notes: string;
  /**
   * Quote-level pick: null = not set, [] = none, [codes] = picks.
   * Prefer this over withholdingCodes when both are present.
   */
  withholdingPick?: string[] | null;
  /** Kept in sync with withholdingPick for the save payload / legacy callers. */
  withholdingCodes?: string[] | null;
  buyerPoNo: string;
  buyerPoDate: string;
  deliveryAddress: string;
  /** Staff-only; quote editor Phase 1. */
  internalNotes?: string;
  /** Quote subject / project line. */
  subject?: string;
  /** ISO `updatedAt` loaded with the document (stale-edit guard; SO + quote editors). */
  updatedAt?: string;
  /** Loaded rows carry no editor keys; components likewise (the quote
   * editor assigns both when mapping its initial state). */
  items: (Omit<EditorItem, "key" | "components"> & { components?: Omit<EditorComponent, "key">[] })[];
};

type Props = {
  mode: "quote" | "salesOrder";
  isNew: boolean;
  initial: EditorInitial;
  customers: EditorCustomer[];
  /** Rates that can be picked (active ones plus any already on the document, with their snapshotted values). */
  rates: WithholdingSnapshot[];
  /** Suppliers for the item lines; only passed to users who can see costs. */
  suppliers: { id: string; name: string }[] | null;
  termsOptions: string[];
  /** Payment-term presets from Settings (ERP adoption item 10): picking
   * one fills the terms field with the preset's text. Active only. */
  termsPresets?: { name: string; text: string }[];
  /** Allowed contact roles from Settings → Lists (for the inline Add contact drawer). */
  contactRoles: string[];
  action: (state: FormState, form: FormData) => Promise<FormState>;
  cancelHref: string;
  /** Sales order only. locked = Staff/Approver. override = Admin must give a reason to change prices. */
  priceLock?: "locked" | "override";
  /** Sales order only: first live SI number when the order already has a
   * billing — withholding is frozen (A1), so the header pick renders locked. */
  whFrozenSiNo?: number | null;
  /** Own-company name for the line price aria label (Settings → Company). */
  ownCompanyName?: string;
};

let seq = 0;
const newKey = () => `n${++seq}`;

function filterGovVatCodes(codes: string[] | null): string[] | null {
  if (codes == null) return null;
  return codes.filter((c) => c !== WITHHOLDING_DEFAULT_CODES.GOV_VAT_5 || allowGovVatOption());
}

/** Resolve the initial pick: prefer withholdingPick, else withholdingCodes, else null. */
function resolveInitialPick(initial: EditorInitial): string[] | null {
  if (initial.withholdingPick !== undefined) return filterGovVatCodes(initial.withholdingPick);
  if (initial.withholdingCodes !== undefined) return filterGovVatCodes(initial.withholdingCodes);
  return null;
}

function pickSnapshotsFromCodes(
  pick: string[] | null,
  rates: WithholdingSnapshot[],
): WithholdingSnapshot[] | null {
  if (pick == null) return null;
  if (pick.length === 0) return [];
  const byCode = new Map(rates.map((r) => [r.code, r]));
  const out: WithholdingSnapshot[] = [];
  for (const code of pick) {
    const snap = byCode.get(code);
    if (snap) out.push(snap);
  }
  return out;
}

function blankItem(picks: readonly WithholdingSnapshot[]): EditorItem {
  const wh = lineWithholdingSnapshotFromPicks(picks, "GOODS");
  return {
    key: newKey(),
    id: null,
    description: "",
    kind: "GOODS",
    qty: "1",
    unit: "pc",
    unitPrice: "",
    supplierId: null,
    supplierUnitCost: "",
    withholdingRate: wh.withholdingRate,
    withholdingAtc: wh.withholdingAtc,
    withholdingOverride: false,
    itemId: null,
    itemName: null,
    newCatalog: null,
  };
}

function centsOf(value: string): bigint | null {
  try {
    return toScaled(value || "0", 2);
  } catch {
    return null;
  }
}

function sameCents(a: string, b: string): boolean {
  const left = centsOf(a);
  const right = centsOf(b);
  return left != null && right != null && left === right;
}

function sameRate(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = (a ?? "").trim();
  const right = (b ?? "").trim();
  if (!left && !right) return true;
  if (!left || !right) return false;
  try {
    return toScaled(left, 4) === toScaled(right, 4);
  } catch {
    return false;
  }
}

/** True when qty, unit price, line add/remove, or the selling / withholding / net totals differ. */
function salesOrderPriceFieldsChanged(start: EditorInitial["items"], current: EditorItem[]): boolean {
  if (current.length !== start.length || current.some((row) => !row.id)) return true;
  const byId = new Map(start.filter((row) => row.id).map((row) => [row.id as string, row]));
  if (byId.size !== current.length) return true;
  for (const row of current) {
    const before = row.id ? byId.get(row.id) : undefined;
    if (!before) return true;
    if (!sameCents(before.qty, row.qty) || !sameCents(before.unitPrice, row.unitPrice)) return true;
    if (before.kind !== row.kind) return true;
    if ((before.withholdingAtc ?? "").trim() !== (row.withholdingAtc ?? "").trim()) return true;
    if (!sameRate(before.withholdingRate, row.withholdingRate)) return true;
  }
  const beforeTotals = docTotals(start.map(lineMoneyInput));
  const afterTotals = docTotals(current.map(lineMoneyInput));
  return (
    !sameCents(beforeTotals.contractPrice, afterTotals.contractPrice) ||
    !sameCents(beforeTotals.withholdingTotal, afterTotals.withholdingTotal) ||
    !sameCents(beforeTotals.netReceived, afterTotals.netReceived)
  );
}

function lineMoneyInput(row: { kind: ItemKind; qty: string; unitPrice: string; supplierUnitCost: string; withholdingRate: string | null; withholdingAtc: string | null }) {
  const amounts = safeLine({
    key: "",
    id: null,
    description: "",
    unit: "",
    supplierId: null,
    itemId: null,
    itemName: null,
    withholdingOverride: false,
    ...row,
  });
  return {
    kind: row.kind,
    total: amounts.total,
    supplierTotal: amounts.supplierTotal,
    margin: amounts.margin,
    withholdingRate: row.withholdingRate,
    withholdingAtc: row.withholdingAtc,
  };
}

function safeLine(i: EditorItem) {
  try {
    return lineAmounts({ kind: i.kind, qty: i.qty || "0", unitPrice: i.unitPrice || "0", supplierUnitCost: i.supplierUnitCost || "0" });
  } catch {
    return { total: "0.00", supplierTotal: "0.00", margin: "0.00" };
  }
}

function visibleRates(rates: WithholdingSnapshot[]): WithholdingSnapshot[] {
  if (allowGovVatOption()) return rates;
  return rates.filter((r) => r.code !== WITHHOLDING_DEFAULT_CODES.GOV_VAT_5);
}

/** The read-only withholding summary chips (SO header, locked/frozen states). */
function WhSummaryChips({ docRates }: { docRates: { code: string; label: string; atcCode?: string | null }[] }) {
  return (
    <div className="wh-computed" role="status" aria-label="Withholding from line rates">
      {docRates.length === 0 ? (
        <span className="small faint">None from line rates</span>
      ) : (
        docRates.map((r) => (
          <span key={r.code} className="chip">
            {r.label}
            {r.atcCode && !r.label.includes(r.atcCode) ? ` · ${r.atcCode}` : ""}
          </span>
        ))
      )}
    </div>
  );
}

export function DocumentEditor({ mode, isNew, initial, customers: customersProp, rates: allRates, suppliers, termsOptions, termsPresets = [], contactRoles, action, cancelHref, priceLock, whFrozenSiNo, ownCompanyName = FALLBACK_SHORT_NAME }: Props) {
  const { state, pending, onSubmit, saveStatus, retry, formRef: trackFormRef } = useFormAction(action, { savedMessage: mode === "salesOrder" ? "Sales order saved" : "Quote saved" });
  const formRef = useRef<HTMLFormElement>(null);
  // #52: one element, two refs — this editor's own formRef plus the
  // unsaved-changes tracker returned by useFormAction.
  const setTrackedFormEl = useCallback(
    (el: HTMLFormElement | null) => {
      formRef.current = el;
      trackFormRef(el);
    },
    [trackFormRef],
  );
  const skipCostWarn = useRef(false);
  const [costConfirmOpen, setCostConfirmOpen] = useState(false);
  const withCosts = suppliers !== null;
  const rates = visibleRates(allRates);
  const [customerList, setCustomerList] = useState(customersProp);
  const [addCustomerOpen, setAddCustomerOpen] = useState(false);
  const [addContactOpen, setAddContactOpen] = useState(false);

  const initialPick = resolveInitialPick(initial);
  // Forecast retirement (ERP payment-entry model, 2026-11-28): an order
  // with no stored pick gets no pick field — withholding is typed from
  // the Form 2307 at collection. Orders with a stored pick keep the
  // field (and the billed freeze), unchanged.
  const pickRetired = mode === "salesOrder" && !(initialPick && initialPick.length > 0);
  const [h, setH] = useState(() => {
    const pick = initialPick;
    return {
      customerId: initial.customerId,
      contactId: initial.contactId,
      date: initial.date,
      validUntil: initial.validUntil,
      terms: initial.terms,
      notes: initial.notes,
      buyerPoNo: initial.buyerPoNo,
      buyerPoDate: initial.buyerPoDate,
      deliveryAddress: initial.deliveryAddress,
      withholdingPick: pick,
      withholdingCodes: pick,
    };
  });

  const initialPickSnaps = pickSnapshotsFromCodes(initialPick, rates) ?? [];
  const [items, setItems] = useState<EditorItem[]>(() =>
    initial.items.length
      ? initial.items.map((i) => ({
          ...i,
          key: newKey(),
          withholdingRate: i.withholdingRate,
          withholdingAtc: i.withholdingAtc ?? null,
          withholdingOverride: i.withholdingOverride ?? false,
          itemId: i.itemId ?? null,
          itemName: i.itemName ?? null,
          newCatalog: null,
          // Lot lines arrive only via conversion. The SO editor never edits
          // components, but carries the flag + components through state so
          // the lot-aware cost checks see the line's real cost make-up; the
          // payload never sends them (the service preserves stored lots).
          isLot: i.isLot ?? false,
          components: (i.components ?? []).map((c, ci) => ({ ...c, key: c.id ?? `init-c-${ci}` })),
        }))
      : [blankItem(initialPickSnaps)],
  );
  const [reapplyWithholding, setReapplyWithholding] = useState(false);
  const [priceOverrideReason, setPriceOverrideReason] = useState("");
  const pricesLocked = priceLock === "locked";
  /** Per-line WH% field errors (client-side 0–15% check). */
  const [whPctErrors, setWhPctErrors] = useState<Record<string, string>>({});
  /** Raw WH% text while typing (so "1." is not snapped away by the controlled rate). */
  const [whPctDrafts, setWhPctDrafts] = useState<Record<string, string>>({});

  const e = state.fieldErrors ?? {};
  const customer = customerList.find((c) => c.id === h.customerId);
  const contacts = customer?.contacts ?? [];
  const terms = h.terms && !termsOptions.includes(h.terms) ? [...termsOptions, h.terms] : termsOptions;

  const pick = h.withholdingPick;
  // Quotes use the quote-level pick; sales orders re-apply / compare against the customer's saved pick.
  const usualPick = mode === "salesOrder" ? (customer?.defaultWithholding ?? null) : pick;
  const pickSnapshots = pickSnapshotsFromCodes(pick, rates);
  const usualSnapshots = pickSnapshotsFromCodes(usualPick, rates);
  const linePicks = (mode === "salesOrder" ? usualSnapshots : pickSnapshots) ?? [];

  const lineInputs = items.map((i) => {
    const a = safeLine(i);
    return {
      kind: i.kind,
      total: a.total,
      supplierTotal: a.supplierTotal,
      margin: a.margin,
      withholdingRate: i.withholdingRate,
      withholdingAtc: i.withholdingAtc,
    };
  });
  const t = docTotals(lineInputs);
  const totals = { ...t, withholding: t.withholding.map((w) => ({ ...w, pctLabel: ratePctLabel(w.rate) })) };
  const computedDocRates = withholdingSnapshotFromLines(lineInputs);

  const priceFieldsChanged = salesOrderPriceFieldsChanged(initial.items, items);
  /** PR-2b: the SO header pick counts as a price change on its own, even
   * when the rewritten lines happen to land on identical rates/ATCs. */
  const pickChanged = mode === "salesOrder" && pickCodesChanged(initialPick, pick);
  const showPriceReason = priceLock === "override" && (priceFieldsChanged || pickChanged || !!e.priceOverrideReason);
  /** A6: how many lines the current SO pick actually sets — a pick covers
   * lines by kind, and per-line overrides keep their own WH%/ATC. Shown
   * when some lines are NOT covered so a partial change is never silent. */
  const soPickCoverage = (() => {
    if (mode !== "salesOrder" || !pick || pick.length === 0 || !pickSnapshots || items.length === 0) return null;
    // A pick change rewrites every non-override line from the pick: a
    // kind the pick covers takes the pick's rate, a kind it does not
    // cover is cleared to no withholding. Override (hand-set) lines are
    // never touched. The note must say exactly that.
    let applied = 0;
    let kept = 0;
    let cleared = 0;
    for (const i of items) {
      if (i.withholdingOverride) kept++;
      else if (pickSnapshots.some((p) => rateAppliesToKind(p.lineKind, i.kind))) applied++;
      else cleared++;
    }
    return kept > 0 || cleared > 0 ? { applied, kept, cleared, total: items.length } : null;
  })();

  const setItem = (key: string, patch: Partial<EditorItem>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const move = (idx: number, by: number) =>
    setItems((xs) => {
      const next = [...xs];
      const [it] = next.splice(idx, 1);
      next.splice(Math.max(0, Math.min(next.length, idx + by)), 0, it!);
      return next;
    });

  /**
   * Refresh non-override lines from pick snapshots.
   * When `skipOverrides` is true (Re-apply button), lines with
   * withholdingOverride=true keep their rate/ATC/flag.
   */
  function applyPickDefaults(
    nextPick: string[] | null,
    nextItems: EditorItem[],
    headerPatch: Partial<typeof h> = {},
    opts: { skipOverrides?: boolean; markReapply?: boolean } = {},
  ) {
    // Retired pick: a customer change or re-apply lands on none.
    if (pickRetired) nextPick = [];
    const snaps = pickSnapshotsFromCodes(nextPick, rates) ?? [];
    const refreshed = nextItems.map((i) => {
      if (opts.skipOverrides && i.withholdingOverride) return i;
      const wh = lineWithholdingSnapshotFromPicks(snaps, i.kind);
      return { ...i, withholdingRate: wh.withholdingRate, withholdingAtc: wh.withholdingAtc, withholdingOverride: false };
    });
    setItems(refreshed);
    setWhPctDrafts({});
    setWhPctErrors({});
    setH((v) => ({
      ...v,
      ...headerPatch,
      withholdingPick: nextPick,
      withholdingCodes: nextPick,
    }));
    // Only a genuine re-apply (button / customer change) marks the save as
    // one; a manual header pick change (PR-2b) sends withholdingCodes with
    // the flag OFF — the flag alone would trip the billed freeze.
    setReapplyWithholding(opts.markReapply !== false);
  }

  function pickCustomer(id: string) {
    const c = customerList.find((x) => x.id === id);
    // Changing customer resets every line (including prior overrides) from their saved pick.
    applyPickDefaults(c?.defaultWithholding ?? null, items, {
      customerId: id,
      contactId: c?.contacts.find((k) => k.isMain)?.id ?? "",
      terms: c?.defaultTerms ?? h.terms,
    });
  }

  function changeQuotePick(next: string[] | null) {
    const filtered = filterGovVatCodes(next);
    applyPickDefaults(filtered, items, {}, { skipOverrides: true });
  }

  /** PR-2b: SO header pick change — same application as the quote pick,
   * but NOT a customer re-apply, so the reapply flag stays off. */
  function changeSoPick(next: string[] | null) {
    const filtered = filterGovVatCodes(next);
    applyPickDefaults(filtered, items, {}, { skipOverrides: true, markReapply: false });
  }

  function changeKind(key: string, kind: ItemKind) {
    setItems((xs) =>
      xs.map((x) => {
        if (x.key !== key) return x;
        if (x.withholdingOverride) return { ...x, kind };
        const wh = lineWithholdingSnapshotFromPicks(pickSnapshots ?? [], kind);
        return { ...x, kind, withholdingRate: wh.withholdingRate, withholdingAtc: wh.withholdingAtc, withholdingOverride: false };
      }),
    );
  }

  function changeLineWithholding(key: string, patch: { withholdingRate?: string | null; withholdingAtc?: string | null }) {
    setItems((xs) =>
      xs.map((x) => {
        if (x.key !== key) return x;
        const next = { ...x, ...patch };
        const differs = lineDiffersFromUsualPicks(linePicks, next.kind, { rate: next.withholdingRate, atc: next.withholdingAtc });
        return { ...next, withholdingOverride: differs };
      }),
    );
  }

  function reapplyFromCustomer() {
    const customerPick = customer?.defaultWithholding ?? null;
    applyPickDefaults(customerPick, items, {}, { skipOverrides: true });
  }

  /** A just-saved contact joins the picked customer's list and is selected.
   * If it became the main contact, the local main flags follow the server. */
  function onContactAdded(c: { id: string; name: string; isMain: boolean }) {
    setCustomerList((xs) =>
      xs.map((x) =>
        x.id === h.customerId
          ? { ...x, contacts: [...x.contacts.map((k) => (c.isMain ? { ...k, isMain: false } : k)), c] }
          : x,
      ),
    );
    setH((v) => ({ ...v, contactId: c.id }));
  }

  function onCustomerSaved(c: EditorCustomer) {
    setCustomerList((xs) => {
      if (xs.some((x) => x.id === c.id)) return xs.map((x) => (x.id === c.id ? c : x));
      return [...xs, c].sort((a, b) => a.name.localeCompare(b.name));
    });
    setAddCustomerOpen(false);
    applyPickDefaults(c.defaultWithholding ?? null, items, {
      customerId: c.id,
      contactId: c.contacts.find((k) => k.isMain)?.id ?? "",
      terms: c.defaultTerms ?? h.terms,
    });
  }

  const payload =
    mode === "quote"
      ? {
          customerId: h.customerId,
          contactId: h.contactId || null,
          date: h.date,
          validUntil: h.validUntil,
          terms: h.terms,
          notes: h.notes,
          // null = not set (server stores not set); [] = explicit none.
          withholdingCodes: pick,
          withholdingExplicitNone: pick != null && pick.length === 0 ? true : undefined,
          reapplyWithholding: reapplyWithholding || undefined,
          items: items.map(itemPayload),
        }
      : {
          contactId: h.contactId || null,
          buyerPoNo: h.buyerPoNo,
          buyerPoDate: h.buyerPoDate,
          deliveryAddress: h.deliveryAddress,
          terms: h.terms,
          notes: h.notes,
          // PR-2b: send the header pick ONLY when it actually changed —
          // an untouched pick must never rewrite the stored snapshot or
          // trip the billed freeze on an unrelated save.
          ...(pickChanged ? { withholdingCodes: pick } : {}),
          reapplyWithholding: reapplyWithholding || undefined,
          priceOverrideReason: showPriceReason ? priceOverrideReason : undefined,
          updatedAt: initial.updatedAt,
          items: items.map(itemPayload),
        };

  function itemPayload(i: EditorItem) {
    const base = {
      id: i.id,
      description: i.description,
      kind: i.kind,
      qty: i.qty,
      unit: i.unit,
      unitPrice: i.unitPrice,
      withholdingRate: i.withholdingRate,
      withholdingAtc: i.withholdingAtc,
      withholdingOverride: i.withholdingOverride,
    };
    return withCosts ? { ...base, supplierId: i.supplierId, supplierUnitCost: i.supplierUnitCost || "0" } : base;
  }

  const itemErrors = Object.entries(e).filter(([k]) => k.startsWith("items"));
  const notSet = pick == null;

  function onSubmitMaybeWarn(e: FormEvent<HTMLFormElement>) {
    if (withCosts && !skipCostWarn.current && linesMissingSupplierCost(items)) {
      e.preventDefault();
      setCostConfirmOpen(true);
      return;
    }
    skipCostWarn.current = false;
    onSubmit(e);
  }

  function confirmCostAnyway() {
    setCostConfirmOpen(false);
    skipCostWarn.current = true;
    formRef.current?.requestSubmit();
  }

  return (
    <>
    <form ref={setTrackedFormEl} onSubmit={onSubmitMaybeWarn} noValidate>
      <FirstErrorFocus watch={state} />
      <input type="hidden" name="payload" value={JSON.stringify(payload)} />
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
          {state.message}
        </div>
      )}

      {mode === "quote" && notSet && (
        <div className="alert wh-not-set" role="alert">
          {WITHHOLDING_NOT_SET_NOTICE}
        </div>
      )}

      <div className="edit-topbar">
        <button
          className="btn"
          type="submit"
          disabled={pending || (mode === "quote" && !h.customerId) || Object.keys(whPctErrors).length > 0}
          aria-busy={pending || undefined}
        >
          {pending ? "Saving…" : isNew ? "Create quote" : "Save changes"}
        </button>
        <SaveStatus status={saveStatus} onRetry={retry} />
        <a className="btn btn-secondary" href={cancelHref}>
          Cancel
        </a>
      </div>

      <div className="card">
        <h2>{mode === "quote" ? "Quote details" : "Order details"}</h2>
        <div className="form-grid">
          {mode === "quote" ? (
            <div className={`field${e.customerId ? " has-error" : ""}`}>
              <label htmlFor="customerId">
                Customer<span className="req"> *</span>
              </label>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                <select id="customerId" value={h.customerId} onChange={(ev) => pickCustomer(ev.target.value)} style={{ flex: 1, minWidth: 160 }}>
                  <option value="">Pick a customer…</option>
                  {customerList.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAddCustomerOpen(true)}>
                  Add customer
                </button>
              </div>
              <div className="hint">{customerWithholdingHint(pickSnapshots)}</div>
              {e.customerId && <div className="error">{e.customerId}</div>}
            </div>
          ) : (
            <div className="field">
              <span className="label">Customer</span>
              <div className="strong" style={{ padding: "8px 0" }}>
                {customer?.name}
              </div>
              <div className="hint">{customerWithholdingHint(usualSnapshots)}</div>
            </div>
          )}
          <div className={`field${e.contactId ? " has-error" : ""}`}>
            <label htmlFor="contactId">Contact</label>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
              <select id="contactId" value={h.contactId} onChange={(ev) => setH({ ...h, contactId: ev.target.value })} disabled={!customer} style={{ flex: 1, minWidth: 160 }}>
                <option value="">None</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.isMain ? " (main)" : ""}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-secondary btn-sm" disabled={!customer} onClick={() => setAddContactOpen(true)}>
                Add contact
              </button>
            </div>
            {e.contactId && <div className="error">{e.contactId}</div>}
          </div>
          {mode === "quote" ? (
            <>
              <div className={`field${e.date ? " has-error" : ""}`}>
                <label htmlFor="date">
                  Date<span className="req"> *</span>
                </label>
                <input id="date" type="date" className="input" value={h.date} onChange={(ev) => setH({ ...h, date: ev.target.value })} />
                {e.date ? <div className="error">{e.date}</div> : isNew && <div className="hint">The number (QT-year-####) is given when you save.</div>}
              </div>
              <div className={`field${e.validUntil ? " has-error" : ""}`}>
                <label htmlFor="validUntil">Valid until</label>
                <input id="validUntil" type="date" className="input" value={h.validUntil} onChange={(ev) => setH({ ...h, validUntil: ev.target.value })} />
                {e.validUntil ? <div className="error">{e.validUntil}</div> : <div className="hint">Defaults from Settings → Quote defaults.</div>}
              </div>
            </>
          ) : (
            <>
              <div className={`field${e.buyerPoNo ? " has-error" : ""}`}>
                <label htmlFor="buyerPoNo">Buyer PO no.</label>
                <input id="buyerPoNo" type="text" value={h.buyerPoNo} onChange={(ev) => setH({ ...h, buyerPoNo: ev.target.value })} />
                {e.buyerPoNo && <div className="error">{e.buyerPoNo}</div>}
              </div>
              <div className={`field${e.buyerPoDate ? " has-error" : ""}`}>
                <label htmlFor="buyerPoDate">Buyer PO date</label>
                <input id="buyerPoDate" type="date" className="input" value={h.buyerPoDate} onChange={(ev) => setH({ ...h, buyerPoDate: ev.target.value })} />
                {e.buyerPoDate && <div className="error">{e.buyerPoDate}</div>}
              </div>
              <div className="field full">
                <label htmlFor="deliveryAddress">Delivery address</label>
                <textarea id="deliveryAddress" rows={2} value={h.deliveryAddress} onChange={(ev) => setH({ ...h, deliveryAddress: ev.target.value })} />
              </div>
            </>
          )}
          <div className={`field${e.terms ? " has-error" : ""}`}>
            <label htmlFor="terms">Terms</label>
            <select id="terms" value={h.terms} onChange={(ev) => setH({ ...h, terms: ev.target.value })}>
              <option value="">None</option>
              {terms.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          {termsPresets.length > 0 && (
            <div className="field">
              <label htmlFor="termsPreset">Preset</label>
              <select
                id="termsPreset"
                value=""
                onChange={(ev) => {
                  const preset = termsPresets.find((p) => p.name === ev.target.value);
                  if (preset) setH({ ...h, terms: preset.text });
                }}
              >
                <option value="">Fill from a preset…</option>
                {termsPresets.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
              <div className="hint">Fills the terms above · You can still change them after</div>
            </div>
          )}
          {mode === "quote" ? (
            <div className={`field full${e.withholdingCodes || e.withholding ? " has-error" : ""}`}>
              <WithholdingPickField
                rates={rates}
                value={pick}
                onChange={changeQuotePick}
                error={e.withholdingCodes ?? e.withholding}
                clearToNotSet
              />
              {computedDocRates.length > 0 && (
                <div className="wh-computed" role="status" aria-label="Withholding from line rates" style={{ marginTop: 8 }}>
                  {computedDocRates.map((r) => (
                    <span key={r.code} className="chip">
                      {r.label}
                      {r.atcCode && !r.label.includes(r.atcCode) ? ` · ${r.atcCode}` : ""}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : whFrozenSiNo != null ? (
            <div className={`field so-wh${e.withholdingCodes || e.withholding ? " has-error" : ""}`}>
              <span className="label">Withholding</span>
              <WhSummaryChips docRates={computedDocRates} />
              {e.withholdingCodes || e.withholding ? (
                <div className="error">{e.withholdingCodes ?? e.withholding}</div>
              ) : (
                <div className="hint">
                  Withholding is locked — this order already has SI no. {whFrozenSiNo}. Void that billing to change it.
                </div>
              )}
            </div>
          ) : pricesLocked ? (
            <div className={`field so-wh${e.withholdingCodes || e.withholding ? " has-error" : ""}`}>
              <span className="label">Withholding</span>
              <WhSummaryChips docRates={computedDocRates} />
              {e.withholdingCodes || e.withholding ? (
                <div className="error">{e.withholdingCodes ?? e.withholding}</div>
              ) : (
                <div className="hint">From each line&apos;s WH% · ATC (read-only). Re-apply customer&apos;s withholding to refresh.</div>
              )}
            </div>
          ) : pickRetired ? (
            <div className={`field so-wh${e.withholdingCodes || e.withholding ? " has-error" : ""}`}>
              <span className="label">Withholding</span>
              {computedDocRates.length > 0 ? (
                <WhSummaryChips docRates={computedDocRates} />
              ) : (
                <div className="faint">None recorded on this order.</div>
              )}
              {e.withholdingCodes || e.withholding ? (
                <div className="error">{e.withholdingCodes ?? e.withholding}</div>
              ) : (
                <div className="hint">
                  Withholding is typed from the customer&apos;s Form 2307 when the collection is recorded.
                </div>
              )}
            </div>
          ) : (
            <div className={`field so-wh${e.withholdingCodes || e.withholding ? " has-error" : ""}`}>
              <WithholdingPickField
                rates={rates}
                value={pick}
                onChange={changeSoPick}
                error={e.withholdingCodes ?? e.withholding}
                clearToNotSet
              />
              {soPickCoverage && (
                <div className="hint">
                  Pick applies to {soPickCoverage.applied} of {soPickCoverage.total} lines.
                  {soPickCoverage.kept > 0 && ` ${soPickCoverage.kept} hand-set line${soPickCoverage.kept > 1 ? "s" : ""} keep their own WH% / ATC.`}
                  {soPickCoverage.cleared > 0 && ` ${soPickCoverage.cleared} line${soPickCoverage.cleared > 1 ? "s" : ""} get no withholding from this pick.`}
                </div>
              )}
              {computedDocRates.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <WhSummaryChips docRates={computedDocRates} />
                </div>
              )}
            </div>
          )}
          <div className="field full">
            <label htmlFor="notes">Notes</label>
            <textarea id="notes" rows={2} value={h.notes} onChange={(ev) => setH({ ...h, notes: ev.target.value })} />
          </div>
        </div>
      </div>

      <div className={`card${mode === "salesOrder" ? " so-items-card" : ""}`}>
        <div className="card-head">
          <h2>Items</h2>
          <div className="right" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {!pickRetired && (
              <button type="button" className="btn btn-secondary btn-sm" disabled={!customer || pricesLocked} onClick={reapplyFromCustomer}>
                {REAPPLY_WITHHOLDING_LABEL}
              </button>
            )}
            {!pricesLocked && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setItems((xs) => [...xs, blankItem(pickSnapshots ?? [])])}>
                Add line
              </button>
            )}
          </div>
        </div>
        {pricesLocked && <p className="faint">Prices on a won sales order are locked. An Admin can change them with a reason.</p>}
        {itemErrors.length > 0 && (
          <div className="alert error" role="alert">
            {itemErrors.map(([k, m]) => {
              const n = Number(k.split(".")[1]);
              return <div key={k}>{Number.isFinite(n) ? `Line ${n + 1}: ${m}` : m}</div>;
            })}
          </div>
        )}
        <div className={`edit-table items-edit${mode === "salesOrder" ? " so-items-edit" : ""}`}>
          <table className="list">
            <thead>
              <tr>
                <th>Description</th>
                <th className="col-kind">Kind</th>
                <th className="num col-qty">Qty</th>
                <th className="col-unit">Unit</th>
                {withCosts && <th className="col-supplier">Supplier</th>}
                {withCosts && <th className="num col-money">Unit cost</th>}
                {withCosts && <th className="num col-money">Supplier total</th>}
                <th className="num col-money">Price</th>
                <th className="num col-money">Total</th>
                {withCosts && <th className="num col-money">Margin</th>}
                <th className="num col-wh">WH% / ATC</th>
                <th className="col-actions" aria-label="Line actions" />
              </tr>
            </thead>
            <tbody>
              {items.map((i, idx) => {
                const a = safeLine(i);
                const pctFromRate =
                  i.withholdingRate == null || i.withholdingRate === ""
                    ? ""
                    : (Number(i.withholdingRate) * 100).toFixed(2).replace(/\.?0+$/, "");
                const pct = Object.prototype.hasOwnProperty.call(whPctDrafts, i.key) ? whPctDrafts[i.key]! : pctFromRate;
                const showOverride =
                  i.withholdingOverride || lineDiffersFromUsualPicks(linePicks, i.kind, { rate: i.withholdingRate, atc: i.withholdingAtc });
                return (
                  <tr key={i.key}>
                    <td data-label="Description">
                      <textarea aria-label={`Line ${idx + 1} description`} rows={1} value={i.description} onChange={(ev) => setItem(i.key, { description: ev.target.value })} />
                      {showOverride && <div className="small muted">{OVERRIDE_NOTE}</div>}
                      {mode === "salesOrder" && i.changedVsQuote?.length ? (
                        <div className="small muted" title={i.changedSummary}>
                          <span className="chip dark">Changed</span> vs quote: {i.changedVsQuote.join(" · ")}
                        </div>
                      ) : null}
                      {mode === "salesOrder" && i.orderedQty != null && Number(i.orderedQty) > 0 && (
                        <div className="small faint">Already on a PO ({i.orderedQty})</div>
                      )}
                      {mode === "salesOrder" && i.deliveredQty != null && Number(i.deliveredQty) > 0 && (
                        <div className="small faint">Delivered {i.deliveredQty} — quantity can&apos;t go below that</div>
                      )}
                    </td>
                    <td className="col-kind" data-label="Kind">
                      <select aria-label={`Line ${idx + 1} kind`} value={i.kind} disabled={pricesLocked} onChange={(ev) => changeKind(i.key, ev.target.value as ItemKind)}>
                        <option value="GOODS">Goods</option>
                        <option value="SERVICES">Services</option>
                      </select>
                    </td>
                    <td className="num col-qty" data-label="Qty">
                      <input aria-label={`Line ${idx + 1} qty`} inputMode="decimal" className="w-num-s" value={i.qty} readOnly={pricesLocked} onChange={(ev) => setItem(i.key, { qty: ev.target.value })} />
                    </td>
                    <td className="col-unit" data-label="Unit">
                      <input aria-label={`Line ${idx + 1} unit`} className="w-unit" value={i.unit} onChange={(ev) => setItem(i.key, { unit: ev.target.value })} />
                    </td>
                    {withCosts && (
                      <td className="col-supplier" data-label="Supplier">
                        <SearchPicker
                          widePanel
                          ariaLabel={`Line ${idx + 1} supplier`}
                          value={i.supplierId ?? ""}
                          options={suppliers!.map((s) => ({ id: s.id, label: s.name }))}
                          placeholder="—"
                          emptyOptionLabel="—"
                          onPick={(id) => setItem(i.key, { supplierId: id || null })}
                        />
                      </td>
                    )}
                    {withCosts && (
                      <td className="num col-money" data-label="Unit cost">
                        <input
                          aria-label={`Line ${idx + 1} supplier unit cost`}
                          inputMode="decimal"
                          className="w-num"
                          value={i.supplierUnitCost}
                          onChange={(ev) => setItem(i.key, { supplierUnitCost: formatMoneyInput(ev.target.value) })}
                        />
                      </td>
                    )}
                    {withCosts && <td className="num muted col-money" data-label="Supplier total">{formatPeso(a.supplierTotal)}</td>}
                    <td className="num col-money" data-label="Price">
                      <input aria-label={`Line ${idx + 1} ${ownCompanyName} unit price`} inputMode="decimal" className="w-num" value={i.unitPrice} readOnly={pricesLocked} onChange={(ev) => setItem(i.key, { unitPrice: formatMoneyInput(ev.target.value) })} />
                    </td>
                    <td className="num strong col-money" data-label="Total">{formatPeso(a.total)}</td>
                    {withCosts && (
                      <td className={`num col-money${supplierCostMissing(i.supplierUnitCost) || toScaled(a.margin, 2) >= 0n ? "" : " neg"}`} data-label="Margin">
                        {supplierCostMissing(i.supplierUnitCost) ? COST_NOT_SET_LABEL : formatPeso(a.margin)}
                      </td>
                    )}
                    <td className="num col-wh" data-label="WH% / ATC">
                      <input
                        aria-label={`Line ${idx + 1} withholding percent`}
                        inputMode="decimal"
                        className="w-wh"
                        value={pct}
                        readOnly={pricesLocked}
                        placeholder="—"
                        onChange={(ev) => {
                          const raw = ev.target.value;
                          setWhPctDrafts((prev) => ({ ...prev, [i.key]: raw }));
                          if (/^\d+\.$/.test(raw.trim())) {
                            setWhPctErrors((prev) => {
                              if (!prev[i.key]) return prev;
                              const next = { ...prev };
                              delete next[i.key];
                              return next;
                            });
                            return;
                          }
                          const parsed = parseWithholdingPercentInput(raw);
                          if (!parsed.ok) {
                            setWhPctErrors((prev) => ({ ...prev, [i.key]: parsed.message }));
                            return;
                          }
                          setWhPctErrors((prev) => {
                            if (!prev[i.key]) return prev;
                            const next = { ...prev };
                            delete next[i.key];
                            return next;
                          });
                          changeLineWithholding(i.key, { withholdingRate: parsed.rate });
                        }}
                      />
                      {whPctErrors[i.key] ? <div className="error small">{whPctErrors[i.key]}</div> : null}
                      <input
                        aria-label={`Line ${idx + 1} ATC`}
                        className="w-atc"
                        value={i.withholdingAtc ?? ""}
                        readOnly={pricesLocked}
                        placeholder="ATC"
                        onChange={(ev) => changeLineWithholding(i.key, { withholdingAtc: ev.target.value || null })}
                      />
                    </td>
                    <td className="line-actions">
                      <button type="button" className="btn-link" aria-label={`Move line ${idx + 1} up`} disabled={idx === 0} onClick={() => move(idx, -1)}>
                        ↑
                      </button>
                      <button type="button" className="btn-link" aria-label={`Move line ${idx + 1} down`} disabled={idx === items.length - 1} onClick={() => move(idx, 1)}>
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn-link danger"
                        aria-label={`Remove line ${idx + 1}`}
                        disabled={items.length === 1 || pricesLocked}
                        onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {showPriceReason && (
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="price-override-reason">Reason for the price change</label>
            <textarea
              id="price-override-reason"
              rows={2}
              value={priceOverrideReason}
              onChange={(ev) => setPriceOverrideReason(ev.target.value)}
              placeholder="Required when you change a price, quantity, or total"
            />
            {e.priceOverrideReason && <div className="error">{e.priceOverrideReason}</div>}
          </div>
        )}
        <div className="totals-wrap">
          <div className="wh-internal-panel">
            <div className="wh-internal-panel-label">{WITHHOLDING_INTERNAL_PANEL_LABEL}</div>
            <TotalsBox totals={totals} showCosts={withCosts} />
          </div>
        </div>
      </div>


      {mode === "quote" && (
        <AddCustomerDialog open={addCustomerOpen} onClose={() => setAddCustomerOpen(false)} onSaved={onCustomerSaved} rates={rates} terms={termsOptions} />
      )}
      {addContactOpen && customer && (
        <AddContactDialog
          open={addContactOpen}
          onClose={() => setAddContactOpen(false)}
          owner={{ kind: "customer", id: customer.id }}
          ownerName={customer.name}
          roles={contactRoles}
          onSaved={onContactAdded}
        />
      )}
    </form>
    <ConfirmDialog
      open={costConfirmOpen}
      title={COST_NOT_SET_LABEL}
      body="One or more lines have no supplier cost. Margin will show Cost not set until you enter it. Save anyway?"
      confirmLabel="Save anyway"
      cancelLabel="Go back"
      onCancel={() => setCostConfirmOpen(false)}
      onConfirm={confirmCostAnyway}
    />
    </>
  );
}
