import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/current-user";
import { listAllContacts } from "@/lib/services/contacts";
import { ContactsTable } from "@/components/ContactsTable";
import { PageHeader } from "@/components/ui";
import { SearchIcon } from "@/components/Icons";
import { ListScrollRestore } from "@/components/ListScrollRestore";

type Search = { q?: string; inactive?: string };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requirePagePermission("view");
  const s = await searchParams;
  const q = s.q?.trim() || undefined;
  const showInactive = s.inactive === "1";
  const contacts = await listAllContacts({ q, showInactive });
  const filtered = !!(q || showInactive);
  return (
    <>
      <ListScrollRestore />
      <PageHeader title="Contacts" subtitle="Everyone you talk to at your customers and suppliers." />
      {/* P2-G #42: the shared list pattern — search-pill first, toggles as
          filter-chips on the right (same shape as Customers/Suppliers). */}
      <div className="toolbar">
        <form className="search-pill" action="/contacts" role="search">
          <SearchIcon />
          <label className="sr-only" htmlFor="q">
            Search contacts
          </label>
          <input id="q" name="q" type="search" defaultValue={q ?? ""} placeholder="Search name, email, phone or company" />
          {showInactive && <input type="hidden" name="inactive" value="1" />}
        </form>
        <div className="right">
          <Link
            className={`filter-chip${showInactive ? " active" : ""}`}
            href={showInactive ? (q ? `/contacts?q=${encodeURIComponent(q)}` : "/contacts") : `/contacts?inactive=1${q ? `&q=${encodeURIComponent(q)}` : ""}`}
            aria-pressed={showInactive}
          >
            {showInactive ? "Showing inactive" : "Show inactive"}
          </Link>
          {filtered ? (
            <Link className="filter-chip" href="/contacts">
              Clear
            </Link>
          ) : null}
        </div>
      </div>
      <ContactsTable
        contacts={contacts}
        showOwner
        emptyLine={q ? `No contacts match “${q}”.` : "Contacts appear here once a customer or supplier has one."}
      />
    </>
  );
}
