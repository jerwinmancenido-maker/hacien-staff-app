import Link from "next/link";
import type { Item } from "@prisma/client";
import { db } from "@/lib/db";
import { storeCatalogueService as svc } from "@/lib/store-catalogue";
import { shouldShowSwitchFailedNotice, websiteOffConfirm, websitePanelState } from "@/lib/store-catalogue/panel-state";
import { ItemWebsiteSwitch } from "@/components/ItemWebsiteSwitch";
import { ItemIngestionNotes } from "@/components/ItemIngestionNotes";

/**
 * The Website panel on the Item form (detail plan §5.2): the
 * Show-on-website switch, the listing state in plain words (with the
 * missing gate items named), and the link to the catalogue editor.
 * The switch is the panel surface — an Approver switching ON a
 * gate-clean record publishes it in the same action (T2); a save of
 * the trading fields above never touches intent (the stale-render
 * rule), so this panel carries its own action, not a form field.
 *
 * A legacy Item with no catalogue record gets its draft created by
 * the panel's first switch-ON (a deliberate staff act — the ordinary
 * catalogue-create action), never on view and never by a trading save.
 */
export async function ItemWebsitePanel({
  item,
  canEdit,
  canApprove,
  switchFailed = false,
}: {
  item: Item;
  canEdit: boolean;
  canApprove: boolean;
  /** The create form's switch could not be set (the F3 landing): the notice sits next to the switch that retries it. */
  switchFailed?: boolean;
}) {
  const record = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
  // The gate evaluation must never take the whole Item page down: a
  // settings/gate failure degrades the panel to the plain state with a
  // pointer to the catalogue screen, and the trading form above keeps
  // working.
  let issues: Awaited<ReturnType<typeof svc.publishIssues>> | null = null;
  let issuesFailed = false;
  if (record && item.kind === "GOODS") {
    try {
      issues = await svc.publishIssues(record.id);
    } catch {
      issuesFailed = true;
    }
  }
  const state = websitePanelState(record, item, issues);

  // OFF on a published record asks first (T7/T8): the 404 wording when
  // the record is currently served, the already-off wording when it is
  // published but not served (deactivated or hidden).
  const offConfirm = websiteOffConfirm(record, item);

  return (
    <div className="card">
      <h2>Website listing</h2>
      {canEdit && shouldShowSwitchFailedNotice(switchFailed, record) && (
        <p role="alert" className="small" style={{ color: "var(--red)" }}>
          Your new item was saved, but its website listing could not be switched on — use the switch below to try again.
        </p>
      )}
      <p>
        <strong>{state.text}</strong>
      </p>
      {state.ignoredNote && <p className="small faint">{state.ignoredNote}</p>}
      {issuesFailed && (
        <p className="small faint">The readiness check could not run just now — open Complete website details to see the missing items.</p>
      )}
      {item.kind === "SERVICES" ? (
        <>
          <p className="small faint">
            {record?.publishedAt
              ? state.key === "live"
                ? "Services are not store products — this record is still marked live on the website. Retire it from the Store Catalogue screen."
                : "Services are not store products — this record is still marked as published, though it is not currently served. Retire it from the Store Catalogue screen."
              : "Services are not store products — this product has no website listing and no switch."}
          </p>
          {record && (
            <p className="small">
              <Link href={`/store-catalogue/${record.id}`}>Open the catalogue record →</Link>
            </p>
          )}
        </>
      ) : (
        <>
          {!record && <p className="small faint">No website listing yet — switch on to start one in preparation.</p>}
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
            {canEdit ? (
              <ItemWebsiteSwitch
                itemId={item.id}
                intentOn={record?.showOnWebsite ?? false}
                surface="panel"
                offConfirm={offConfirm}
                disableOn={!item.active}
                offRequiresApprover={!!record?.publishedAt && !canApprove}
              />
            ) : (
              <span className="small faint">Ask a staff member with edit access to change this.</span>
            )}
            <Link className="btn btn-secondary" href={`/store-catalogue/by-item/${item.id}`}>
              Complete website details →
            </Link>
          </div>
          {!item.active && (
            <p className="small faint">The product is deactivated — reactivate it before the listing can be switched on or publish.</p>
          )}
        </>
      )}
      <ItemIngestionNotes itemId={item.id} />
    </div>
  );
}
