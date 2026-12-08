"use client";

// The catalogue editor's scalar form (catalogue plan §4.3): store fields
// (price + priceState through the PR 1 write-rule matrix), public copy,
// SEO scalars and — basic scalar inputs only — the Shelf-2 plan fields.
// Specs / photos / preview / history are PR 3–4 and are NOT built here.
//
// Editor behaviours the plan names:
//  - the price input is DISABLED while On quotation is selected, with
//    its hint; switching a priced record to On quotation announces the
//    clearing before save;
//  - choosing Firm shows the guard's reason inline when price or source
//    is missing (the service still enforces on save);
//  - a price over the ₱1,000,000 outlier bound needs the second-look
//    tick (priceConfirmed) or the service refuses it;
//  - a FIRM record shows Approvers the form normally; the standing
//    keep-firm notice for non-Approvers is rendered by the page.

import { useState } from "react";
import { useFormAction } from "@/components/useFormAction";
import { Field } from "@/components/Field";
import type { FormState } from "@/lib/validation/forms";

export type CatalogueFormRecord = {
  id: string;
  shelf: "PRODUCTS" | "SUBSCRIPTIONS";
  everPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
  sellingPrice: string | null;
  priceState: "FIRM" | "INDICATIVE" | "ON_QUOTATION";
  availability: "ORDERABLE" | "QUOTE_ONLY" | "HIDDEN";
  specSource: string | null;
  publicShortDescription: string | null;
  publicLongDescription: string | null;
  storeCategorySlug: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  productSlug: string | null;
  searchTerms: string | null;
  planName: string | null;
  publisher: string | null;
  termOptionsText: string;
  seatsMin: number | null;
  seatsMax: number | null;
  seatsStep: number | null;
  billingShape: string | null;
  renewalBehaviour: string | null;
};

const OUTLIER_BOUND = 1_000_000;

export function CatalogueEditForm({
  record,
  action,
  canEdit,
  canSeeInternal,
  vocabulary,
  itemDefaultPrice,
}: {
  record: CatalogueFormRecord;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  canEdit: boolean;
  /** specSource + the ERP default-price reference render only to
   * edit_data holders (§4.5). */
  canSeeInternal: boolean;
  vocabulary: string[];
  itemDefaultPrice: string | null;
}) {
  const { state, pending, onSubmit, formRef } = useFormAction(action);
  const e = state.fieldErrors ?? {};
  const v = (k: keyof CatalogueFormRecord) => state.values?.[k] ?? (record[k] as string | null) ?? "";

  const [priceState, setPriceState] = useState<string>(v("priceState") || "ON_QUOTATION");
  const [price, setPrice] = useState<string>(record.sellingPrice ?? "");
  const [specSource, setSpecSource] = useState<string>(record.specSource ?? "");
  const [seoTitle, setSeoTitle] = useState<string>(record.seoTitle ?? "");
  const [seoDescription, setSeoDescription] = useState<string>(record.seoDescription ?? "");
  const [productSlug, setProductSlug] = useState<string>(record.productSlug ?? "");

  const onQuotation = priceState === "ON_QUOTATION";
  const priceNumber = Number(price.replace(/[^0-9.]/g, ""));
  const isOutlier = !onQuotation && Number.isFinite(priceNumber) && priceNumber > OUTLIER_BOUND;
  const firmBlockedReason =
    priceState === "FIRM"
      ? !price.trim()
        ? "A firm price needs a selling price — enter the price, or choose Indicative or On quotation."
        : !specSource.trim()
          ? "A firm price needs a committed source code — add the source code, or choose Indicative."
          : null
      : null;
  const clearingNotice =
    onQuotation && record.sellingPrice != null
      ? "Saving will clear the current price; it stays recoverable in the change history."
      : null;

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate>
      <input type="hidden" name="updatedAt" value={record.updatedAt} />
      {state.message && (
        <div className={`alert ${state.ok ? "ok" : "error"}`} role="status">
          {state.message}
        </div>
      )}
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
        <h2>Store fields</h2>
        <div className="form-grid">
          <Field label="Shelf" name="shelf" error={e.shelf} hint={record.everPublished ? "Locked — this record has been published." : undefined}>
            <select id="shelf" name="shelf" defaultValue={record.shelf} disabled={record.everPublished}>
              <option value="PRODUCTS">Products</option>
              <option value="SUBSCRIPTIONS">Subscriptions</option>
            </select>
          </Field>
          <Field
            label="Price state"
            name="priceState"
            error={e.priceState}
            hint={firmBlockedReason ?? undefined}
          >
            <select id="priceState" name="priceState" value={priceState} onChange={(ev) => setPriceState(ev.target.value)}>
              <option value="ON_QUOTATION">On quotation</option>
              <option value="INDICATIVE">Indicative</option>
              <option value="FIRM">Firm</option>
            </select>
          </Field>
          <Field
            label="Selling price (₱)"
            name="sellingPrice"
            error={e.sellingPrice}
            hint={
              onQuotation
                ? "On quotation — no store price is kept; switch to Indicative or Firm to set one."
                : (clearingNotice ?? "The store selling price. Never copied from the ERP default price.")
            }
          >
            <input
              id="sellingPrice"
              name="sellingPrice"
              type="text"
              inputMode="decimal"
              value={price}
              onChange={(ev) => setPrice(ev.target.value)}
              disabled={onQuotation}
              placeholder="0.00"
            />
          </Field>
          <Field label="Availability" name="availability" error={e.availability}>
            <select id="availability" name="availability" defaultValue={record.availability}>
              <option value="ORDERABLE">Orderable</option>
              <option value="QUOTE_ONLY">Quote only</option>
              <option value="HIDDEN">Hidden</option>
            </select>
          </Field>
          {canSeeInternal && (
            <Field
              label="Committed source"
              name="specSource"
              error={e.specSource}
              hint="Neutral code only, never a supplier name. Internal — never shown on the store."
            >
              <input
                id="specSource"
                name="specSource"
                type="text"
                value={specSource}
                onChange={(ev) => setSpecSource(ev.target.value)}
              />
            </Field>
          )}
          <Field label="Store category" name="storeCategorySlug" error={e.storeCategorySlug} hint={vocabulary.length ? "Pick from the governed category list." : "No governed category list yet — enter the slug the website uses."}>
            <>
              <input
                id="storeCategorySlug"
                name="storeCategorySlug"
                type="text"
                defaultValue={v("storeCategorySlug")}
                list={vocabulary.length ? "category-vocabulary" : undefined}
                placeholder="e.g. software"
              />
              {vocabulary.length > 0 && (
                <datalist id="category-vocabulary">
                  {vocabulary.map((slug) => (
                    <option key={slug} value={slug} />
                  ))}
                </datalist>
              )}
            </>
          </Field>
          <Field
            label="Product slug"
            name="productSlug"
            error={e.productSlug}
            hint={record.publishedAt ? "Slug locked while published — unpublish to change it." : "The store URL key. Left blank, one is made from the product name when the listing is switched on."}
          >
            <input id="productSlug" name="productSlug" type="text" value={productSlug} onChange={(ev) => setProductSlug(ev.target.value)} readOnly={!!record.publishedAt} maxLength={140} />
          </Field>
          {canSeeInternal && itemDefaultPrice != null && (
            <div className="field">
              <span className="small faint">ERP default price — reference only, never the store price: ₱{itemDefaultPrice}</span>
            </div>
          )}
        </div>
        {clearingNotice && (
          <div className="alert warn" role="alert">
            {clearingNotice}
          </div>
        )}
        {isOutlier && (
          <div className="field">
            <label>
              <input type="checkbox" name="priceConfirmed" value="1" /> This price is over ₱1,000,000 — I have
              checked it is right (second look).
            </label>
          </div>
        )}

        <h2>Public copy</h2>
        <p className="small faint">
          Public words. Write in HACIEN&apos;s own words from the source facts — never paste supplier text. The
          internal item details are not shown here on purpose.
        </p>
        <div className="form-grid">
          <Field label="Short description" name="publicShortDescription" error={e.publicShortDescription} full>
            <textarea id="publicShortDescription" name="publicShortDescription" defaultValue={v("publicShortDescription")} rows={2} maxLength={600} />
          </Field>
          <Field label="Long description" name="publicLongDescription" error={e.publicLongDescription} full>
            <textarea id="publicLongDescription" name="publicLongDescription" defaultValue={v("publicLongDescription")} rows={5} maxLength={4000} />
          </Field>
        </div>

        <h2>Search (SEO)</h2>
        <div className="form-grid">
          <Field label="SEO title" name="seoTitle" error={e.seoTitle} hint={`Aim for about 70 characters or fewer — ${seoTitle.length} typed. The limit is 191.`} full>
            <input id="seoTitle" name="seoTitle" type="text" value={seoTitle} onChange={(ev) => setSeoTitle(ev.target.value)} maxLength={191} />
          </Field>
          <Field label="SEO description" name="seoDescription" error={e.seoDescription} hint={`Aim for about 170 characters or fewer — ${seoDescription.length} typed. The limit is 320.`} full>
            <textarea id="seoDescription" name="seoDescription" value={seoDescription} onChange={(ev) => setSeoDescription(ev.target.value)} rows={2} maxLength={320} />
          </Field>
          <Field label="Search terms" name="searchTerms" error={e.searchTerms} hint="Held for the store's own search — never shown as a page tag." full>
            <input id="searchTerms" name="searchTerms" type="text" defaultValue={v("searchTerms")} maxLength={300} />
          </Field>
        </div>

        {record.shelf === "PRODUCTS" && (
          <div style={{ marginTop: 4 }}>
            <span className="small faint">How this product reads in Google search results — a mock from the values above, exactly as typed:</span>
            <div style={{ border: "1px solid var(--border, #ddd)", borderRadius: 8, padding: "10px 12px", marginTop: 6, maxWidth: 620 }}>
              <p className="small faint" style={{ margin: 0 }}>
                haciensolutions.com › store › {productSlug.trim() || "your-product-slug"}
              </p>
              <p style={{ margin: "2px 0", color: "var(--accent, #2563eb)", fontSize: 16 }}>
                {seoTitle.trim() || "Your SEO title — written above"}
              </p>
              <p className="small" style={{ margin: 0 }}>
                {seoDescription.trim() || "Your SEO description — written above. This is the text a buyer reads before deciding to click."}
              </p>
            </div>
            <p className="small faint">Google may shorten or rewrite the text; the store page itself always carries the full values.</p>
          </div>
        )}

        {record.shelf === "SUBSCRIPTIONS" && (
          <>
            <h2>Plan details</h2>
            <div className="form-grid">
              <Field label="Plan name" name="planName" error={e.planName}>
                <input id="planName" name="planName" type="text" defaultValue={v("planName")} />
              </Field>
              <Field label="Publisher" name="publisher" error={e.publisher}>
                <input id="publisher" name="publisher" type="text" defaultValue={v("publisher")} />
              </Field>
              <Field label="Billing shape" name="billingShape" error={e.billingShape} hint="Consumption plans are treated as on-quotation by the store, whatever price state is stored.">
                <select id="billingShape" name="billingShape" defaultValue={record.billingShape ?? ""}>
                  <option value="">—</option>
                  <option value="FIXED">Fixed</option>
                  <option value="CONSUMPTION">Consumption</option>
                </select>
              </Field>
              <Field label="Term options" name="termOptions" error={e.termOptions} hint="Comma-separated, e.g. monthly, annual.">
                <input id="termOptions" name="termOptions" type="text" defaultValue={record.termOptionsText} />
              </Field>
              <Field label="Seats — minimum" name="seatsMin" error={e.seatsMin}>
                <input id="seatsMin" name="seatsMin" type="number" defaultValue={record.seatsMin ?? ""} />
              </Field>
              <Field label="Seats — maximum" name="seatsMax" error={e.seatsMax}>
                <input id="seatsMax" name="seatsMax" type="number" defaultValue={record.seatsMax ?? ""} />
              </Field>
              <Field label="Seats — step" name="seatsStep" error={e.seatsStep}>
                <input id="seatsStep" name="seatsStep" type="number" defaultValue={record.seatsStep ?? ""} />
              </Field>
              <Field label="Renewal behaviour" name="renewalBehaviour" error={e.renewalBehaviour}>
                <input id="renewalBehaviour" name="renewalBehaviour" type="text" defaultValue={v("renewalBehaviour")} />
              </Field>
            </div>
          </>
        )}

        {canEdit && (
          <div className="form-actions">
            <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
        )}
      </fieldset>
    </form>
  );
}
