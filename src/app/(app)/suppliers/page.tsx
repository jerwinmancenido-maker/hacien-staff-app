import Link from "next/link";
import type { SupplierTaxType } from "@prisma/client";
import { requirePagePermission } from "@/lib/auth/current-user";
import { can, canSeeTin } from "@/lib/permissions";
import { listSuppliers, suggestSuppliersByName } from "@/lib/services/companies";
import { expiryWarningDays, ownersWithExpiringDocuments } from "@/lib/services/business-documents";
import { formatAddress } from "@/lib/addresses/format";
import { missingBankDetails, SUPPLIER_TAX_TYPES, TAX_TYPE_LABELS } from "@/lib/validation/companies";
import { formatPeso } from "@/lib/format";
import { maskTin } from "@/lib/tin-mask";
import { maskBankAccountNumber, maskSuppliersForViewer } from "@/lib/bank-mask";
import { resolveSupplierBank } from "@/lib/banks";
import { supplierPayableBalance } from "@/lib/payables/views";
import { RecordList, type RecordItem } from "@/components/RecordList";
import { PillTabs } from "@/components/PillTabs";
import { PageHeader, type ChipTone } from "@/components/ui";
import { PlusIcon, SearchIcon, TruckIcon } from "@/components/Icons";
import { ListScrollRestore } from "@/components/ListScrollRestore";

const TONE: Record<SupplierTaxType, ChipTone> = {
  VAT: "green",
  NON_VAT: "grey",
  NO_RECEIPT: "amber",
};

type Search = { q?: string; tax?: string; inactive?: string; docs?: string; view?: string };

function href(s: Search, patch: Partial<Search>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...s, ...patch })) if (v) p.set(k, v);
  const qs = p.toString();
  return `/suppliers${qs ? `?${qs}` : ""}`;
}

export default async function SuppliersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePagePermission("view");
  const s = await searchParams;
  const tax = SUPPLIER_TAX_TYPES.includes(s.tax as SupplierTaxType) ? (s.tax as SupplierTaxType) : undefined;
  const showInactive = s.inactive === "1";
  const expiringOnly = s.docs === "expiring";
  const warnDays = await expiryWarningDays();
  const expiringIds = await ownersWithExpiringDocuments("supplier", warnDays);
  const showTin = canSeeTin(user);
  const rawSuppliers = await listSuppliers({ q: s.q, matchTin: showTin, taxType: tax, showInactive, ...(expiringOnly ? { onlyIds: expiringIds } : {}) });
  const suppliers = maskSuppliersForViewer(rawSuppliers, user);
  const filtered = !!(s.q || tax || expiringOnly);
  // Finding 1365 (fix plan F-7): a name search that found nothing gets the
  // same "Did you mean" suggestions customers have — the shared engine in
  // src/lib/search/suggest-customers.ts, labelled links, never results.
  const nameSuggestions = s.q && rawSuppliers.length === 0 ? await suggestSuppliersByName(s.q) : [];

  const filterTabs = [
    { key: "all", label: "All", href: href(s, { tax: undefined }) },
    ...SUPPLIER_TAX_TYPES.map((t) => ({
      key: t,
      label: TAX_TYPE_LABELS[t],
      href: href(s, { tax: t }),
    })),
  ];

  const items: RecordItem[] = await Promise.all(
    suppliers.map(async (x) => {
      const isMissingBank = missingBankDetails(x);
      const owed = await supplierPayableBalance(x.id);
      return {
      id: x.id,
      href: `/suppliers/${x.id}`,
      inactive: !x.active,
      avatarName: x.name,
      title: x.name,
      subtitle: showTin && x.tin ? (
        <span className="num" style={{ textAlign: "left" }}>
          {maskTin(x.tin)}
        </span>
      ) : !x.active ? (
        "Inactive"
      ) : isMissingBank ? (
        "No bank details"
      ) : (
        resolveSupplierBank(x).branch || resolveSupplierBank(x).bankName || "Supplier"
      ),
      chips: [
        {
          label: TAX_TYPE_LABELS[x.taxType],
          tone: x.active ? TONE[x.taxType] : "grey",
        },
        ...(x.defaultTerms ? [{ label: x.defaultTerms, tone: "grey" as ChipTone }] : []),
        ...(expiringIds.includes(x.id) ? [{ label: "Documents expiring", tone: "amber" as ChipTone }] : []),
        ...(!x.active ? [{ label: "Inactive", tone: "red" as ChipTone }] : []),
      ],
      meta: [
        ...(showTin ? [{ label: "TIN", value: x.tin ? maskTin(x.tin) : "—" }] : []),
        { label: "Terms", value: x.defaultTerms ?? "—" },
        { label: "Address", value: x.addresses[0] ? formatAddress(x.addresses[0]) : "—" },
        {
          label: "Bank",
          value: isMissingBank
            ? "No bank details"
            : `${resolveSupplierBank(x).bankName} · ${maskBankAccountNumber(x.bankAccountNumber) || "Account set"}`,
        },
      ],
      amount: {
        label: "We owe",
        value: formatPeso(owed),
        strong: true,
      },
      menuItems: [
        { label: "Open supplier", href: `/suppliers/${x.id}` },
        { label: "Print statement", href: `/print/supplier-statements/${x.id}` },
        ...(can(user, "edit_data")
          ? [{ label: "Add contact", href: `/contacts/new?supplier=${x.id}` }]
          : []),
      ],
      sortValues: {
        name: x.name,
        tin: showTin ? maskTin(x.tin) : "",
        tax: TAX_TYPE_LABELS[x.taxType],
        terms: x.defaultTerms ?? "",
        owe: Number(owed),
      },
    };
    }),
  );

  return (
    <>
      <ListScrollRestore />
      <PageHeader
        title="Suppliers"
        subtitle="Who we buy from and how we pay them."
        actions={
          can(user, "edit_data") && (
            <Link className="btn" href="/suppliers/new">
              <PlusIcon /> New supplier
            </Link>
          )
        }
      />

      <div className="toolbar">
        <form className="search-pill" action="/suppliers" role="search">
          <SearchIcon />
          <label htmlFor="q" className="sr-only">
            Search by name or TIN
          </label>
          <input id="q" name="q" defaultValue={s.q} placeholder="Search by name or TIN" />
          {tax && <input type="hidden" name="tax" value={tax} />}
          {showInactive && <input type="hidden" name="inactive" value="1" />}
          {expiringOnly && <input type="hidden" name="docs" value="expiring" />}
          {s.view && <input type="hidden" name="view" value={s.view} />}
        </form>

        <PillTabs
          ariaLabel="Tax type filter"
          tabs={filterTabs}
          active={tax ?? "all"}
          size="sm"
        />

        <div className="right">
          <Link
            className={`filter-chip${expiringOnly ? " active" : ""}`}
            href={href(s, { docs: expiringOnly ? undefined : "expiring" })}
            aria-pressed={expiringOnly}
            title={`Documents expired or expiring within ${warnDays} days`}
          >
            Expiring documents{expiringIds.length ? ` (${expiringIds.length})` : ""}
          </Link>
          <Link
            className={`filter-chip${showInactive ? " active" : ""}`}
            href={href(s, { inactive: showInactive ? undefined : "1" })}
            aria-pressed={showInactive}
          >
            {showInactive ? "Showing inactive" : "Show inactive"}
          </Link>
        </div>
      </div>

      <RecordList
        listKey="suppliers"
        label="Suppliers"
        items={items}
        emptyIcon={<TruckIcon size={20} />}
        emptyTitle={filtered ? "No matches" : "All clear here"}
        emptyLine={
          filtered
            ? "Try another name or TIN, or clear the filter."
            : "No suppliers yet. Add your first supplier."
        }
        emptyAction={
          nameSuggestions.length > 0 ? (
            <span>
              Did you mean:{" "}
              {nameSuggestions.map((sg, i) => (
                <span key={sg.id}>
                  {i > 0 ? ", " : ""}
                  <Link href={`/suppliers/${sg.id}`} className="link">
                    {sg.name}
                  </Link>
                </span>
              ))}
              ?
            </span>
          ) : undefined
        }
        sortColumns={[
          { key: "name", label: "Name" },
          ...(showTin ? [{ key: "tin", label: "TIN" }] : []),
          { key: "tax", label: "Tax type" },
          { key: "terms", label: "Terms" },
          { key: "owe", label: "We owe", numeric: true },
        ]}
        defaultSortKey="name"
      />
    </>
  );
}
