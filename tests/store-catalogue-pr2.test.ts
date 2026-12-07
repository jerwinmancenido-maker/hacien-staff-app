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
