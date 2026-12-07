import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { db } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { startCatalogueEntryFormAction } from "../../actions";

export const dynamic = "force-dynamic";

/**
 * Items cross-link landing (§4.1): an Item's catalogue record when one
 * exists (straight to its edit screen), otherwise its create form —
 * a Start button that creates the draft and lands on the editor.
 */
export default async function CatalogueByItemPage({ params }: { params: Promise<{ itemId: string }> }) {
  const user = await requirePagePermission("view");
  const { itemId } = await params;
  const item = await db.item.findUnique({ where: { id: itemId } });
  if (!item) notFound();
  const existing = await db.storeCatalogueItem.findUnique({ where: { itemId }, select: { id: true } });
  if (existing) redirect(`/store-catalogue/${existing.id}`);
  const canEdit = can(user, "edit_data");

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
        <p>
          Start a catalogue entry to prepare this product for the online store. The entry starts as a draft —
          on quotation, quote-only, not listed — and is completed on the catalogue screen.
        </p>
        {canEdit ? (
          <form action={startCatalogueEntryFormAction.bind(null, item.id)}>
            <button className="btn" type="submit">
              Start catalogue entry
            </button>
          </form>
        ) : (
          <p className="small faint">Ask a staff member with edit access to start the entry.</p>
        )}
      </div>
    </>
  );
}
