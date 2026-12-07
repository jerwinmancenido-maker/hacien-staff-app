// Store Catalogue PR 2 — unit + source-pin tests (no DB):
//  - the collision chip derivation (pure, from audit-row shapes the
//    service actually writes);
//  - the vocabulary diff / editor text parsing;
//  - the action layer's permission split, pinned to the actions source
//    (catalogue plan §4.5: enforced in actions, not just hidden in UI);
//  - the nav entry sitting immediately after Store Orders (§4.1).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveCollisionChip } from "@/lib/store-catalogue/chip";
import { parseVocabularyText, vocabularyDiff } from "@/lib/store-catalogue/vocabulary";

const ISO = "2026-12-01T00:00:00.000Z";
const draftCreate = { before: null, after: { publishedAt: null, availability: "QUOTE_ONLY", showOnWebsite: false } };
const publishRow = { before: { publishedAt: null }, after: { publishedAt: ISO } };
const collisionRow = {
  before: { publishedAt: ISO },
  after: { publishedAt: null, unpublishReason: "sku-collision", skuCollisionHolderId: "holder-1" },
};
const deliberateUnpublishRow = { before: { publishedAt: ISO, showOnWebsite: true }, after: { publishedAt: null, showOnWebsite: false } };
const editRow = { before: { publicShortDescription: "a" }, after: { publicShortDescription: "b" } };

describe("collision chip derivation (catalogue plan §4.2)", () => {
  it("a never-published draft shows no chip", () => {
    expect(deriveCollisionChip([draftCreate, editRow])).toBeNull();
  });

  it("a collision-unpublished record shows the chip naming the holder by id", () => {
    expect(deriveCollisionChip([draftCreate, publishRow, collisionRow])).toEqual({ holderId: "holder-1" });
  });

  it("an ordinary edit after the collision does NOT clear the chip", () => {
    expect(deriveCollisionChip([draftCreate, publishRow, collisionRow, editRow, editRow])).toEqual({
      holderId: "holder-1",
    });
  });

  it("re-publish is the chip's one clearing event", () => {
    expect(deriveCollisionChip([draftCreate, publishRow, collisionRow, publishRow])).toBeNull();
  });

  it("a deliberate unpublish shows no chip", () => {
    expect(deriveCollisionChip([draftCreate, publishRow, deliberateUnpublishRow])).toBeNull();
  });

  it("a hide applied to an unpublished record records no exit and supersedes nothing", () => {
    const hideDraft = { before: { availability: "QUOTE_ONLY" }, after: { availability: "HIDDEN" } };
    expect(deriveCollisionChip([draftCreate, publishRow, collisionRow, hideDraft])).toEqual({ holderId: "holder-1" });
  });
});

describe("vocabulary diff + editor parsing (§3.7)", () => {
  it("added and retired slugs derive from before/after", () => {
    expect(vocabularyDiff(["a", "b", "c"], ["b", "c", "d"])).toEqual({ added: ["d"], retired: ["a"] });
    expect(vocabularyDiff([], ["x"])).toEqual({ added: ["x"], retired: [] });
    expect(vocabularyDiff(["x"], [])).toEqual({ added: [], retired: ["x"] });
  });

  it("the editor text parses one slug per line, trimmed and lowercased", () => {
    expect(parseVocabularyText(" Software \n\nnetworking\n")).toEqual({ slugs: ["software", "networking"] });
  });

  it("a malformed slug and a duplicate line are refused in plain words", () => {
    const bad = parseVocabularyText("not a slug");
    expect("error" in bad && bad.error).toMatch(/not a valid slug/);
    const dupe = parseVocabularyText("tools\ntools");
    expect("error" in dupe && dupe.error).toMatch(/listed twice/);
  });
});

describe("PR 2 action-layer permission split (§4.5, source pin)", () => {
  const actions = readFileSync("src/app/(app)/store-catalogue/actions.ts", "utf8");
  const bodyOf = (name: string) => {
    const start = actions.indexOf(`export async function ${name}`);
    expect(start).toBeGreaterThanOrEqual(0);
    const next = actions.indexOf("export async function", start + 10);
    return actions.slice(start, next === -1 ? undefined : next);
  };

  it("editing, disposition and bulk dismiss require edit_data", () => {
    for (const name of ["saveCatalogueRecordAction", "setCatalogueDispositionAction", "bulkDismissCatalogueAction", "hideCatalogueAction", "unhideCatalogueAction", "setCatalogueIntentAction", "startCatalogueEntryAction"]) {
      expect(bodyOf(name), name).toContain('requireActionPermission("edit_data")');
    }
  });

  it("publish, unpublish and the vocabulary save require approve", () => {
    for (const name of ["publishCatalogueAction", "unpublishCatalogueAction", "saveVocabularyAction"]) {
      expect(bodyOf(name), name).toContain('requireActionPermission("approve")');
    }
  });

  it("the vocabulary save threads baseVersionId through the settings wrapper", () => {
    expect(bodyOf("saveVocabularyAction")).toContain("baseVersionId");
    expect(bodyOf("saveVocabularyAction")).toContain("saveVocabulary(");
  });
});

describe("nav (§4.1)", () => {
  it("Store Catalogue sits immediately after Store Orders in the sidebar", () => {
    const sidebar = readFileSync("src/components/Sidebar.tsx", "utf8");
    const orders = sidebar.indexOf('href: "/store-orders"');
    const catalogue = sidebar.indexOf('href: "/store-catalogue"');
    expect(orders).toBeGreaterThanOrEqual(0);
    expect(catalogue).toBeGreaterThan(orders);
    const between = sidebar.slice(orders, catalogue);
    // Nothing but the Store Orders entry itself sits between the two.
    expect(between.match(/label:/g)).toHaveLength(1);
  });
});
// ---------------------------------------------------------------------------
// Review round 1 (PR #523) — unit + source pins for the fix round.
// ---------------------------------------------------------------------------

import { listingState } from "@/lib/store-catalogue/views";
import { runAction } from "@/lib/actions";
import { CatalogueRuleError } from "@/lib/store-catalogue/errors";

describe("listingState — Shelf-2 wording + hidden-published (review round 1)", () => {
  const base = { availability: "QUOTE_ONLY" as const, showOnWebsite: false };

  it("a Shelf-2 draft reads Draft and a published Shelf-2 record reads Published — never the Shelf-1 texts", () => {
    expect(listingState({ ...base, publishedAt: null, itemId: null }, null).label).toBe("Draft");
    expect(listingState({ ...base, publishedAt: new Date(), itemId: null }, null).label).toBe("Published");
  });

  it("a published record with availability HIDDEN does not read Live", () => {
    const state = listingState(
      { publishedAt: new Date(), showOnWebsite: true, itemId: "item-1", availability: "HIDDEN" as const },
      { active: true },
    );
    expect(state.label).not.toBe("Live");
    expect(state.label).toMatch(/hidden|not currently served/i);
  });

  it("a published, served Shelf-1 record still reads Live", () => {
    expect(
      listingState({ publishedAt: new Date(), showOnWebsite: true, itemId: "item-1", availability: "QUOTE_ONLY" as const }, { active: true }).label,
    ).toBe("Live");
  });
});

describe("runAction converts a CatalogueRuleError into a form message (review round 1)", () => {
  it("a thrown CatalogueRuleError comes back as a plain-words form message, not a throw", async () => {
    const state = await runAction(async () => {
      throw new CatalogueRuleError("A plain-words refusal.", "someField");
    });
    expect(state.ok).toBeFalsy();
    expect(state.message).toBe("A plain-words refusal.");
  });
});

describe("review round 1 source pins", () => {
  it("the intent switch is not rendered for Shelf-2 (itemId = null) records", () => {
    const actionsUi = readFileSync("src/components/store-catalogue/CatalogueRecordActions.tsx", "utf8");
    expect(actionsUi).toContain("showIntentSwitch");
    const editPage = readFileSync("src/app/(app)/store-catalogue/[id]/page.tsx", "utf8");
    expect(editPage).toContain("showIntentSwitch={record.itemId != null}");
  });

  it("the form Start action routes through runAction and the Start buttons carry a pending state", () => {
    const actions = readFileSync("src/app/(app)/store-catalogue/actions.ts", "utf8");
    const start = actions.indexOf("export async function startCatalogueEntryFormAction");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(actions.slice(start)).toContain("runAction");
    const button = readFileSync("src/components/store-catalogue/StartCatalogueEntryButton.tsx", "utf8");
    expect(button).toContain("useFormStatus");
    expect(button).toContain("disabled={pending}");
  });

  it("saveVocabulary refuses with CatalogueRuleError, never a plain Error", () => {
    const vocab = readFileSync("src/lib/store-catalogue/vocabulary.ts", "utf8");
    expect(vocab).toContain("CatalogueRuleError");
    expect(vocab).not.toContain("throw new Error(");
  });

  it("the by-item page explains instead of offering Start for SERVICES / inactive Items", () => {
    const byItem = readFileSync("src/app/(app)/store-catalogue/by-item/[itemId]/page.tsx", "utf8");
    expect(byItem).toContain("Services are not store products");
    expect(byItem).toContain("deactivated");
  });

  it("the long-description editor caps at 4,000 characters", () => {
    const form = readFileSync("src/components/store-catalogue/CatalogueEditForm.tsx", "utf8");
    const idx = form.indexOf('id="publicLongDescription"');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(form.slice(idx, idx + 200)).toContain("maxLength={4000}");
  });

  it("the visual-proof seed script is gone from the PR", () => {
    expect(() => readFileSync("scripts/pr2-shots-seed.mjs", "utf8")).toThrow();
  });
});
