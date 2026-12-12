import type { Contact } from "@prisma/client";
import { DataTable } from "./DataTable";
import { Chip, EmptyState, PrimaryCell } from "./ui";
import { UsersIcon } from "./Icons";
import { formatPhMobileDisplay } from "@/lib/messaging/phone";

export function ContactsTable({
  contacts,
  emptyLine,
  showOwner = false,
}: {
  contacts: (Contact & { ownerName?: string })[];
  emptyLine: string;
  showOwner?: boolean;
}) {
  if (contacts.length === 0) return <div className="card"><EmptyState icon={<UsersIcon size={20} />} title="No contacts yet" line={emptyLine} /></div>;
  return (
    <DataTable
      label="Contacts"
      wrapClassName="phone-cards"
      columns={[
        { key: "name", label: "Name" },
        ...(showOwner ? [{ key: "owner", label: "Company" }] : []),
        { key: "role", label: "Role" },
        { key: "phone", label: "Phone" },
        { key: "status", label: "Status" },
      ]}
      rows={contacts.map((c) => ({
        id: c.id,
        href: `/contacts/${c.id}`,
        inactive: !c.active,
        cells: {
          // P2-G #41: "Main" is a role fact, not a status — it rides the
          // Name cell. The Status column below means ONE thing: active.
          name: (
            <>
              <PrimaryCell name={c.name} sub={c.email ?? undefined} />
              {c.isMain ? <Chip tone="dark">Main</Chip> : null}
            </>
          ),
          ...(showOwner ? { owner: c.ownerName || <span className="faint">—</span> } : {}),
          role: c.role ?? <span className="faint">—</span>,
          phone: c.phone ? formatPhMobileDisplay(c.phone) : <span className="faint">—</span>,
          status: c.active ? <Chip tone="green">Active</Chip> : <Chip>Inactive</Chip>,
        },
        sort: {
          name: c.name,
          ...(showOwner ? { owner: c.ownerName ?? "" } : {}),
          role: c.role,
          phone: c.phone,
          status: c.active ? 0 : 1,
        },
      }))}
    />
  );
}
