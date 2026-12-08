// The Store preview panel on the catalogue edit page (PR 4;
// catalogue plan §4.3): renders EXACTLY the public view — the
// allowlist projection from src/lib/store-catalogue/preview.ts and
// nothing else. If a field is not in this panel, it never crosses
// to the store: the separation proof, in-product. Photo images
// render through the authenticated staff route (the panel is a
// staff screen); the public URL each photo will serve at is shown
// under it once the record is published. E3 updated the field set
// to the detail plan §6.1 allowlist: photo objects with captions,
// the SEO pair + slug + search terms, and the FAQ rows.

import { formatPeso } from "@/lib/format";
import type { CataloguePreview as Preview } from "@/lib/store-catalogue/preview";

const PRICE_STATE_TEXT = { firm: "Firm price", indicative: "Indicative price", "on-quotation": "Price on quotation" } as const;
const AVAILABILITY_TEXT = { orderable: "Orderable online", "quote-only": "Quotation only", hidden: "Hidden from the store" } as const;

function priceText(cents: number | null, priceState: Preview["priceState"]): string {
  if (priceState === "on-quotation" || cents == null) return "Price on quotation";
  return formatPeso((cents / 100).toFixed(2));
}

function SpecTable({ preview }: { preview: Preview }) {
  const highlights = preview.specs.filter((s) => s.highlight);
  return (
    <>
      {highlights.length > 0 && (
        <>
          <h3>Highlights</h3>
          <ul>
            {highlights.map((s, i) => (
              <li key={i}>
                <strong>{s.label}:</strong> {s.value}
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.specs.length > 0 && (
        <>
          <h3>Specifications</h3>
          <table className="list" aria-label="Store preview specifications">
            <tbody>
              {preview.specs.map((s, i) => (
                <tr key={i}>
                  <th style={{ textAlign: "left" }}>{s.label}</th>
                  <td>{s.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}

export function CataloguePreview({
  preview,
  photos,
  published,
}: {
  preview: Preview;
  photos: { id: string; altText: string | null }[];
  published: boolean;
}) {
  return (
    <div>
      <h2>Store preview</h2>
      <p className="small faint">
        {preview.shelf === "products" ? (
          <>
            Exactly what the store receives — only the public fields, as the website will show them. Internal details, the
            committed source and ERP prices are never part of this view.
          </>
        ) : (
          <>
            This plan&rsquo;s public fields, as they will appear when subscription plans are published to the store. Plans are
            not sent to the store in this version. Internal details and ERP prices are never part of this view.
          </>
        )}
      </p>
      {photos.length > 0 && (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
          {photos.map((photo, i) => (
            <figure key={photo.id} style={{ margin: 0, width: 180 }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- staff route bytes, not a static asset */}
              <img
                src={`/files/catalogue-photo/${photo.id}`}
                alt={photo.altText ?? ""}
                style={{ width: 180, maxWidth: "100%", height: "auto", borderRadius: 8, border: "1px solid var(--border, #ddd)" }}
              />
              <figcaption className="small faint">
                {preview.photos[i]?.caption && <span style={{ display: "block" }}>{preview.photos[i]!.caption}</span>}
                {preview.photos[i]?.isPrimary ? <span style={{ display: "block" }}>Main photo</span> : null}
                {published ? preview.photos[i]?.url : "Publishes with the listing"}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {preview.shelf === "products" ? (
        <>
          <h3 style={{ marginBottom: 4 }}>{preview.name || "(no product name)"}</h3>
          <p className="small faint" style={{ marginTop: 0 }}>
            {[preview.brand, preview.model, preview.sku ? `SKU ${preview.sku}` : null, preview.unit].filter(Boolean).join(" · ")}
          </p>
          <p>
            <strong>{priceText(preview.sellingPriceCents, preview.priceState)}</strong>{" "}
            <span className="small faint">
              {PRICE_STATE_TEXT[preview.priceState]} · {AVAILABILITY_TEXT[preview.availability]}
              {preview.storeCategorySlug ? ` · Category: ${preview.storeCategorySlug}` : ""}
            </span>
          </p>
          {preview.publicShortDescription && <p>{preview.publicShortDescription}</p>}
          {preview.publicLongDescription && <p style={{ whiteSpace: "pre-wrap" }}>{preview.publicLongDescription}</p>}
          {(preview.slug || preview.previousSlugs.length > 0 || preview.seoTitle || preview.seoDescription || preview.searchTerms) && (
            <>
              <h3>Search listing</h3>
              <p className="small faint" style={{ marginBottom: 2 }}>
                {preview.slug ? `haciensolutions.com/store/${preview.slug}` : "No slug yet — one is made when the listing is switched on."}
              </p>
              {preview.previousSlugs.length > 0 ? (
                <p className="small faint" style={{ marginBottom: 2 }}>
                  {preview.slug ? "Earlier addresses that now redirect here: " : "Earlier addresses (they redirect here again once this listing is live): "}
                  {preview.previousSlugs.map((s) => `haciensolutions.com/store/${s}`).join(", ")}
                </p>
              ) : null}
              <p style={{ marginTop: 0, marginBottom: 2 }}>
                <strong>{preview.seoTitle || "(no SEO title yet)"}</strong>
              </p>
              <p className="small" style={{ marginTop: 0 }}>
                {preview.seoDescription || "(no SEO description yet)"}
              </p>
              {preview.searchTerms && (
                <p className="small faint">Search terms held for the store&rsquo;s own search: {preview.searchTerms}</p>
              )}
            </>
          )}
          {preview.faqs.length > 0 && (
            <>
              <h3>Questions about this product</h3>
              {preview.faqs.map((f, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <p style={{ margin: 0 }}>
                    <strong>{f.question}</strong>
                  </p>
                  <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                    {f.answer}
                  </p>
                </div>
              ))}
            </>
          )}
        </>
      ) : (
        <>
          <h3 style={{ marginBottom: 4 }}>{preview.planName || "(unnamed plan)"}</h3>
          <p className="small faint" style={{ marginTop: 0 }}>
            {preview.publisher ?? ""}
          </p>
          <p>
            <strong>{priceText(preview.sellingPriceCents, preview.priceState)}</strong>{" "}
            <span className="small faint">
              {PRICE_STATE_TEXT[preview.priceState]} · {AVAILABILITY_TEXT[preview.availability]}
            </span>
          </p>
          <dl className="kv kv-grid">
            <dt>Billing</dt>
            <dd>
              {preview.billingShape === "consumption"
                ? "Consumption — the store treats this plan as on-quotation whatever price state is stored"
                : preview.billingShape === "fixed"
                  ? "Fixed"
                  : "—"}
            </dd>
            <dt>Term options</dt>
            <dd>{preview.termOptions.length ? preview.termOptions.join(", ") : "—"}</dd>
            <dt>Seats</dt>
            <dd>
              {preview.seats
                ? [preview.seats.min != null ? `from ${preview.seats.min}` : null, preview.seats.max != null ? `to ${preview.seats.max}` : null, preview.seats.step != null ? `in steps of ${preview.seats.step}` : null]
                    .filter(Boolean)
                    .join(", ") || "—"
                : "—"}
            </dd>
            <dt>Renewal</dt>
            <dd>{preview.renewalBehaviour ?? "—"}</dd>
          </dl>
        </>
      )}
      <SpecTable preview={preview} />
    </div>
  );
}
