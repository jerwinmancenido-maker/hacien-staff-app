import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { db } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { StartCatalogueEntryButton } from "@/components/store-catalogue/StartCatalogueEntryButton";
import { startCatalogueEntryFormAction } from "../../actions";

export const dynamic = "force-dynamic";

/**
 * Items cross-link landing (§4.1): an Item's catalogue record when one
 * exists (straight to its edit screen), otherwise its create form —
 * a Start button that creates the draft and lands on the editor.
 * SERVICES and deactivated Items get no Start offer (review round 1):
 * a SERVICES record can never publish, and a deactivated product is
 * explained instead of offered a Start that would fail downstream.
 */
export default async function CatalogueByItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ itemId: string }>;
  searchParams: Promise<{ startError?: string }>;
}) {
  const user = await requirePagePermission("view");
  const { itemId } = await params;
  const { startError } = await searchParams;
  const item = await db.item.findUnique({ where: { id: itemId } });
  if (!item) notFound();
  const existing = await db.storeCatalogueItem.findUnique({ where: { itemId }, select: { id: true } });
  if (existing) redirect(`/store-catalogue/${existing.id}`);
  const canEdit = can(user, "edit_data");
  const isServices = item.kind === "SERVICES";
  const startBlocked = isServices || !item.active;

  return (
    <>
      <PageHeader
        title={item.name}
        subtitle="This product has no store catalogue record yet."
        actions={
          <Link className="btn btn-secondary" href={`/items/${item.id}`}>
            ← Back to item
          </Link>
        }
      />
      <div className="card">
        {startError && (
          <div className="alert warn" role="alert">
            {startError}
          </div>
        )}
        {isServices ? (
          <p>
            Services are not store products — a Services item can&apos;t have a catalogue entry, so there is
            nothing to start here.
          </p>
        ) : !item.active ? (
          <p>
            This product is deactivated — reactivate it on the Item before starting a catalogue entry.
          </p>
        ) : (
          <>
            <p>
              Start a catalogue entry to prepare this product for the online store. The entry starts as a draft —
              on quotation, quote-only, not listed — and is completed on the catalogue screen.
            </p>
            {canEdit ? (
              <form action={startCatalogueEntryFormAction.bind(null, item.id)}>
                <StartCatalogueEntryButton />
              </form>
            ) : (
              <p className="small faint">Ask a staff member with edit access to start the entry.</p>
            )}
          </>
        )}
        {startBlocked && canEdit && (
          <p className="small faint">
            Catalogue entries are started for active products (goods) from the Store Catalogue list.
          </p>
        )}
      </div>
    </>
  );
}
