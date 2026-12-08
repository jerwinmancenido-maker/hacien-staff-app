// Store Catalogue E2 (detail plan §9) — unit tests for the Item-side
// website state derivation: the Website panel / Items-list state text
// (§5.2's settled strings), the missing-items labels, the ignored-draft
// note (delta round 8 noted item m2), the SERVICES no-switch rule
// (noted item N1), and the OFF confirmation derivation (T7/T8).

import { describe, expect, it } from "vitest";
import { missingLabels, shouldShowSwitchFailedNotice, websiteOffConfirm, websitePanelState } from "@/lib/store-catalogue/panel-state";
import type { PublishIssues } from "@/lib/store-catalogue/service";

const goodsItem = { active: true, kind: "GOODS" as const };
const servicesItem = { active: true, kind: "SERVICES" as const };
const inactiveGoods = { active: false, kind: "GOODS" as const };

function record(overrides: Record<string, unknown> = {}) {
  return {
    publishedAt: null,
    showOnWebsite: false,
    itemId: "item-1",
    availability: "QUOTE_ONLY" as const,
    draftDisposition: "in_preparation",
    ignoreReason: null,
    ...overrides,
  };
}

function issues(blocking: { code: string; message: string }[]): PublishIssues {
  return { blocking, warnings: [] };
}

describe("websitePanelState", () => {
  it("no record reads Not listed; a Services item renders no switch (N1)", () => {
    expect(websitePanelState(null, goodsItem)).toMatchObject({ key: "no_record", text: "Not listed", showSwitch: true });
    expect(websitePanelState(null, servicesItem).showSwitch).toBe(false);
  });

  it("a Services-linked record renders no switch either (N1)", () => {
    const state = websitePanelState(record({ showOnWebsite: true }), servicesItem, issues([]));
    expect(state.showSwitch).toBe(false);
  });

  it("intent OFF and unpublished reads Not listed", () => {
    expect(websitePanelState(record(), goodsItem, issues([])).text).toBe("Not listed");
  });

  it("intent ON with blocking issues names the missing items in plain words", () => {
    const state = websitePanelState(
      record({ showOnWebsite: true }),
      goodsItem,
      issues([
        { code: "photo_missing", message: "Add at least one photo before this can publish." },
        { code: "seo_description_missing", message: "Write the SEO description before this can publish." },
      ]),
    );
    expect(state.text).toBe("In preparation — missing: photo, SEO description");
  });

  it("intent ON with an empty gate reads the gate-empty settled string", () => {
    const state = websitePanelState(record({ showOnWebsite: true }), goodsItem, issues([]));
    expect(state.text).toBe("In preparation — no missing items; publishes on the next qualifying save");
  });

  it("intent ON without gate data (the list row) reads plain In preparation", () => {
    expect(websitePanelState(record({ showOnWebsite: true }), goodsItem).text).toBe("In preparation");
  });

  it("a published, active, served record reads Live on the website", () => {
    const state = websitePanelState(record({ publishedAt: new Date(), showOnWebsite: true, availability: "ORDERABLE" }), goodsItem);
    expect(state.text).toBe("Live on the website");
  });

  it("a published record on a deactivated product reads the deactivated string (T9)", () => {
    const state = websitePanelState(record({ publishedAt: new Date(), showOnWebsite: true }), inactiveGoods);
    expect(state.text).toBe("Not showing — product deactivated");
  });

  it("a published but hidden record is not Live", () => {
    const state = websitePanelState(record({ publishedAt: new Date(), showOnWebsite: true, availability: "HIDDEN" }), goodsItem);
    expect(state.text).toBe("Published — hidden, not currently served");
  });

  it("an ignored draft's panel state names the ignored state with its reason (m2)", () => {
    const state = websitePanelState(
      record({ draftDisposition: "ignored", ignoreReason: "kind changed to SERVICES" }),
      goodsItem,
      issues([]),
    );
    expect(state.text).toBe("Not listed");
    expect(state.ignoredNote).toContain("ignored on the worklist");
    expect(state.ignoredNote).toContain("kind changed to SERVICES");
  });

  it("a published record carries no ignored note even if a stale disposition lingers", () => {
    const state = websitePanelState(
      record({ publishedAt: new Date(), showOnWebsite: true, draftDisposition: "ignored", ignoreReason: "old" }),
      goodsItem,
    );
    expect(state.ignoredNote).toBeNull();
  });
});

describe("missingLabels", () => {
  it("maps codes to short labels, de-duplicates, and falls back to the message", () => {
    const labels = missingLabels(
      issues([
        { code: "category_missing", message: "Pick the store category before this can publish." },
        { code: "category_malformed", message: "The store category must be a lowercase slug." },
        { code: "some_future_code", message: "A future gate message." },
      ]),
    );
    expect(labels).toEqual(["store category", "A future gate message."]);
  });

  it("no issues data means no labels", () => {
    expect(missingLabels(null)).toEqual([]);
    expect(missingLabels(undefined)).toEqual([]);
  });
});

describe("websiteOffConfirm", () => {
  it("unpublished or record-less needs no confirmation", () => {
    expect(websiteOffConfirm(null, goodsItem)).toBeNull();
    expect(websiteOffConfirm(record(), goodsItem)).toBeNull();
  });

  it("a currently-served record gets the live (404) wording", () => {
    expect(websiteOffConfirm(record({ publishedAt: new Date(), availability: "ORDERABLE" }), goodsItem)).toBe("live");
  });

  it("a published-but-hidden record gets the already-off wording (hidden variant)", () => {
    expect(websiteOffConfirm(record({ publishedAt: new Date(), availability: "HIDDEN" }), goodsItem)).toBe("not_served_hidden");
  });

  it("a published record on a deactivated product gets the already-off wording (T9 variant)", () => {
    expect(websiteOffConfirm(record({ publishedAt: new Date() }), inactiveGoods)).toBe("not_served_deactivated");
  });
});

describe("websitePanelState — deactivated product, in preparation", () => {
  it("names the other missing items without double-counting the deactivation", () => {
    const state = websitePanelState(
      record({ showOnWebsite: true }),
      inactiveGoods,
      issues([
        { code: "photo_missing", message: "Add at least one photo before this can publish." },
        { code: "item_inactive", message: "The product is deactivated." },
      ]),
    );
    expect(state.text).toBe("In preparation — missing: photo");
  });

  it("deactivation alone is not a 'missing item', and the headline makes no publish promise while deactivated", () => {
    const state = websitePanelState(
      record({ showOnWebsite: true }),
      inactiveGoods,
      issues([{ code: "item_inactive", message: "The product is deactivated." }]),
    );
    expect(state.text).toBe("In preparation");
  });
});

describe("shouldShowSwitchFailedNotice", () => {
  it("shows on the genuine failure landing (flag set, intent still OFF)", () => {
    expect(shouldShowSwitchFailedNotice(true, record())).toBe(true);
    expect(shouldShowSwitchFailedNotice(true, null)).toBe(true);
  });

  it("never shows once the listing is ON — a successful retry or a landed intent retires the notice", () => {
    expect(shouldShowSwitchFailedNotice(true, record({ showOnWebsite: true }))).toBe(false);
    expect(shouldShowSwitchFailedNotice(true, record({ showOnWebsite: true, publishedAt: new Date() }))).toBe(false);
  });

  it("never shows without the flag", () => {
    expect(shouldShowSwitchFailedNotice(false, record())).toBe(false);
    expect(shouldShowSwitchFailedNotice(false, null)).toBe(false);
  });
});
