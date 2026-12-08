import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatPeso } from "@/lib/format";
import { getSettingsSnapshot } from "@/lib/settings";
import { getCatalogueEditData, listingState } from "@/lib/store-catalogue/views";
import { Chip, PageHeader } from "@/components/ui";
import { RecordBreadcrumbLabel } from "@/components/Sidebar";
import { CatalogueEditForm, type CatalogueFormRecord } from "@/components/store-catalogue/CatalogueEditForm";
import { CatalogueRecordActions } from "@/components/store-catalogue/CatalogueRecordActions";
import { CataloguePhotos } from "@/components/store-catalogue/CataloguePhotos";
import { CatalogueSpecs } from "@/components/store-catalogue/CatalogueSpecs";
import { CatalogueFaqs } from "@/components/store-catalogue/CatalogueFaqs";
import { CataloguePreview } from "@/components/store-catalogue/CataloguePreview";
import { CatalogueHistory } from "@/components/store-catalogue/CatalogueHistory";
import { cataloguePreview } from "@/lib/store-catalogue/preview";
import { getCatalogueHistory } from "@/lib/store-catalogue/history";
import { saveCatalogueRecordAction } from "../actions";

export const dynamic = "force-dynamic";

/**
 * Catalogue record edit (catalogue plan §4.3): the record's scalar
 * fields + price/priceState through the PR 1 service, the intent switch
 * state in the settled texts, publish / unpublish / hide / unhide with
 * the service's refusals shown as named issues, and the readiness
 * checklist — publishIssues rendered as blocking vs warnings. Until
 * PR 3 lands the Photos card below (uploads, caption/alt, primary,
 * order, delete) plus the staff + public photo routes, so the photo
 * publish gate can now pass. PR 4 adds the Specs card (ordered rows
 * + highlight flags), the Store preview panel (the allowlist
 * projection only) and the Change history panel (the shared
 * audit-render layer's strip applied at the data level). E3 adds
 * the FAQ card (ordered question/answer rows, same child-row
 * pattern as specs) below the Specs card.
 */
export default async function StoreCatalogueEditPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePagePermission("view");
  const { id } = await params;
  const data = await getCatalogueEditData(id);
  if (!data) notFound();
  const { record, slugHistory, issues, collisionChip } = data;
  const item = record.item;
  const canEdit = can(user, "edit_data");
  const canApprove = can(user, "approve");
  const state = listingState(record, item);
  const snapshot = await getSettingsSnapshot();
  const vocabulary = snapshot.settings.storeCatalogue.categoryVocabulary;
  const preview = cataloguePreview({ ...record, slugHistory });
  const history = await getCatalogueHistory(id, user);

  const formRecord: CatalogueFormRecord = {
    id: record.id,
    shelf: record.shelf,
    everPublished: record.everPublished,
    publishedAt: record.publishedAt?.toISOString() ?? null,
    updatedAt: record.updatedAt.toISOString(),
    sellingPrice: record.sellingPrice != null ? record.sellingPrice.toFixed(2) : null,
    priceState: record.priceState,
    availability: record.availability,
    specSource: canEdit ? record.specSource : null,
    publicShortDescription: record.publicShortDescription,
    publicLongDescription: record.publicLongDescription,
    storeCategorySlug: record.storeCategorySlug,
    seoTitle: record.seoTitle,
    seoDescription: record.seoDescription,
    productSlug: record.productSlug,
    searchTerms: record.searchTerms,
    planName: record.planName,
    publisher: record.publisher,
    termOptionsText: Array.isArray(record.termOptions) ? record.termOptions.map(String).join(", ") : "",
    seatsMin: record.seatsMin,
    seatsMax: record.seatsMax,
    seatsStep: record.seatsStep,
    billingShape: record.billingShape,
    renewalBehaviour: record.renewalBehaviour,
  };

  const displayName = record.planName ?? item?.name ?? "Catalogue record";
  // The settled gate-empty IN PREPARATION text (detail plan §5.2).
  const stateNote =
    state.key === "in_preparation" && issues.blocking.length === 0
      ? "In preparation — no missing items; publishes on the next qualifying save"
      : state.label;

  return (
    <>
      <RecordBreadcrumbLabel label={displayName} />
      <PageHeader
        title={displayName}
        subtitle={item ? [item.brand, item.model, item.sku ? `SKU ${item.sku}` : null].filter(Boolean).join(" · ") || "Store listing" : "Subscription plan record"}
        actions={
          <>
            <Chip tone={state.key === "live" || state.key === "published" ? "green" : state.key === "deactivated" ? "red" : state.key === "in_preparation" || state.key === "published_hidden" ? "amber" : "grey"}>
              {stateNote}
            </Chip>
            {item && (
              <Link className="btn btn-secondary" href={`/items/${item.id}`}>
                Edit item →
              </Link>
            )}
            <Link className="btn btn-secondary" href="/store-catalogue">
              ← Back to catalogue
            </Link>
          </>
        }
      />

      {collisionChip && (
        <div className="alert warn" role="alert">
          This listing was unpublished because another live listing — {collisionChip.holderName ?? "a listing that has since changed"} —
          now uses its SKU. Resolve the clash, then publish it again; publishing clears this note.
        </div>
      )}
      {record.publishedAt && item && (
        <p className="small faint">SKU locked while published — unpublish to change it (on the Item).</p>
      )}
      {record.priceState === "FIRM" && !canApprove && (
        <div className="alert warn" role="alert">
          Firm record — changes need an Approver to save.
        </div>
      )}

      <div className="card">
        <h2>Listing state</h2>
        <p>
          <strong>{stateNote}</strong>
          {record.itemId != null && (
            <span className="small faint">
              {" "}
              — the switch is the intent; the listing goes live only when the readiness list below is complete and an
              Approver publishes it (or saves with the switch on).
            </span>
          )}
        </p>
        <CatalogueRecordActions
          id={record.id}
          published={!!record.publishedAt}
          hidden={record.availability === "HIDDEN"}
          intentOn={record.showOnWebsite}
          canEdit={canEdit}
          canApprove={canApprove}
          showIntentSwitch={record.itemId != null}
        />
        <h3>Readiness — what publishing still needs</h3>
        {issues.blocking.length === 0 ? (
          <p className="small">Nothing blocking — this listing can publish.</p>
        ) : (
          <ul>
            {issues.blocking.map((issue) => (
              <li key={issue.code}>{issue.message}</li>
            ))}
          </ul>
        )}
        {issues.warnings.length > 0 && (
          <>
            <h3>Advisory — never blocks publishing</h3>
            <ul>
              {issues.warnings.map((issue) => (
                <li key={issue.code}>{issue.message}</li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="card">
        <CataloguePhotos
          recordId={record.id}
          canEdit={canEdit}
          photos={record.photos.map((p) => ({ id: p.id, sortOrder: p.sortOrder, isPrimary: p.isPrimary, altText: p.altText, caption: p.caption, mime: p.mime }))}
        />
      </div>

      <div className="card">
        <CatalogueSpecs
          recordId={record.id}
          canEdit={canEdit}
          specs={record.specs.map((sp) => ({ id: sp.id, label: sp.label, value: sp.value, sortOrder: sp.sortOrder, isHighlight: sp.isHighlight }))}
        />
      </div>

      {record.shelf !== "SUBSCRIPTIONS" || record.faqs.length > 0 ? (
      <div className="card">
        <CatalogueFaqs
          recordId={record.id}
          canEdit={canEdit}
          cleanupOnly={record.shelf === "SUBSCRIPTIONS"}
          faqs={record.faqs.map((f) => ({ id: f.id, question: f.question, answer: f.answer, sortOrder: f.sortOrder }))}
        />
      </div>
      ) : null}

      <div className="card">
        <CatalogueEditForm
          record={formRecord}
          action={saveCatalogueRecordAction.bind(null, record.id)}
          canEdit={canEdit}
          canSeeInternal={canEdit}
          vocabulary={[...vocabulary]}
          itemDefaultPrice={canEdit && item?.defaultUnitPrice != null ? formatPeso(item.defaultUnitPrice) : null}
        />
      </div>

      <div className="card">
        <CataloguePreview preview={preview} photos={record.photos.map((ph) => ({ id: ph.id, altText: ph.altText }))} published={!!record.publishedAt} />
      </div>

      <div className="card">
        <CatalogueHistory rows={history.rows} truncated={history.truncated} />
      </div>

      {item && (
        <div className="card">
          <h2>Item identity (read-only here)</h2>
          <dl className="kv kv-grid">
            <dt>Name</dt>
            <dd>{item.name}</dd>
            <dt>Brand / model</dt>
            <dd>{[item.brand, item.model].filter(Boolean).join(" · ") || "—"}</dd>
            <dt>SKU</dt>
            <dd>{item.sku ?? "—"}</dd>
            <dt>Unit</dt>
            <dd>{item.unit}</dd>
            <dt>Active</dt>
            <dd>{item.active ? "Yes" : "No — deactivated"}</dd>
          </dl>
          <p className="small faint">
            Identity is edited on the Item, never duplicated here.{" "}
            <Link href={`/items/${item.id}`}>Edit item →</Link>
          </p>
        </div>
      )}
    </>
  );
}
