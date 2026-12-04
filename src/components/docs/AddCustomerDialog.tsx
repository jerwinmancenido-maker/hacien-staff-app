"use client";

// Right-side drawer: create a customer from the quote editor without leaving
// the page. On save, the parent picks the new customer and keeps quote data.

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { signalSessionExpired } from "@/components/useFormAction";
import { useFocusReturn } from "@/components/useFocusReturn";
import { WithholdingPickField } from "@/components/WithholdingPickField";
import type { WithholdingSnapshot } from "@/lib/quotes/calc";
import { customerWithholdingHint } from "@/lib/quotes/customer-withholding-hint";
import { defaultWithholdingPickFor } from "@/lib/quotes/withholding-defaults";
import {
  WITHHOLDING_TYPE_FORM_LABELS,
  WITHHOLDING_TYPE_FORM_ORDER,
} from "@/lib/withholding/display";
import {
  createCustomerForQuoteAction,
  type CreatedQuoteCustomer,
  type CreateCustomerForQuoteState,
} from "@/app/(app)/quotes/create-customer-action";

type Props = {
  open: boolean;
  onClose: () => void;
  onSaved: (customer: CreatedQuoteCustomer) => void;
  /** Active Settings → Withholding rates for the pick field. */
  rates: WithholdingSnapshot[];
  /** Allowed payment terms list from Settings. */
  terms?: string[];
};

const DEFAULT_TERMS = [
  "50% down, 50% on delivery",
  "100% upfront (software and special orders)",
  "Net 30 (approved accounts only)",
  "COD",
];

function termsDefault(list?: string[]) {
  const opts = list && list.length > 0 ? list : DEFAULT_TERMS;
  return opts[0] ?? "";
}

const empty = {
  name: "",
  tin: "",
  withholdingType: "",
  defaultTerms: DEFAULT_TERMS[0],
  address: "",
  barangay: "",
  cityMunicipality: "",
  province: "",
  zip: "",
  contactName: "",
  contactRole: "",
  email: "",
  phone: "",
};

export function AddCustomerDialog({ open, onClose, onSaved, rates, terms }: Props) {
  // Finding 1648: same shared focus return as the Modal path.
  useFocusReturn(open);
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const [formKey, setFormKey] = useState(0);
  const termOptions = terms && terms.length > 0 ? terms : DEFAULT_TERMS;
  const [v, setV] = useState(() => ({ ...empty, defaultTerms: termsDefault(terms) }));
  const [pick, setPick] = useState<string[] | null>(null);
  const [state, setState] = useState<CreateCustomerForQuoteState>({});
  const [pending, startTransition] = useTransition();
  const e = state.fieldErrors ?? {};
  const typeIsYes = v.withholdingType === "GOVERNMENT" || v.withholdingType === "TOP_WITHHOLDING_AGENT";
  const effectivePick = v.withholdingType === "NONE" ? [] : pick;
  const pickSnapshots =
    effectivePick == null ? null : rates.filter((r) => effectivePick.includes(r.code));
  const pickHint = customerWithholdingHint(pickSnapshots);

  function onTypeChange(next: string) {
    setV({ ...v, withholdingType: next });
    const suggested = defaultWithholdingPickFor(next);
    setPick(suggested == null ? null : [...suggested]);
  }

  function close() {
    if (pending) return;
    onClose();
    // Reset on next open via remount key (avoids setState-in-effect lint).
    setFormKey((k) => k + 1);
    setV({ ...empty, defaultTerms: termsDefault(terms) });
    setPick(null);
    setState({});
  }

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => firstRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open, formKey]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !pending) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
  }, [open, pending]);

  if (!open) return null;

  function doSubmit(confirmed: boolean) {
    const fd = new FormData();
    for (const [k, val] of Object.entries(v)) fd.set(k, val);
    fd.set("defaultWithholdingJson", pick == null ? "" : JSON.stringify(pick));
    // Finding 1364: only the warning's "Save anyway" confirms a duplicate.
    if (confirmed) fd.set("confirmDuplicateName", "1");
    startTransition(async () => {
      const res = await createCustomerForQuoteAction({}, fd);
      signalSessionExpired(res);
      setState(res);
      if (res.ok && res.customer) {
        onSaved(res.customer);
        onClose();
      }
    });
  }

  function submit(ev: React.FormEvent) {
    ev.preventDefault();
    doSubmit(false);
  }

  return (
    <div className="quote-drawer-root" role="presentation">
      <button type="button" className="quote-drawer-backdrop" aria-label="Close" disabled={pending} onClick={close} />
      <aside className="quote-drawer" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="quote-drawer-head">
          <h2 id={titleId}>Add new customer</h2>
          <button type="button" className="btn-link quote-drawer-x" aria-label="Close" disabled={pending} onClick={close}>
            ×
          </button>
        </div>
        <form key={formKey} className="quote-drawer-body" onSubmit={submit} noValidate>
          {state.message && !state.ok && (
            <div className="alert error" role="alert">
              {state.message}
            </div>
          )}
          {state.warning && (
            <div className="alert warn" role="alert">
              <p>{state.warning}</p>
              <div className="form-actions">
                <button type="button" className="btn" disabled={pending} onClick={() => doSubmit(true)}>
                  Save anyway
                </button>
                <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => setState({})}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          <div className={`field${e.name ? " has-error" : ""}`}>
            <label htmlFor="acq-name">
              Customer name<span className="req"> *</span>
            </label>
            <input
              ref={firstRef}
              id="acq-name"
              type="text"
              value={v.name}
              onChange={(ev) => setV({ ...v, name: ev.target.value })}
              autoComplete="organization"
            />
            {e.name && <div className="error">{e.name}</div>}
          </div>
          <div className="quote-drawer-row quote-drawer-tin-type">
            <div className={`field${e.tin ? " has-error" : ""}`}>
              <label htmlFor="acq-tin">TIN</label>
              <input
                id="acq-tin"
                type="text"
                value={v.tin}
                onChange={(ev) => setV({ ...v, tin: ev.target.value })}
                inputMode="numeric"
                placeholder="000-000-000-000"
              />
              {e.tin && <div className="error">{e.tin}</div>}
            </div>
            <div className={`field${e.withholdingType ? " has-error" : ""}`}>
              <label htmlFor="acq-type">
                Withholding<span className="req"> *</span>
              </label>
              <select id="acq-type" value={v.withholdingType} onChange={(ev) => onTypeChange(ev.target.value)}>
                <option value="">Pick one…</option>
                {WITHHOLDING_TYPE_FORM_ORDER.map((t) => (
                  <option key={t} value={t}>
                    {WITHHOLDING_TYPE_FORM_LABELS[t]}
                  </option>
                ))}
              </select>
              <div className="hint">
                {v.withholdingType === "NONE"
                  ? "No withholding — rates are saved as none."
                  : "Label only — rates are picked in Withholding below."}
              </div>
              {e.withholdingType && <div className="error">{e.withholdingType}</div>}
            </div>
          </div>
          {typeIsYes ? (
            <>
              <WithholdingPickField
                rates={rates}
                value={pick}
                onChange={setPick}
                disabled={pending}
                error={e.defaultWithholding}
              />
              <div className="hint">{pickHint}</div>
            </>
          ) : (
            <input type="hidden" name="defaultWithholdingJson" value={v.withholdingType === "NONE" ? "[]" : ""} />
          )}
          <div className={`field${e.defaultTerms ? " has-error" : ""}`}>
            <label htmlFor="acq-terms">
              Payment terms<span className="req"> *</span>
            </label>
            <select id="acq-terms" value={v.defaultTerms} onChange={(ev) => setV({ ...v, defaultTerms: ev.target.value })}>
              <option value="">Pick payment terms…</option>
              {termOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            {e.defaultTerms && <div className="error">{e.defaultTerms}</div>}
          </div>
          <div className={`field${e.address ? " has-error" : ""}`}>
            <label htmlFor="acq-address">Unit / building / street</label>
            <textarea id="acq-address" rows={2} value={v.address} onChange={(ev) => setV({ ...v, address: ev.target.value })} placeholder="Unit 4B, Sample Tower, 12 Rizal St." />
          </div>
          <div className="quote-drawer-row">
            <div className={`field${e.barangay ? " has-error" : ""}`}>
              <label htmlFor="acq-barangay">Barangay</label>
              <input id="acq-barangay" type="text" value={v.barangay} onChange={(ev) => setV({ ...v, barangay: ev.target.value })} placeholder="San Antonio" />
              {e.barangay && <div className="error">{e.barangay}</div>}
            </div>
            <div className={`field${e.cityMunicipality ? " has-error" : ""}`}>
              <label htmlFor="acq-city">City / municipality</label>
              <input id="acq-city" type="text" value={v.cityMunicipality} onChange={(ev) => setV({ ...v, cityMunicipality: ev.target.value })} placeholder="Pasig" />
              {e.cityMunicipality && <div className="error">{e.cityMunicipality}</div>}
            </div>
          </div>
          <div className="quote-drawer-row">
            <div className={`field${e.province ? " has-error" : ""}`}>
              <label htmlFor="acq-province">Province</label>
              <input id="acq-province" type="text" value={v.province} onChange={(ev) => setV({ ...v, province: ev.target.value })} placeholder="Metro Manila" />
              {e.province && <div className="error">{e.province}</div>}
            </div>
            <div className={`field${e.zip ? " has-error" : ""}`}>
              <label htmlFor="acq-zip">ZIP code</label>
              <input id="acq-zip" type="text" inputMode="numeric" maxLength={4} pattern="\d{4}" value={v.zip} onChange={(ev) => setV({ ...v, zip: ev.target.value })} placeholder="1605" />
              {e.zip && <div className="error">{e.zip}</div>}
            </div>
          </div>
          <div className="hint">Saved as the default billing and delivery address.</div>
          <div className="quote-drawer-row">
            <div className={`field${e.contactName ? " has-error" : ""}`}>
              <label htmlFor="acq-contact">Contact person</label>
              <input
                id="acq-contact"
                type="text"
                value={v.contactName}
                onChange={(ev) => setV({ ...v, contactName: ev.target.value })}
              />
              {e.contactName && <div className="error">{e.contactName}</div>}
            </div>
            <div className={`field${e.contactRole ? " has-error" : ""}`}>
              <label htmlFor="acq-role">Position</label>
              <input
                id="acq-role"
                type="text"
                value={v.contactRole}
                onChange={(ev) => setV({ ...v, contactRole: ev.target.value })}
              />
            </div>
          </div>
          <div className="quote-drawer-row">
            <div className={`field${e.email ? " has-error" : ""}`}>
              <label htmlFor="acq-email">Email</label>
              <input
                id="acq-email"
                type="email"
                value={v.email}
                onChange={(ev) => setV({ ...v, email: ev.target.value })}
                autoComplete="email"
              />
              {e.email && <div className="error">{e.email}</div>}
            </div>
            <div className={`field${e.phone ? " has-error" : ""}`}>
              <label htmlFor="acq-phone">Phone</label>
              <input
                id="acq-phone"
                type="tel"
                value={v.phone}
                onChange={(ev) => setV({ ...v, phone: ev.target.value })}
                placeholder="e.g. +63 917 123-4567"
                autoComplete="tel"
              />
              {e.phone && <div className="error">{e.phone}</div>}
            </div>
          </div>
          <div className="quote-drawer-foot">
            <span className="muted small">Saves and picks this customer</span>
            <button type="button" className="btn btn-secondary" disabled={pending} onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn" disabled={pending || !v.name.trim() || !v.withholdingType || !v.defaultTerms.trim()} aria-busy={pending || undefined}>
              {pending ? "Saving…" : "Save customer"}
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
