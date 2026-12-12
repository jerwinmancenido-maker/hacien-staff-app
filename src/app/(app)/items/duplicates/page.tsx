import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can } from "@/lib/permissions";
import { formatDateTime } from "@/lib/format";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { BoxIcon } from "@/components/Icons";
import { listPossibleDuplicates } from "@/lib/services/item-duplicates";
import { deactivateDuplicateItemAction, keepDuplicatePairAction } from "../actions";

/**
 * Possible duplicates (auto-Item plan §2): the review surface for the
 * pairs quote saves flag. Clearing a pair is a staff act recorded on the
 * marker's audit row — keep both, or deactivate the duplicate. Pairs
 * whose either side was deactivated anywhere no longer appear (the read
 * auto-clears them). Quote-raised pairs are the quote approver's weekly
 * duty; ingestion-raised pairs belong to the ingestion rollout's run.
 */
export default async function ItemDuplicatesPage() {
  const user = await requirePagePermission("view");
  const canEdit = can(user, "edit_data");
  const entries = await listPossibleDuplicates();
  return (
    <>
      <PageHeader
        title="Possible duplicates"
        subtitle="Pairs a quote save flagged as likely the same product. Reviewing a pair clears it for good — the same pair is never flagged again."
      />
      <div className="alert warn" role="note">
        Keep a quote line&rsquo;s description to the product name — put job specifics in the quote&rsquo;s notes, so
        one-off text does not become catalogue noise.
      </div>
      {entries.length === 0 ? (
        <EmptyState
          icon={<BoxIcon />}
          title="No possible duplicates waiting"
          line="When a quote creates a product that looks like an existing one, the pair lands here for review."
        />
      ) : (
        entries.map((e) => (
          <div className="card" key={`${e.hostItemId}|${e.otherItemId}`}>
            <div>
              <Link href={`/items/${e.hostItem.id}`}>{e.hostItem.name}</Link>
              {e.newerItemId === e.hostItem.id ? <Chip>newer</Chip> : null}
              {" × "}
              <Link href={`/items/${e.otherItem.id}`}>{e.otherItem.name}</Link>
              {e.newerItemId === e.otherItem.id ? <Chip>newer</Chip> : null}
            </div>
            <div className="small faint">
              {e.source.quoteId ? (
                <>
                  Raised by quote{" "}
                  <Link href={`/quotes/${e.source.quoteId}`}>{e.source.quoteNumber ?? "a quote"}</Link>
                </>
              ) : e.source.ingestionBatchId ? (
                <>Raised by ingestion batch {e.source.ingestionBatchId}</>
              ) : (
                <>Raised by a quote save</>
              )}{" "}
              · {formatDateTime(e.raisedAt)}
            </div>
            {canEdit ? (
              <div className="row">
                <form action={keepDuplicatePairAction}>
                  <input type="hidden" name="hostItemId" value={e.hostItemId} />
                  <input type="hidden" name="otherItemId" value={e.otherItemId} />
                  <button className="btn secondary" type="submit">
                    Keep both — genuinely two products
                  </button>
                </form>
                <form action={deactivateDuplicateItemAction}>
                  <input type="hidden" name="hostItemId" value={e.hostItemId} />
                  <input type="hidden" name="otherItemId" value={e.otherItemId} />
                  <input type="hidden" name="itemId" value={e.newerItemId} />
                  <button className="btn secondary" type="submit">
                    Deactivate the newer one
                  </button>
                </form>
              </div>
            ) : null}
          </div>
        ))
      )}
    </>
  );
}
