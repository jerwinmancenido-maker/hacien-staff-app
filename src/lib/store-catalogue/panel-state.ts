import type { Item, StoreCatalogueItem } from "@prisma/client";
import type { PublishIssues } from "./service";
import { listingState } from "./views";

/**
 * The Item surfaces' website state text (detail plan §5.2): the derived
 * listing state rendered in plain words on the Item form's Website panel
 * and the Items-list row. One derivation for every Item-side surface —
 * the catalogue editor keeps its own settled rendering.
 *
 * The five settled strings: "Not listed" · "In preparation — missing:
 * photo, SEO description" · "In preparation — no missing items;
 * publishes on the next qualifying save" · "Live on the website" ·
 * "Not showing — product deactivated". The "missing:" labels are short
 * names for the gate's blocking issues, mapped by issue code.
 */
export const MISSING_LABELS: Record<string, string> = {
  photo_missing: "photo",
  primary_photo_alt_missing: "photo alt text",
  short_description_missing: "short description",
  seo_title_missing: "SEO title",
  seo_description_missing: "SEO description",
  slug_missing: "product slug",
  slug_malformed: "a well-formed product slug",
  slug_taken: "a free product slug",
  category_missing: "store category",
  category_malformed: "store category",
  category_not_in_vocabulary: "a store category from the governed list",
  sku_missing: "SKU",
  sku_served_collision: "SKU (another live listing uses it)",
  price_missing: "selling price",
  firm_source_missing: "price source",
  item_inactive: "an active product",
  item_kind: "a goods product",
  scrub_hit: "public copy free of supplier names",
};

/**
 * The create landing's switch-failed notice (F3) shows only while the
 * failure is still TRUE: the ?website=switch-failed flag is sticky in
 * the URL (a successful retry refreshes in place and keeps it), so the
 * panel re-derives the notice from the record's actual intent — once
 * the listing is ON, the notice and its "use the switch below" line
 * must never point at what is now a Switch off.
 */
export function shouldShowSwitchFailedNotice(
  switchFailed: boolean,
  record: Pick<StoreCatalogueItem, "showOnWebsite"> | null,
): boolean {
  return switchFailed && !record?.showOnWebsite;
}

/** Short, de-duplicated "missing" labels for the gate's blocking issues. */
export function missingLabels(issues: PublishIssues | null | undefined): string[] {
  if (!issues) return [];
  const seen = new Set<string>();
  for (const issue of issues.blocking) {
    seen.add(MISSING_LABELS[issue.code] ?? issue.message);
  }
  return [...seen];
}

export type WebsitePanelState = {
  key: string;
  /** The headline state text (§5.2's settled strings). */
  text: string;
  /**
   * The worklist disposition line for an ignored draft (delta round 8
   * noted item m2): the panel names the ignored state with its reason.
   */
  ignoredNote: string | null;
  /**
   * Whether the Show-on-website switch renders at all. A SERVICES-linked
   * record sits outside the state machine (delta round 8 noted item N1):
   * no switch renders for a Services item, with or without a record.
   */
  showSwitch: boolean;
};

export function websitePanelState(
  record: Pick<
    StoreCatalogueItem,
    "publishedAt" | "showOnWebsite" | "itemId" | "availability" | "draftDisposition" | "ignoreReason"
  > | null,
  item: Pick<Item, "active" | "kind">,
  issues?: PublishIssues | null,
): WebsitePanelState {
  const showSwitch = item.kind === "GOODS";
  if (!record) {
    return { key: "no_record", text: "Not listed", ignoredNote: null, showSwitch };
  }
  const ignoredNote =
    !record.publishedAt && record.draftDisposition === "ignored"
      ? `This draft is ignored on the worklist${record.ignoreReason ? ` — ${record.ignoreReason}` : ""}. Switch it on to bring it back into preparation.`
      : null;
  const base = listingState(record, item);
  switch (base.key) {
    case "live":
      return { key: base.key, text: "Live on the website", ignoredNote, showSwitch };
    case "deactivated":
      return { key: base.key, text: "Not showing — product deactivated", ignoredNote, showSwitch };
    case "in_preparation": {
      // Without gate data (the Items-list row) the plain state stands;
      // the panel passes real issues and gets the settled strings.
      if (!issues) return { key: base.key, text: "In preparation", ignoredNote, showSwitch };
      // A deactivated product's item_inactive issue is NOT a "missing
      // item" in this list: the panel's own deactivation note (and the
      // T9 string for the published case) already carries it — naming
      // it here too would double-count it in one sentence.
      const effective = item.active
        ? issues
        : { ...issues, blocking: issues.blocking.filter((i) => i.code !== "item_inactive") };
      const missing = missingLabels(effective);
      return {
        key: base.key,
        text: missing.length
          ? `In preparation — missing: ${missing.join(", ")}`
          : item.active
            ? "In preparation — no missing items; publishes on the next qualifying save"
            : // Gate-clean but deactivated: no save can publish until
              // reactivation, so the headline makes no publish promise —
              // the panel's deactivation note carries the rest.
              "In preparation",
        ignoredNote,
        showSwitch,
      };
    }
    default:
      return { key: base.key, text: base.label, ignoredNote, showSwitch };
  }
}

/**
 * Whether switching OFF needs a confirmation, and which wording
 * (T7/T8): a currently-served record gets the 404 wording; a published
 * but not-served record (Item deactivated, or availability hidden)
 * gets the already-off wording; an unpublished record needs none.
 */
export type WebsiteOffConfirm = "live" | "not_served_deactivated" | "not_served_hidden" | null;

export function websiteOffConfirm(
  record: Pick<StoreCatalogueItem, "publishedAt" | "availability"> | null,
  item: Pick<Item, "active">,
): WebsiteOffConfirm {
  if (!record?.publishedAt) return null;
  if (item.active && record.availability !== "HIDDEN") return "live";
  return item.active ? "not_served_hidden" : "not_served_deactivated";
}
