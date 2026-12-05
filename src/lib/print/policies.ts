// HIGH CARE: Settled policies URL, display host, and version line for HACIEN prints.
// Company Profile slice 2 (census F2): print models and the quote editor
// now read these from Settings identity (pinned per document), which
// Slice 1 seeded verbatim from these constants. The constants remain as
// the fallback for snapshot-less callers (the QR helper's default, the
// print component's no-model fallback, the editor's default props).
import { TERMS_OF_SALE_VERSION } from "./terms-block";

export const POLICIES_URL = "https://haciensolutions.com/policies" as const;
export const POLICIES_DISPLAY_HOST = "haciensolutions.com/policies" as const;
/**
 * Footer version line on quote / SO / packing-list prints. Its Terms of
 * Sale segment names the version of the printed Terms of Sale block
 * (printed above it on quote and sales-order prints; the packing list
 * carries the line without the block; TERMS_OF_SALE_VERSION — finding
 * 1644: the line still said v1.1 years after the block moved to v3).
 * The Warranty and Privacy segments name the settled policy versions at
 * the policies host; no warranty or privacy block prints on these
 * documents. This line does NOT track the live website policy pages,
 * which are separate documents under their own versioning (Website lane).
 */
export const POLICY_VERSION_LINE =
  `Terms of Sale ${TERMS_OF_SALE_VERSION} · Warranty v1.1 · Privacy v2.3 · ${POLICIES_DISPLAY_HOST}` as const;
