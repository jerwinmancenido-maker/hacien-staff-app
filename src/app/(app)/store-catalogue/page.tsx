import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatDate, formatDateTime, formatPeso } from "@/lib/format";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { listCatalogueRows, listingState, listNotYetCatalogued, PRICE_REVALIDATION_DAYS } from "@/lib/store-catalogue/views";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { ListScrollRestore } from "@/components/ListScrollRestore";
import { BulkDismissForm, DispositionButton } from "@/components/store-catalogue/WorklistControls";
import { createCataloguePlanFormAction, startCatalogueEntryFormAction } from "./actions";
import { StartCatalogueEntryButton } from "@/components/store-catalogue/StartCatalogueEntryButton";

export const dynamic = "force-dynamic";

const PRICE_STATE_LABELS = { FIRM: "Firm", INDICATIVE: "Indicative", ON_QUOTATION: "On quotation" } as const;
const AVAILABILITY_LABELS = { ORDERABLE: "Orderable", QUOTE_ONLY: "Quote only", HIDDEN: "Hidden" } as const;

/**
 * Store Catalogue list (catalogue plan §4.2): one row per record with
 * its publication state, blocking-issue chips (warnings render as
 * distinct advisory chips), the SKU-collision chip derived at render
 * from the record's most recent served-set-exit audit event, and the
 * "not yet catalogued" gap section. The Worklist view (detail plan §4)
 * shows drafts with their disposition, bulk dismiss, and the
 * times-quoted / last-quoted prioritisation signal; its default view
 * excludes ignored drafts. The "prices due for revalidation" filter
 * keys on each record's last price-bearing AuditLog change, never on
 * updatedAt (§7 R6).
 */
export default async function StoreCataloguePage({
  searchParams,
}: {
  searchParams: Promise<{
    shelf?: string;
    priceState?: string;
    publication?: string;
    issues?: string;
    revalidation?: string;
    view?: string;
    ignored?: string;
    planError?: string;
  }>;
}) {
  const user = await requirePagePermission("view");
  const sp = await searchParams;
  const worklist = sp.view === "worklist";
  const includeIgnored = sp.ignored === "1";
  const filters = {
    shelf: sp.shelf ?? null,
    priceState: sp.priceState ?? null,
    publication: sp.publication ?? null,
    hasIssues: sp.issues === "1",
    revalidationDue: sp.revalidation === "1",
    worklist,
    includeIgnored,
  };
  const [rows, notYet, worklistAgg] = await Promise.all([
    listCatalogueRows(filters),
    worklist ? Promise.resolve([]) : listNotYetCatalogued(),
    worklist ? svc.listDraftWorklist() : Promise.resolve([]),
  ]);
  const aggById = new Map(worklistAgg.map((w) => [w.record.id, w]));
  const canEdit = can(user, "edit_data");
  const dueCount = rows.filter((r) => r.priceDueForRevalidation).length;

  const hrefFor = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const merged: Record<string, string | undefined> = {
      shelf: sp.shelf,
      priceState: sp.priceState,
      publication: sp.publication,
      issues: sp.issues,
      revalidation: sp.revalidation,
      view: sp.view,
      ignored: sp.ignored,
      ...patch,
    };
    for (const [k, v] of Object.entries(merged)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `/store-catalogue?${s}` : "/store-catalogue";
  };
  const chip = (label: string, patch: Record<string, string | null>, active: boolean) => (
    <Link key={label} className={`filter-chip${active ? " active" : ""}`} href={hrefFor(patch)}>
      {label}
    </Link>
  );

  return (
    <>
      <ListScrollRestore />
      <PageHeader
        title="Store Catalogue"
        subtitle="What the online store may show — prices, public copy and publication for every listing."
        actions={
          <>
            {canEdit && (
              <form action={createCataloguePlanFormAction} style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                <input name="planName" placeholder="New subscription plan name" aria-label="New subscription plan name" maxLength={191} />
                <button type="submit" className="btn">
                  New plan
                </button>
              </form>
            )}
            <Link className="btn btn-secondary" href="/store-catalogue/settings">
              Category vocabulary
            </Link>
          </>
        }
      />

      {sp.planError && (
        <div className="alert error" role="alert">
          {sp.planError}
        </div>
      )}
      <div className="toolbar" role="group" aria-label="Catalogue views">
        {chip("All records", { view: null, ignored: null }, !worklist)}
        {chip("Worklist — drafts in preparation", { view: "worklist", ignored: null }, worklist && !includeIgnored)}
        {chip("Worklist — including ignored", { view: "worklist", ignored: "1" }, worklist && includeIgnored)}
      </div>
      <div className="toolbar" role="group" aria-label="Filter catalogue records">
        {chip("Any shelf", { shelf: null }, !sp.shelf)}
        {chip("Products", { shelf: "PRODUCTS" }, sp.shelf === "PRODUCTS")}
        {chip("Subscriptions", { shelf: "SUBSCRIPTIONS" }, sp.shelf === "SUBSCRIPTIONS")}
        {chip("Any price state", { priceState: null }, !sp.priceState)}
        {chip("Firm", { priceState: "FIRM" }, sp.priceState === "FIRM")}
        {chip("Indicative", { priceState: "INDICATIVE" }, sp.priceState === "INDICATIVE")}
        {chip("On quotation", { priceState: "ON_QUOTATION" }, sp.priceState === "ON_QUOTATION")}
        {chip("Published + drafts", { publication: null }, !sp.publication)}
        {chip("Published", { publication: "published" }, sp.publication === "published")}
        {chip("Drafts", { publication: "draft" }, sp.publication === "draft")}
        {chip("Has issues", { issues: filters.hasIssues ? null : "1" }, filters.hasIssues)}
        {chip(
          `Prices due for revalidation${dueCount ? ` · ${dueCount}` : ""}`,
          { revalidation: filters.revalidationDue ? null : "1" },
          filters.revalidationDue,
        )}
      </div>
      {filters.revalidationDue && (
        <p className="small faint">
          Showing priced records whose last price-bearing change (price, price state or committed source — from the
          change history, not the last edit of any kind) is over {PRICE_REVALIDATION_DAYS} days old.
        </p>
      )}

      {rows.length === 0 ? (
        <EmptyState
          title="No catalogue records"
          line={
            worklist
              ? includeIgnored
                ? "No drafts at all — every record here is published, or none has been started yet."
                : "No drafts in preparation. Ignored drafts are hidden in this view."
              : "No records match these filters yet."
          }
        />
      ) : (
        <div className="table-wrap phone-cards">
          <table className="list" aria-label="Store catalogue records">
            <thead>
              <tr>
                {worklist && canEdit && <th aria-label="Select for bulk dismiss" />}
                <th>Listing</th>
                <th className="col-phone-hide">SKU</th>
                <th className="col-phone-hide">Shelf</th>
                <th className="num">Price</th>
                <th>State</th>
                <th className="col-phone-hide">Issues</th>
                {worklist && (
                  <>
                    <th className="num col-phone-hide">Times quoted</th>
                    <th className="col-phone-hide">Last quoted</th>
                    <th>Worklist</th>
                  </>
                )}
                <th className="col-phone-hide">Last changed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ record, issues, collisionChip, lastChangedByName }) => {
                const state = listingState(record, record.item);
                const name = record.planName ?? record.item?.name ?? "(no linked item)";
                const agg = aggById.get(record.id);
                return (
                  <tr key={record.id}>
                    {worklist && canEdit && (
                      <td data-label="Select">
                        <input type="checkbox" name="ids" value={record.id} form="bulk-dismiss" aria-label={`Select ${name} for bulk dismiss`} />
                      </td>
                    )}
                    <td data-col="number" data-label="Listing">
                      <Link href={`/store-catalogue/${record.id}`}>{name}</Link>
                      <div className="small faint">
                        {record._count.photos} photo{record._count.photos === 1 ? "" : "s"} · {record._count.specs} spec
                        {record._count.specs === 1 ? "" : "s"}
                      </div>
                      {collisionChip && (
                        <div>
                          <Chip tone="red">
                            Unpublished — SKU taken by {collisionChip.holderName ?? "another listing"}
                          </Chip>
                        </div>
                      )}
                    </td>
                    <td className="col-phone-hide" data-label="SKU">
                      {record.item?.sku ?? "—"}
                    </td>
                    <td className="col-phone-hide" data-label="Shelf">
                      {record.shelf === "PRODUCTS" ? "Products" : "Subscriptions"}
                    </td>
                    <td className="num" data-label="Price">
                      {record.sellingPrice != null ? formatPeso(record.sellingPrice) : "—"}
                    </td>
                    <td data-label="State">
                      <Chip tone={state.key === "live" || state.key === "published" ? "green" : state.key === "deactivated" ? "red" : state.key === "in_preparation" || state.key === "published_hidden" ? "amber" : "grey"}>
                        {state.label}
                      </Chip>{" "}
                      <Chip tone={record.priceState === "FIRM" ? "dark" : "grey"}>{PRICE_STATE_LABELS[record.priceState]}</Chip>{" "}
                      <Chip>{AVAILABILITY_LABELS[record.availability]}</Chip>
                    </td>
                    {(
                      <td className="col-phone-hide" data-label="Issues">
                        {issues.blocking.slice(0, 3).map((issue) => (
                          <span key={issue.code} style={{ marginRight: 4, display: "inline-block" }}>
                            <Chip tone="amber">{issue.message}</Chip>
                          </span>
                        ))}
                        {issues.blocking.length > 3 && (
                          <span className="small faint">+{issues.blocking.length - 3} more to fix — open the record for the full list.</span>
                        )}
                        {issues.warnings.slice(0, 2).map((issue) => (
                          <span key={issue.code} style={{ marginRight: 4, display: "inline-block" }}>
                            <Chip tone="blue">{issue.message}</Chip>
                          </span>
                        ))}
                        {issues.warnings.length > 2 && <span className="small faint">+{issues.warnings.length - 2} advisory</span>}
                        {issues.blocking.length === 0 && issues.warnings.length === 0 && <span className="small faint">Ready</span>}
                      </td>
                    )}
                    {worklist && (
                      <>
                        <td className="num col-phone-hide" data-label="Times quoted">
                          {agg?.timesQuoted ?? 0}
                        </td>
                        <td className="col-phone-hide" data-label="Last quoted">
                          {agg?.lastQuotedAt ? formatDate(agg.lastQuotedAt) : "Never"}
                        </td>
                        <td data-label="Worklist">
                          {record.draftDisposition === "ignored" ? (
                            <>
                              <Chip tone="grey">Ignored</Chip>
                              {record.ignoreReason && <div className="small faint">{record.ignoreReason}</div>}
                            </>
                          ) : (
                            <Chip tone="amber">In preparation</Chip>
                          )}
                          {canEdit && (
                            <div>
                              <DispositionButton id={record.id} ignored={record.draftDisposition === "ignored"} />
                            </div>
                          )}
                        </td>
                      </>
                    )}
                    <td className="col-phone-hide" data-label="Last changed">
                      {formatDateTime(record.updatedAt)}
                      {lastChangedByName && <div className="small faint">by {lastChangedByName}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {worklist && canEdit && rows.length > 0 && <BulkDismissForm />}

      {!worklist && notYet.length > 0 && (
        <>
          <h2>Not yet catalogued</h2>
          <p className="small faint">Active products with no catalogue record yet. Start an entry to prepare one for the store.</p>
          <div className="table-wrap phone-cards">
            <table className="list" aria-label="Items not yet catalogued">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="col-phone-hide">SKU</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {notYet.map((item) => (
                  <tr key={item.id}>
                    <td data-label="Item">
                      <Link href={`/items/${item.id}`}>{item.name}</Link>
                    </td>
                    <td className="col-phone-hide" data-label="SKU">
                      {item.sku ?? "—"}
                    </td>
                    <td data-label="Action">
                      {canEdit ? (
                        <form action={startCatalogueEntryFormAction.bind(null, item.id)}>
                          <StartCatalogueEntryButton className="btn btn-secondary btn-sm" />
                        </form>
                      ) : (
                        <span className="small faint">Ask a staff member to start the entry.</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
