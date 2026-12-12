import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can, canSeeCosts } from "@/lib/permissions";
import { listItemHistory } from "@/lib/items/history";
import { isItemsImportEnabled } from "@/lib/items/import-enabled";
import { listItems } from "@/lib/services/items";
import { ITEM_KIND_LABELS } from "@/lib/validation/items";
import { formatDate, formatPeso } from "@/lib/format";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { DataTable } from "@/components/DataTable";
import { PillTabs } from "@/components/PillTabs";
import { SearchIcon, BoxIcon } from "@/components/Icons";
import { ListScrollRestore } from "@/components/ListScrollRestore";
import { db } from "@/lib/db";
import type { StoreCatalogueItem } from "@prisma/client";
import { websiteOffConfirm, websitePanelState } from "@/lib/store-catalogue/panel-state";
import { ItemWebsiteSwitch } from "@/components/ItemWebsiteSwitch";

/** YMD string -> settled date style, via the shared formatDate() (the local day() wrapper pattern). */
const day = (ymdStr: string | null) => (ymdStr ? formatDate(new Date(`${ymdStr}T00:00:00.000Z`)) : "");

/**
 * S-55: item list with last cost and price, from document lines.
 * Catalog (Step 1): the master list staff maintain once and reuse.
 * Step 2: history rows link to the history-only detail page.
 */
export default async function ItemsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; cq?: string; tab?: string; showInactive?: string }>;
}) {
  const user = await requirePagePermission("view");
  const { q, cq, tab, showInactive } = await searchParams;
  const activeTab = tab === "history" ? "history" : "catalog";
  const showCosts = canSeeCosts(user);
  const canEdit = can(user, "edit_data");
  const canApprove = can(user, "approve");

  const rows = activeTab === "history" ? await listItemHistory({ q }) : [];
  // Inactive items stay hidden by default (they can still be picked up again
  // via "Show inactive" — otherwise an inactive item could never be found
  // to reactivate it).
  const includeInactive = showInactive === "1";
  const items = activeTab === "catalog" ? await listItems({ q: cq, includeInactive }) : [];
  // The website cell (detail plan §5.2): each row's catalogue record,
  // batch-loaded — the row shows the listing state text and the quick
  // toggle (intent only, T6). No per-row gate evaluation on the list;
  // the missing-items detail lives on the Item's Website panel.
  const catalogueByItem = new Map<string, StoreCatalogueItem>();
  if (activeTab === "catalog" && items.length) {
    const records = await db.storeCatalogueItem.findMany({ where: { itemId: { in: items.map((i) => i.id) } } });
    for (const r of records) if (r.itemId) catalogueByItem.set(r.itemId, r);
  }
  // Phase 4 #4: "Import CSV" sits in the catalog action slot, flag-gated only.
  const importEnabled = activeTab === "catalog" && canEdit ? await isItemsImportEnabled() : false;

  return (
    <>
      <ListScrollRestore />
      <PageHeader
        title="Items"
        subtitle={
          activeTab === "catalog"
            ? "Items staff quote from — record each one once, with brand, model and price."
            : "Last price and last cost per item, from quotes, sales orders and purchase orders."
        }
        actions={
          activeTab === "catalog" ? (
            <>
              <Link className="btn secondary" href="/items/duplicates">
                Possible duplicates
              </Link>{" "}
              {canEdit ? (
                <>
                  {importEnabled ? (
                    <Link className="btn secondary" href="/items/import">
                      Import CSV
                    </Link>
                  ) : null}{" "}
                  <Link className="btn" href="/items/new">
                    + New item
                  </Link>
                </>
              ) : null}
            </>
          ) : undefined
        }
      />
      <PillTabs
        active={activeTab}
        tabs={[
          { key: "catalog", label: "Catalog", href: "/items" },
          { key: "history", label: "From document lines", href: "/items?tab=history" },
        ]}
      />
      {activeTab === "catalog" ? (
        <>
          {/* P2-G #42: the shared list pattern — search-pill first, toggles
              as filter-chips on the right (same shape as Customers). */}
          <div className="toolbar">
            <form className="search-pill" action="/items" role="search">
              <SearchIcon />
              <label className="sr-only" htmlFor="cq">
                Search catalog
              </label>
              <input id="cq" name="cq" type="search" defaultValue={cq ?? ""} placeholder="Name, brand, model, SKU" />
              {includeInactive && <input type="hidden" name="showInactive" value="1" />}
            </form>
            <div className="right">
              <Link
                className={`filter-chip${includeInactive ? " active" : ""}`}
                href={includeInactive ? (cq ? `/items?cq=${encodeURIComponent(cq)}` : "/items") : `/items?showInactive=1${cq ? `&cq=${encodeURIComponent(cq)}` : ""}`}
                aria-pressed={includeInactive}
              >
                {includeInactive ? "Showing inactive" : "Show inactive"}
              </Link>
              {cq ? (
                <Link className="filter-chip" href="/items">
                  Clear
                </Link>
              ) : null}
            </div>
          </div>
          {items.length === 0 ? (
            <EmptyState icon={<BoxIcon size={20} />} line={`No items in the catalog${cq ? ` for “${cq}”.` : " yet — add the first one with + New item."}`} />
          ) : (
            <DataTable
              label="Item catalog"
              wrapClassName="phone-cards"
              columns={[
                { key: "item", label: "Item", sortable: false },
                { key: "brand", label: "Brand / Model", sortable: false },
                { key: "category", label: "Category", sortable: false, className: "col-phone-hide" },
                { key: "sku", label: "SKU", sortable: false },
                { key: "unit", label: "Unit", sortable: false },
                { key: "price", label: "Default price", numeric: true, sortable: false },
              ]}
              rows={items.map((item) => ({
                id: item.id,
                // Whole row opens the item, like every other list in the app
                // (owner ask 2026-11-09: the catalog rows felt unclickable —
                // only the name was a link and nothing looked clickable).
                href: `/items/${item.id}`,
                inactive: !item.active,
                cells: {
                  item: (
                    <>
                      <Link href={`/items/${item.id}`}>{item.name}</Link>
                      {!item.active && (
                        <>
                          {" "}
                          <Chip tone="red">Inactive</Chip>
                        </>
                      )}
                      {item.details ? <div className="small faint">{item.details}</div> : null}
                      <div className="small" data-no-row-click>
                        {item.kind === "SERVICES" ? (
                          <>
                            <span className="faint">—</span>{" "}
                            <Link href={`/store-catalogue/by-item/${item.id}`}>Store catalogue →</Link>
                          </>
                        ) : (
                          <>
                            <span className="faint">
                              {websitePanelState(catalogueByItem.get(item.id) ?? null, item).text}
                              {(catalogueByItem.get(item.id) ?? null) === null ? " — no website listing yet" : ""}
                            </span>{" "}
                            {canEdit && (
                              <ItemWebsiteSwitch
                                itemId={item.id}
                                intentOn={catalogueByItem.get(item.id)?.showOnWebsite ?? false}
                                surface="list"
                                offConfirm={websiteOffConfirm(catalogueByItem.get(item.id) ?? null, item)}
                                disableOn={!item.active}
                                offRequiresApprover={!!catalogueByItem.get(item.id)?.publishedAt && !canApprove}
                              />
                            )}{" "}
                            <Link href={`/store-catalogue/by-item/${item.id}`}>Store catalogue →</Link>
                          </>
                        )}
                      </div>
                    </>
                  ),
                  brand: (
                    <>
                      {[item.brand, item.model].filter(Boolean).join(" · ") || "—"}
                      <div className="small faint">{ITEM_KIND_LABELS[item.kind]}</div>
                    </>
                  ),
                  category: item.category || "—",
                  sku: item.sku || "—",
                  unit: item.unit,
                  price: item.defaultUnitPrice != null ? formatPeso(item.defaultUnitPrice) : "—",
                },
              }))}
            />
          )}
        </>
      ) : (
        <>
          {/* P2-G #42: same shared list pattern as the catalog tab. */}
          <div className="toolbar">
            <form className="search-pill" action="/items" role="search">
              <SearchIcon />
              <label className="sr-only" htmlFor="q">
                Search items
              </label>
              <input id="q" name="q" type="search" defaultValue={q ?? ""} placeholder="Search item description" />
              <input type="hidden" name="tab" value="history" />
            </form>
            {q ? (
              <div className="right">
                <Link className="filter-chip" href="/items?tab=history">
                  Clear
                </Link>
              </div>
            ) : null}
          </div>
          {rows.length === 0 ? (
            <EmptyState icon={<BoxIcon size={20} />} line={`No items found${q ? ` for “${q}”.` : " yet — items appear here once a quote, sales order or PO has a line."}`} />
          ) : (
            <div className="table-wrap">
              <table className="list" aria-label="Items with last price and cost">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Last price</th>
                    {showCosts ? <th /> : null}
                    {showCosts ? <th className="num">Last cost</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.key}>
                      <td>
                        <Link href={`/items/history?item=${encodeURIComponent(row.description)}`}>{row.description}</Link>
                        {showCosts ? (
                          <div className="small">
                            <Link href={`/items/compare?item=${encodeURIComponent(row.description)}`}>Compare suppliers →</Link>
                          </div>
                        ) : null}
                      </td>
                      <td className="num">
                        {row.lastPrice != null ? (
                          <>
                            {formatPeso(row.lastPrice)}
                            <div className="small faint">
                              {row.lastPriceRef} · {day(row.lastPriceDate)}
                            </div>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      {showCosts ? (
                        <td className="num">
                          {row.lastCost != null ? (
                            <>
                              {formatPeso(row.lastCost)}
                              <div className="small faint">
                                {row.lastCostRef} · {day(row.lastCostDate)}
                              </div>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
