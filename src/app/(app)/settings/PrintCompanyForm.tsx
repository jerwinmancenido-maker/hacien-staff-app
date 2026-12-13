"use client";

// Print & company details: collapsible sections with summary hints,
// sticky live preview, TIN/address warning.
// Collapsed sections stay mounted (hidden) so every field still submits.
//
// PR 7 (Settings plan §6.4/§8): the card adopts the catalogue's
// StickySaveBar and MaskedField. The form stays the bespoke host the
// plan keeps for this card — its save writes TWO sections (company,
// then print) with the logo upload, which no generic save does. The
// default quote terms field no longer lives here: it moved to its
// single home in the Quote terms section (O4), and the print save
// preserves the legacy leaf untouched until the migration clears it.
// Full account numbers never reach this component: `print` arrives
// redacted (page.tsx runs redactPrintForForm) with a mask per account;
// Reveal asks the audited reveal action at click time, and a save that
// posts nothing for a number preserves the stored one server-side.

import { useMemo, useRef, useState, type ReactNode } from "react";
import { useFormAction } from "@/components/useFormAction";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { FileInput } from "@/components/FileInput";
import { clientUploadSizeError } from "@/lib/business-docs/sniff";
import type { FormState } from "@/lib/validation/forms";
import type { Settings } from "@/lib/settings/schema";
import type { AccountMask } from "@/lib/print/account-number";
import { MaskedField, StickySaveBar } from "@/lib/settings/catalog/components";
import { printTaxLabel } from "@/lib/print/tax-wording";
import { missingCompanyWarning } from "@/lib/print/company";

type Company = Settings["company"];
type Print = Settings["print"];
type AccountKind = "banks" | "eWallets";

type SectionId = "letterhead" | "paper" | "notes" | "payment";

export function PrintCompanyForm({
  company,
  print,
  accountMasks,
  versionId,
  action,
  revealAction,
  isVatRegistered,
  maxMb,
}: {
  company: Company;
  /** The print section with every full account number blanked (see the header note). */
  print: Print;
  /** Per-account mask, aligned by row index; null where no full number is stored. */
  accountMasks: { banks: (AccountMask | null)[]; eWallets: (AccountMask | null)[] };
  versionId: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** Fetches one stored full account number at reveal time (audited server-side). */
  revealAction: (kind: AccountKind, index: number) => Promise<string | null>;
  /** The tax category from the settings snapshot — the preview label derives from it. */
  isVatRegistered: boolean;
  maxMb: number;
}) {
  const { state, pending, submit } = useFormAction(action);
  // What staff see in Settings is what prints: the derived label.
  const previewTaxLabel = printTaxLabel(isVatRegistered);
  const [confirming, setConfirming] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const e = state.fieldErrors ?? {};
  const [open, setOpen] = useState<Record<SectionId, boolean>>({
    letterhead: true,
    paper: false,
    notes: false,
    payment: false,
  });
  // Rows whose full-number entry input is open (the masked display is
  // the default; opening the input is how a number is set, replaced,
  // or — posted blank — removed).
  const [editingNumber, setEditingNumber] = useState<Record<string, boolean>>({});

  const [live, setLive] = useState({
    name: company.name,
    tradeName: company.tradeName ?? "",
    tin: company.tin,
    address: company.address,
    phone: company.phone ?? "",
    email: company.email ?? "",
    website: company.website ?? "",
    paperSize: print.paperSize,
    showReceivingReportCosts: !!print.showReceivingReportCosts,
    banks: print.banks,
    eWallets: print.eWallets,
  });

  const emptyBank = {
    bankName: "",
    accountName: "",
    accountLast4: "",
    printFullAccountNumber: false,
    accountNumberFull: "",
  };
  const emptyWallet = {
    provider: "",
    accountName: "",
    accountLast4: "",
    printFullAccountNumber: false,
    accountNumberFull: "",
  };
  const [bankRows, setBankRows] = useState(
    print.banks.length
      ? print.banks.map((b) => ({
          ...b,
          printFullAccountNumber: b.printFullAccountNumber ?? false,
          accountNumberFull: b.accountNumberFull ?? "",
        }))
      : [emptyBank],
  );
  const [walletRows, setWalletRows] = useState(
    print.eWallets.length
      ? print.eWallets.map((w) => ({
          ...w,
          printFullAccountNumber: w.printFullAccountNumber ?? false,
          accountNumberFull: w.accountNumberFull ?? "",
        }))
      : [emptyWallet],
  );

  const warning = useMemo(
    () => missingCompanyWarning({ ...company, name: live.name, tin: live.tin, address: live.address }),
    [company, live.name, live.tin, live.address],
  );

  const val = (name: string, fallback: string) => state.values?.[name] ?? fallback;

  const toggle = (id: SectionId) => setOpen((prev) => ({ ...prev, [id]: !prev[id] }));

  // Summary hints (plan §6.4): each collapsed panel says what it holds,
  // from the values the form actually has — saved settings for the
  // notes, live form state where the form already tracks it.
  const letterheadHint = `${company.logoStorageKey ? "Logo saved" : "No logo"} · ${
    company.email || company.phone ? "contact details set" : "no contact details"
  }`;
  const paperHint = `${live.paperSize} paper · receiving costs ${live.showReceivingReportCosts ? "shown" : "hidden"}`;
  const notesHint = `Delivery notes ${print.deliveryNotes?.trim() ? "set" : "not set"} · warranty notes ${
    print.warrantyNotes?.trim() ? "set" : "not set"
  }`;
  const accountCount = bankRows.length + walletRows.length;
  const storedFullCount =
    accountMasks.banks.filter(Boolean).length + accountMasks.eWallets.filter(Boolean).length;
  const paymentHint = `${accountCount} payment account${accountCount === 1 ? "" : "s"} · ${storedFullCount} with full number stored`;

  const numberCell = (kind: AccountKind, i: number, mask: AccountMask | null) => {
    const name = `${kind}.${i}.accountNumberFull`;
    const err = e[name];
    if (mask && !editingNumber[name]) {
      return (
        <div className="field">
          <span className="label">Full account number</span>
          <div className="masked-account-row">
            <MaskedField
              maskedValue={mask.maskedValue}
              revealable
              onReveal={() => revealAction(kind, i)}
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEditingNumber((prev) => ({ ...prev, [name]: true }))}
            >
              Change
            </button>
          </div>
          {err ? (
            <div className="error" role="alert">
              {err}
            </div>
          ) : (
            <div className="hint">Stored. Saving without changing it keeps it — the number is not on this page.</div>
          )}
        </div>
      );
    }
    return (
      <div className={`field${err ? " has-error" : ""}`}>
        <label htmlFor={name}>Full account number</label>
        <input id={name} name={name} type="text" autoComplete="off" defaultValue={val(name, "")} />
        {err ? (
          <div className="error" role="alert">
            {err}
          </div>
        ) : (
          <div className="hint">
            {mask
              ? "Type the new number to replace the stored one. Leave it blank and save to remove the stored number."
              : "Stored only if you enter it. Digits, spaces or dashes."}
          </div>
        )}
        {mask && (
          <div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEditingNumber((prev) => ({ ...prev, [name]: false }))}
            >
              Cancel — keep the stored number
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="card settings-section print-company-card">
      <h2 className="settings-section-title">Print &amp; company details</h2>
      <p className="muted small">
        These details appear on every printable document. Account numbers print as last 4 digits unless you turn on
        &quot;Print full account number&quot; for a receiving account.
      </p>
      {warning && (
        <div className="settings-notice" role="status">
          <b>{warning}</b>
        </div>
      )}
      <form
        ref={formRef}
        noValidate
        className="print-company-form"
        onSubmit={(ev) => {
          ev.preventDefault();
          // PR 7 scenario-hunt fix (1h): an Enter-key submit while a
          // save is in flight must not reopen the confirm dialog —
          // confirming it would dispatch a duplicate save whose stale
          // version pin overwrites the success message with a spurious
          // conflict. The save button is locked while pending; the
          // form-level submit now is too.
          if (pending) return;
          setConfirming(true);
        }}
        onInput={(ev) => {
          const t = ev.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
          if (!t.name) return;
          if (t.name === "name" || t.name === "tradeName" || t.name === "tin" || t.name === "address" || t.name === "phone" || t.name === "email" || t.name === "website") {
            setLive((prev) => ({ ...prev, [t.name]: t.value }));
          }
          if (t.name === "paperSize") setLive((prev) => ({ ...prev, paperSize: t.value as "A4" | "Letter" }));
        }}
      >
        {state.message && (
          <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
            {state.message}
          </div>
        )}
        <input type="hidden" name="baseVersionId" value={versionId} />
        <input type="hidden" name="logoStorageKey" value={company.logoStorageKey ?? ""} />
        <input type="hidden" name="bankCount" value={String(bankRows.length)} />
        <input type="hidden" name="eWalletCount" value={String(walletRows.length)} />

        <div className="print-company-layout">
          <div className="print-company-fields">
            <CollapsibleSection
              id="letterhead"
              title="Company letterhead"
              hint={letterheadHint}
              open={open.letterhead}
              onToggle={() => toggle("letterhead")}
            >
              <div className="form-grid">
                <Field err={e.name} label="Registered business name" name="name" value={val("name", live.name)} full />
                <Field
                  err={e.tradeName}
                  label="Trade name"
                  name="tradeName"
                  value={val("tradeName", live.tradeName)}
                  hint="Optional. Shown under the registered name."
                />
                <Field err={e.tin} label="TIN (with branch code)" name="tin" value={val("tin", live.tin)} hint="000-000-000-000" />
                <div className={`field full${e.address ? " has-error" : ""}`}>
                  <label htmlFor="address">Address</label>
                  <textarea id="address" name="address" rows={3} autoComplete="off" defaultValue={val("address", live.address)} />
                  {e.address && (
                    <div className="error" role="alert">
                      {e.address}
                    </div>
                  )}
                </div>
                <Field err={e.phone} label="Phone" name="phone" value={val("phone", live.phone)} full />
                <Field err={e.email} label="Email" name="email" value={val("email", live.email)} />
                <Field err={e.website} label="Website" name="website" value={val("website", live.website)} hint="Like haciensolutions.com" />
                <div className={`field full${e.logo || fileError ? " has-error" : ""}`}>
                  <label htmlFor="logo">Company logo</label>
                  <FileInput
                    id="logo"
                    name="logo"
                    accept="image/png,image/jpeg,image/webp"
                    onFilesChange={(files) => {
                      const err = clientUploadSizeError(files, maxMb);
                      setFileError(err);
                      return err;
                    }}
                  />
                  <div className="hint">Optional. PNG/JPEG/WebP. Falls back to the business name when empty.</div>
                  {company.logoStorageKey ? (
                    <label className="check" style={{ marginTop: 8 }}>
                      <input type="checkbox" name="removeLogo" value="1" />
                      <span>
                        <b>Remove the saved logo</b> <span className="muted small">— takes effect when you save</span>
                      </span>
                    </label>
                  ) : null}
                  {(e.logo || fileError) && <div className="error">{e.logo ?? fileError}</div>}
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection
              id="paper"
              title="Paper &amp; tax notes"
              hint={paperHint}
              open={open.paper}
              onToggle={() => toggle("paper")}
            >
              <div className="form-grid">
                <div className="field full">
                  <label htmlFor="paperSize">Paper size</label>
                  <select id="paperSize" name="paperSize" defaultValue={live.paperSize}>
                    <option value="A4">A4 (default)</option>
                    <option value="Letter">Letter</option>
                  </select>
                </div>
                <input
                  type="hidden"
                  name="showInputTaxDisclaimer"
                  value={print.showInputTaxDisclaimer ? "true" : "false"}
                />
                <p className="hint">
                  Billing and collection prints always include: THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX.
                </p>
                <div className="field full field-check">
                  <label className="check" htmlFor="showReceivingReportCosts">
                    <input type="hidden" name="showReceivingReportCosts" value="false" />
                    <input
                      id="showReceivingReportCosts"
                      name="showReceivingReportCosts"
                      type="checkbox"
                      value="true"
                      defaultChecked={!!print.showReceivingReportCosts}
                      onChange={(ev) => setLive((prev) => ({ ...prev, showReceivingReportCosts: ev.target.checked }))}
                    />
                    <span className="check-label-text">Show costs on receiving report prints (internal copies)</span>
                  </label>
                  <div className="hint">OFF by default (qty only). Even when ON, only users with cost-view permission see unit costs.</div>
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection
              id="notes"
              title="Quote / delivery notes"
              hint={notesHint}
              open={open.notes}
              onToggle={() => toggle("notes")}
            >
              <div className="form-grid">
                <div className="field full">
                  <label htmlFor="deliveryNotes">Delivery notes</label>
                  <textarea id="deliveryNotes" name="deliveryNotes" rows={2} defaultValue={print.deliveryNotes ?? ""} />
                </div>
                <div className="field full">
                  <label htmlFor="warrantyNotes">Warranty notes</label>
                  <textarea id="warrantyNotes" name="warrantyNotes" rows={2} defaultValue={print.warrantyNotes ?? ""} />
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection
              id="payment"
              title="Payment instructions"
              hint={paymentHint}
              open={open.payment}
              onToggle={() => toggle("payment")}
            >
              <p className="muted small">
                Last 4 digits are always stored. Turn on &quot;Print full account number&quot; only for accounts
                customers pay into. To remove an account, clear its fields and save.
              </p>
              {bankRows.map((row, i) => (
                <div key={`bank-${i}`} className="print-account-row">
                  <Field
                    label={`Bank ${i + 1} name`}
                    name={`banks.${i}.bankName`}
                    value={row.bankName}
                    err={e[`banks.${i}.bankName`]}
                  />
                  <Field
                    label="Account name"
                    name={`banks.${i}.accountName`}
                    value={row.accountName}
                    err={e[`banks.${i}.accountName`]}
                  />
                  <Field
                    label="Account last 4 digits"
                    name={`banks.${i}.accountLast4`}
                    value={row.accountLast4}
                    err={e[`banks.${i}.accountLast4`]}
                    hint="Exactly 4 digits"
                  />
                  <div className="field field-check">
                    <label className="check" htmlFor={`banks.${i}.printFullAccountNumber`}>
                      <input type="hidden" name={`banks.${i}.printFullAccountNumber`} value="false" />
                      <input
                        id={`banks.${i}.printFullAccountNumber`}
                        name={`banks.${i}.printFullAccountNumber`}
                        type="checkbox"
                        value="true"
                        defaultChecked={!!row.printFullAccountNumber}
                        onChange={(ev) =>
                          setBankRows((rows) =>
                            rows.map((r, idx) => (idx === i ? { ...r, printFullAccountNumber: ev.target.checked } : r)),
                          )
                        }
                      />
                      Print full account number
                    </label>
                    <div className="hint">Only turn on for your own accounts that customers pay into.</div>
                  </div>
                  {numberCell("banks", i, accountMasks.banks[i] ?? null)}
                </div>
              ))}
              <div className="field">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={bankRows.length >= 5}
                  title={bankRows.length >= 5 ? "Maximum of 5 bank accounts" : undefined}
                  onClick={() => setBankRows((r) => [...r, { ...emptyBank }])}
                >
                  Add bank
                </button>
                {bankRows.length >= 5 && <div className="hint">Maximum of 5 — remove one to add another.</div>}
              </div>
              {walletRows.map((row, i) => (
                <div key={`wallet-${i}`} className="print-account-row">
                  <Field
                    label={`E-wallet ${i + 1}`}
                    name={`eWallets.${i}.provider`}
                    value={row.provider}
                    err={e[`eWallets.${i}.provider`]}
                  />
                  <Field
                    label="Account name"
                    name={`eWallets.${i}.accountName`}
                    value={row.accountName}
                    err={e[`eWallets.${i}.accountName`]}
                  />
                  <Field
                    label="Account last 4 digits"
                    name={`eWallets.${i}.accountLast4`}
                    value={row.accountLast4}
                    err={e[`eWallets.${i}.accountLast4`]}
                  />
                  <div className="field field-check">
                    <label className="check" htmlFor={`eWallets.${i}.printFullAccountNumber`}>
                      <input type="hidden" name={`eWallets.${i}.printFullAccountNumber`} value="false" />
                      <input
                        id={`eWallets.${i}.printFullAccountNumber`}
                        name={`eWallets.${i}.printFullAccountNumber`}
                        type="checkbox"
                        value="true"
                        defaultChecked={!!row.printFullAccountNumber}
                        onChange={(ev) =>
                          setWalletRows((rows) =>
                            rows.map((r, idx) => (idx === i ? { ...r, printFullAccountNumber: ev.target.checked } : r)),
                          )
                        }
                      />
                      Print full account number
                    </label>
                    <div className="hint">Only turn on for your own accounts that customers pay into.</div>
                  </div>
                  {numberCell("eWallets", i, accountMasks.eWallets[i] ?? null)}
                </div>
              ))}
              <div className="field">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={walletRows.length >= 5}
                  title={walletRows.length >= 5 ? "Maximum of 5 e-wallets" : undefined}
                  onClick={() => setWalletRows((r) => [...r, { ...emptyWallet }])}
                >
                  Add e-wallet
                </button>
                {walletRows.length >= 5 && <div className="hint">Maximum of 5 — remove one to add another.</div>}
              </div>
            </CollapsibleSection>
          </div>

          <aside className="print-preview-card print-company-preview" aria-live="polite">
            <div className="pp-label">Live preview</div>
            <div className="pp-trade-name" style={{ fontSize: "1.15rem" }}>
              {(live.tradeName ?? "").trim() || live.name || "—"}
            </div>
            <div className="pp-pre">{live.address || "[address not set]"}</div>
            <div className="pp-tin-row">
              <span>TIN {live.tin || "[not set]"}</span>
              {previewTaxLabel ? <span className="pp-nonvat">{previewTaxLabel}</span> : null}
            </div>
            <div className="small muted" style={{ marginTop: 6 }}>
              {[live.email, live.phone].filter(Boolean).join(" · ") || "No email / phone yet"}
            </div>
            <div className="small muted" style={{ marginTop: 8 }}>
              Paper: {live.paperSize}
            </div>
          </aside>
        </div>

        <p className="small faint" style={{ marginTop: 14 }}>
          Changes apply to new documents; current letterhead also feeds PO/statement prints.
        </p>
        <StickySaveBar scopeLabel="Saves Print & company only" busy={pending} disabled={!!fileError} />
      </form>
      <ConfirmDialog
        open={confirming}
        title="Change print & company details?"
        body="This saves a new settings version. Documents already made keep older company snapshots where they were pinned."
        confirmLabel="Save changes"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          if (formRef.current) submit(formRef.current);
        }}
      />
    </div>
  );
}

function CollapsibleSection({
  id,
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: ReactNode;
  /** Summary hint shown beside the title — what the panel holds (plan §6.4). */
  hint?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const panelId = `print-section-${id}`;
  const btnId = `print-section-${id}-btn`;
  return (
    <div className={`print-collapse${open ? " is-open" : ""}`} data-section={id}>
      <h3 className="print-collapse-head">
        <button
          type="button"
          id={btnId}
          className="print-collapse-toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
        >
          <span className={`print-collapse-chevron${open ? " is-open" : ""}`} aria-hidden />
          <span>{title}</span>
          {hint && <span className="print-collapse-hint small muted">{hint}</span>}
        </button>
      </h3>
      {/* Hidden-not-unmounted: collapsed panels stay in the DOM so fields still submit. */}
      <div
        id={panelId}
        role="region"
        aria-labelledby={btnId}
        className={`print-collapse-body${open ? "" : " is-collapsed"}`}
        data-collapsed={open ? "0" : "1"}
        inert={open ? undefined : true}
      >
        {children}
      </div>
    </div>
  );
}

function Field({
  label,
  name,
  value,
  err,
  hint,
  full,
}: {
  label: string;
  name: string;
  value: string;
  err?: string;
  hint?: string;
  full?: boolean;
}) {
  return (
    <div className={`field${full ? " full" : ""}${err ? " has-error" : ""}`}>
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} type="text" autoComplete="off" defaultValue={value} />
      {err ? (
        <div className="error" role="alert">
          {err}
        </div>
      ) : (
        hint && <div className="hint">{hint}</div>
      )}
    </div>
  );
}
