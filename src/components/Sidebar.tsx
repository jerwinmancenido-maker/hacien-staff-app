"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { BookIcon, BoxIcon, CartIcon, ChartIcon, CoinIcon, FileIcon, GearIcon, HomeIcon, ListIcon, TruckIcon, UsersIcon } from "./Icons";
import { FALLBACK_SHORT_NAME } from "@/lib/settings/identity";
import { guardedGet, guardedKeysWithPrefix, guardedRemove, guardedSet, sessionStorageOrNull } from "@/lib/guarded-storage";

type Item = {
  href: string;
  label: string;
  icon: ReactNode;
  soon?: boolean;
  adminOnly?: boolean;
  costsOnly?: boolean;
  editOnly?: boolean;
  booksOnly?: boolean;
  cashOnly?: boolean;
  payablesOnly?: boolean;
  approveOnly?: boolean;
  billingOnly?: boolean;
};

const MAIN: Item[] = [
  { href: "/", label: "Home", icon: <HomeIcon /> },
  { href: "/customers", label: "Customers", icon: <UsersIcon /> },
  { href: "/contacts", label: "Contacts", icon: <UsersIcon /> },
  { href: "/suppliers", label: "Suppliers", icon: <TruckIcon /> },
];

const LATER: Item[] = [
  { href: "/quotes", label: "Quotes", icon: <FileIcon /> },
  { href: "/items", label: "Items", icon: <BoxIcon /> },
  { href: "/sales-orders", label: "Sales Orders", icon: <CartIcon /> },
  { href: "/sales-performance", label: "Sales Performance", icon: <ChartIcon />, billingOnly: true },
  { href: "/purchase-orders", label: "Purchase Orders", icon: <BoxIcon /> },
  { href: "/receiving", label: "Receiving", icon: <TruckIcon />, editOnly: true },
  { href: "/billing", label: "Billing & Collections", icon: <CoinIcon /> },
  { href: "/store-orders", label: "Store Orders", icon: <ListIcon /> },
  { href: "/store-catalogue", label: "Store Catalogue", icon: <ListIcon /> },
  { href: "/pricelist", label: "Pricelist", icon: <ListIcon /> },
  { href: "/leads", label: "Leads", icon: <ListIcon /> },
  { href: "/payables", label: "Payables", icon: <CoinIcon />, payablesOnly: true },
  { href: "/cash", label: "Cash", icon: <CoinIcon />, cashOnly: true },
  { href: "/books", label: "Books", icon: <BookIcon />, booksOnly: true },
  { href: "/approvals", label: "Approvals", icon: <ListIcon />, approveOnly: true },
  { href: "/reminders", label: "Reminders", icon: <ListIcon /> },
];

const ADMIN: Item[] = [
  { href: "/settings", label: "Settings", icon: <GearIcon />, adminOnly: true },
  { href: "/messages", label: "Messages", icon: <ListIcon />, adminOnly: true },
  { href: "/backups", label: "Backups", icon: <ListIcon />, adminOnly: true },
];

type DealsNavFlags = {
  canSeeCosts?: boolean;
  canEdit?: boolean;
  cashEnabled?: boolean;
  payablesEnabled?: boolean;
  booksEnabled?: boolean;
  canViewBooks?: boolean;
  canApprove?: boolean;
  canManageBilling?: boolean;
};

/** Pure filter for Deals nav — unit-tested for CASH / PAYABLES / BOOKS feature gating. */
export function filterDealsNavItems<
  T extends {
    costsOnly?: boolean;
    editOnly?: boolean;
    cashOnly?: boolean;
    payablesOnly?: boolean;
    booksOnly?: boolean;
    approveOnly?: boolean;
    billingOnly?: boolean;
  },
>(items: readonly T[], flags: DealsNavFlags): T[] {
  const {
    canSeeCosts = false,
    canEdit = false,
    cashEnabled = false,
    payablesEnabled = false,
    booksEnabled = false,
    canViewBooks = false,
    canApprove = false,
    canManageBilling = false,
  } = flags;
  return items.filter(
    (i) =>
      (!i.costsOnly || canSeeCosts) &&
      (!i.editOnly || canEdit) &&
      (!i.cashOnly || cashEnabled) &&
      (!i.payablesOnly || payablesEnabled) &&
      (!i.booksOnly || (booksEnabled && canViewBooks)) &&
      (!i.approveOnly || canApprove) &&
      (!i.billingOnly || canManageBilling),
  );
}

/**
 * List query-state memory (finding 1362): a list's filters live in its URL
 * (?q=, ?status=, ?page=), but the paths back from a record page — the
 * sidebar item and the breadcrumb trail — are bare hrefs, so returning
 * dropped the filters while browser Back kept them. The recorder remembers
 * each path's last query string for the tab session; the sidebar items and
 * the breadcrumb's section links then carry that query back. One mechanism
 * for every list -> record -> return path in the app.
 */
export const LIST_QUERY_PREFIX = "hsa:list-query:";

export function recordListQuery(path: string, search: string): void {
  // P2-G #46: rides the shared guarded-storage helper (the memory is
  // best-effort — blocked storage simply doesn't persist).
  const storage = sessionStorageOrNull();
  if (search) guardedSet(storage, LIST_QUERY_PREFIX + path, search);
  else guardedRemove(storage, LIST_QUERY_PREFIX + path);
}

export function readListQueryMemory(): Record<string, string> {
  const memory: Record<string, string> = {};
  const storage = sessionStorageOrNull();
  for (const key of guardedKeysWithPrefix(storage, LIST_QUERY_PREFIX)) {
    const value = guardedGet(storage, key);
    if (value) memory[key.slice(LIST_QUERY_PREFIX.length)] = value;
  }
  return memory;
}

/** A nav/breadcrumb href with the path's remembered list query re-attached. */
export function listQueryHref(href: string, memory: Record<string, string>): string {
  const search = memory[href];
  return search ? `${href}?${search}` : href;
}

/** Remembers the current URL's query string under its path (finding 1362). */
export function ListQueryRecorder() {
  const path = usePathname();
  const searchParams = useSearchParams();
  useEffect(() => {
    if (path) recordListQuery(path, searchParams.toString());
  }, [path, searchParams]);
  return null;
}

const listQuerySubscribe = () => () => undefined;
const listQueryServerSnapshot = () => "{}";
function listQueryClientSnapshot(): string {
  const memory = readListQueryMemory();
  const sorted = Object.fromEntries(Object.entries(memory).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify(sorted);
}

/**
 * Snapshot of the list-query memory (sessionStorage is the external store;
 * useSyncExternalStore, the ModalPortal pattern, re-reads it on every render
 * the router produces — navigations included — with a bare server snapshot,
 * so first paint matches the server and links pick the memory up on the
 * next navigation).
 */
function useListQueryMemory(): Record<string, string> {
  const snapshot = useSyncExternalStore(listQuerySubscribe, listQueryClientSnapshot, listQueryServerSnapshot);
  return useMemo(() => JSON.parse(snapshot) as Record<string, string>, [snapshot]);
}

/**
 * A link back to a list that carries the list's remembered query with it
 * (finding 1362) — for the in-page "← Back to …" returns on record and
 * sub-pages, so they behave like the sidebar and breadcrumb returns.
 */
export function ListQueryLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  const memory = useListQueryMemory();
  return (
    <Link href={listQueryHref(href, memory)} className={className}>
      {children}
    </Link>
  );
}

/** Href list for Deals section under the given feature / role flags. */
export function dealsNavHrefs(flags: DealsNavFlags): string[] {
  return filterDealsNavItems(LATER, flags).map((i) => i.href);
}

export function SidebarNav({
  isAdmin,
  canSeeCosts = false,
  canEdit = false,
  canViewBooks = false,
  booksEnabled = false,
  cashEnabled = false,
  payablesEnabled = false,
  canApprove = false,
  canManageBilling = false,
  storeOrdersPaidCount = 0,
}: {
  isAdmin: boolean;
  canSeeCosts?: boolean;
  canEdit?: boolean;
  canViewBooks?: boolean;
  booksEnabled?: boolean;
  cashEnabled?: boolean;
  payablesEnabled?: boolean;
  canApprove?: boolean;
  canManageBilling?: boolean;
  storeOrdersPaidCount?: number;
}) {
  const path = usePathname();
  const memory = useListQueryMemory();
  // Phase 2 #44: the active item's highlight glides on desktop. The pill
  // is measured from the active item and moved by transform only; it is
  // placed unarmed (no transition) on first paint — it starts where it
  // belongs — and armed on the next frame, so only later navigations
  // glide. Below the desktop width nothing is measured or rendered and
  // the item keeps its own background, exactly as before.
  const navRef = useRef<HTMLElement>(null);
  const [glide, setGlide] = useState<{ top: number; height: number } | null>(null);
  const [glideArmed, setGlideArmed] = useState(false);
  useEffect(() => {
    const measure = () => {
      const nav = navRef.current;
      if (!nav || !window.matchMedia("(min-width: 769px)").matches) {
        setGlide((prev) => (prev === null ? prev : null));
        return;
      }
      const active = nav.querySelector<HTMLElement>(".nav-item.active");
      if (!active || active.offsetHeight === 0) {
        setGlide((prev) => (prev === null ? prev : null));
        return;
      }
      const next = { top: active.offsetTop, height: active.offsetHeight };
      setGlide((prev) => (prev && prev.top === next.top && prev.height === next.height ? prev : next));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  });
  useEffect(() => {
    if (!glide || glideArmed) return;
    const raf = requestAnimationFrame(() => setGlideArmed(true));
    return () => cancelAnimationFrame(raf);
  }, [glide, glideArmed]);
  const isActive = (href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));
  const render = (i: Item) => (
    <Link key={i.href} href={listQueryHref(i.href, memory)} className={`nav-item${isActive(i.href) ? " active" : ""}${i.soon ? " soon" : ""}`} aria-current={isActive(i.href) ? "page" : undefined}>
      {i.icon}
      <span>{i.label}</span>
      {i.soon && <span className="soon-tag" title="Coming soon">soon</span>}
      {i.href === "/store-orders" && storeOrdersPaidCount > 0 && (
        <span className="nav-badge">{storeOrdersPaidCount > 99 ? "99+" : storeOrdersPaidCount}</span>
      )}
    </Link>
  );
  return (
    <nav ref={navRef} aria-label="Main" className={glide ? `nav-gliding${glideArmed ? " nav-glide-armed" : ""}` : undefined}>
      {glide && (
        <span className="nav-glide" aria-hidden style={{ height: glide.height, transform: `translateY(${glide.top}px)` }} />
      )}
      {MAIN.map(render)}
      <div className="nav-label">Deals</div>
      {filterDealsNavItems(LATER, {
        canSeeCosts,
        canEdit,
        cashEnabled,
        payablesEnabled,
        booksEnabled,
        canViewBooks,
        canApprove,
        canManageBilling,
      }).map(render)}
      {isAdmin && (
        <>
          <div className="nav-label">Admin</div>
          {ADMIN.map(render)}
        </>
      )}
    </nav>
  );
}

const CRUMB_LABELS: Record<string, string> = {
  account: "My account",
  password: "Change password",
  "two-step": "Two-step sign-in",
  customers: "Customers",
  suppliers: "Suppliers",
  contacts: "Contacts",
  settings: "Settings",
  users: "Users",
  audit: "Audit log",
  messages: "Messages",
  backups: "Backups",
  quotes: "Quotes",
  "sales-orders": "Sales Orders",
  "sales-performance": "Sales Performance",
  "store-orders": "Store Orders",
  "store-catalogue": "Store Catalogue",
  leads: "Leads",
  search: "Search",
  "supplier-pos": "Purchase Orders",
  "purchase-orders": "Purchase Orders",
  receiving: "Receiving",
  bill: "Record bill",
  billing: "Billing & Collections",
  billings: "Billings",
  collections: "Collections",
  aging: "Aging",
  booklet: "Booklet",
  "2307": "2307s",
  payables: "Payables",
  payments: "Payments",
  cash: "Cash",
  accounts: "Accounts",
  expenses: "Expenses",
  transfers: "Transfers",
  ledger: "Ledger",
  books: "Books",
  sales: "Sales",
  disbursements: "Cash disbursements",
  purchases: "Purchases",
  journal: "General journal",
  // Tax wording kept from tax-calendar-rules-02 (PR 18 had shorter Tax/Calendar/Income
  // labels to avoid "Record"; breadcrumbLabelsForPath still yields Books / Tax calendar
  // and Books / Tax worksheets).
  tax: "Tax worksheets",
  calendar: "Tax calendar",
  income: "1701Q",
  "2307-received": "2307s received",
  "ewt-withheld": "EWT withheld",
  "sales-summary": "Sales summary",
  operations: "Operations",
  reconciliation: "Reconciliation",
  items: "Items",
  dispatch: "Dispatch",
  reminders: "Reminders",
  approvals: "Approvals",
  profit: "Monthly profit",
  new: "New",
  edit: "Edit",
};

/** Record-id path segments (cuids) — the segment a record page's own label replaces. */
const RECORD_ID_SEGMENT = /^[a-z0-9]{20,}$/i;

/**
 * One path segment → its crumb label. A record id reads as the record's own
 * label (number or name) when the page supplies one via RecordBreadcrumbLabel;
 * with no label supplied the segment is dropped, so the trail ends at the
 * section name instead of the generic word "Detail" (finding 1113). The same
 * drop covers every other unknown segment — a bad record URL's id segment
 * (e.g. /quotes/abc, whose page answers notFound()) must not end the trail
 * in the generic word "Record" either (finding 1289).
 */
function crumbLabel(segment: string, recordLabel?: string): string | null {
  const known = CRUMB_LABELS[segment];
  if (known) return known;
  if (RECORD_ID_SEGMENT.test(segment)) return recordLabel ?? null;
  return null;
}

/** Tax calendar pages → "Books / Tax calendar"; worksheet pages → "Books / Tax worksheets". */
export function breadcrumbLabelsForPath(path: string, recordLabel?: string): string[] {
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "books" && parts[1] === "tax" && parts[2] === "calendar") {
    return ["Books", "Tax calendar"];
  }
  if (parts[0] === "books" && parts[1] === "tax") {
    const rest = parts
      .slice(2)
      .map((s) => crumbLabel(s, recordLabel))
      .filter((l): l is string => l !== null);
    return ["Books", "Tax worksheets", ...rest.filter((l, i) => !(l === "Record" && rest[i - 1] === "Record"))];
  }
  const labels = (parts.length ? parts.map((s) => crumbLabel(s, recordLabel)) : ["Home"]).filter(
    (l): l is string => l !== null,
  );
  return labels.filter((l, i) => !(l === "Record" && labels[i - 1] === "Record"));
}

type RecordCrumbEntry = { path: string; label: string } | null;

const RecordCrumbContext = createContext<{
  entry: RecordCrumbEntry;
  setEntry: Dispatch<SetStateAction<RecordCrumbEntry>>;
}>({ entry: null, setEntry: () => {} });

/** Holds the current record page's own label for the breadcrumb (finding 1113). */
export function BreadcrumbLabelProvider({ children }: { children: ReactNode }) {
  const [entry, setEntry] = useState<RecordCrumbEntry>(null);
  return <RecordCrumbContext.Provider value={{ entry, setEntry }}>{children}</RecordCrumbContext.Provider>;
}

/**
 * A record page renders this with its own number or name; the breadcrumb's
 * record segment then shows that label instead of ending at the section name.
 */
export function RecordBreadcrumbLabel({ label }: { label: string }) {
  const path = usePathname();
  const { setEntry } = useContext(RecordCrumbContext);
  useEffect(() => {
    if (!path) return;
    setEntry({ path, label });
    return () => setEntry((cur) => (cur && cur.path === path && cur.label === label ? null : cur));
  }, [path, label, setEntry]);
  return null;
}

export type CrumbTrailEntry = { label: string; href: string };

/**
 * The breadcrumb trail as linkable entries: each kept segment's href is its
 * cumulative path (the list or section it names), so the trail back from a
 * record page can carry the list query the memory holds (finding 1362).
 * Labels mirror breadcrumbLabelsForPath exactly — same special cases, same
 * segment dropping, same "Record" de-duplication.
 */
export function breadcrumbTrailForPath(path: string, recordLabel?: string): CrumbTrailEntry[] {
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "books" && parts[1] === "tax" && parts[2] === "calendar") {
    return [
      { label: "Books", href: "/books" },
      { label: "Tax calendar", href: "/books/tax/calendar" },
    ];
  }
  if (parts[0] === "books" && parts[1] === "tax") {
    const rest: CrumbTrailEntry[] = [];
    parts.slice(2).forEach((segment, j) => {
      const label = crumbLabel(segment, recordLabel);
      if (label !== null) rest.push({ label, href: "/books/tax/" + parts.slice(2, j + 3).join("/") });
    });
    return [
      { label: "Books", href: "/books" },
      { label: "Tax worksheets", href: "/books/tax" },
      ...rest.filter((e, i) => !(e.label === "Record" && rest[i - 1]?.label === "Record")),
    ];
  }
  if (!parts.length) return [{ label: "Home", href: "/" }];
  const entries: CrumbTrailEntry[] = [];
  parts.forEach((segment, idx) => {
    const label = crumbLabel(segment, recordLabel);
    if (label === null) return;
    const cumulative = "/" + parts.slice(0, idx + 1).join("/");
    // D3 (Settings plan §5 #13): crumbs resolve to real routes only.
    // /settings/users has no index page — only the [id] and new routes
    // under it exist — so the Users crumb lands on the Users section's
    // real route instead of the 404. The [id]/new cumulative hrefs are
    // longer paths and stay as they are.
    const href = cumulative === "/settings/users" ? "/settings?tab=users" : cumulative;
    entries.push({ label, href });
  });
  return entries.filter((e, i) => !(e.label === "Record" && entries[i - 1]?.label === "Record"));
}

export function Breadcrumb({ rootLabel = FALLBACK_SHORT_NAME }: { rootLabel?: string }) {
  const path = usePathname();
  const { entry } = useContext(RecordCrumbContext);
  const memory = useListQueryMemory();
  const recordLabel = entry && path && entry.path === path ? entry.label : undefined;
  const trail = breadcrumbTrailForPath(path ?? "", recordLabel);
  const crumbs: { label: string; href: string | null }[] = [
    { label: rootLabel, href: null },
    { label: "Staff", href: null },
    ...trail.map((t) => ({ label: t.label, href: t.href as string | null })),
  ];
  return (
    <div className="crumbs">
      {crumbs.map((c, i) => (
        <span key={i}>
          {i > 0 && " / "}
          {i === crumbs.length - 1 ? (
            <b>{c.label}</b>
          ) : c.href ? (
            <Link href={listQueryHref(c.href, memory)}>{c.label}</Link>
          ) : (
            c.label
          )}
        </span>
      ))}
    </div>
  );
}
