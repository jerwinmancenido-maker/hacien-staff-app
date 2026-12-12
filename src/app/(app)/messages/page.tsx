import { requirePagePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { maskRecipient } from "@/lib/messaging/phone";
import { MailIcon } from "@/components/Icons";
import { DataTable } from "@/components/DataTable";
import { Chip, EmptyState, PageHeader } from "@/components/ui";
import { getSettingsSnapshot } from "@/lib/settings";
import { retryMessageFormAction, saveOrderTextTogglesFormAction } from "./actions";

const PAGE_SIZE = 50;

export default async function MessagesPage() {
  await requirePagePermission("manage_settings");
  const rows = await db.messageLog.findMany({ orderBy: { createdAt: "desc" }, take: PAGE_SIZE });
  const { settings } = await getSettingsSnapshot();
  const t = settings.messaging;
  return (
    <>
      <PageHeader
        title="Messages"
        subtitle="Admin send log. Recipients are always shown masked, even to Admins."
      />
      <form action={saveOrderTextTogglesFormAction} className="card" style={{ marginBottom: 20 }}>
        <div className="card-head">
          <h2>Order text updates</h2>
        </div>
        <p className="faint small">Choose which order events send a short text to the customer.</p>
        <div>
          <label>
            <input type="checkbox" name="orderTextsEnabled" defaultChecked={t.orderTextsEnabled} /> Order texts on
          </label>
        </div>
        <div>
          <label>
            <input type="checkbox" name="orderConfirmed" defaultChecked={t.orderConfirmed} /> Order confirmed
          </label>
        </div>
        <div>
          <label>
            <input type="checkbox" name="orderDelivered" defaultChecked={t.orderDelivered} /> Delivered (fully delivered only)
          </label>
        </div>
        <div>
          <label>
            <input type="checkbox" name="orderPayment" defaultChecked={t.orderPayment} /> Payment received (once per collection)
          </label>
        </div>
        <button type="submit" className="btn" style={{ marginTop: 12 }}>
          Save order text toggles
        </button>
        <p className="faint small" style={{ marginTop: 12 }}>
          Short UniSMS texts, sender {settings.identity.appShortName}, first name + sales order number only. A template on
          alone sends nothing while “Order texts on” is off, and nothing is sent until the provider
          keys are set. Default chosen: all off until UniSMS keys, the UniSMS DPA + DB location, and
          the {settings.identity.appShortName} sender ID are confirmed.
        </p>
      </form>
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-head">
          <h2>Marketing consent export</h2>
        </div>
        <p className="faint small">Download a CSV of the contacts who opted in to marketing email or SMS.</p>
        <a className="btn" href="/messages/export">
          Download opted-in contacts (CSV)
        </a>
        <p className="faint small" style={{ marginTop: 12 }}>
          CSV of opted-in contacts only — a contact appears only when marketing email consent is on
          (with an email on file and no active do-not-email entry) or marketing SMS consent is on.
          Columns: contact_name, company_name, company_type, email, phone, email_consent,
          sms_consent, email_suppressed. Hostinger Reach sync is not built yet; use this CSV
          instead. Marketing email stays blocked until the Hostinger DPA PDF is on file.
        </p>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={<MailIcon size={20} />} title="No messages sent yet" line="Every SMS and email sent through this app is logged here." />
      ) : (
        <DataTable
          label="Message send log"
          wrapClassName="phone-cards"
          columns={[
            { key: "when", label: "When" },
            { key: "channel", label: "Channel" },
            { key: "to", label: "To" },
            { key: "status", label: "Status" },
            { key: "provider", label: "Provider" },
            { key: "attempts", label: "Attempts", numeric: true },
            { key: "action", label: "" },
          ]}
          rows={rows.map((row) => ({
            id: row.id,
            cells: {
              when: formatDateTime(row.createdAt),
              channel: row.channel,
              to: maskRecipient(row.channel, row.recipient),
              status: (
                <Chip tone={row.status === "sent" ? "green" : row.status === "not_sent" ? "blue" : "red"}>
                  {row.status === "not_sent" ? "not sent: not set up" : row.status}
                </Chip>
              ),
              provider: row.provider,
              attempts: String(row.attempts),
              action:
                row.status === "sent" ? (
                  ""
                ) : (
                  <form action={retryMessageFormAction.bind(null, row.id)}>
                    <button type="submit" className="btn btn-small">
                      Retry
                    </button>
                  </form>
                ),
            },
          }))}
        />
      )}
      <p className="faint small">
        Nothing is sent until the messaging provider keys are set. Until then, attempts are logged as
        “not sent: not set up”. Go-live is blocked until the UniSMS DPA, DB location, and {settings.identity.appShortName}{" "}
        sender ID are in place.
      </p>
    </>
  );
}
