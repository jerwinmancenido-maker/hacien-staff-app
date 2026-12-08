// Store preview projection (catalogue plan §4.3 + §5.4): the ONLY
// shape the Store preview panel renders — the public view, exactly the
// fields the sync may serve. Built from the catalogue record plus the
// enumerated Item identity facts (name, brand, model, SKU, unit).
// Item.details, specSource, Item.defaultUnitPrice and every cost or
// supplier field are NOT inputs to this function, so they can never
// appear in its output — the separation proof is a type-level fact,
// and the PR 4 test pins the exact key set.
// The field set is the detail plan §6.1 allowlist (E3): slug, the SEO
// pair, search terms, FAQ rows, spec highlights, and photos as OBJECTS
// ({ url, altText, caption, isPrimary } — the §6.1 shape change that
// replaced the bare photoUrls array, exactly as the sync feed serves
// them). If a field is not in this projection, it never crosses.
// For a SUBSCRIPTIONS record the shape is the plan's public-field
// projection only: plans are never feed records in v1 (§5.4), so
// nothing is served from it yet, and the panel says so.
//
// Wire spellings follow the website's entry template (§1): lowercase
// priceState / availability, price in integer centavos (converted
// exactly from the Decimal's fixed-point string — no floats).

import type { Item, StoreCatalogueFaq, StoreCatalogueItem, StoreCataloguePhoto, StoreCatalogueSlugHistory, StoreCatalogueSpec } from "@prisma/client";
import { previousSlugsOf } from "./sync-feed";

export type CataloguePreviewSpec = { label: string; value: string; highlight: boolean };

export type CataloguePreviewPhoto = { url: string; altText: string | null; caption: string | null; isPrimary: boolean };

export type CataloguePreviewFaq = { question: string; answer: string };

export type ProductsPreview = {
  shelf: "products";
  name: string;
  brand: string | null;
  model: string | null;
  sku: string | null;
  unit: string;
  sellingPriceCents: number | null;
  priceState: "firm" | "indicative" | "on-quotation";
  availability: "orderable" | "quote-only" | "hidden";
  storeCategorySlug: string | null;
  publicShortDescription: string | null;
  publicLongDescription: string | null;
  specs: CataloguePreviewSpec[];
  photos: CataloguePreviewPhoto[];
  slug: string | null;
  previousSlugs: string[];
  seoTitle: string | null;
  seoDescription: string | null;
  searchTerms: string | null;
  faqs: CataloguePreviewFaq[];
};

export type SubscriptionsPreview = {
  shelf: "subscriptions";
  planName: string | null;
  publisher: string | null;
  sellingPriceCents: number | null;
  priceState: "firm" | "indicative" | "on-quotation";
  availability: "orderable" | "quote-only" | "hidden";
  termOptions: string[];
  seats: { min: number | null; max: number | null; step: number | null } | null;
  billingShape: "fixed" | "consumption" | null;
  renewalBehaviour: string | null;
  specs: CataloguePreviewSpec[];
  photos: CataloguePreviewPhoto[];
};

export type CataloguePreview = ProductsPreview | SubscriptionsPreview;

type PreviewRecord = StoreCatalogueItem & {
  specs: StoreCatalogueSpec[];
  photos: StoreCataloguePhoto[];
  faqs: StoreCatalogueFaq[];
  // Optional: the edit page passes the record's slug history so the
  // panel can show previousSlugs (§6.1); absent it, the set is empty.
  slugHistory?: StoreCatalogueSlugHistory[];
  item: Item | null;
};

function toCents(price: { toFixed: (digits: number) => string } | null): number | null {
  if (price == null) return null;
  const s = price.toFixed(2);
  const negative = s.startsWith("-");
  const [whole, frac = "0"] = (negative ? s.slice(1) : s).split(".");
  const cents = Number(whole) * 100 + Number(frac);
  return negative ? -cents : cents;
}

const PRICE_STATES = { FIRM: "firm", INDICATIVE: "indicative", ON_QUOTATION: "on-quotation" } as const;
const AVAILABILITIES = { ORDERABLE: "orderable", QUOTE_ONLY: "quote-only", HIDDEN: "hidden" } as const;

export function cataloguePreview(record: PreviewRecord): CataloguePreview {
  const specs: CataloguePreviewSpec[] = [...record.specs]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map((s) => ({ label: s.label, value: s.value, highlight: s.isHighlight }));
  const photos: CataloguePreviewPhoto[] = [...record.photos]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map((p) => ({ url: `/files/store-photo/${p.id}`, altText: p.altText, caption: p.caption, isPrimary: p.isPrimary }));
  const priceState = PRICE_STATES[record.priceState];
  const availability = AVAILABILITIES[record.availability];
  const sellingPriceCents = toCents(record.sellingPrice);

  if (record.shelf === "SUBSCRIPTIONS") {
    const termOptions = Array.isArray(record.termOptions) ? record.termOptions.map(String) : [];
    const seats =
      record.seatsMin == null && record.seatsMax == null && record.seatsStep == null
        ? null
        : { min: record.seatsMin, max: record.seatsMax, step: record.seatsStep };
    return {
      shelf: "subscriptions",
      planName: record.planName,
      publisher: record.publisher,
      sellingPriceCents,
      priceState,
      availability,
      termOptions,
      seats,
      billingShape: record.billingShape === "FIXED" ? "fixed" : record.billingShape === "CONSUMPTION" ? "consumption" : null,
      renewalBehaviour: record.renewalBehaviour,
      specs,
      photos,
    };
  }

  const item = record.item;
  return {
    shelf: "products",
    name: item?.name ?? "",
    brand: item?.brand ?? null,
    model: item?.model ?? null,
    sku: item?.sku ?? null,
    unit: item?.unit ?? "",
    sellingPriceCents,
    priceState,
    availability,
    storeCategorySlug: record.storeCategorySlug,
    publicShortDescription: record.publicShortDescription,
    publicLongDescription: record.publicLongDescription,
    specs,
    photos,
    slug: record.productSlug,
    previousSlugs: record.slugHistory ? previousSlugsOf({ ...record, slugHistory: record.slugHistory }) : [],
    seoTitle: record.seoTitle,
    seoDescription: record.seoDescription,
    searchTerms: record.searchTerms,
    faqs: [...record.faqs]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
      .map((f) => ({ question: f.question, answer: f.answer })),
  };
}
